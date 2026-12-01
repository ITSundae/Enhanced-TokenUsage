import test from 'node:test';
import assert from 'node:assert/strict';
import {
    evaluateBucketFinancials,
    migrateLegacyPriceAndColorMaps,
    refreshAllPricing,
    resolveCompositePrice,
    roundPrice6,
} from '../src/pricing.js';
import { addBucketUsage, createEmptyBucket } from '../storage.js';

test('sub-millicent prices are preserved up to 6 decimals without 0.001 clamping', () => {
    assert.equal(roundPrice6(0.0005), 0.0005);
    assert.equal(roundPrice6(0.003), 0.003);
});

test('DeepSeek curated pricing resolves Off-Peak 1x rates and never leaks OpenRouter dict.js prices', () => {
    const flash = resolveCompositePrice('deepseek::deepseek-flash', {});
    assert.equal(flash.resolved, true);
    assert.equal(flash.in, 0.15);
    assert.equal(flash.cacheRead, 0.003);
    assert.equal(flash.out, 0.60);

    const pro = resolveCompositePrice('deepseek::deepseek-v4-pro', {});
    assert.equal(pro.resolved, true);
    assert.equal(pro.in, 0.66);
    assert.equal(pro.cacheRead, 0.022);
    assert.equal(pro.out, 1.98);

    // OpenRouter entry remains distinct
    const orPro = resolveCompositePrice('openrouter::deepseek/deepseek-v4-pro-0813', {});
    assert.equal(orPro.resolved, true);
    assert.notEqual(orPro.in, 0.66);
});

test('evaluateBucketFinancials bills DeepSeek Peak turns at 2x and Off-Peak at 1x with cache savings', () => {
    const bucket = createEmptyBucket();
    // 1M off-peak uncached + 1M off-peak cached + 1M off-peak output on deepseek-flash
    // Off-peak cost = 0.15 + 0.003 + 0.60 = 0.753
    addBucketUsage(bucket, {
        input: 2_000_000,
        cachedInput: 1_000_000,
        output: 1_000_000,
        isPeak: false,
    });
    // 1M peak uncached + 1M peak cached + 1M peak output on deepseek-flash
    // Peak cost = 2 * (0.15 + 0.003 + 0.60) = 1.506
    addBucketUsage(bucket, {
        input: 2_000_000,
        cachedInput: 1_000_000,
        output: 1_000_000,
        isPeak: true,
    });

    const fin = evaluateBucketFinancials(bucket, 'deepseek::deepseek-flash', {});
    assert.ok(Math.abs(fin.cost - (0.753 + 1.506)) < 1e-9);
    // Cache savings: 1M * (0.15 - 0.003) + 2 * 1M * (0.15 - 0.003) = 3 * 0.147 = 0.441
    assert.ok(Math.abs(fin.cacheSavings - 0.441) < 1e-9);
});

test('refreshAllPricing syncs models.dev + OpenRouter + Flex endpoints while keeping manualLocked rows', async () => {
    const settings = {
        modelPrices: {
            'deepseek::deepseek-flash': {
                in: 0.99,
                cacheRead: 0.11,
                out: 2.22,
                manualLocked: true,
                sourceTag: 'manual',
            },
        },
        fetchedPrices: {},
        holidayCache: {},
    };

    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('models.dev/api.json')) {
            return {
                ok: true,
                json: async () => ({
                    deepseek: {
                        models: {
                            'deepseek-flash': { cost: { input: 0.15, cache_read: 0.003, output: 0.6 } },
                            'deepseek-v4-pro': { cost: { input: 0.66, cache_read: 0.022, output: 1.98 } },
                        },
                    },
                }),
            };
        }
        if (u.endsWith('openrouter.ai/api/v1/models')) {
            return {
                ok: true,
                json: async () => ({
                    data: [
                        {
                            id: 'openai/gpt-5.2',
                            canonical_slug: 'openai/gpt-5.2',
                            pricing: {
                                prompt: '0.000002',
                                completion: '0.000008',
                                input_cache_read: '0.0000005',
                            },
                        },
                    ],
                }),
            };
        }
        if (u.includes('/endpoints')) {
            return {
                ok: true,
                json: async () => ({
                    data: {
                        endpoints: [
                            { service_tier: 'default', pricing: { prompt: '0.000002', completion: '0.000008' } },
                            { service_tier: 'flex', pricing: { prompt: '0.000001', completion: '0.000004', input_cache_read: '0.00000025' } },
                        ],
                    },
                }),
            };
        }
        return { ok: false, status: 404 };
    };

    const summary = await refreshAllPricing({
        settings,
        activeSource: 'openrouter',
        activeModelId: 'openai/gpt-5.2',
        trackedCompositeKeys: [
            'deepseek::deepseek-flash',
            'deepseek::deepseek-v4-pro',
            'openrouter::openai/gpt-5.2',
        ],
        fetchImpl: mockFetch,
    });

    assert.equal(summary.lockedSkippedCount, 1);
    assert.equal(summary.updatedCount, 2);

    // Locked model stays manual
    const lockedPrice = resolveCompositePrice('deepseek::deepseek-flash', settings);
    assert.equal(lockedPrice.manualLocked, true);
    assert.equal(lockedPrice.in, 0.99);

    // Unlocked OpenRouter model got live + Flex endpoint pricing
    const orPrice = resolveCompositePrice('openrouter::openai/gpt-5.2', settings);
    assert.equal(orPrice.in, 2);
    assert.equal(orPrice.cacheRead, 0.5);
    assert.equal(orPrice.out, 8);
    assert.equal(orPrice.flexIn, 1);
    assert.equal(orPrice.flexOut, 4);
    assert.equal(orPrice.flexCacheRead, 0.25);

    // Flex residual cost calculation uses Flex rates
    const flexBucket = createEmptyBucket();
    addBucketUsage(flexBucket, {
        input: 1_000_000,
        cachedInput: 500_000,
        output: 1_000_000,
        isFlex: true,
    });
    const fin = evaluateBucketFinancials(flexBucket, 'openrouter::openai/gpt-5.2', settings);
    // 0.5M * 1 + 0.5M * 0.25 + 1M * 4 = 0.5 + 0.125 + 4 = 4.625
    assert.ok(Math.abs(fin.cost - 4.625) < 1e-9);
});

test('migrateLegacyPriceAndColorMaps clears wrong DeepSeek dict overrides while keeping custom manual prices', () => {
    const settings = {
        modelColors: {
            'deepseek-flash': '#a855f7',
            'openai/gpt-4o': '#10b981',
        },
        modelPrices: {
            'deepseek-flash': { in: 0.053, out: 0.225 },
            'claude-opus-5': { in: 12.34, out: 56.78 },
        },
    };

    migrateLegacyPriceAndColorMaps(settings);
    assert.equal(settings.modelColors['deepseek::deepseek-flash'], '#a855f7');
    assert.equal(settings.modelColors['openrouter::openai/gpt-4o'], '#10b981');
    assert.equal(settings.modelPrices['deepseek::deepseek-flash'], undefined);
    assert.equal(settings.modelPrices['claude::claude-opus-5'].manualLocked, true);
    assert.equal(settings.modelPrices['claude::claude-opus-5'].in, 12.34);
});
