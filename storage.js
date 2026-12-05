/**
 * Token Usage Tracker — storage layer (v3)
 *
 * Compact v3 persistence format keeps SillyTavern's settings.json small while
 * storing provider+model keys, cached vs. uncached input tokens, DeepSeek
 * Peak-hour subsets, OpenRouter Flex subsets, and upstream sub-provider metrics.
 */

import { inferSourceFromLegacyModelId, makeModelKey, parseModelKey } from './src/constants.js';

const V3 = 3;
const V2 = 2;

export function createEmptyBucket(extra = {}) {
    return {
        input: 0,
        cachedInput: 0,
        cacheWriteInput: 0,
        output: 0,
        total: 0,
        messageCount: 0,
        cost: undefined,
        costedInput: 0,
        costedCachedInput: 0,
        costedOutput: 0,
        peakInput: 0,
        peakCachedInput: 0,
        peakOutput: 0,
        peakRequests: 0,
        flexInput: 0,
        flexCachedInput: 0,
        flexOutput: 0,
        flexRequests: 0,
        subProviders: {},
        ...extra,
    };
}

export function createEmptyRuntime() {
    return {
        session: createEmptyBucket({ startTime: null, models: {} }),
        allTime: createEmptyBucket(),
        byDay: {},
        byHour: {},
        byModel: {},
    };
}

/**
 * Add a usage delta into a target bucket (mutates target).
 * @param {object} target
 * @param {object} delta
 */
export function addBucketUsage(target, delta) {
    const input = Math.max(0, Number(delta.input) || 0);
    const cachedInput = Math.min(input, Math.max(0, Number(delta.cachedInput) || 0));
    const cacheWriteInput = Math.min(Math.max(0, input - cachedInput), Math.max(0, Number(delta.cacheWriteInput) || 0));
    const output = Math.max(0, Number(delta.output) || 0);
    const count = Number.isFinite(delta.messageCount) ? delta.messageCount : 1;

    target.input = (target.input || 0) + input;
    target.cachedInput = (target.cachedInput || 0) + cachedInput;
    target.cacheWriteInput = (target.cacheWriteInput || 0) + cacheWriteInput;
    target.output = (target.output || 0) + output;
    target.total = target.input + target.output;
    target.messageCount = (target.messageCount || 0) + count;

    if (Number.isFinite(delta.cost) && delta.cost >= 0) {
        target.cost = (Number.isFinite(target.cost) ? target.cost : 0) + delta.cost;
        target.costedInput = (target.costedInput || 0) + input;
        target.costedCachedInput = (target.costedCachedInput || 0) + cachedInput;
        target.costedOutput = (target.costedOutput || 0) + output;
    }

    if (delta.isPeak) {
        target.peakInput = (target.peakInput || 0) + input;
        target.peakCachedInput = (target.peakCachedInput || 0) + cachedInput;
        target.peakOutput = (target.peakOutput || 0) + output;
        target.peakRequests = (target.peakRequests || 0) + count;
    }

    if (delta.isFlex) {
        target.flexInput = (target.flexInput || 0) + input;
        target.flexCachedInput = (target.flexCachedInput || 0) + cachedInput;
        target.flexOutput = (target.flexOutput || 0) + output;
        target.flexRequests = (target.flexRequests || 0) + count;
    }

    if (delta.subProvider && typeof delta.subProvider === 'string') {
        const subName = delta.subProvider.trim();
        if (subName) {
            if (!target.subProviders) target.subProviders = {};
            if (!target.subProviders[subName]) {
                target.subProviders[subName] = { input: 0, cachedInput: 0, output: 0, messageCount: 0 };
            }
            const sub = target.subProviders[subName];
            sub.input += input;
            sub.cachedInput += cachedInput;
            sub.output += output;
            sub.messageCount += count;
            if (Number.isFinite(delta.cost) && delta.cost >= 0) {
                sub.cost = (Number.isFinite(sub.cost) ? sub.cost : 0) + delta.cost;
            }
        }
    }
}

/**
 * Merge all fields from sourceBucket into targetBucket (mutates target).
 * @param {object} target
 * @param {object} src
 */
export function mergeBuckets(target, src) {
    if (!src || typeof src !== 'object') return;
    target.input = (target.input || 0) + (src.input || 0);
    target.cachedInput = (target.cachedInput || 0) + (src.cachedInput || 0);
    target.cacheWriteInput = (target.cacheWriteInput || 0) + (src.cacheWriteInput || 0);
    target.output = (target.output || 0) + (src.output || 0);
    target.total = target.input + target.output;
    target.messageCount = (target.messageCount || 0) + (src.messageCount || 0);

    if (Number.isFinite(src.cost)) {
        target.cost = (Number.isFinite(target.cost) ? target.cost : 0) + src.cost;
        target.costedInput = (target.costedInput || 0) + (src.costedInput || 0);
        target.costedCachedInput = (target.costedCachedInput || 0) + (src.costedCachedInput || 0);
        target.costedOutput = (target.costedOutput || 0) + (src.costedOutput || 0);
    }

    target.peakInput = (target.peakInput || 0) + (src.peakInput || 0);
    target.peakCachedInput = (target.peakCachedInput || 0) + (src.peakCachedInput || 0);
    target.peakOutput = (target.peakOutput || 0) + (src.peakOutput || 0);
    target.peakRequests = (target.peakRequests || 0) + (src.peakRequests || 0);

    target.flexInput = (target.flexInput || 0) + (src.flexInput || 0);
    target.flexCachedInput = (target.flexCachedInput || 0) + (src.flexCachedInput || 0);
    target.flexOutput = (target.flexOutput || 0) + (src.flexOutput || 0);
    target.flexRequests = (target.flexRequests || 0) + (src.flexRequests || 0);

    if (src.subProviders && typeof src.subProviders === 'object') {
        if (!target.subProviders) target.subProviders = {};
        for (const [subName, subVal] of Object.entries(src.subProviders)) {
            if (!subVal) continue;
            if (!target.subProviders[subName]) {
                target.subProviders[subName] = { input: 0, cachedInput: 0, output: 0, messageCount: 0 };
            }
            const dst = target.subProviders[subName];
            dst.input += subVal.input || 0;
            dst.cachedInput += subVal.cachedInput || 0;
            dst.output += subVal.output || 0;
            dst.messageCount += subVal.messageCount || 0;
            if (Number.isFinite(subVal.cost)) {
                dst.cost = (Number.isFinite(dst.cost) ? dst.cost : 0) + subVal.cost;
            }
        }
    }
}

function serializeMeta(bucket, internSub) {
    const meta = {};
    if (Number.isFinite(bucket.cost)) {
        meta.c = bucket.cost;
        if (bucket.costedInput) meta.ci = bucket.costedInput;
        if (bucket.costedCachedInput) meta.cci = bucket.costedCachedInput;
        if (bucket.costedOutput) meta.co = bucket.costedOutput;
    }
    if (bucket.cacheWriteInput) meta.cw = bucket.cacheWriteInput;
    if (bucket.peakInput) meta.pi = bucket.peakInput;
    if (bucket.peakCachedInput) meta.pci = bucket.peakCachedInput;
    if (bucket.peakOutput) meta.po = bucket.peakOutput;
    if (bucket.peakRequests) meta.pr = bucket.peakRequests;
    if (bucket.flexInput) meta.fi = bucket.flexInput;
    if (bucket.flexCachedInput) meta.fci = bucket.flexCachedInput;
    if (bucket.flexOutput) meta.fo = bucket.flexOutput;
    if (bucket.flexRequests) meta.fr = bucket.flexRequests;

    if (internSub && bucket.subProviders && Object.keys(bucket.subProviders).length > 0) {
        meta.sp = Object.entries(bucket.subProviders).map(([subName, sub]) => {
            const row = [
                internSub(subName),
                sub.input || 0,
                sub.cachedInput || 0,
                sub.output || 0,
                sub.messageCount || 0,
            ];
            if (Number.isFinite(sub.cost)) row.push(sub.cost);
            return row;
        });
    }

    return Object.keys(meta).length > 0 ? meta : null;
}

function applyMeta(bucket, meta, subs = []) {
    if (!meta || typeof meta !== 'object') return bucket;
    if (Number.isFinite(meta.c)) {
        bucket.cost = meta.c;
        bucket.costedInput = meta.ci || 0;
        bucket.costedCachedInput = meta.cci || 0;
        bucket.costedOutput = meta.co || 0;
    }
    if (meta.cw) bucket.cacheWriteInput = meta.cw;
    if (meta.pi) bucket.peakInput = meta.pi;
    if (meta.pci) bucket.peakCachedInput = meta.pci;
    if (meta.po) bucket.peakOutput = meta.po;
    if (meta.pr) bucket.peakRequests = meta.pr;
    if (meta.fi) bucket.flexInput = meta.fi;
    if (meta.fci) bucket.flexCachedInput = meta.fci;
    if (meta.fo) bucket.flexOutput = meta.fo;
    if (meta.fr) bucket.flexRequests = meta.fr;

    if (Array.isArray(meta.sp)) {
        bucket.subProviders = {};
        for (const row of meta.sp) {
            const subName = subs[row[0]];
            if (typeof subName !== 'string') continue;
            const sub = {
                input: row[1] || 0,
                cachedInput: row[2] || 0,
                output: row[3] || 0,
                messageCount: row[4] || 0,
            };
            if (Number.isFinite(row[5])) sub.cost = row[5];
            bucket.subProviders[subName] = sub;
        }
    }
    return bucket;
}

function rowToBucketV3(row, subs) {
    const input = row[1] || 0;
    const output = row[2] || 0;
    const bucket = createEmptyBucket({
        input,
        output,
        total: input + output,
        messageCount: row[3] || 0,
        cachedInput: row[4] || 0,
    });
    return applyMeta(bucket, row[5], subs);
}

function bucketToRowV3(idx, bucket, internSub) {
    const row = [
        idx,
        bucket.input || 0,
        bucket.output || 0,
        bucket.messageCount || 0,
        bucket.cachedInput || 0,
    ];
    const meta = serializeMeta(bucket, internSub);
    if (meta) row.push(meta);
    return row;
}

/**
 * Expand compact v3 into the runtime shape.
 * @param {object} compact
 * @returns {object}
 */
export function deserializeUsage(compact) {
    const runtime = createEmptyRuntime();
    if (!compact || compact.v !== V3 || !Array.isArray(compact.days)) {
        return runtime;
    }

    runtime.session = { ...createEmptyRuntime().session, ...(compact.session || {}) };
    if (!runtime.session.models || typeof runtime.session.models !== 'object') {
        runtime.session.models = {};
    }
    runtime.allTime = { ...createEmptyRuntime().allTime, ...(compact.allTime || {}) };

    const models = Array.isArray(compact.models) ? compact.models : [];
    const subs = Array.isArray(compact.subs) ? compact.subs : [];

    for (const day of compact.days) {
        if (!day || typeof day.d !== 'string') continue;
        const dayData = createEmptyBucket({
            input: day.i || 0,
            output: day.o || 0,
            total: (day.i || 0) + (day.o || 0),
            messageCount: day.n || 0,
            cachedInput: day.ch || 0,
            models: {},
        });
        applyMeta(dayData, day.m, subs);

        for (const row of (day.s || [])) {
            const modelKey = models[row[0]];
            if (typeof modelKey !== 'string') continue;
            dayData.models[modelKey] = rowToBucketV3(row, subs);
        }

        runtime.byDay[day.d] = dayData;
    }

    for (const row of (compact.byModel || [])) {
        const modelKey = models[row[0]];
        if (typeof modelKey !== 'string') continue;
        runtime.byModel[modelKey] = rowToBucketV3(row, subs);
    }

    for (const hour of (compact.hours || [])) {
        if (!hour || typeof hour.h !== 'string') continue;
        const hourData = createEmptyBucket({
            input: hour.i || 0,
            output: hour.o || 0,
            total: (hour.i || 0) + (hour.o || 0),
            messageCount: hour.n || 0,
            cachedInput: hour.ch || 0,
            models: {},
        });
        applyMeta(hourData, hour.m, subs);

        for (const row of (hour.s || [])) {
            const modelKey = models[row[0]];
            if (typeof modelKey !== 'string') continue;
            hourData.models[modelKey] = rowToBucketV3(row, subs);
        }

        runtime.byHour[hour.h] = hourData;
    }

    return runtime;
}

function parseHourKeyMs(hourKey) {
    if (typeof hourKey !== 'string') return NaN;
    const m = hourKey.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/);
    if (!m) return NaN;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), 0, 0, 0).getTime();
}

/**
 * Compact runtime usage into v3 for settings persistence.
 * @param {object} runtime
 * @param {{ nowMs?: number }} [opts]
 * @returns {object}
 */
export function serializeUsage(runtime, { nowMs = Date.now() } = {}) {
    const byDay = (runtime && runtime.byDay) || {};
    const byHour = (runtime && runtime.byHour) || {};
    const dayKeys = Object.keys(byDay).sort();
    const modelIndex = new Map();
    const subIndex = new Map();

    const internModel = (key) => {
        let idx = modelIndex.get(key);
        if (idx === undefined) {
            idx = modelIndex.size;
            modelIndex.set(key, idx);
        }
        return idx;
    };

    const internSub = (name) => {
        let idx = subIndex.get(name);
        if (idx === undefined) {
            idx = subIndex.size;
            subIndex.set(name, idx);
        }
        return idx;
    };

    const days = dayKeys.map((dayKey) => {
        const day = byDay[dayKey];
        const compact = {
            d: dayKey,
            i: day.input || 0,
            o: day.output || 0,
            n: day.messageCount || 0,
        };
        if (day.cachedInput) compact.ch = day.cachedInput;
        const dayMeta = serializeMeta(day, null);
        if (dayMeta) compact.m = dayMeta;

        compact.s = Object.entries(day.models || {}).map(([modelKey, modelData]) =>
            bucketToRowV3(internModel(modelKey), modelData, internSub));
        return compact;
    });

    const hourCutoffMs = nowMs - 72 * 60 * 60 * 1000;
    const hourMaxMs = nowMs + 2 * 60 * 60 * 1000;
    const keptHourKeys = Object.keys(byHour)
        .filter((hKey) => {
            const ts = parseHourKeyMs(hKey);
            return Number.isFinite(ts) && ts >= hourCutoffMs && ts <= hourMaxMs;
        })
        .sort();

    const hours = keptHourKeys.map((hKey) => {
        const hr = byHour[hKey];
        const compact = {
            h: hKey,
            i: hr.input || 0,
            o: hr.output || 0,
            n: hr.messageCount || 0,
        };
        if (hr.cachedInput) compact.ch = hr.cachedInput;
        const hrMeta = serializeMeta(hr, null);
        if (hrMeta) compact.m = hrMeta;

        compact.s = Object.entries(hr.models || {}).map(([modelKey, modelData]) =>
            bucketToRowV3(internModel(modelKey), modelData, internSub));
        return compact;
    });

    const byModelRows = Object.entries((runtime && runtime.byModel) || {})
        .map(([modelKey, bucket]) => bucketToRowV3(internModel(modelKey), bucket, internSub));

    const result = {
        v: V3,
        session: runtime.session || createEmptyRuntime().session,
        allTime: runtime.allTime || createEmptyRuntime().allTime,
        models: Array.from(modelIndex.keys()),
        days,
        byModel: byModelRows,
    };

    if (hours.length > 0) {
        result.hours = hours;
    }

    if (subIndex.size > 0) {
        result.subs = Array.from(subIndex.keys());
    }

    return result;
}

function legacyRowToBucket(row) {
    const input = row[1] || 0;
    const output = row[2] || 0;
    const bucket = createEmptyBucket({
        input,
        output,
        total: input + output,
        messageCount: row[3] || 0,
    });
    if (Number.isFinite(row[4])) {
        bucket.cost = row[4];
        bucket.costedInput = row[5] || 0;
        bucket.costedOutput = row[6] || 0;
    }
    return bucket;
}

/**
 * Migrate v1 or v2 usage payloads losslessly into compact v3 format.
 * Converts bare model IDs into composite "source::model" keys via inferSourceFn.
 * @param {object} raw
 * @param {(modelId: string) => string} [inferSourceFn]
 * @returns {object}
 */
export function migrateToV3(raw, inferSourceFn = inferSourceFromLegacyModelId) {
    if (!raw || typeof raw !== 'object') {
        return serializeUsage(createEmptyRuntime());
    }
    if (raw.v === V3 && Array.isArray(raw.days)) {
        return raw;
    }

    const runtime = createEmptyRuntime();
    runtime.session = { ...createEmptyRuntime().session, ...(raw.session || {}) };
    runtime.allTime = { ...createEmptyRuntime().allTime, ...(raw.allTime || {}) };

    const toComposite = (modelId) => {
        if (typeof modelId !== 'string') return 'unknown::unknown';
        if (modelId.includes('::')) return makeModelKey(null, modelId);
        return makeModelKey(inferSourceFn(modelId), modelId);
    };

    if (raw.v === V2 && Array.isArray(raw.days)) {
        const models = Array.isArray(raw.models) ? raw.models : [];
        for (const day of raw.days) {
            if (!day || typeof day.d !== 'string') continue;
            const dayData = createEmptyBucket({
                input: day.i || 0,
                output: day.o || 0,
                total: (day.i || 0) + (day.o || 0),
                messageCount: day.n || 0,
                models: {},
            });
            if (Number.isFinite(day.c)) {
                dayData.cost = day.c;
                dayData.costedInput = day.ci || 0;
                dayData.costedOutput = day.co || 0;
            }
            for (const row of (day.s || [])) {
                const rawModel = models[row[0]];
                if (typeof rawModel !== 'string') continue;
                const composite = toComposite(rawModel);
                const bucket = legacyRowToBucket(row);
                if (!dayData.models[composite]) {
                    dayData.models[composite] = bucket;
                } else {
                    mergeBuckets(dayData.models[composite], bucket);
                }
            }
            runtime.byDay[day.d] = dayData;
        }

        for (const row of (raw.byModel || [])) {
            const rawModel = models[row[0]];
            if (typeof rawModel !== 'string') continue;
            const composite = toComposite(rawModel);
            const bucket = legacyRowToBucket(row);
            if (!runtime.byModel[composite]) {
                runtime.byModel[composite] = bucket;
            } else {
                mergeBuckets(runtime.byModel[composite], bucket);
            }
        }

        return serializeUsage(runtime);
    }

    // Legacy v1 layout
    const byDay = raw.byDay || {};
    for (const [dayKey, day] of Object.entries(byDay)) {
        if (!day || typeof day !== 'object') continue;
        const dayTotal = day.total || 0;
        const dayData = createEmptyBucket({
            input: day.input || 0,
            output: day.output || 0,
            total: (day.input || 0) + (day.output || 0),
            messageCount: day.messageCount || 0,
            models: {},
        });
        if (Number.isFinite(day.cost)) {
            dayData.cost = day.cost;
            dayData.costedInput = day.costedInput || 0;
            dayData.costedOutput = day.costedOutput || 0;
        }
        for (const [rawModel, value] of Object.entries(day.models || {})) {
            const composite = toComposite(rawModel);
            const bucket = typeof value === 'number'
                ? createEmptyBucket({
                    input: Math.round((day.input || 0) * (dayTotal ? value / dayTotal : 0)),
                    output: Math.round((day.output || 0) * (dayTotal ? value / dayTotal : 0)),
                    total: value,
                    messageCount: 0,
                })
                : createEmptyBucket({ ...value });
            if (!dayData.models[composite]) {
                dayData.models[composite] = bucket;
            } else {
                mergeBuckets(dayData.models[composite], bucket);
            }
        }
        runtime.byDay[dayKey] = dayData;
    }

    for (const [rawModel, bucket] of Object.entries(raw.byModel || {})) {
        const composite = toComposite(rawModel);
        const normalized = createEmptyBucket({ ...(bucket || {}) });
        if (!runtime.byModel[composite]) {
            runtime.byModel[composite] = normalized;
        } else {
            mergeBuckets(runtime.byModel[composite], normalized);
        }
    }

    return serializeUsage(runtime);
}

function csvEscape(value) {
    const str = String(value);
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function formatSubProvidersCsv(subProviders) {
    if (!subProviders || typeof subProviders !== 'object') return '';
    const entries = Object.entries(subProviders)
        .filter(([, v]) => v && (v.messageCount > 0 || v.input > 0 || v.output > 0))
        .sort((a, b) => (b[1].messageCount || 0) - (a[1].messageCount || 0));
    if (entries.length === 0) return '';
    return entries.map(([name, v]) => `${name}:${v.messageCount || 0}`).join('; ');
}

/**
 * Build a CSV of the full usage history: one row per day x provider x model.
 * @param {object} runtime
 * @param {(bucket: object, modelKey: string|null) => { cost: number, cacheSavings: number }} evaluateFn
 * @returns {string}
 */
export function buildUsageCsv(runtime, evaluateFn) {
    const byDay = (runtime && runtime.byDay) || {};
    const lines = [
        'date,provider,model,sub_providers,input_tokens,uncached_input_tokens,cached_input_tokens,cache_hit_pct,output_tokens,total_tokens,requests,peak_requests,flex_requests,cost_usd,cache_savings_usd',
    ];

    for (const dayKey of Object.keys(byDay).sort()) {
        const day = byDay[dayKey];
        const modelEntries = Object.entries(day.models || {}).sort(([a], [b]) => a.localeCompare(b));

        let modelInput = 0;
        let modelCached = 0;
        let modelOutput = 0;
        let modelRequests = 0;

        for (const [modelKey, modelData] of modelEntries) {
            const parsed = parseModelKey(modelKey);
            const inp = modelData.input || 0;
            const cached = Math.min(inp, modelData.cachedInput || 0);
            const uncached = Math.max(0, inp - cached);
            const out = modelData.output || 0;
            const total = modelData.total != null ? modelData.total : inp + out;
            const reqs = modelData.messageCount || 0;
            const hitPct = inp > 0 ? Number(((cached / inp) * 100).toFixed(1)) : 0;

            modelInput += inp;
            modelCached += cached;
            modelOutput += out;
            modelRequests += reqs;

            const evalResult = evaluateFn ? evaluateFn(modelData, modelKey) : { cost: 0, cacheSavings: 0 };
            lines.push([
                dayKey,
                csvEscape(parsed.sourceLabel),
                csvEscape(parsed.modelId),
                csvEscape(formatSubProvidersCsv(modelData.subProviders)),
                inp,
                uncached,
                cached,
                hitPct,
                out,
                total,
                reqs,
                modelData.peakRequests || 0,
                modelData.flexRequests || 0,
                Number((evalResult.cost || 0).toFixed(6)),
                Number((evalResult.cacheSavings || 0).toFixed(6)),
            ].join(','));
        }

        const unattributedInput = Math.max(0, (day.input || 0) - modelInput);
        const unattributedCached = Math.min(unattributedInput, Math.max(0, (day.cachedInput || 0) - modelCached));
        const unattributedOutput = Math.max(0, (day.output || 0) - modelOutput);
        const unattributedRequests = Math.max(0, (day.messageCount || 0) - modelRequests);

        if (unattributedInput > 0 || unattributedOutput > 0 || unattributedRequests > 0) {
            const hitPct = unattributedInput > 0 ? Number(((unattributedCached / unattributedInput) * 100).toFixed(1)) : 0;
            const evalResult = evaluateFn ? evaluateFn(day, null) : { cost: 0, cacheSavings: 0 };
            lines.push([
                dayKey,
                'Unattributed',
                '(unattributed)',
                '',
                unattributedInput,
                Math.max(0, unattributedInput - unattributedCached),
                unattributedCached,
                hitPct,
                unattributedOutput,
                unattributedInput + unattributedOutput,
                unattributedRequests,
                0,
                0,
                Number((evalResult.cost || 0).toFixed(6)),
                Number((evalResult.cacheSavings || 0).toFixed(6)),
            ].join(','));
        }
    }

    return `${lines.join('\n')}\n`;
}
