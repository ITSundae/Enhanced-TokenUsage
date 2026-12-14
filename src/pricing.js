/**
 * Multi-source pricing engine, live catalog refresh, and cost/savings calculator.
 */

import { pricing as staticOpenRouterDict } from '../dict.js';
import {
    SOURCE_METADATA,
    inferSourceFromLegacyModelId,
    makeModelKey,
    normalizeSource,
    parseModelKey,
    stripRoutingVariant,
} from './constants.js';
import { fetchHolidayYear } from './deepseek-peak.js';

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const CHUTES_MODELS_URL = 'https://llm.chutes.ai/v1/models';
const MODELS_DEV_URL = 'https://models.dev/api.json';
const LITELLM_PRICES_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

export const PRICING_AUTO_REFRESH_TTL_MS = {
    daily: 24 * 60 * 60 * 1000,
    weekly: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Determine whether automatic background pricing refresh should run based on
 * the last sync timestamp and configured refresh cadence ('daily' | 'weekly' | 'manual').
 * @param {string|number|Date|null|undefined} lastRefreshIso
 * @param {'daily'|'weekly'|'manual'|string|null|undefined} [mode='daily']
 * @param {number|Date} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function shouldAutoRefreshPricing(lastRefreshIso, mode = 'daily', nowMs = Date.now()) {
    const normalizedMode = String(mode || 'daily').trim().toLowerCase();
    if (normalizedMode === 'manual') return false;

    const ttlMs = PRICING_AUTO_REFRESH_TTL_MS[normalizedMode];
    if (!ttlMs) return false;

    if (lastRefreshIso === null || lastRefreshIso === undefined || lastRefreshIso === '') {
        return true;
    }

    const lastMs = lastRefreshIso instanceof Date
        ? lastRefreshIso.getTime()
        : (typeof lastRefreshIso === 'number' ? lastRefreshIso : Date.parse(String(lastRefreshIso)));
    if (!Number.isFinite(lastMs)) {
        return true;
    }

    const currentMs = nowMs instanceof Date ? nowMs.getTime() : Number(nowMs);
    const refNow = Number.isFinite(currentMs) ? currentMs : Date.now();
    return (refNow - lastMs) >= ttlMs;
}

/**
 * Curated offline fallback pricing (USD per 1M tokens).
 * DeepSeek entries represent Off-Peak (1x) base rates; Peak hours automatically apply 2x
 * unless overridden by a user-edited peak rate.
 */
export const CURATED_PROVIDER_PRICES = {
    deepseek: {
        'deepseek-flash': { in: 0.15, cacheRead: 0.003, out: 0.60, sourceTag: 'curated-deepseek' },
        'deepseek-v4-flash': { in: 0.15, cacheRead: 0.003, out: 0.60, sourceTag: 'curated-deepseek' },
        'deepseek-v4.1-flash': { in: 0.15, cacheRead: 0.003, out: 0.60, sourceTag: 'curated-deepseek' },
        'deepseek-v4.1-flash-1017': { in: 0.15, cacheRead: 0.003, out: 0.60, sourceTag: 'curated-deepseek' },
        'deepseek-v4-flash-vision-exp': { in: 0.15, cacheRead: 0.003, out: 0.60, sourceTag: 'curated-deepseek' },
        'deepseek-v4-pro': { in: 0.66, cacheRead: 0.022, out: 1.98, sourceTag: 'curated-deepseek' },
        'deepseek-v4-pro-0813': { in: 0.66, cacheRead: 0.022, out: 1.98, sourceTag: 'curated-deepseek' },
        'deepseek-chat': { in: 0.14, cacheRead: 0.014, out: 0.28, sourceTag: 'curated-deepseek' },
        'deepseek-reasoner': { in: 0.14, cacheRead: 0.014, out: 0.28, sourceTag: 'curated-deepseek' },
        'deepseek-v3.2': { in: 0.14, cacheRead: 0.014, out: 0.28, sourceTag: 'curated-deepseek' },
    },
    chutes: {
        'google/gemma-4-31B-turbo-TEE': { in: 0.12, cacheRead: 0.012, out: 0.37, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.8-27B-TEE': { in: 0.039, cacheRead: 0.0039, out: 1.25, sourceTag: 'curated-chutes' },
        'moonshotai/Kimi-K2.6-TEE': { in: 0.39, cacheRead: 0.039, out: 1.8, sourceTag: 'curated-chutes' },
        'zai-org/GLM-5.1-TEE': { in: 0.9, cacheRead: 0.09, out: 2.9, sourceTag: 'curated-chutes' },
        'deepseek-ai/DeepSeek-V3.2-TEE': { in: 1, cacheRead: 0.1, out: 1, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.6-27B-TEE': { in: 0.25, cacheRead: 0.025, out: 2, sourceTag: 'curated-chutes' },
        'dealignai/GLM-5.3-Flash-UNCENSORED-TEE': { in: 0.12, cacheRead: 0.012, out: 0.45, sourceTag: 'curated-chutes' },
        'deepseek-ai/DeepSeek-V4.1-Flash-1017': { in: 0.3, cacheRead: 0.03, out: 1.2, sourceTag: 'curated-chutes' },
        'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE': { in: 0.25, cacheRead: 0.025, out: 1.07, sourceTag: 'curated-chutes' },
        'zai-org/GLM-5.2-TEE': { in: 1.25, cacheRead: 0.125, out: 3.95, sourceTag: 'curated-chutes' },
        'moonshotai/Kimi-K3-TEE': { in: 1.85, cacheRead: 0.185, out: 9.5, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.5-27B-TEE': { in: 0.2, cacheRead: 0.02, out: 1.75, sourceTag: 'curated-chutes' },
        'deepseek-ai/DeepSeek-V4-Flash-0731-TEE': { in: 0.44, cacheRead: 0.044, out: 1.32, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.5-397B-A17B-TEE': { in: 0.45, cacheRead: 0.045, out: 3, sourceTag: 'curated-chutes' },
        'deepseek-ai/DeepSeek-V4.1-Flash-1017-TEE': { in: 0.25, cacheRead: 0.025, out: 1.07, sourceTag: 'curated-chutes' },
        'zai-org/GLM-5.3': { in: 1.225, cacheRead: 0.245, out: 3.85, sourceTag: 'curated-chutes' },
        'deepseek-ai/DeepSeek-V4-Pro-0813': { in: 0.85, cacheRead: 0.15, out: 2.65, sourceTag: 'curated-chutes' },
        'OpenUncensored/Inkling-2-Mini-Uncensored-TEE': { in: 0.1, cacheRead: 0.01, out: 0.4, sourceTag: 'curated-chutes' },
        'orcarouter/Qwen3.8-27B-Uncensored-TEE': { in: 0.039, cacheRead: 0.0039, out: 1.25, sourceTag: 'curated-chutes' },
        'Qwen/Qwen4-Max': { in: 1.5, cacheRead: 0.075, out: 4.5, sourceTag: 'curated-chutes' },
        'zai-org/GLM-5.2-Fast': { in: 2.45, cacheRead: 0.49, out: 7.7, sourceTag: 'curated-chutes' },
        'moonshotai/Kimi-K2.7-Code': { in: 0.832, cacheRead: 0.167, out: 3.5, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.8-Max-0902': { in: 2, cacheRead: 0.25, out: 6, sourceTag: 'curated-chutes' },
        'Qwen/Qwen3.8-2.4T-A95B': { in: 2, cacheRead: 0.25, out: 6, sourceTag: 'curated-chutes' },
        'coder3101/gemma-4-31B-it-heretic-TEE': { in: 0.12, cacheRead: 0.012, out: 0.37, sourceTag: 'curated-chutes' },
        'Amazon-FMR/Ergo-TEE': { in: 0.95, cacheRead: 0.095, out: 2.95, sourceTag: 'curated-chutes' },
    },
};

export function roundPrice6(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.round(num * 1_000_000) / 1_000_000;
}

export function sanitizePriceEntry(entry, fallbackSourceTag = null) {
    if (!entry || typeof entry !== 'object') return null;
    const input = Number.parseFloat(entry.in);
    const output = Number.parseFloat(entry.out);
    if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
        return null;
    }

    const rawCacheRead = entry.cacheRead !== undefined && entry.cacheRead !== null && entry.cacheRead !== ''
        ? Number.parseFloat(entry.cacheRead)
        : input;
    const cacheRead = Number.isFinite(rawCacheRead) && rawCacheRead >= 0 ? rawCacheRead : input;

    const rawCacheWrite = entry.cacheWrite !== undefined && entry.cacheWrite !== null && entry.cacheWrite !== ''
        ? Number.parseFloat(entry.cacheWrite)
        : input;
    const cacheWrite = Number.isFinite(rawCacheWrite) && rawCacheWrite >= 0 ? rawCacheWrite : input;

    const result = {
        in: roundPrice6(input),
        cacheRead: roundPrice6(cacheRead),
        cacheWrite: roundPrice6(cacheWrite),
        out: roundPrice6(output),
        manualLocked: Boolean(entry.manualLocked),
        sourceTag: entry.sourceTag || fallbackSourceTag || 'unknown',
    };

    if (entry.updatedAt) result.updatedAt = entry.updatedAt;

    const flexIn = Number.parseFloat(entry.flexIn);
    const flexOut = Number.parseFloat(entry.flexOut);
    if (Number.isFinite(flexIn) && flexIn >= 0 && Number.isFinite(flexOut) && flexOut >= 0) {
        if (entry.customFlex) result.customFlex = true;
        result.flexIn = roundPrice6(flexIn);
        result.flexOut = roundPrice6(flexOut);
        const flexCache = Number.parseFloat(entry.flexCacheRead);
        result.flexCacheRead = Number.isFinite(flexCache) && flexCache >= 0
            ? roundPrice6(flexCache)
            : result.flexIn;
    }

    const peakIn = Number.parseFloat(entry.peakIn);
    const peakOut = Number.parseFloat(entry.peakOut);
    if (entry.customPeak && Number.isFinite(peakIn) && peakIn >= 0 && Number.isFinite(peakOut) && peakOut >= 0) {
        result.customPeak = true;
        result.peakIn = roundPrice6(peakIn);
        result.peakOut = roundPrice6(peakOut);
        const peakCache = Number.parseFloat(entry.peakCacheRead);
        result.peakCacheRead = Number.isFinite(peakCache) && peakCache >= 0
            ? roundPrice6(peakCache)
            : result.peakIn;
    }

    return result;
}

// --- Model ID normalization & matching (adapted from parent extension) ---

export function normalizeModelIdForLookup(modelId) {
    if (!modelId) return '';
    let normalized = String(modelId).trim().toLowerCase();
    normalized = normalized.split('|')[0].trim();
    normalized = normalized.replace(/:floor$/i, '').trim();
    normalized = normalized.replace(/(\d)[\s._/-]+(?=\d)/g, '$1');
    normalized = normalized.replace(/([a-z])(\d)/g, '$1 $2');
    normalized = normalized.replace(/(\d)([a-z])/g, '$1 $2');
    normalized = normalized.replace(/[:/]+/g, ' ');
    normalized = normalized.replace(/[\s._-]+/g, ' ');
    return normalized.replace(/\s+/g, ' ').trim();
}

function getModelLookupCandidates(modelId) {
    const raw = stripRoutingVariant(modelId);
    if (!raw || raw === 'unknown') return [];

    const candidates = new Set();
    const suffixPattern = /(?:[\s._:-]+)(?:it|instruct|chat|agentic|free)$/i;
    const addCandidate = (value) => {
        const trimmed = String(value || '').trim();
        if (!trimmed) return;
        candidates.add(trimmed);
        let variant = trimmed;
        while (true) {
            const stripped = variant.replace(suffixPattern, '').trim();
            if (!stripped || stripped === variant) break;
            candidates.add(stripped);
            variant = stripped;
        }
    };

    addCandidate(raw);
    if (raw.includes('/')) {
        addCandidate(raw.split('/').filter(Boolean).pop());
    }
    if (raw.includes(':')) {
        addCandidate(raw.split(':').filter(Boolean).pop());
    }
    addCandidate(raw.replace(/\([^)]*\)/g, '').trim());
    return [...candidates];
}

const LOOKUP_STOPWORDS = new Set([
    'it', 'instruct', 'chat', 'thinking', 'reasoning', 'agentic', 'free',
    'preview', 'customtools', 'customtool', 'tools', 'tool', 'gguf', 'ud',
]);

const LOOKUP_QUALIFIERS = new Set([
    'preview', 'customtools', 'customtool', 'thinking', 'reasoning', 'agentic',
    'image', 'vision', 'audio', 'search', 'fast', 'lite', 'mini', 'beta', 'exp',
]);

const LOOKUP_TOKEN_SYNONYMS = { expert: 'pro' };

function tokenizeModelIdForLookup(modelId) {
    let value = String(modelId || '').toLowerCase().split('|')[0].trim();
    value = value.replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2').replace(/[^\w]+/g, ' ');
    const result = [];
    for (const tokenRaw of value.split(/\s+/).filter(Boolean)) {
        let token = tokenRaw.toLowerCase();
        if (/^\d{5,}$/.test(token)) continue;
        if (/^iq\d+[a-z]*$/.test(token)) continue;
        if (LOOKUP_STOPWORDS.has(token)) continue;
        token = LOOKUP_TOKEN_SYNONYMS[token] || token;
        if (!token || LOOKUP_STOPWORDS.has(token) || token.length <= 1) continue;
        result.push(token);
    }
    return [...new Set(result)];
}

function extractVersionInfo(modelId) {
    const composite = new Set();
    const major = new Set();
    let value = String(modelId || '').toLowerCase()
        .replace(/([a-z])(\d)/g, '$1 $2')
        .replace(/(\d)([a-z])/g, '$1 $2');

    const compositeRegex = /(^|[^0-9])(\d+(?:[._-]\d+)+)(?=$|[^0-9])/g;
    let match;
    while ((match = compositeRegex.exec(value)) !== null) {
        const parts = match[2].split(/[._-]+/).filter(Boolean);
        while (parts.length > 2 && parts[parts.length - 1].length >= 4) parts.pop();
        if (parts.length < 2 || parts.slice(0, 2).some(p => p.length >= 4)) continue;
        const majorPart = String(Number.parseInt(parts[0], 10));
        const minorPart = String(Number.parseInt(parts[1], 10));
        if (Number.isFinite(Number(majorPart)) && Number.isFinite(Number(minorPart))) {
            composite.add(`${majorPart}.${minorPart}`);
            major.add(majorPart);
        }
    }

    const majorRegex = /(^|[^0-9a-z])(\d{1,2})(?=$|[^0-9a-z])/g;
    while ((match = majorRegex.exec(value)) !== null) {
        const part = String(Number.parseInt(match[2], 10));
        if (Number.isFinite(Number(part))) major.add(part);
    }
    return { composite, major };
}

function extractLookupQualifiers(modelId) {
    const value = String(modelId || '').toLowerCase().split('|')[0].trim()
        .replace(/([a-z])(\d)/g, '$1 $2')
        .replace(/(\d)([a-z])/g, '$1 $2')
        .replace(/[^\w]+/g, ' ');
    const qualifiers = new Set();
    for (const token of value.split(/\s+/).filter(Boolean)) {
        if (LOOKUP_QUALIFIERS.has(token)) qualifiers.add(token);
    }
    return qualifiers;
}

function buildLookupProfile(modelId) {
    const tokenList = tokenizeModelIdForLookup(modelId);
    const version = extractVersionInfo(modelId);
    const source = String(modelId || '').toLowerCase();
    return {
        modelId,
        tokenList,
        tokenSet: new Set(tokenList),
        vendor: source.includes('/') ? source.split('/')[0] : '',
        qualifiers: extractLookupQualifiers(modelId),
        compositeVersions: version.composite,
        majorVersions: version.major,
        isFree: /:free$/i.test(modelId),
    };
}

function hasIntersection(a, b) {
    for (const value of a) {
        if (b.has(value)) return true;
    }
    return false;
}

function semanticMatchScore(queryProfile, targetProfile) {
    const querySize = queryProfile.tokenList.length;
    if (querySize === 0) return Number.NEGATIVE_INFINITY;

    let common = 0;
    for (const token of queryProfile.tokenList) {
        if (targetProfile.tokenSet.has(token)) common++;
    }
    if (common === 0 || (querySize > 1 && common < 2)) return Number.NEGATIVE_INFINITY;
    const precision = common / querySize;
    if (precision < 0.5) return Number.NEGATIVE_INFINITY;

    let versionPenalty = 0;
    if (queryProfile.compositeVersions.size > 0) {
        if (targetProfile.compositeVersions.size > 0) {
            if (!hasIntersection(queryProfile.compositeVersions, targetProfile.compositeVersions)) return Number.NEGATIVE_INFINITY;
        } else if (hasIntersection(queryProfile.majorVersions, targetProfile.majorVersions)) {
            versionPenalty += 3;
        } else {
            return Number.NEGATIVE_INFINITY;
        }
    } else if (queryProfile.majorVersions.size > 0 && !hasIntersection(queryProfile.majorVersions, targetProfile.majorVersions)) {
        return Number.NEGATIVE_INFINITY;
    }

    let score = (common * 10) + (precision * 5) - (targetProfile.tokenList.length - common);
    if (queryProfile.vendor && targetProfile.vendor && queryProfile.vendor === targetProfile.vendor) score += 2;
    for (const q of targetProfile.qualifiers) {
        if (!queryProfile.qualifiers.has(q)) score -= 2;
    }
    for (const q of queryProfile.qualifiers) {
        score += targetProfile.qualifiers.has(q) ? 2 : -10;
    }
    score -= versionPenalty;
    if (targetProfile.isFree) score -= 1;
    return score;
}

function findInScopedMap(modelId, scopedMap, fallbackTag) {
    if (!scopedMap || typeof scopedMap !== 'object') return null;

    if (Object.prototype.hasOwnProperty.call(scopedMap, modelId)) {
        const parsed = sanitizePriceEntry(scopedMap[modelId], fallbackTag);
        if (parsed) return { ...parsed, matchedModelId: modelId };
    }

    const candidates = getModelLookupCandidates(modelId);
    const normalizedMap = new Map();
    for (const key of Object.keys(scopedMap)) {
        for (const cand of getModelLookupCandidates(key)) {
            const norm = normalizeModelIdForLookup(cand);
            if (norm && !normalizedMap.has(norm)) {
                normalizedMap.set(norm, key);
            }
        }
    }

    for (const cand of candidates) {
        const norm = normalizeModelIdForLookup(cand);
        const hit = normalizedMap.get(norm);
        if (hit) {
            const parsed = sanitizePriceEntry(scopedMap[hit], fallbackTag);
            if (parsed) return { ...parsed, matchedModelId: hit };
        }
    }

    const profiles = Object.keys(scopedMap).map(buildLookupProfile);
    let best = null;
    for (const cand of candidates) {
        const qp = buildLookupProfile(cand);
        for (const tp of profiles) {
            const score = semanticMatchScore(qp, tp);
            if (!Number.isFinite(score)) continue;
            if (!best || score > best.score || (score === best.score && tp.modelId.localeCompare(best.key) < 0)) {
                best = { score, key: tp.modelId };
            }
        }
    }

    if (best) {
        const parsed = sanitizePriceEntry(scopedMap[best.key], fallbackTag);
        if (parsed) return { ...parsed, matchedModelId: best.key };
    }

    return null;
}

function extractScopedSubMap(compositeMap, targetSource) {
    const out = {};
    if (!compositeMap || typeof compositeMap !== 'object') return out;
    for (const [key, val] of Object.entries(compositeMap)) {
        if (!val || typeof val !== 'object') continue;
        const parsed = parseModelKey(key);
        if (parsed.source === targetSource) {
            out[parsed.modelId] = val;
        }
    }
    return out;
}

/**
 * Resolve pricing for a composite "source::modelId" key.
 * Priority:
 * 1. Manual locked entry in settings.modelPrices
 * 2. Live-refreshed entry in settings.fetchedPrices (provider-scoped)
 * 3. Non-locked entry in settings.modelPrices
 * 4. Curated provider baseline (CURATED_PROVIDER_PRICES[source])
 * 5. Static OpenRouter dictionary fallback (ONLY for openrouter / custom / unknown)
 *
 * @param {string} compositeKey
 * @param {object} settings
 * @returns {{ resolved: boolean, in: number|null, cacheRead: number|null, cacheWrite: number|null, out: number|null, flexIn?: number, flexCacheRead?: number, flexOut?: number, manualLocked: boolean, sourceTag: string|null, matchedModelId: string|null }}
 */
function resolveBaseCompositePrice(compositeKey, settings = {}) {
    const { source, modelId } = parseModelKey(compositeKey);
    const manualPrices = settings.modelPrices || {};
    const fetchedPrices = settings.fetchedPrices || {};

    // 1. Manual locked exact / scoped match
    const exactManual = manualPrices[compositeKey];
    if (exactManual && exactManual.manualLocked) {
        const parsed = sanitizePriceEntry(exactManual, 'manual');
        if (parsed) return { resolved: true, ...parsed, matchedModelId: modelId };
    }
    const lockedScoped = {};
    for (const [k, v] of Object.entries(manualPrices)) {
        if (v?.manualLocked && parseModelKey(k).source === source) {
            lockedScoped[parseModelKey(k).modelId] = v;
        }
    }
    const lockedMatch = findInScopedMap(modelId, lockedScoped, 'manual');
    if (lockedMatch) {
        return { resolved: true, ...lockedMatch };
    }

    // 2. Live-fetched provider-scoped match
    const fetchedScoped = extractScopedSubMap(fetchedPrices, source);
    const fetchedMatch = findInScopedMap(modelId, fetchedScoped, 'live-sync');
    if (fetchedMatch) {
        return { resolved: true, ...fetchedMatch, manualLocked: false };
    }

    // 3. Non-locked manual entry
    if (exactManual) {
        const parsed = sanitizePriceEntry(exactManual, 'manual');
        if (parsed) return { resolved: true, ...parsed, matchedModelId: modelId };
    }

    // 4. Curated provider baseline (e.g. DeepSeek V4/V3)
    const curatedScoped = CURATED_PROVIDER_PRICES[source];
    if (curatedScoped) {
        const curatedMatch = findInScopedMap(modelId, curatedScoped, `curated-${source}`);
        if (curatedMatch) {
            return { resolved: true, ...curatedMatch, manualLocked: false };
        }
    }

    // 5. Static OpenRouter dict.js fallback (never override direct DeepSeek/Claude/OpenAI if not openrouter/custom/unknown)
    if (source === 'openrouter' || source === 'custom' || source === 'unknown') {
        const dictMatch = findInScopedMap(modelId, staticOpenRouterDict, 'dict-fallback');
        if (dictMatch) {
            return { resolved: true, ...dictMatch, manualLocked: false };
        }
    }

    return {
        resolved: false,
        in: null,
        cacheRead: null,
        cacheWrite: null,
        out: null,
        manualLocked: false,
        sourceTag: null,
        matchedModelId: null,
    };
}

/**
 * Resolve pricing for a composite "source::modelId" key, including DeepSeek
 * Peak rates (`peakIn`, `peakCacheRead`, `peakOut`, `customPeak`) and OpenRouter
 * Flex rates (`flexIn`, `flexCacheRead`, `flexOut`, `customFlex`).
 * @param {string} compositeKey
 * @param {object} settings
 */
export function resolveCompositePrice(compositeKey, settings = {}) {
    const base = resolveBaseCompositePrice(compositeKey, settings);
    const { source } = parseModelKey(compositeKey);
    if (!base.resolved) {
        return base;
    }

    const exactManual = settings.modelPrices?.[compositeKey];

    if (source === 'deepseek') {
        const pIn = Number.parseFloat(exactManual?.peakIn);
        const pOut = Number.parseFloat(exactManual?.peakOut);
        if (exactManual?.customPeak && Number.isFinite(pIn) && pIn >= 0 && Number.isFinite(pOut) && pOut >= 0) {
            const pCache = Number.parseFloat(exactManual?.peakCacheRead);
            return {
                ...base,
                customPeak: true,
                peakIn: roundPrice6(pIn),
                peakCacheRead: Number.isFinite(pCache) && pCache >= 0 ? roundPrice6(pCache) : roundPrice6(pIn),
                peakOut: roundPrice6(pOut),
            };
        }

        const baseCache = base.cacheRead ?? base.in;
        return {
            ...base,
            customPeak: false,
            peakIn: roundPrice6(base.in * 2),
            peakCacheRead: roundPrice6(baseCache * 2),
            peakOut: roundPrice6(base.out * 2),
        };
    }

    if (source === 'openrouter') {
        const fIn = Number.parseFloat(exactManual?.flexIn);
        const fOut = Number.parseFloat(exactManual?.flexOut);
        if (exactManual?.customFlex && Number.isFinite(fIn) && fIn >= 0 && Number.isFinite(fOut) && fOut >= 0) {
            const fCache = Number.parseFloat(exactManual?.flexCacheRead);
            return {
                ...base,
                customFlex: true,
                flexIn: roundPrice6(fIn),
                flexCacheRead: Number.isFinite(fCache) && fCache >= 0 ? roundPrice6(fCache) : roundPrice6(fIn),
                flexOut: roundPrice6(fOut),
            };
        }

        const baseCache = base.cacheRead ?? base.in;
        const autoFlexIn = Number.isFinite(base.flexIn) ? base.flexIn : base.in;
        const autoFlexOut = Number.isFinite(base.flexOut) ? base.flexOut : base.out;
        const autoFlexCache = Number.isFinite(base.flexCacheRead)
            ? base.flexCacheRead
            : (Number.isFinite(base.flexIn) ? base.flexIn : baseCache);

        return {
            ...base,
            customFlex: false,
            flexIn: roundPrice6(autoFlexIn),
            flexCacheRead: roundPrice6(autoFlexCache),
            flexOut: roundPrice6(autoFlexOut),
        };
    }

    return base;
}

/**
 * Evaluate exact cost, API cost vs. estimated cost, normal vs. peak and
 * standard vs. flex splits, and prompt-cache USD savings for any bucket.
 * @param {object} bucket
 * @param {string|null} compositeKey
 * @param {object} settings
 */
export function evaluateBucketFinancials(bucket, compositeKey, settings = {}) {
    if (!bucket || typeof bucket !== 'object') {
        return {
            cost: 0,
            apiCost: 0,
            estimatedCost: 0,
            normalCost: 0,
            peakCost: 0,
            normalTokens: 0,
            peakTokens: 0,
            standardCost: 0,
            flexCost: 0,
            standardTokens: 0,
            flexTokens: 0,
            cacheSavings: 0,
            priceInfo: null,
        };
    }

    const apiCost = Number.isFinite(bucket.cost) && bucket.cost >= 0 ? bucket.cost : 0;
    const priceInfo = compositeKey ? resolveCompositePrice(compositeKey, settings) : null;
    const hasPrice = Boolean(priceInfo && priceInfo.resolved && priceInfo.in !== null && priceInfo.out !== null);

    const totalInput = bucket.input || 0;
    const totalCached = Math.min(totalInput, bucket.cachedInput || 0);
    const totalCacheWrite = Math.min(Math.max(0, totalInput - totalCached), bucket.cacheWriteInput || 0);
    const totalOutput = bucket.output || 0;
    const totalTokens = totalInput + totalOutput;

    const peakInputTok = Math.min(totalInput, bucket.peakInput || 0);
    const peakOutputTok = Math.min(totalOutput, bucket.peakOutput || 0);
    const peakTokens = peakInputTok + peakOutputTok;
    const normalTokens = Math.max(0, totalTokens - peakTokens);

    const flexInputTok = Math.min(totalInput, bucket.flexInput || 0);
    const flexOutputTok = Math.min(totalOutput, bucket.flexOutput || 0);
    const flexTokens = flexInputTok + flexOutputTok;
    const standardTokens = Math.max(0, totalTokens - flexTokens);

    if (!hasPrice) {
        const apiPeak = peakTokens > 0 && totalTokens > 0 && apiCost > 0
            ? apiCost * (peakTokens / totalTokens)
            : 0;
        const apiFlex = flexTokens > 0 && totalTokens > 0 && apiCost > 0
            ? apiCost * (flexTokens / totalTokens)
            : 0;
        return {
            cost: apiCost,
            apiCost,
            estimatedCost: 0,
            normalCost: Math.max(0, apiCost - apiPeak),
            peakCost: apiPeak,
            normalTokens,
            peakTokens,
            standardCost: Math.max(0, apiCost - apiFlex),
            flexCost: apiFlex,
            standardTokens,
            flexTokens,
            cacheSavings: 0,
            priceInfo,
        };
    }

    const { source } = parseModelKey(compositeKey);
    const residualInput = Math.max(0, totalInput - (bucket.costedInput || 0));
    const residualCached = Math.min(residualInput, Math.max(0, totalCached - (bucket.costedCachedInput || 0)));
    const residualCacheWrite = Math.min(Math.max(0, residualInput - residualCached), totalCacheWrite);
    const residualUncached = Math.max(0, residualInput - residualCached - residualCacheWrite);
    const residualOutput = Math.max(0, totalOutput - (bucket.costedOutput || 0));

    const baseIn = priceInfo.in;
    const baseCache = priceInfo.cacheRead ?? baseIn;
    const baseWrite = priceInfo.cacheWrite ?? baseIn;
    const baseOut = priceInfo.out;

    let estimatedCost = 0;
    let estNormalCost = 0;
    let estPeakCost = 0;
    let estStdCost = 0;
    let estFlexCost = 0;
    let cacheSavings = 0;

    if (source === 'deepseek') {
        const pIn = Number.isFinite(priceInfo.peakIn) ? priceInfo.peakIn : baseIn * 2;
        const pCache = Number.isFinite(priceInfo.peakCacheRead) ? priceInfo.peakCacheRead : baseCache * 2;
        const pOut = Number.isFinite(priceInfo.peakOut) ? priceInfo.peakOut : baseOut * 2;

        const peakCachedRes = Math.min(residualCached, bucket.peakCachedInput || 0);
        const peakUncachedRes = Math.min(residualUncached, Math.max(0, (bucket.peakInput || 0) - peakCachedRes));
        const peakOutRes = Math.min(residualOutput, bucket.peakOutput || 0);

        const offCachedRes = Math.max(0, residualCached - peakCachedRes);
        const offUncachedRes = Math.max(0, residualUncached - peakUncachedRes);
        const offOutRes = Math.max(0, residualOutput - peakOutRes);

        estNormalCost = (offUncachedRes * baseIn + offCachedRes * baseCache + offOutRes * baseOut) / 1_000_000;
        estPeakCost = (peakUncachedRes * pIn + peakCachedRes * pCache + peakOutRes * pOut) / 1_000_000;
        estimatedCost = estNormalCost + estPeakCost;
        estStdCost = estimatedCost;

        const totalPeakCached = Math.min(totalCached, bucket.peakCachedInput || 0);
        const totalOffCached = Math.max(0, totalCached - totalPeakCached);
        const offDiff = Math.max(0, baseIn - baseCache);
        const peakDiff = Math.max(0, pIn - pCache);
        cacheSavings = ((totalOffCached * offDiff) + (totalPeakCached * peakDiff)) / 1_000_000;
    } else if (source === 'openrouter' && Number.isFinite(priceInfo.flexIn) && Number.isFinite(priceInfo.flexOut)) {
        const flexCachedRes = Math.min(residualCached, bucket.flexCachedInput || 0);
        const flexUncachedRes = Math.min(residualUncached, Math.max(0, (bucket.flexInput || 0) - flexCachedRes));
        const flexOutRes = Math.min(residualOutput, bucket.flexOutput || 0);

        const stdCachedRes = Math.max(0, residualCached - flexCachedRes);
        const stdUncachedRes = Math.max(0, residualUncached - flexUncachedRes);
        const stdOutRes = Math.max(0, residualOutput - flexOutRes);

        const flexCacheRate = priceInfo.flexCacheRead ?? priceInfo.flexIn;
        const stdDollars = (stdUncachedRes * baseIn + stdCachedRes * baseCache + residualCacheWrite * baseWrite + stdOutRes * baseOut) / 1_000_000;
        const flexDollars = (flexUncachedRes * priceInfo.flexIn + flexCachedRes * flexCacheRate + flexOutRes * priceInfo.flexOut) / 1_000_000;
        estimatedCost = stdDollars + flexDollars;
        estNormalCost = estimatedCost;
        estStdCost = stdDollars;
        estFlexCost = flexDollars;

        cacheSavings = (totalCached * Math.max(0, baseIn - baseCache)) / 1_000_000;
    } else {
        estimatedCost = (
            residualUncached * baseIn +
            residualCached * baseCache +
            residualCacheWrite * baseWrite +
            residualOutput * baseOut
        ) / 1_000_000;
        estNormalCost = estimatedCost;
        estStdCost = estimatedCost;
        cacheSavings = (totalCached * Math.max(0, baseIn - baseCache)) / 1_000_000;
    }

    const apiPeakShare = source === 'deepseek' && peakTokens > 0 && totalTokens > 0 && apiCost > 0
        ? apiCost * (peakTokens / totalTokens)
        : 0;
    const apiNormalShare = Math.max(0, apiCost - apiPeakShare);

    let apiFlexShare = 0;
    if (source === 'openrouter' && flexTokens > 0 && totalTokens > 0 && apiCost > 0) {
        if (standardTokens === 0) {
            apiFlexShare = apiCost;
        } else {
            const fInRate = priceInfo.flexIn ?? baseIn;
            const fCacheRate = priceInfo.flexCacheRead ?? fInRate;
            const fOutRate = priceInfo.flexOut ?? baseOut;

            const totFlexCached = Math.min(totalCached, bucket.flexCachedInput || 0);
            const totFlexUncached = Math.max(0, flexInputTok - totFlexCached);
            const totStdCached = Math.max(0, totalCached - totFlexCached);
            const totStdUncached = Math.max(0, (totalInput - flexInputTok) - totStdCached);
            const totStdOut = Math.max(0, totalOutput - flexOutputTok);

            const theoFlex = totFlexUncached * fInRate + totFlexCached * fCacheRate + flexOutputTok * fOutRate;
            const theoStd = totStdUncached * baseIn + totStdCached * baseCache + totStdOut * baseOut;
            apiFlexShare = (theoFlex + theoStd) > 0
                ? apiCost * (theoFlex / (theoFlex + theoStd))
                : apiCost * (flexTokens / totalTokens);
        }
    }
    const apiStdShare = Math.max(0, apiCost - apiFlexShare);

    return {
        cost: apiCost + estimatedCost,
        apiCost,
        estimatedCost,
        normalCost: apiNormalShare + estNormalCost,
        peakCost: apiPeakShare + estPeakCost,
        normalTokens,
        peakTokens,
        standardCost: apiStdShare + estStdCost,
        flexCost: apiFlexShare + estFlexCost,
        standardTokens,
        flexTokens,
        cacheSavings: Math.max(0, cacheSavings),
        priceInfo,
    };
}

// --- Live remote catalog fetchers ---

async function mapLimit(items, limit, iterator) {
    const results = new Array(items.length);
    let next = 0;
    async function worker() {
        while (true) {
            const idx = next++;
            if (idx >= items.length) return;
            results[idx] = await iterator(items[idx], idx);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

const MODELS_DEV_TO_ST_SOURCES = {};
for (const [stSource, meta] of Object.entries(SOURCE_METADATA)) {
    if (meta.modelsDevId) {
        if (!MODELS_DEV_TO_ST_SOURCES[meta.modelsDevId]) {
            MODELS_DEV_TO_ST_SOURCES[meta.modelsDevId] = [];
        }
        MODELS_DEV_TO_ST_SOURCES[meta.modelsDevId].push(stSource);
    }
}

const LITELLM_PROVIDER_TO_ST_SOURCE = {
    deepseek: 'deepseek',
    openai: 'openai',
    anthropic: 'claude',
    gemini: 'makersuite',
    vertex_ai: 'vertexai',
    'vertex_ai-language-models': 'vertexai',
    mistral: 'mistralai',
    xai: 'xai',
    groq: 'groq',
    cohere: 'cohere',
    cohere_chat: 'cohere',
    fireworks_ai: 'fireworks',
    perplexity: 'perplexity',
    azure: 'azure_openai',
    moonshot: 'moonshot',
    minimax: 'minimax',
};

function parseModelsDevCatalog(payload, nowIso) {
    const out = {};
    if (!payload || typeof payload !== 'object') return out;

    for (const [providerId, providerObj] of Object.entries(payload)) {
        const stSources = MODELS_DEV_TO_ST_SOURCES[providerId];
        if (!stSources || !providerObj || typeof providerObj.models !== 'object') continue;

        for (const [modelId, modelObj] of Object.entries(providerObj.models)) {
            const cost = modelObj?.cost;
            if (!cost || typeof cost !== 'object') continue;
            const input = Number(cost.input);
            const output = Number(cost.output);
            if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) continue;

            const cacheRead = Number.isFinite(Number(cost.cache_read)) ? Number(cost.cache_read) : input;
            const cacheWrite = Number.isFinite(Number(cost.cache_write)) ? Number(cost.cache_write) : input;

            const entry = sanitizePriceEntry({
                in: input,
                cacheRead,
                cacheWrite,
                out: output,
                sourceTag: 'models.dev',
                updatedAt: nowIso,
            });
            if (!entry) continue;

            for (const stSource of stSources) {
                out[makeModelKey(stSource, modelId)] = entry;
            }
        }
    }
    return out;
}

function parseLiteLLMCatalog(payload, nowIso) {
    const out = {};
    if (!payload || typeof payload !== 'object') return out;

    for (const [rawKey, item] of Object.entries(payload)) {
        if (!item || typeof item !== 'object' || rawKey === 'sample_spec') continue;
        const stSource = LITELLM_PROVIDER_TO_ST_SOURCE[item.litellm_provider];
        if (!stSource) continue;

        const inPerTok = Number(item.input_cost_per_token);
        const outPerTok = Number(item.output_cost_per_token);
        if (!Number.isFinite(inPerTok) || !Number.isFinite(outPerTok) || inPerTok < 0 || outPerTok < 0) continue;

        const cacheReadPerTok = Number(item.cache_read_input_token_cost);
        const cacheWritePerTok = Number(item.cache_creation_input_token_cost);
        const cleanModelId = rawKey.includes('/') ? rawKey.split('/').slice(1).join('/') : rawKey;

        const entry = sanitizePriceEntry({
            in: inPerTok * 1_000_000,
            cacheRead: Number.isFinite(cacheReadPerTok) ? cacheReadPerTok * 1_000_000 : inPerTok * 1_000_000,
            cacheWrite: Number.isFinite(cacheWritePerTok) ? cacheWritePerTok * 1_000_000 : inPerTok * 1_000_000,
            out: outPerTok * 1_000_000,
            sourceTag: 'litellm',
            updatedAt: nowIso,
        });
        if (entry) {
            out[makeModelKey(stSource, cleanModelId)] = entry;
        }
    }
    return out;
}

function parseOpenRouterCatalog(payload, nowIso) {
    const out = {};
    const slugMap = new Map();
    const models = Array.isArray(payload?.data) ? payload.data : [];

    for (const item of models) {
        const id = item?.id;
        const pricing = item?.pricing;
        if (!id || !pricing) continue;

        const promptTok = Number.parseFloat(pricing.prompt);
        const compTok = Number.parseFloat(pricing.completion);
        if (!Number.isFinite(promptTok) || !Number.isFinite(compTok) || promptTok < 0 || compTok < 0) continue;

        const cacheReadTok = Number.parseFloat(pricing.input_cache_read);
        const cacheWriteTok = Number.parseFloat(pricing.input_cache_write);

        const entry = sanitizePriceEntry({
            in: promptTok * 1_000_000,
            cacheRead: Number.isFinite(cacheReadTok) && cacheReadTok >= 0 ? cacheReadTok * 1_000_000 : promptTok * 1_000_000,
            cacheWrite: Number.isFinite(cacheWriteTok) && cacheWriteTok >= 0 ? cacheWriteTok * 1_000_000 : promptTok * 1_000_000,
            out: compTok * 1_000_000,
            sourceTag: 'openrouter-live',
            updatedAt: nowIso,
        });
        if (!entry) continue;

        const compositeKey = makeModelKey('openrouter', id);
        out[compositeKey] = entry;
        slugMap.set(id, item.canonical_slug || id);
    }

    return { entries: out, slugMap };
}

/**
 * Parse Chutes /v1/models catalog. Values in pricing.prompt / completion /
 * input_cache_read are already expressed in USD per 1M tokens.
 * @param {any} payload
 * @param {string} nowIso
 */
export function parseChutesCatalog(payload, nowIso) {
    const out = {};
    const models = Array.isArray(payload?.data)
        ? payload.data
        : (Array.isArray(payload) ? payload : []);

    for (const item of models) {
        const id = item?.id;
        if (!id || typeof id !== 'string') continue;

        const promptUsd = Number.parseFloat(item?.pricing?.prompt ?? item?.price?.input?.usd);
        const compUsd = Number.parseFloat(item?.pricing?.completion ?? item?.price?.output?.usd);
        if (!Number.isFinite(promptUsd) || !Number.isFinite(compUsd) || promptUsd < 0 || compUsd < 0) continue;

        const cacheReadUsd = Number.parseFloat(
            item?.pricing?.input_cache_read ?? item?.price?.input_cache_read?.usd,
        );

        const entry = sanitizePriceEntry({
            in: promptUsd,
            cacheRead: Number.isFinite(cacheReadUsd) && cacheReadUsd >= 0 ? cacheReadUsd : promptUsd,
            out: compUsd,
            sourceTag: 'chutes-live',
            updatedAt: nowIso,
        });
        if (entry) {
            out[makeModelKey('chutes', id)] = entry;
        }
    }
    return out;
}

async function fetchOpenRouterFlexEndpoints(openRouterModelIds, slugMap, fetchImpl) {
    const flexMap = {};
    const uniqueIds = [...new Set(openRouterModelIds.map(stripRoutingVariant).filter(Boolean))];
    if (uniqueIds.length === 0) return flexMap;

    await mapLimit(uniqueIds, 4, async (modelId) => {
        const slug = slugMap.get(modelId) || modelId;
        const parts = slug.split('/');
        if (parts.length < 2) return;
        const endpointUrl = `https://openrouter.ai/api/v1/models/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts.slice(1).join('/'))}/endpoints`;
        try {
            const res = await fetchImpl(endpointUrl, { headers: { accept: 'application/json' } });
            if (!res.ok) return;
            const json = await res.json();
            const endpoints = Array.isArray(json?.data?.endpoints) ? json.data.endpoints : [];
            const flexEndpoints = endpoints.filter(ep =>
                String(ep?.service_tier || '').toLowerCase() === 'flex' ||
                String(ep?.slug || '').toLowerCase().includes('/flex')
            );
            if (flexEndpoints.length === 0) return;

            let best = null;
            for (const ep of flexEndpoints) {
                const pIn = Number.parseFloat(ep?.pricing?.prompt);
                const pOut = Number.parseFloat(ep?.pricing?.completion);
                if (!Number.isFinite(pIn) || !Number.isFinite(pOut) || pIn < 0 || pOut < 0) continue;
                const pCache = Number.parseFloat(ep?.pricing?.input_cache_read);
                const candidate = {
                    flexIn: roundPrice6(pIn * 1_000_000),
                    flexOut: roundPrice6(pOut * 1_000_000),
                    flexCacheRead: Number.isFinite(pCache) && pCache >= 0
                        ? roundPrice6(pCache * 1_000_000)
                        : roundPrice6(pIn * 1_000_000),
                };
                if (!best || (candidate.flexIn + candidate.flexOut) < (best.flexIn + best.flexOut)) {
                    best = candidate;
                }
            }
            if (best) {
                flexMap[makeModelKey('openrouter', modelId)] = best;
            }
        } catch {
            // Non-fatal; OpenRouter model endpoints lookup is best-effort
        }
    });

    return flexMap;
}

/**
 * Refresh live pricing across OpenRouter and direct Chat Completion sources,
 * storing results into settings.fetchedPrices while preserving manualLocked rows.
 * @param {object} params
 * @param {object} params.settings
 * @param {string} [params.activeSource]
 * @param {string} [params.activeModelId]
 * @param {string[]} [params.trackedCompositeKeys]
 * @param {typeof fetch} [params.fetchImpl]
 */
export async function refreshAllPricing({
    settings,
    activeSource = null,
    activeModelId = null,
    trackedCompositeKeys = [],
    fetchImpl = globalThis.fetch,
} = {}) {
    if (typeof fetchImpl !== 'function') {
        throw new Error('Fetch API is unavailable in this environment.');
    }
    if (!settings.fetchedPrices || typeof settings.fetchedPrices !== 'object') {
        settings.fetchedPrices = {};
    }
    if (!settings.holidayCache || typeof settings.holidayCache !== 'object') {
        settings.holidayCache = {};
    }

    const nowIso = new Date().toISOString();
    const sourcesSucceeded = [];
    const mergedCatalog = {};
    let openRouterSlugMap = new Map();

    // 1. Fetch models.dev (or LiteLLM fallback) + OpenRouter + Chutes + Chinese holiday calendar in parallel
    const currentYear = new Date().getUTCFullYear();
    const [modelsDevRes, openRouterRes, chutesRes, holidayCurr, holidayNext] = await Promise.all([
        fetchImpl(MODELS_DEV_URL, { headers: { accept: 'application/json' } }).catch(() => null),
        fetchImpl(OPENROUTER_MODELS_URL, { headers: { accept: 'application/json' } }).catch(() => null),
        fetchImpl(CHUTES_MODELS_URL, { headers: { accept: 'application/json' } }).catch(() => null),
        fetchHolidayYear(currentYear, fetchImpl),
        fetchHolidayYear(currentYear + 1, fetchImpl),
    ]);

    if (Array.isArray(holidayCurr) && holidayCurr.length > 0) {
        settings.holidayCache[currentYear] = holidayCurr;
    }
    if (Array.isArray(holidayNext) && holidayNext.length > 0) {
        settings.holidayCache[currentYear + 1] = holidayNext;
    }

    let directCatalogLoaded = false;
    if (modelsDevRes && modelsDevRes.ok) {
        try {
            const mdJson = await modelsDevRes.json();
            Object.assign(mergedCatalog, parseModelsDevCatalog(mdJson, nowIso));
            sourcesSucceeded.push('models.dev');
            directCatalogLoaded = true;
        } catch {
            // Fall through to LiteLLM fallback
        }
    }

    if (!directCatalogLoaded) {
        try {
            const litellmRes = await fetchImpl(LITELLM_PRICES_URL, { headers: { accept: 'application/json' } });
            if (litellmRes.ok) {
                const litellmJson = await litellmRes.json();
                Object.assign(mergedCatalog, parseLiteLLMCatalog(litellmJson, nowIso));
                sourcesSucceeded.push('litellm');
                directCatalogLoaded = true;
            }
        } catch {
            // Best-effort
        }
    }

    if (chutesRes && chutesRes.ok) {
        try {
            const chutesJson = await chutesRes.json();
            const chutesEntries = parseChutesCatalog(chutesJson, nowIso);
            if (Object.keys(chutesEntries).length > 0) {
                Object.assign(mergedCatalog, chutesEntries);
                sourcesSucceeded.push('chutes');
            }
        } catch {
            // Best-effort
        }
    }

    if (openRouterRes && openRouterRes.ok) {
        try {
            const orJson = await openRouterRes.json();
            const parsed = parseOpenRouterCatalog(orJson, nowIso);
            Object.assign(mergedCatalog, parsed.entries);
            openRouterSlugMap = parsed.slugMap;
            sourcesSucceeded.push('openrouter');
        } catch {
            // Best-effort
        }
    }

    if (sourcesSucceeded.length === 0) {
        throw new Error('Could not reach OpenRouter, Chutes, models.dev, or LiteLLM pricing endpoints.');
    }

    // 2. Fetch OpenRouter Flex endpoint pricing for tracked + active OpenRouter models
    const openRouterIds = [];
    for (const key of trackedCompositeKeys) {
        const parsed = parseModelKey(key);
        if (parsed.source === 'openrouter') openRouterIds.push(parsed.modelId);
    }
    if (normalizeSource(activeSource) === 'openrouter' && activeModelId) {
        openRouterIds.push(activeModelId);
    }

    const flexMap = await fetchOpenRouterFlexEndpoints(openRouterIds, openRouterSlugMap, fetchImpl);
    for (const [compositeKey, flexPricing] of Object.entries(flexMap)) {
        if (mergedCatalog[compositeKey]) {
            mergedCatalog[compositeKey] = {
                ...mergedCatalog[compositeKey],
                ...flexPricing,
            };
        }
    }

    // 3. Store compactly: keep tracked keys + active source catalog + any keys already in fetchedPrices
    const keepSources = new Set();
    if (activeSource) keepSources.add(normalizeSource(activeSource));
    for (const key of trackedCompositeKeys) {
        keepSources.add(parseModelKey(key).source);
    }

    const nextFetched = { ...settings.fetchedPrices };
    let catalogStoredCount = 0;

    for (const [compositeKey, entry] of Object.entries(mergedCatalog)) {
        const { source } = parseModelKey(compositeKey);
        if (keepSources.has(source) || trackedCompositeKeys.includes(compositeKey)) {
            nextFetched[compositeKey] = entry;
            catalogStoredCount++;
        }
    }

    // Also resolve and cache exact matches for every tracked key (handles version/alias matching)
    let trackedUpdatedCount = 0;
    let lockedSkippedCount = 0;
    const providersUpdatedSet = new Set();
    const manualPrices = settings.modelPrices || {};

    const keysToEnsure = new Set(trackedCompositeKeys);
    if (activeSource && activeModelId) {
        keysToEnsure.add(makeModelKey(activeSource, activeModelId));
    }

    for (const compositeKey of keysToEnsure) {
        if (manualPrices[compositeKey]?.manualLocked) {
            lockedSkippedCount++;
            continue;
        }
        const { source, modelId } = parseModelKey(compositeKey);
        const scopedCatalog = extractScopedSubMap(mergedCatalog, source);
        const matched = findInScopedMap(modelId, scopedCatalog, 'live-sync');
        if (matched) {
            nextFetched[compositeKey] = sanitizePriceEntry({
                ...matched,
                manualLocked: false,
                updatedAt: nowIso,
            }, matched.sourceTag);
            trackedUpdatedCount++;
            const providerLabel = SOURCE_METADATA[source]?.label || source;
            if (providerLabel) providersUpdatedSet.add(providerLabel);
        }
    }

    const catalogLabels = [];
    if (sourcesSucceeded.includes('openrouter')) catalogLabels.push('OpenRouter');
    if (sourcesSucceeded.includes('chutes')) catalogLabels.push('Chutes');
    if (sourcesSucceeded.includes('models.dev') || sourcesSucceeded.includes('litellm')) {
        catalogLabels.push('Public Catalog');
    }

    settings.fetchedPrices = nextFetched;
    settings.lastPriceRefreshAt = nowIso;

    return {
        updatedCount: trackedUpdatedCount,
        catalogCount: catalogStoredCount,
        lockedSkippedCount,
        activeSourceLabel: SOURCE_METADATA[normalizeSource(activeSource)]?.label || activeSource || 'All',
        sourcesSucceeded,
        providersUpdated: [...providersUpdatedSet],
        catalogLabels,
        updatedAt: nowIso,
    };
}

/**
 * Format a user-friendly pricing refresh notification without leaking internal
 * catalog identifiers (like `models.dev`) or raw lowercase provider slugs.
 * @param {{ updatedCount?: number, lockedSkippedCount?: number, providersUpdated?: string[], catalogLabels?: string[], activeSourceLabel?: string }} summary
 * @returns {string}
 */
export function formatRefreshSummaryToast(summary) {
    const count = Number(summary?.updatedCount) || 0;
    const lockedNote = (summary?.lockedSkippedCount || 0) > 0
        ? ` (${summary.lockedSkippedCount} locked kept)`
        : '';
    const providers = Array.isArray(summary?.providersUpdated) && summary.providersUpdated.length > 0
        ? summary.providersUpdated
        : [];
    const catalogs = Array.isArray(summary?.catalogLabels) && summary.catalogLabels.length > 0
        ? summary.catalogLabels
        : [];

    if (count > 0) {
        const modelWord = count === 1 ? 'model' : 'models';
        const target = providers.length > 0
            ? providers.join(', ')
            : (catalogs.length > 0 ? catalogs.join(', ') : (summary?.activeSourceLabel || 'tracked providers'));
        return `Updated ${count} tracked ${modelWord} for ${target}${lockedNote}.`;
    }

    const fallbackList = catalogs.length > 0 ? catalogs.join(', ') : 'live catalogs';
    return `Synced pricing from ${fallbackList}${lockedNote}.`;
}

/**
 * Migrate legacy bare modelColors and modelPrices keys to composite "source::model" keys.
 * @param {object} settings
 */
export function migrateLegacyPriceAndColorMaps(settings) {
    if (!settings || typeof settings !== 'object') return;

    const migratedColors = {};
    for (const [key, color] of Object.entries(settings.modelColors || {})) {
        if (!color) continue;
        const composite = key.includes('::')
            ? makeModelKey(null, key)
            : makeModelKey(inferSourceFromLegacyModelId(key), key);
        if (!migratedColors[composite]) {
            migratedColors[composite] = color;
        }
    }
    settings.modelColors = migratedColors;

    const migratedPrices = {};
    for (const [key, price] of Object.entries(settings.modelPrices || {})) {
        if (!price || typeof price !== 'object') continue;
        if (key.includes('::')) {
            const normalizedKey = makeModelKey(null, key);
            const sanitized = sanitizePriceEntry(price, price.manualLocked ? 'manual' : 'migrated');
            if (sanitized) migratedPrices[normalizedKey] = sanitized;
            continue;
        }

        const inferredSource = inferSourceFromLegacyModelId(key);
        const composite = makeModelKey(inferredSource, key);

        // If the old price matches static dict.js (within rounding) or belongs to DeepSeek,
        // do not lock it so accurate provider/live pricing takes effect immediately.
        const dictFallback = staticOpenRouterDict[key];
        const matchesStaticDict = dictFallback &&
            Math.abs(Number(price.in) - Number(dictFallback.in)) < 0.002 &&
            Math.abs(Number(price.out) - Number(dictFallback.out)) < 0.002;

        if (inferredSource === 'deepseek' || matchesStaticDict) {
            continue;
        }

        const sanitized = sanitizePriceEntry({ ...price, manualLocked: true }, 'manual');
        if (sanitized) migratedPrices[composite] = sanitized;
    }
    settings.modelPrices = migratedPrices;
}

function localDayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function sumBucketModels(containerBucket, settings) {
    let cost = 0;
    let cacheSavings = 0;
    const models = containerBucket?.models || {};
    const entries = Object.entries(models);
    if (entries.length > 0) {
        for (const [modelKey, bucket] of entries) {
            const fin = evaluateBucketFinancials(bucket, modelKey, settings);
            cost += fin.cost;
            cacheSavings += fin.cacheSavings;
        }
    } else if (Number.isFinite(containerBucket?.cost)) {
        cost += containerBucket.cost;
    }
    const tokens = (containerBucket?.input || 0) + (containerBucket?.output || 0);
    return { cost, cacheSavings, tokens };
}

/**
 * Compute cost, cache savings, and token totals for the Chat Bar quick cost pill.
 * @param {object} usageRuntime
 * @param {object} settings
 * @param {'1d'|'session'|'7d'|'30d'|'365d'} [period='1d']
 * @param {Date} [now]
 * @returns {{ period: string, label: string, cost: number, cacheSavings: number, tokens: number }}
 */
export function computeQuickPeriodSummary(usageRuntime, settings = {}, period = '1d', now = new Date()) {
    const cleanPeriod = String(period || '1d').toLowerCase();

    if (cleanPeriod === 'session') {
        const res = sumBucketModels(usageRuntime?.session, settings);
        return { period: 'session', label: 'Current Session', ...res };
    }

    const periodMap = {
        '1d': { days: 1, label: 'Current Day' },
        '7d': { days: 7, label: 'Last 7D' },
        '30d': { days: 30, label: 'Last 30D' },
        '365d': { days: 365, label: 'Last 365D' },
    };
    const spec = periodMap[cleanPeriod] || periodMap['1d'];
    const normalizedPeriod = periodMap[cleanPeriod] ? cleanPeriod : '1d';

    let cost = 0;
    let cacheSavings = 0;
    let tokens = 0;

    for (let i = 0; i < spec.days; i++) {
        const d = new Date(now);
        d.setDate(d.getDate() - i);
        const dayBucket = usageRuntime?.byDay?.[localDayKey(d)];
        if (!dayBucket) continue;
        const daySum = sumBucketModels(dayBucket, settings);
        cost += daySum.cost;
        cacheSavings += daySum.cacheSavings;
        tokens += daySum.tokens;
    }

    return {
        period: normalizedPeriod,
        label: spec.label,
        cost,
        cacheSavings,
        tokens,
    };
}
