import test from 'node:test';
import assert from 'node:assert/strict';
import {
    addBucketUsage,
    buildUsageCsv,
    createEmptyBucket,
    createEmptyRuntime,
    deserializeUsage,
    migrateToV3,
    serializeUsage,
} from '../storage.js';

test('migrateToV3 migrates v2 screenshot-like DeepSeek data losslessly to composite source::model keys', () => {
    const v2 = {
        v: 2,
        session: { input: 227481, output: 7680, total: 235161, messageCount: 6, startTime: '2026-11-29T00:00:00Z' },
        allTime: { input: 495808, output: 28933, total: 524741, messageCount: 19 },
        models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek/deepseek-v4-pro'],
        days: [
            {
                d: '2026-11-29',
                i: 268327,
                o: 21253,
                n: 13,
                s: [
                    [0, 120000, 10000, 5],
                    [1, 140000, 10000, 7],
                    [2, 8327, 1253, 1, 0.0123, 8327, 1253],
                ],
            },
        ],
        byModel: [
            [0, 120000, 10000, 5],
            [1, 367481, 17680, 13],
            [2, 8327, 1253, 1, 0.0123, 8327, 1253],
        ],
    };

    const v3 = migrateToV3(v2);
    assert.equal(v3.v, 3);

    const runtime = deserializeUsage(v3);
    assert.equal(runtime.allTime.input, 495808);
    assert.equal(runtime.allTime.output, 28933);
    assert.equal(runtime.allTime.messageCount, 19);

    assert.ok(runtime.byModel['deepseek::deepseek-flash']);
    assert.ok(runtime.byModel['deepseek::deepseek-v4-pro']);
    assert.ok(runtime.byModel['openrouter::deepseek/deepseek-v4-pro']);
    assert.equal(runtime.byModel['deepseek::deepseek-v4-pro'].input, 367481);
    assert.equal(runtime.byModel['openrouter::deepseek/deepseek-v4-pro'].cost, 0.0123);
});

test('v3 serializeUsage and deserializeUsage preserve cached, peak, flex, and subProvider metadata', () => {
    const runtime = createEmptyRuntime();
    const bucket = createEmptyBucket();

    addBucketUsage(bucket, {
        input: 10000,
        cachedInput: 8000,
        cacheWriteInput: 500,
        output: 1200,
        messageCount: 1,
        cost: 0.0042,
        isPeak: true,
        isFlex: false,
        subProvider: 'DeepInfra',
    });
    addBucketUsage(bucket, {
        input: 5000,
        cachedInput: 3000,
        output: 800,
        messageCount: 1,
        isPeak: false,
        isFlex: true,
        subProvider: 'Chutes',
    });

    runtime.byDay['2026-12-01'] = createEmptyBucket({
        input: 15000,
        cachedInput: 11000,
        output: 2000,
        total: 17000,
        messageCount: 2,
        models: {
            'openrouter::deepseek/deepseek-v4-pro': bucket,
        },
    });
    runtime.byModel['openrouter::deepseek/deepseek-v4-pro'] = bucket;
    runtime.session.models['openrouter::deepseek/deepseek-v4-pro'] = bucket;

    const compact = serializeUsage(runtime);
    assert.equal(compact.v, 3);
    assert.deepEqual(compact.subs, ['DeepInfra', 'Chutes']);

    const restored = deserializeUsage(compact);
    assert.equal(restored.session.models['openrouter::deepseek/deepseek-v4-pro'].input, 15000);
    const modelBucket = restored.byDay['2026-12-01'].models['openrouter::deepseek/deepseek-v4-pro'];
    assert.equal(modelBucket.input, 15000);
    assert.equal(modelBucket.cachedInput, 11000);
    assert.equal(modelBucket.cacheWriteInput, 500);
    assert.equal(modelBucket.output, 2000);
    assert.equal(modelBucket.messageCount, 2);
    assert.equal(modelBucket.cost, 0.0042);
    assert.equal(modelBucket.peakInput, 10000);
    assert.equal(modelBucket.peakCachedInput, 8000);
    assert.equal(modelBucket.peakRequests, 1);
    assert.equal(modelBucket.flexInput, 5000);
    assert.equal(modelBucket.flexRequests, 1);
    assert.equal(modelBucket.subProviders.DeepInfra.messageCount, 1);
    assert.equal(modelBucket.subProviders.Chutes.messageCount, 1);
});

test('buildUsageCsv emits provider, model, sub-providers, cache hit %, peak/flex requests, and savings', () => {
    const runtime = createEmptyRuntime();
    const bucket = createEmptyBucket();
    addBucketUsage(bucket, {
        input: 1000,
        cachedInput: 750,
        output: 200,
        messageCount: 2,
        isFlex: true,
        subProvider: 'DeepInfra',
    });

    runtime.byDay['2026-12-01'] = createEmptyBucket({
        input: 1000,
        cachedInput: 750,
        output: 200,
        total: 1200,
        messageCount: 2,
        models: {
            'openrouter::deepseek/deepseek-v4-pro': bucket,
        },
    });

    const csv = buildUsageCsv(runtime, () => ({ cost: 0.0123, cacheSavings: 0.0045 }));
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^date,provider,model,sub_providers,input_tokens,uncached_input_tokens,cached_input_tokens,cache_hit_pct/);
    assert.equal(
        lines[1],
        '2026-12-01,OpenRouter,deepseek/deepseek-v4-pro,DeepInfra:2,1000,250,750,75,200,1200,2,0,2,0.0123,0.0045',
    );
});

test('v3 serializeUsage and deserializeUsage round-trip byHour buckets and prune hours older than 72h', () => {
    const runtime = createEmptyRuntime();
    const now = new Date(2026, 11, 4, 18, 0, 0); // 2026-12-04T18 local
    const recentKey = '2026-12-04T17';
    const expiredKey = '2026-11-30T10'; // >72h older

    const hrBucket = createEmptyBucket();
    addBucketUsage(hrBucket, { input: 4000, cachedInput: 3000, output: 500, isFlex: true });
    runtime.byHour[recentKey] = createEmptyBucket({
        input: 4000,
        cachedInput: 3000,
        output: 500,
        total: 4500,
        messageCount: 1,
        models: { 'openrouter::openai/gpt-5.2': hrBucket },
    });
    runtime.byHour[expiredKey] = createEmptyBucket({
        input: 999,
        output: 111,
        total: 1110,
        messageCount: 1,
        models: {},
    });

    const compact = serializeUsage(runtime, { nowMs: now.getTime() });
    assert.equal(compact.hours.length, 1);
    assert.equal(compact.hours[0].h, recentKey);

    const restored = deserializeUsage(compact);
    assert.ok(restored.byHour[recentKey]);
    assert.equal(restored.byHour[expiredKey], undefined);
    assert.equal(restored.byHour[recentKey].models['openrouter::openai/gpt-5.2'].flexInput, 4000);
});
