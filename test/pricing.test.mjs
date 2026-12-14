import test from 'node:test';
import assert from 'node:assert/strict';
import {
    computeQuickPeriodSummary,
    evaluateBucketFinancials,
    formatRefreshSummaryToast,
    migrateLegacyPriceAndColorMaps,
    parseChutesCatalog,
    refreshAllPricing,
    resolveCompositePrice,
    roundPrice6,
    shouldAutoRefreshPricing,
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

test('computeQuickPeriodSummary evaluates session, 1d, 7d, 30d, and 365d rolling windows', () => {
    const now = new Date(2026, 11, 1, 14, 0, 0);
    const dayKeyOffset = (daysAgo) => {
        const d = new Date(now);
        d.setDate(d.getDate() - daysAgo);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    const makeDay = (cost) => ({
        input: 1000,
        output: 500,
        models: {
            'openrouter::openai/gpt-5.2': { input: 1000, output: 500, cost, costedInput: 1000, costedOutput: 500 },
        },
    });

    const runtime = {
        session: makeDay(0.05),
        byDay: {
            [dayKeyOffset(0)]: makeDay(0.10),
            [dayKeyOffset(3)]: makeDay(0.20),
            [dayKeyOffset(15)]: makeDay(0.40),
            [dayKeyOffset(100)]: makeDay(0.80),
            [dayKeyOffset(400)]: makeDay(9.99),
        },
    };

    const d1 = computeQuickPeriodSummary(runtime, {}, '1d', now);
    assert.ok(Math.abs(d1.cost - 0.10) < 1e-9);
    assert.equal(d1.label, 'Current Day');

    const sess = computeQuickPeriodSummary(runtime, {}, 'session', now);
    assert.ok(Math.abs(sess.cost - 0.05) < 1e-9);
    assert.equal(sess.label, 'Current Session');

    const d7 = computeQuickPeriodSummary(runtime, {}, '7d', now);
    assert.ok(Math.abs(d7.cost - 0.30) < 1e-9);

    const d30 = computeQuickPeriodSummary(runtime, {}, '30d', now);
    assert.ok(Math.abs(d30.cost - 0.70) < 1e-9);

    const d365 = computeQuickPeriodSummary(runtime, {}, '365d', now);
    assert.ok(Math.abs(d365.cost - 1.50) < 1e-9);
});

test('Chutes curated PAYG models resolve accurately and parseChutesCatalog keeps USD/1M scale', async () => {
    const curatedDs = resolveCompositePrice('chutes::deepseek-ai/DeepSeek-V3.2-TEE', {});
    assert.equal(curatedDs.resolved, true);
    assert.equal(curatedDs.in, 1);
    assert.equal(curatedDs.cacheRead, 0.1);
    assert.equal(curatedDs.out, 1);

    const curatedGemma = resolveCompositePrice('chutes::google/gemma-4-31B-turbo-TEE', {});
    assert.equal(curatedGemma.resolved, true);
    assert.equal(curatedGemma.in, 0.12);
    assert.equal(curatedGemma.cacheRead, 0.012);
    assert.equal(curatedGemma.out, 0.37);

    // Parse live /v1/models payload (already USD per 1M tokens)
    const parsed = parseChutesCatalog({
        data: [
            {
                id: 'zai-org/GLM-5.1-TEE',
                pricing: { prompt: 0.9, input_cache_read: 0.09, completion: 2.9 },
            },
        ],
    }, '2026-12-02T00:00:00Z');
    assert.equal(parsed['chutes::zai-org/GLM-5.1-TEE'].in, 0.9);
    assert.equal(parsed['chutes::zai-org/GLM-5.1-TEE'].cacheRead, 0.09);
    assert.equal(parsed['chutes::zai-org/GLM-5.1-TEE'].out, 2.9);

    // refreshAllPricing syncs live Chutes endpoint
    const settings = { modelPrices: {}, fetchedPrices: {}, holidayCache: {} };
    const summary = await refreshAllPricing({
        settings,
        activeSource: 'chutes',
        activeModelId: 'zai-org/GLM-5.1-TEE',
        trackedCompositeKeys: ['chutes::zai-org/GLM-5.1-TEE'],
        fetchImpl: async (url) => {
            if (String(url).includes('llm.chutes.ai/v1/models')) {
                return {
                    ok: true,
                    json: async () => ({
                        data: [
                            { id: 'zai-org/GLM-5.1-TEE', pricing: { prompt: 0.88, input_cache_read: 0.088, completion: 2.8 } },
                        ],
                    }),
                };
            }
            return { ok: false, status: 404 };
        },
    });
    assert.ok(summary.sourcesSucceeded.includes('chutes'));
    const liveChutes = resolveCompositePrice('chutes::zai-org/GLM-5.1-TEE', settings);
    assert.equal(liveChutes.in, 0.88);
    assert.equal(liveChutes.cacheRead, 0.088);
    assert.equal(liveChutes.out, 2.8);
});

test('DeepSeek resolves 2x peak defaults, respects customPeak overrides, and splits normal vs peak financials', () => {
    const defaultDs = resolveCompositePrice('deepseek::deepseek-flash', {});
    assert.equal(defaultDs.customPeak, false);
    assert.equal(defaultDs.peakIn, 0.30);
    assert.equal(defaultDs.peakCacheRead, 0.006);
    assert.equal(defaultDs.peakOut, 1.20);

    const customSettings = {
        modelPrices: {
            'deepseek::deepseek-flash': {
                in: 0.15,
                cacheRead: 0.003,
                out: 0.60,
                manualLocked: false,
                customPeak: true,
                peakIn: 0.25,
                peakCacheRead: 0.005,
                peakOut: 1.00,
            },
        },
    };
    const customDs = resolveCompositePrice('deepseek::deepseek-flash', customSettings);
    assert.equal(customDs.customPeak, true);
    assert.equal(customDs.peakIn, 0.25);
    assert.equal(customDs.peakCacheRead, 0.005);
    assert.equal(customDs.peakOut, 1.00);

    const bucket = createEmptyBucket();
    addBucketUsage(bucket, { input: 1_000_000, cachedInput: 0, output: 1_000_000, isPeak: false });
    addBucketUsage(bucket, { input: 1_000_000, cachedInput: 0, output: 1_000_000, isPeak: true });

    const fin = evaluateBucketFinancials(bucket, 'deepseek::deepseek-flash', customSettings);
    assert.equal(fin.normalTokens, 2_000_000);
    assert.equal(fin.peakTokens, 2_000_000);
    assert.ok(Math.abs(fin.normalCost - 0.75) < 1e-9);
    assert.ok(Math.abs(fin.peakCost - 1.25) < 1e-9);
    assert.ok(Math.abs(fin.cost - 2.0) < 1e-9);
});

test('OpenRouter resolves customFlex overrides and splits Standard vs Flex tokens and costs', () => {
    const settings = {
        modelPrices: {
            'openrouter::openai/gpt-5.2': {
                in: 2.0,
                cacheRead: 0.5,
                out: 8.0,
                manualLocked: false,
                customFlex: true,
                flexIn: 0.8,
                flexCacheRead: 0.2,
                flexOut: 3.2,
            },
        },
    };

    const resolved = resolveCompositePrice('openrouter::openai/gpt-5.2', settings);
    assert.equal(resolved.customFlex, true);
    assert.equal(resolved.flexIn, 0.8);
    assert.equal(resolved.flexCacheRead, 0.2);
    assert.equal(resolved.flexOut, 3.2);

    const bucket = createEmptyBucket();
    // Standard turn: 1M uncached in + 1M out => 2M tokens, $2 + $8 = $10.00
    addBucketUsage(bucket, { input: 1_000_000, cachedInput: 0, output: 1_000_000, isFlex: false });
    // Flex turn: 1M uncached in + 1M out => 2M tokens, $0.8 + $3.2 = $4.00
    addBucketUsage(bucket, { input: 1_000_000, cachedInput: 0, output: 1_000_000, isFlex: true });

    const fin = evaluateBucketFinancials(bucket, 'openrouter::openai/gpt-5.2', settings);
    assert.equal(fin.standardTokens, 2_000_000);
    assert.equal(fin.flexTokens, 2_000_000);
    assert.ok(Math.abs(fin.standardCost - 10.0) < 1e-9);
    assert.ok(Math.abs(fin.flexCost - 4.0) < 1e-9);
    assert.ok(Math.abs(fin.cost - 14.0) < 1e-9);
});

test('formatRefreshSummaryToast uses proper-noun provider names and never leaks models.dev or raw slugs', () => {
    const msg = formatRefreshSummaryToast({
        updatedCount: 3,
        lockedSkippedCount: 1,
        providersUpdated: ['DeepSeek', 'OpenRouter'],
        catalogLabels: ['OpenRouter', 'Chutes', 'Public Catalog'],
        sourcesSucceeded: ['models.dev', 'chutes', 'openrouter'],
    });
    assert.equal(msg, 'Updated 3 tracked models for DeepSeek, OpenRouter (1 locked kept).');
    assert.doesNotMatch(msg, /models\.dev/i);
    assert.doesNotMatch(msg, /\bopenrouter\b/);

    const emptyMsg = formatRefreshSummaryToast({
        updatedCount: 0,
        lockedSkippedCount: 0,
        providersUpdated: [],
        catalogLabels: ['OpenRouter', 'Chutes', 'Public Catalog'],
    });
    assert.equal(emptyMsg, 'Synced pricing from OpenRouter, Chutes, Public Catalog.');
});

test('shouldAutoRefreshPricing enforces Daily (24h), Weekly (7d), and Manual Only TTL cadences', () => {
    const baseMs = Date.parse('2026-12-13T12:00:00.000Z');
    const lastIso = '2026-12-13T12:00:00.000Z';
    const hourMs = 60 * 60 * 1000;
    const dayMs = 24 * hourMs;

    // Missing or invalid timestamp triggers refresh unless mode is 'manual'
    assert.equal(shouldAutoRefreshPricing(null, 'daily', baseMs), true);
    assert.equal(shouldAutoRefreshPricing(undefined, undefined, baseMs), true);
    assert.equal(shouldAutoRefreshPricing('', 'weekly', baseMs), true);
    assert.equal(shouldAutoRefreshPricing('not-a-timestamp', 'daily', baseMs), true);
    assert.equal(shouldAutoRefreshPricing(null, 'manual', baseMs), false);
    assert.equal(shouldAutoRefreshPricing('2020-01-01T00:00:00.000Z', 'manual', baseMs), false);

    // Daily (24h)
    assert.equal(shouldAutoRefreshPricing(lastIso, 'daily', baseMs + (23 * hourMs) + 59_000), false);
    assert.equal(shouldAutoRefreshPricing(lastIso, 'daily', baseMs + dayMs), true);
    assert.equal(shouldAutoRefreshPricing(lastIso, 'daily', baseMs + dayMs + hourMs), true);

    // Weekly (7d)
    assert.equal(shouldAutoRefreshPricing(lastIso, 'weekly', baseMs + (6 * dayMs) + (23 * hourMs)), false);
    assert.equal(shouldAutoRefreshPricing(lastIso, 'weekly', baseMs + (7 * dayMs)), true);

    // Future timestamp (clock skew) does not trigger refresh
    assert.equal(shouldAutoRefreshPricing(lastIso, 'daily', baseMs - hourMs), false);
});

test('refreshAllPricing preserves customPeak and customFlex overrides alongside manualLocked entries', async () => {
    const settings = {
        modelPrices: {
            'deepseek::deepseek-flash': {
                in: 0.15,
                cacheRead: 0.003,
                out: 0.60,
                manualLocked: false,
                customPeak: true,
                peakIn: 0.25,
                peakCacheRead: 0.005,
                peakOut: 1.00,
            },
            'openrouter::openai/gpt-5.2': {
                in: 2.0,
                cacheRead: 0.5,
                out: 8.0,
                manualLocked: false,
                customFlex: true,
                flexIn: 0.8,
                flexCacheRead: 0.2,
                flexOut: 3.2,
            },
        },
        fetchedPrices: {},
        holidayCache: {},
    };

    await refreshAllPricing({
        settings,
        activeSource: 'openrouter',
        activeModelId: 'openai/gpt-5.2',
        trackedCompositeKeys: ['deepseek::deepseek-flash', 'openrouter::openai/gpt-5.2'],
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('models.dev/api.json')) {
                return {
                    ok: true,
                    json: async () => ({
                        deepseek: {
                            models: {
                                'deepseek-flash': { cost: { input: 0.12, cache_read: 0.002, output: 0.48 } },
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
                                pricing: { prompt: '0.000003', completion: '0.000009', input_cache_read: '0.0000006' },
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
                                { service_tier: 'flex', pricing: { prompt: '0.0000015', completion: '0.000005', input_cache_read: '0.0000003' } },
                            ],
                        },
                    }),
                };
            }
            return { ok: false, status: 404 };
        },
    });

    const ds = resolveCompositePrice('deepseek::deepseek-flash', settings);
    assert.equal(ds.in, 0.12);
    assert.equal(ds.customPeak, true);
    assert.equal(ds.peakIn, 0.25);
    assert.equal(ds.peakCacheRead, 0.005);
    assert.equal(ds.peakOut, 1.00);

    const or = resolveCompositePrice('openrouter::openai/gpt-5.2', settings);
    assert.equal(or.in, 3);
    assert.equal(or.customFlex, true);
    assert.equal(or.flexIn, 0.8);
    assert.equal(or.flexCacheRead, 0.2);
    assert.equal(or.flexOut, 3.2);
});

test('evaluateBucketFinancials splits apiPeakShare for OpenRouter DeepSeek Peak turns while preserving Flex splitting', () => {
    // 1. OpenRouter bucket with Normal (1M tokens, $0.01) + Peak via DeepSeek upstream (1M tokens, $0.02)
    const orPeakBucket = createEmptyBucket();
    addBucketUsage(orPeakBucket, {
        input: 800_000,
        cachedInput: 400_000,
        output: 200_000,
        cost: 0.01,
        isPeak: false,
        subProvider: 'DeepSeek',
    });
    addBucketUsage(orPeakBucket, {
        input: 800_000,
        cachedInput: 400_000,
        output: 200_000,
        cost: 0.02,
        isPeak: true,
        subProvider: 'DeepSeek',
    });

    const finPeak = evaluateBucketFinancials(orPeakBucket, 'openrouter::deepseek/deepseek-v4-pro', {});
    assert.equal(finPeak.normalTokens, 1_000_000);
    assert.equal(finPeak.peakTokens, 1_000_000);
    assert.ok(Math.abs(finPeak.cost - 0.03) < 1e-9);
    assert.ok(Math.abs(finPeak.peakCost - 0.015) < 1e-9);
    assert.ok(Math.abs(finPeak.normalCost - 0.015) < 1e-9);

    // 2. OpenRouter bucket combining Peak (DeepSeek) + Flex (DeepInfra) preserves both Peak and Flex splits
    const orMixedBucket = createEmptyBucket();
    addBucketUsage(orMixedBucket, {
        input: 500_000,
        cachedInput: 0,
        output: 500_000,
        cost: 0.04,
        isPeak: true,
        isFlex: false,
        subProvider: 'DeepSeek',
    });
    addBucketUsage(orMixedBucket, {
        input: 500_000,
        cachedInput: 0,
        output: 500_000,
        cost: 0.01,
        isPeak: false,
        isFlex: true,
        subProvider: 'DeepInfra',
    });

    const finMixed = evaluateBucketFinancials(orMixedBucket, 'openrouter::deepseek/deepseek-v4-pro', {});
    assert.equal(finMixed.peakTokens, 1_000_000);
    assert.equal(finMixed.normalTokens, 1_000_000);
    assert.equal(finMixed.flexTokens, 1_000_000);
    assert.equal(finMixed.standardTokens, 1_000_000);
    assert.ok(Math.abs(finMixed.cost - 0.05) < 1e-9);
    assert.ok(Math.abs(finMixed.peakCost - 0.025) < 1e-9);
    assert.ok(Math.abs(finMixed.normalCost - 0.025) < 1e-9);
    assert.ok(Math.abs(finMixed.flexCost - 0.025) < 1e-9);
    assert.ok(Math.abs(finMixed.standardCost - 0.025) < 1e-9);
});
