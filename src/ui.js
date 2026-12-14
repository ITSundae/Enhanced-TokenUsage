/**
 * Mirrored Dashboard UI, SVG Stacked Chart (24h Hourly + Daily, Peak & Flex Hatching),
 * Configurable Period & Breakdown Tables, Extension Configuration,
 * Collapsible Data Management, Chat Bar Wand Menu Item, and Floating Panel.
 *
 * Uses data-tut="..." scoped queries rather than duplicate global IDs so
 * the Settings Drawer and Floating Panel stay synchronized in real time.
 */

import {
    DEFAULT_DISPLAY_SETTINGS,
    EXTENSION_DISPLAY_NAME,
    EXTENSION_VERSION,
    PERIOD_DEFS,
    QUOTA_EXCLUDED_SOURCES,
    SOURCE_METADATA,
    normalizeSource,
    parseModelKey,
} from './constants.js';
import {
    formatCostTableWindow,
    formatDisplayDate,
    formatHourSlot,
    formatSyncedTimestamp,
} from './date-format.js';
import { getDeepSeekPeakStatus, normalizeDeepSeekBannerMode, shouldDisplayDeepSeekBanner } from './deepseek-peak.js';
import {
    QUOTA_MILESTONES,
    QUOTA_TIMEZONES,
    QUOTA_WEEKDAYS,
    createDefaultProviderQuotaConfig,
    getAllEnabledQuotaSnapshots,
    getEnabledProviderQuotas,
    getProviderDisplayLabel,
    hasPopulatedQuotaFields,
} from './provider-quota.js';
import { evaluateBucketFinancials, resolveCompositePrice } from './pricing.js';

export { hasPopulatedQuotaFields };

const SVG_NS = 'http://www.w3.org/2000/svg';

const QUOTA_PERIOD_OPTIONS = [
    { value: 'rolling-hours', label: 'Rolling Hours' },
    { value: 'rolling-days', label: 'Rolling Days' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
];

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatCompactNumber(num) {
    const val = Number(num) || 0;
    if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(Math.round(val));
}

export function formatExactNumber(num) {
    return new Intl.NumberFormat('en-US').format(Math.round(Number(num) || 0));
}

export function formatUsd(cost) {
    const val = Number(cost) || 0;
    if (val > 0 && val < 0.01) return '<$0.01';
    return `$${val.toFixed(2)}`;
}

export function formatUsdAxis(cost) {
    const val = Number(cost) || 0;
    if (val === 0) return '$0';
    if (val < 0.01) return `$${val.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
    if (val < 1) return `$${val.toFixed(2)}`;
    if (val < 10) return `$${val.toFixed(2).replace(/\.00$/, '')}`;
    return `$${val.toFixed(0)}`;
}

/**
 * Format prompt cache hit percentage without ever rounding <100% up to 100%
 * when multiple models/sources have uncached input tokens.
 * @param {number} cached
 * @param {number} totalInput
 * @returns {string}
 */
export function formatCacheHitPct(cached, totalInput) {
    const inp = Math.max(0, Number(totalInput) || 0);
    const hit = Math.min(inp, Math.max(0, Number(cached) || 0));
    if (inp <= 0 || hit <= 0) return '0%';
    if (hit >= inp) return '100%';

    const raw = (hit / inp) * 100;
    if (raw >= 99.5) {
        const floored1 = Math.min(99.9, Math.floor(raw * 10) / 10);
        return `${floored1.toFixed(1)}%`;
    }
    if (raw < 0.5) {
        return '<1%';
    }
    return `${Math.round(raw)}%`;
}

/**
 * Reconcile top-level period bucket counters against `.models` entries so
 * multi-source totals and cache hit rates always match tracked model breakdowns.
 * @param {object} data
 */
export function reconcilePeriodTotals(data) {
    const models = data?.models && typeof data.models === 'object' ? Object.values(data.models) : [];
    let mInput = 0;
    let mCached = 0;
    let mOut = 0;
    let mReqs = 0;

    for (const b of models) {
        if (!b || typeof b !== 'object') continue;
        const inp = Math.max(0, Number(b.input) || 0);
        const cached = Math.min(inp, Math.max(0, Number(b.cachedInput) || 0));
        mInput += inp;
        mCached += cached;
        mOut += Math.max(0, Number(b.output) || 0);
        mReqs += Math.max(0, Number(b.messageCount) || 0);
    }

    const rawInput = Math.max(0, Number(data?.input) || 0);
    const rawCached = Math.min(rawInput, Math.max(0, Number(data?.cachedInput) || 0));
    const rawOut = Math.max(0, Number(data?.output) || 0);
    const rawReqs = Math.max(0, Number(data?.messageCount) || 0);

    if (models.length === 0) {
        return {
            input: rawInput,
            cached: rawCached,
            uncached: Math.max(0, rawInput - rawCached),
            output: rawOut,
            requests: rawReqs,
        };
    }

    const unattribInput = Math.max(0, rawInput - mInput);
    const unattribCached = Math.min(unattribInput, Math.max(0, rawCached - mCached));
    const totalInput = mInput + unattribInput;
    const totalCached = Math.min(totalInput, mCached + unattribCached);

    return {
        input: totalInput,
        cached: totalCached,
        uncached: Math.max(0, totalInput - totalCached),
        output: Math.max(rawOut, mOut),
        requests: Math.max(rawReqs, mReqs),
    };
}

function formatPriceInputValue(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return '';
    const num = Number(val);
    if (!Number.isFinite(num)) return '';
    return String(Math.round(num * 1_000_000) / 1_000_000);
}

function createSvgElement(type, attrs = {}) {
    const el = document.createElementNS(SVG_NS, type);
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, String(value));
    }
    return el;
}

function computeNiceScale(maxValue, isCurrency) {
    const safeMax = Math.max(maxValue, isCurrency ? 0.005 : 1);
    const roughStep = safeMax / 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep || 1)));
    const ratio = roughStep / magnitude;
    let stepMult = 10;
    if (ratio <= 1) stepMult = 1;
    else if (ratio <= 2) stepMult = 2;
    else if (ratio <= 2.5) stepMult = 2.5;
    else if (ratio <= 5) stepMult = 5;

    const step = stepMult * magnitude;
    let niceMax = Math.ceil(safeMax / step) * step;
    if (niceMax <= 0) niceMax = isCurrency ? 0.04 : 4000;
    return { step, niceMax };
}

// --- Pure Color & Reset Countdown Helpers (exported for unit tests) ---

export function parseCssColorToRgb(colorStr) {
    if (!colorStr || typeof colorStr !== 'string') return null;
    const s = colorStr.trim().toLowerCase();
    if (!s) return null;

    if (s.startsWith('#')) {
        const hex = s.slice(1);
        if (hex.length === 3 || hex.length === 4) {
            const r = parseInt(hex[0] + hex[0], 16);
            const g = parseInt(hex[1] + hex[1], 16);
            const b = parseInt(hex[2] + hex[2], 16);
            if ([r, g, b].every(Number.isFinite)) return { r, g, b };
            return null;
        }
        if (hex.length === 6 || hex.length === 8) {
            const r = parseInt(hex.slice(0, 2), 16);
            const g = parseInt(hex.slice(2, 4), 16);
            const b = parseInt(hex.slice(4, 6), 16);
            if ([r, g, b].every(Number.isFinite)) return { r, g, b };
            return null;
        }
        return null;
    }

    const rgbMatch = s.match(/^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)/);
    if (rgbMatch) {
        const r = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[1]))));
        const g = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[2]))));
        const b = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[3]))));
        if ([r, g, b].every(Number.isFinite)) return { r, g, b };
    }

    return null;
}

function rgbToHsl({ r, g, b }) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };

    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;

    return { h, s, l };
}

function rgbEuclideanDistance(a, b) {
    return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

export function pickAposematicResetColor(mainTextColorStr) {
    const defaultDanger = '#ff4d2e';
    const dangerRgb = { r: 255, g: 77, b: 46 };
    const rgb = parseCssColorToRgb(mainTextColorStr);
    if (!rgb) return defaultDanger;

    const hsl = rgbToHsl(rgb);
    const hueDiff = Math.min(Math.abs(hsl.h - 9), 360 - Math.abs(hsl.h - 9));
    const dist = rgbEuclideanDistance(rgb, dangerRgb);

    if (hsl.s < 0.22 || (hueDiff >= 35 && dist >= 100)) {
        return defaultDanger;
    }

    const candidates = ['#ffd60a', '#00f5d4', '#ff2d95'];
    let bestHex = candidates[0];
    let bestScore = -1;
    for (const hex of candidates) {
        const cRgb = parseCssColorToRgb(hex);
        const score = rgbEuclideanDistance(rgb, cRgb);
        if (score > bestScore) {
            bestScore = score;
            bestHex = hex;
        }
    }
    return bestHex;
}

export function createResetAllCountdown({
    durationSec = 3,
    setIntervalFn = (...args) => globalThis.setInterval(...args),
    clearIntervalFn = (...args) => globalThis.clearInterval(...args),
    onStateChange = () => {},
    onConfirm = () => {},
} = {}) {
    let state = { active: false, remaining: 0, ready: false };
    let timerId = null;

    function stopTimer() {
        if (timerId !== null) {
            clearIntervalFn(timerId);
            timerId = null;
        }
    }

    function emit() {
        onStateChange({ ...state });
    }

    function start() {
        stopTimer();
        const total = Math.max(1, Math.floor(Number(durationSec) || 3));
        state = { active: true, remaining: total, ready: false };
        emit();

        timerId = setIntervalFn(() => {
            if (!state.active) {
                stopTimer();
                return;
            }
            const nextRem = Math.max(0, state.remaining - 1);
            state = {
                active: true,
                remaining: nextRem,
                ready: nextRem === 0,
            };
            if (nextRem === 0) {
                stopTimer();
            }
            emit();
        }, 1000);
    }

    function confirm() {
        if (!state.active || !state.ready || state.remaining > 0) {
            return false;
        }
        stopTimer();
        state = { active: false, remaining: 0, ready: false };
        emit();
        onConfirm();
        return true;
    }

    function cancel() {
        stopTimer();
        state = { active: false, remaining: 0, ready: false };
        emit();
    }

    return {
        getState: () => ({ ...state }),
        start,
        confirm,
        cancel,
    };
}

function defaultHourKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    return `${y}-${m}-${d}T${h}`;
}

/**
 * Compute daily or 24h hourly chart points & segments, splitting:
 * - DeepSeek Peak usage into solid Normal + amber-hatched Peak segments
 * - OpenRouter Flex usage into solid Standard + green-hatched Flex segments
 */
export function computeChartSeriesForData({
    byDay = {},
    byHour = {},
    rangeDays = 30,
    settings = {},
    getDayKey,
    getHourKey = defaultHourKey,
    getModelColor,
    hiddenModels = new Set(),
    now = new Date(),
}) {
    const isHourly = Number(rangeDays) === 1;
    const slotCount = isHourly ? 24 : Math.max(1, Number(rangeDays) || 30);
    const ds = settings.display || {};
    const timeFormat = ds.timeFormat || '12h';
    const dateOrder = ds.dateOrder || 'MDY';
    const monthFormat = ds.monthFormat || 'short';

    const points = [];
    const activeModelTotals = new Map();
    let hasPeakSegments = false;
    let hasFlexSegments = false;

    for (let i = slotCount - 1; i >= 0; i--) {
        let slotDate;
        let bucketKey;
        let rawSlotData;
        let displayDate;
        let fullDate;

        if (isHourly) {
            slotDate = new Date(
                now.getFullYear(),
                now.getMonth(),
                now.getDate(),
                now.getHours() - i,
                0,
                0,
                0,
            );
            bucketKey = getHourKey(slotDate);
            rawSlotData = byHour[bucketKey];
            displayDate = formatHourSlot(slotDate, { timeFormat, showRange: false });
            const dayPart = formatDisplayDate(slotDate, {
                dateOrder,
                dateStyle: 'human',
                monthFormat,
                weekday: 'short',
                includeYear: true,
            });
            const hourRange = formatHourSlot(slotDate, { timeFormat, showRange: true });
            fullDate = `${dayPart} · ${hourRange}`;
        } else {
            slotDate = new Date(now);
            slotDate.setDate(slotDate.getDate() - i);
            bucketKey = getDayKey(slotDate);
            rawSlotData = byDay[bucketKey];
            displayDate = formatDisplayDate(slotDate, {
                dateOrder,
                dateStyle: 'human',
                monthFormat,
                weekday: 'off',
                includeYear: false,
            });
            fullDate = formatDisplayDate(slotDate, {
                dateOrder,
                dateStyle: 'human',
                monthFormat: 'long',
                weekday: 'long',
                includeYear: true,
            });
        }

        const slotData = rawSlotData || {
            input: 0,
            cachedInput: 0,
            output: 0,
            total: 0,
            messageCount: 0,
            models: {},
        };
        const models = slotData.models || {};

        let visibleTokens = 0;
        let visibleCost = 0;
        const segments = [];

        const modelEntries = Object.entries(models);
        if (modelEntries.length > 0) {
            for (const [modelKey, bucket] of modelEntries) {
                const parsed = parseModelKey(modelKey);
                const tokens = (bucket.input || 0) + (bucket.output || 0);
                const fin = evaluateBucketFinancials(bucket, modelKey, settings);
                activeModelTotals.set(modelKey, (activeModelTotals.get(modelKey) || 0) + tokens);

                if (hiddenModels.has(modelKey)) continue;
                visibleTokens += tokens;
                visibleCost += fin.cost;

                const color = getModelColor(modelKey);
                const hasPeak = fin.peakTokens > 0 || fin.peakCost > 0;
                const hasFlex = parsed.source === 'openrouter' && (fin.flexTokens > 0 || fin.flexCost > 0);

                if (hasPeak || hasFlex) {
                    const peakTokens = hasPeak ? Math.min(tokens, fin.peakTokens || 0) : 0;
                    const peakCost = hasPeak ? Math.min(fin.cost, fin.peakCost || 0) : 0;
                    const remainingTokensAfterPeak = Math.max(0, tokens - peakTokens);
                    const remainingCostAfterPeak = Math.max(0, fin.cost - peakCost);

                    const rawFlexTokens = hasFlex ? (fin.flexTokens || 0) : 0;
                    const flexTokens = hasFlex ? Math.min(remainingTokensAfterPeak, rawFlexTokens) : 0;
                    const flexCost = hasFlex
                        ? (rawFlexTokens > 0
                            ? Math.min(remainingCostAfterPeak, (fin.flexCost || 0) * (flexTokens / rawFlexTokens))
                            : Math.min(remainingCostAfterPeak, fin.flexCost || 0))
                        : 0;

                    const baseTokens = Math.max(0, tokens - peakTokens - flexTokens);
                    const baseCost = Math.max(0, fin.cost - peakCost - flexCost);

                    if (baseTokens > 0 || baseCost > 0) {
                        segments.push({
                            modelKey,
                            hatchType: null,
                            isPeakSegment: false,
                            isFlexSegment: false,
                            tokens: baseTokens,
                            cost: baseCost,
                            modelTotalTokens: tokens,
                            modelTotalCost: fin.cost,
                            color,
                        });
                    }
                    if (hasFlex && (flexTokens > 0 || flexCost > 0)) {
                        hasFlexSegments = true;
                        segments.push({
                            modelKey,
                            hatchType: 'flex',
                            isPeakSegment: false,
                            isFlexSegment: true,
                            tokens: flexTokens,
                            cost: flexCost,
                            modelTotalTokens: tokens,
                            modelTotalCost: fin.cost,
                            color,
                        });
                    }
                    if (hasPeak) {
                        hasPeakSegments = true;
                        segments.push({
                            modelKey,
                            hatchType: 'peak',
                            isPeakSegment: true,
                            isFlexSegment: false,
                            tokens: peakTokens,
                            cost: peakCost,
                            modelTotalTokens: tokens,
                            modelTotalCost: fin.cost,
                            color,
                        });
                    }
                } else {
                    segments.push({
                        modelKey,
                        hatchType: null,
                        isPeakSegment: false,
                        isFlexSegment: false,
                        tokens,
                        cost: fin.cost,
                        modelTotalTokens: tokens,
                        modelTotalCost: fin.cost,
                        color,
                    });
                }
            }
        } else if ((slotData.total || 0) > 0) {
            visibleTokens = slotData.total || 0;
            visibleCost = Number.isFinite(slotData.cost) ? slotData.cost : 0;
        }

        points.push({
            date: slotDate,
            dayKey: bucketKey,
            isHourly,
            usage: slotData.total || 0,
            input: slotData.input || 0,
            cachedInput: slotData.cachedInput || 0,
            output: slotData.output || 0,
            messageCount: slotData.messageCount || 0,
            models,
            visibleTokens,
            visibleCost,
            segments,
            displayDate,
            fullDate,
        });
    }

    const legendModels = Array.from(activeModelTotals.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([modelKey]) => modelKey);

    return { points, legendModels, hasPeakSegments, hasFlexSegments, isHourly };
}

/**
 * Build the chart header hatch legend HTML for active Peak and Flex segments.
 * @param {{ hasPeakSegments?: boolean, hasFlexSegments?: boolean }} [flags]
 * @returns {string}
 */
export function buildChartHatchLegendHtml({ hasPeakSegments = false, hasFlexSegments = false } = {}) {
    const peakKeyHtml = hasPeakSegments
        ? '<span class="tut-legend-peak-note" title="Amber hatched segment represents DeepSeek Peak (2x) usage"><span class="tut-legend-hatch-swatch"></span>Peak</span>'
        : '';
    const flexKeyHtml = hasFlexSegments
        ? '<span class="tut-legend-flex-note" title="Green hatched segment represents OpenRouter Flex pricing usage"><span class="tut-legend-flex-swatch"></span>Flex</span>'
        : '';
    return peakKeyHtml + flexKeyHtml;
}

// --- Shared Tooltip ---

let globalTooltipEl = null;

function ensureGlobalTooltip() {
    if (globalTooltipEl && document.body.contains(globalTooltipEl)) {
        return globalTooltipEl;
    }
    const existing = document.getElementById('tut-global-tooltip');
    if (existing) {
        globalTooltipEl = existing;
        return existing;
    }
    const el = document.createElement('div');
    el.id = 'tut-global-tooltip';
    document.body.appendChild(el);
    globalTooltipEl = el;
    return el;
}

function showDayTooltip(dayPoint, controller, hiddenModels) {
    const tip = ensureGlobalTooltip();
    const settings = controller.getSettings();

    let totalCost = 0;
    let totalSaved = 0;
    let visibleInput = 0;
    let visibleCached = 0;
    let visibleOutput = 0;
    let visibleRequests = 0;

    const modelRows = [];
    for (const [modelKey, bucket] of Object.entries(dayPoint.models || {})) {
        if (hiddenModels.has(modelKey)) continue;
        const fin = evaluateBucketFinancials(bucket, modelKey, settings);
        totalCost += fin.cost;
        totalSaved += fin.cacheSavings;

        const inp = bucket.input || 0;
        const cached = Math.min(inp, bucket.cachedInput || 0);
        const out = bucket.output || 0;
        const total = inp + out;
        const reqs = bucket.messageCount || 0;

        visibleInput += inp;
        visibleCached += cached;
        visibleOutput += out;
        visibleRequests += reqs;

        modelRows.push({
            modelKey,
            parsed: parseModelKey(modelKey),
            color: controller.getModelColor(modelKey),
            inp,
            cached,
            out,
            total,
            reqs,
            peakRequests: bucket.peakRequests || 0,
            peakTokens: fin.peakTokens,
            normalCost: fin.normalCost,
            peakCost: fin.peakCost,
            flexRequests: bucket.flexRequests || 0,
            flexTokens: fin.flexTokens,
            standardCost: fin.standardCost,
            flexCost: fin.flexCost,
            subProviders: bucket.subProviders || {},
            cost: fin.cost,
            saved: fin.cacheSavings,
        });
    }

    if (Object.keys(dayPoint.models || {}).length === 0 && dayPoint.usage > 0) {
        visibleInput = dayPoint.input || 0;
        visibleCached = Math.min(visibleInput, dayPoint.cachedInput || 0);
        visibleOutput = dayPoint.output || 0;
        visibleRequests = dayPoint.messageCount || 0;
    }

    const hitStr = formatCacheHitPct(visibleCached, visibleInput);

    modelRows.sort((a, b) => b.total - a.total);
    const visibleModels = modelRows.slice(0, 8);
    const extraCount = Math.max(0, modelRows.length - visibleModels.length);

    const modelHtml = visibleModels.map((row) => {
        const subEntries = Object.entries(row.subProviders || {})
            .filter(([, v]) => v && (v.messageCount > 0 || v.input > 0))
            .sort((a, b) => (b[1].messageCount || 0) - (a[1].messageCount || 0));
        const subText = subEntries.length > 0
            ? `<div class="tut-tt-subproviders">via ${subEntries.map(([n, v]) => `${escapeHtml(n)} (${v.messageCount || 0})`).join(', ')}</div>`
            : '';

        const rowHitStr = formatCacheHitPct(row.cached, row.inp);
        const peakLine = (row.peakCost > 0 || row.peakRequests > 0)
            ? `<div class="tut-tt-peak-split tut-num">Normal ${formatUsd(row.normalCost)} &middot; Peak ${formatUsd(row.peakCost)} (${row.peakRequests} peak requests, ${formatCompactNumber(row.peakTokens)} tokens)</div>`
            : '';
        const flexLine = (row.flexCost > 0 || row.flexRequests > 0)
            ? `<div class="tut-tt-flex-split tut-num">Standard ${formatUsd(row.standardCost)} &middot; Flex ${formatUsd(row.flexCost)} (${row.flexRequests} flex requests, ${formatCompactNumber(row.flexTokens)} tokens)</div>`
            : '';

        return `
            <div class="tut-tt-model-row">
                <div class="tut-tt-model-top">
                    <div class="tut-tt-model-title">
                        <span class="tut-legend-swatch" style="background:${escapeHtml(row.color)};"></span>
                        <span>${escapeHtml(row.parsed.displayLabel)}</span>
                    </div>
                    <span class="tut-num" style="font-weight:600;">${formatUsd(row.cost)}</span>
                </div>
                <div class="tut-tt-model-stats tut-num">
                    ${formatExactNumber(row.inp)} input &middot; ${formatExactNumber(row.cached)} cached (${rowHitStr}) &middot; ${formatExactNumber(row.out)} output &middot; ${formatExactNumber(row.reqs)} requests
                </div>
                ${peakLine}
                ${flexLine}
                ${subText}
            </div>
        `;
    }).join('');

    tip.innerHTML = `
        <div class="tut-tt-head">
            <span class="tut-tt-date">${escapeHtml(dayPoint.fullDate)}</span>
            <span class="tut-tt-cost tut-num">${formatUsd(totalCost)}</span>
        </div>
        ${totalSaved > 0.0001 ? `<div class="tut-tt-saved tut-num">Cache saved ${formatUsd(totalSaved)}</div>` : ''}
        <div class="tut-tt-summary">
            <div>
                <div class="tut-tt-summary-label">Input (total)</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleInput)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Input (cached) (${hitStr})</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleCached)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Output</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleOutput)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Requests</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleRequests)}</div>
            </div>
        </div>
        ${visibleModels.length > 0 ? `<div class="tut-tt-models">${modelHtml}${extraCount > 0 ? `<div style="font-size:11.5px;opacity:0.6;">+${extraCount} more models</div>` : ''}</div>` : ''}
    `;
    tip.style.display = 'block';
}

function moveDayTooltip(e) {
    if (!globalTooltipEl) return;
    const tipWidth = globalTooltipEl.offsetWidth || 280;
    const tipHeight = globalTooltipEl.offsetHeight || 120;
    let x = e.clientX + 14;
    let y = e.clientY - 12;
    if (x + tipWidth > window.innerWidth - 10) x = e.clientX - tipWidth - 14;
    if (y + tipHeight > window.innerHeight - 10) y = window.innerHeight - tipHeight - 10;
    if (x < 10) x = 10;
    if (y < 10) y = 10;
    globalTooltipEl.style.left = `${x}px`;
    globalTooltipEl.style.top = `${y}px`;
}

function hideDayTooltip() {
    if (globalTooltipEl) globalTooltipEl.style.display = 'none';
}

// --- Dashboard Template & Instance Controller ---

function renderStatCardHtml(title, periodKey) {
    return `
        <div class="tut-stat-card" data-tut-card="${periodKey}">
            <div class="tut-stat-card-head">
                <div class="tut-stat-title-wrap">
                    <span class="tut-stat-title">${escapeHtml(title)}</span>
                    <span class="tut-period-window tut-num" data-tut="${periodKey}-window"></span>
                </div>
                <div class="tut-stat-cost-wrap">
                    <span class="tut-stat-saved tut-num" data-tut="${periodKey}-saved" style="display:none;"></span>
                    <span class="tut-stat-cost tut-num" data-tut="${periodKey}-cost">$0.00</span>
                </div>
            </div>
            <div class="tut-stat-metrics">
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Input (total)</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-input-total">0</span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Input (cached)</span>
                    <span class="tut-metric-val tut-metric-val-inline tut-num"><span data-tut="${periodKey}-cached">0</span> <span class="tut-metric-hit" data-tut="${periodKey}-hitrate">(0%)</span></span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Output</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-out">0</span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Requests</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-reqs">0</span>
                </div>
            </div>
            <div class="tut-breakdown" data-tut="${periodKey}-breakdown" style="display:none;"></div>
        </div>
    `;
}

function normalizeUiQuotaMode(mode) {
    if (mode === 'hours') return 'rolling-hours';
    if (mode === 'days') return 'rolling-days';
    if (mode === 'daily-utc' || mode === 'daily-local') return 'daily';
    return mode || 'rolling-hours';
}

function getQuotaWindowKind(mode) {
    const norm = normalizeUiQuotaMode(mode);
    if (norm === 'daily') return 'daily';
    if (norm === 'weekly') return 'weekly';
    return 'rolling';
}

export function getAvailableQuotaProviders(stats = {}, settings = {}) {
    const map = new Map();
    const seenLabels = new Set();

    for (const [rawSrc, meta] of Object.entries(SOURCE_METADATA)) {
        if (!meta?.label || rawSrc === 'unknown') continue;
        const clean = normalizeSource(rawSrc);
        if (clean !== rawSrc) continue;
        if (QUOTA_EXCLUDED_SOURCES.has(clean)) continue;
        if (seenLabels.has(meta.label)) continue;
        seenLabels.add(meta.label);
        map.set(clean, meta.label);
    }

    for (const key of Object.keys(stats?.byModel || {})) {
        const parsed = parseModelKey(key);
        if (
            parsed.source &&
            !QUOTA_EXCLUDED_SOURCES.has(parsed.source) &&
            !map.has(parsed.source)
        ) {
            map.set(parsed.source, parsed.sourceLabel);
        }
    }

    for (const rawSrc of Object.keys(settings?.providerQuotas || {})) {
        const clean = normalizeSource(rawSrc);
        if (!clean || QUOTA_EXCLUDED_SOURCES.has(clean) || map.has(clean)) continue;
        map.set(clean, getProviderDisplayLabel(clean));
    }

    return Array.from(map.entries())
        .map(([source, label]) => ({ source, label }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

export function buildQuotaProviderOptionsHtml(providers = [], enabledSources = new Set()) {
    const enabledSet = enabledSources instanceof Set ? enabledSources : new Set(enabledSources || []);
    return providers.map(({ source, label }) => {
        const disabledAttr = enabledSet.has(source) ? ' disabled' : '';
        return `<option value="${escapeHtml(source)}"${disabledAttr}>${escapeHtml(label)}</option>`;
    }).join('');
}

function buildQuotaPeriodOptionsHtml(selectedMode) {
    const activeMode = normalizeUiQuotaMode(selectedMode);
    return QUOTA_PERIOD_OPTIONS.map(({ value, label }) => {
        const selectedAttr = value === activeMode ? ' selected' : '';
        return `<option value="${escapeHtml(value)}"${selectedAttr}>${escapeHtml(label)}</option>`;
    }).join('');
}

function buildQuotaTimezoneOptionsHtml(selectedTz) {
    const activeTz = QUOTA_TIMEZONES.some(t => t.value === selectedTz) ? selectedTz : 'UTC';
    return QUOTA_TIMEZONES.map(({ value, label }) => {
        const selectedAttr = value === activeTz ? ' selected' : '';
        return `<option value="${escapeHtml(value)}"${selectedAttr}>${escapeHtml(label)}</option>`;
    }).join('');
}

function buildQuotaWeekdayOptionsHtml(selectedWeekday) {
    const num = selectedWeekday === null || selectedWeekday === undefined || selectedWeekday === ''
        ? 1
        : Number(selectedWeekday);
    const activeWeekday = Number.isInteger(num) && num >= 0 && num <= 6 ? num : 1;
    return QUOTA_WEEKDAYS.map(({ value, label }) => {
        const selectedAttr = value === activeWeekday ? ' selected' : '';
        return `<option value="${value}"${selectedAttr}>${escapeHtml(label)}</option>`;
    }).join('');
}

function buildQuotaWindowCellHtml(kindKey, safeLabel, cfg = {}) {
    const isSpend = kindKey === 'spend';
    const rawMode = isSpend ? cfg.spendWindowMode : cfg.requestWindowMode;
    const mode = normalizeUiQuotaMode(rawMode || (isSpend ? 'rolling-hours' : 'daily'));
    const winKind = getQuotaWindowKind(mode);
    const labelNoun = isSpend ? 'spend' : 'request';
    const valueField = isSpend ? 'spendWindowValue' : 'requestWindowValue';
    const tzField = isSpend ? 'spendWindowTz' : 'requestWindowTz';
    const weekdayField = isSpend ? 'spendResetWeekday' : 'requestResetWeekday';

    let tz = isSpend ? cfg.spendWindowTz : cfg.requestWindowTz;
    if (rawMode === 'daily-local') tz = 'local';
    else if (rawMode === 'daily-utc') tz = 'UTC';

    if (winKind === 'daily') {
        return `
            <div class="tut-quota-win-selects" data-tut-quota-win-wrap="${kindKey}">
                <select data-tut-quota-field="${tzField}" class="tut-quota-tz-select" aria-label="${escapeHtml(safeLabel)} ${labelNoun} reset timezone">
                    ${buildQuotaTimezoneOptionsHtml(tz)}
                </select>
            </div>
        `;
    }

    if (winKind === 'weekly') {
        const weekday = isSpend ? cfg.spendResetWeekday : cfg.requestResetWeekday;
        return `
            <div class="tut-quota-win-selects tut-quota-win-weekly" data-tut-quota-win-wrap="${kindKey}">
                <select data-tut-quota-field="${tzField}" class="tut-quota-tz-select" aria-label="${escapeHtml(safeLabel)} ${labelNoun} reset timezone">
                    ${buildQuotaTimezoneOptionsHtml(tz)}
                </select>
                <select data-tut-quota-field="${weekdayField}" class="tut-quota-weekday-select" aria-label="${escapeHtml(safeLabel)} ${labelNoun} reset weekday">
                    ${buildQuotaWeekdayOptionsHtml(weekday)}
                </select>
            </div>
        `;
    }

    const rawVal = isSpend ? cfg.spendWindowValue : cfg.requestWindowValue;
    const winVal = Number(rawVal) > 0 ? String(rawVal) : '';
    return `
        <div class="tut-price-input-box tut-quota-input-box tut-quota-window-box" data-tut-quota-win-wrap="${kindKey}">
            <input type="number" data-tut-quota-field="${valueField}" step="any" min="0" placeholder="Not Set" value="${escapeHtml(winVal)}" aria-label="${escapeHtml(safeLabel)} ${labelNoun} window">
        </div>
    `;
}

function buildQuotaMilestoneOptionsHtml(selectedPct) {
    const activePct = QUOTA_MILESTONES.includes(Number(selectedPct)) ? Number(selectedPct) : 75;
    return QUOTA_MILESTONES.map((m) => {
        const selectedAttr = m === activePct ? ' selected' : '';
        return `<option value="${m}"${selectedAttr}>${m}%</option>`;
    }).join('');
}

export function buildQuotaTableHtml(enabledEntries = []) {
    if (!Array.isArray(enabledEntries) || enabledEntries.length === 0) {
        return '<div class="tut-quota-empty" data-tut="quota-empty-state">No alerts for provider quotas or spend limits set.</div>';
    }

    const bodiesHtml = enabledEntries.map(({ source, label, config }) => {
        const cfg = config || {};
        const safeLabel = label || getProviderDisplayLabel(source);
        const spendMode = normalizeUiQuotaMode(cfg.spendWindowMode || 'rolling-hours');
        const reqMode = normalizeUiQuotaMode(cfg.requestWindowMode || 'daily');
        const spendWinKind = getQuotaWindowKind(spendMode);
        const reqWinKind = getQuotaWindowKind(reqMode);
        const spendLimitVal = cfg.spendLimitUsd > 0 ? String(cfg.spendLimitUsd) : '';
        const reqLimitVal = cfg.requestLimit > 0 ? String(cfg.requestLimit) : '';

        return `
            <tbody class="tut-quota-entry" data-tut-quota-row="${escapeHtml(source)}" data-tut-quota-label="${escapeHtml(safeLabel)}">
                <tr class="tut-quota-row-spend">
                    <td class="tut-quota-cell-provider">
                        <span class="tut-quota-provider-name" title="${escapeHtml(safeLabel)}">${escapeHtml(safeLabel)}</span>
                    </td>
                    <td class="tut-quota-cell-quota">
                        <div class="tut-price-input-box tut-quota-input-box">
                            <span class="tut-price-prefix" aria-hidden="true">$</span>
                            <input type="number" data-tut-quota-field="spendLimitUsd" step="any" min="0" placeholder="Not Set" value="${escapeHtml(spendLimitVal)}" aria-label="${escapeHtml(safeLabel)} spend quota in USD">
                            <span class="tut-price-suffix" aria-hidden="true">USD</span>
                        </div>
                    </td>
                    <td class="tut-quota-cell-window" data-tut-quota-win-cell="spend" data-tut-quota-win-kind="${spendWinKind}">
                        ${buildQuotaWindowCellHtml('spend', safeLabel, cfg)}
                    </td>
                    <td class="tut-quota-cell-period">
                        <select data-tut-quota-field="spendWindowMode" class="tut-quota-period-select" aria-label="${escapeHtml(safeLabel)} spend period">
                            ${buildQuotaPeriodOptionsHtml(spendMode)}
                        </select>
                    </td>
                    <td class="tut-quota-cell-alert">
                        <select data-tut-quota-field="alertStartPct" class="tut-quota-alert-select" title="Alerts progressively at each milestone (50% -> 75% -> 90% -> 95% -> 100%) from this starting threshold" aria-label="${escapeHtml(safeLabel)} alert starting point">
                            ${buildQuotaMilestoneOptionsHtml(cfg.alertStartPct)}
                        </select>
                    </td>
                </tr>
                <tr class="tut-quota-row-requests">
                    <td class="tut-quota-cell-remove">
                        <div class="tut-quota-remove-wrap" data-tut-quota-remove-wrap="${escapeHtml(source)}">
                            <button type="button" class="tut-quota-remove-btn" data-tut-quota-remove="${escapeHtml(source)}" title="Remove ${escapeHtml(safeLabel)} quota alert" aria-label="Remove ${escapeHtml(safeLabel)} quota alert">×</button>
                            <div class="tut-quota-delete-confirm" data-tut-quota-confirm-bar="${escapeHtml(source)}" style="display:none;">
                                <button type="button" class="tut-quota-confirm-btn" data-tut-quota-confirm="${escapeHtml(source)}" disabled aria-label="Confirm removing ${escapeHtml(safeLabel)} quota alert">3s</button>
                                <button type="button" class="tut-quota-cancel-btn" data-tut-quota-cancel="${escapeHtml(source)}" title="Cancel removal" aria-label="Cancel removing ${escapeHtml(safeLabel)} quota alert">Cancel</button>
                            </div>
                        </div>
                    </td>
                    <td class="tut-quota-cell-quota">
                        <div class="tut-price-input-box tut-quota-input-box">
                            <input type="number" data-tut-quota-field="requestLimit" step="1" min="0" placeholder="Not Set" value="${escapeHtml(reqLimitVal)}" aria-label="${escapeHtml(safeLabel)} request limit">
                            <span class="tut-price-suffix" aria-hidden="true">requests</span>
                        </div>
                    </td>
                    <td class="tut-quota-cell-window" data-tut-quota-win-cell="requests" data-tut-quota-win-kind="${reqWinKind}">
                        ${buildQuotaWindowCellHtml('requests', safeLabel, cfg)}
                    </td>
                    <td class="tut-quota-cell-period">
                        <select data-tut-quota-field="requestWindowMode" class="tut-quota-period-select" aria-label="${escapeHtml(safeLabel)} request period">
                            ${buildQuotaPeriodOptionsHtml(reqMode)}
                        </select>
                    </td>
                    <td class="tut-quota-cell-alert-empty"></td>
                </tr>
            </tbody>
        `;
    }).join('');

    return `
        <table class="tut-quota-table" data-tut="quota-table">
            <colgroup>
                <col class="tut-quota-col-provider">
                <col class="tut-quota-col-quota">
                <col class="tut-quota-col-window">
                <col class="tut-quota-col-period">
                <col class="tut-quota-col-alert">
            </colgroup>
            <thead>
                <tr>
                    <th scope="col" class="tut-quota-col-provider" aria-label="Provider"></th>
                    <th scope="col" class="tut-quota-col-quota">Quota</th>
                    <th scope="col" class="tut-quota-col-window">Window</th>
                    <th scope="col" class="tut-quota-col-period">Period</th>
                    <th scope="col" class="tut-quota-col-alert">Alert Window</th>
                </tr>
            </thead>
            ${bodiesHtml}
        </table>
    `;
}

export function buildCostTablesQuotaStatusHtml(quotaSnapshots = []) {
    if (!Array.isArray(quotaSnapshots) || quotaSnapshots.length === 0) {
        return '';
    }

    const rowsHtml = quotaSnapshots.map(({ source, label, config, snapshot }) => {
        const cfg = config || {};
        const snap = snapshot || {};
        const safeLabel = label || getProviderDisplayLabel(source);
        const badgeColor = SOURCE_METADATA[source]?.badgeColor || '#64748b';
        const parts = [];
        const tooltipParts = [safeLabel];
        let maxPct = 0;

        if (cfg.spendLimitUsd > 0) {
            const spendUsd = Number(snap.spendUsd) || 0;
            const spendStr = `$${spendUsd.toFixed(2)} / $${cfg.spendLimitUsd.toFixed(2)}`;
            if (snap.spendPct !== null && snap.spendPct !== undefined) {
                maxPct = Math.max(maxPct, snap.spendPct);
                parts.push(`${spendStr} (${Math.round(snap.spendPct)}%)`);
            } else {
                parts.push(`${spendStr} (window unset)`);
            }
            if (snap.spendWindowLabel) tooltipParts.push(`Spend: ${snap.spendWindowLabel}`);
        }

        if (cfg.requestLimit > 0) {
            const reqCount = Number(snap.requests) || 0;
            const reqStr = `${formatExactNumber(reqCount)} / ${formatExactNumber(cfg.requestLimit)} requests`;
            if (snap.requestPct !== null && snap.requestPct !== undefined) {
                maxPct = Math.max(maxPct, snap.requestPct);
                parts.push(`${reqStr} (${Math.round(snap.requestPct)}%)`);
            } else {
                parts.push(`${reqStr} (window unset)`);
            }
            if (snap.requestWindowLabel) tooltipParts.push(`Requests: ${snap.requestWindowLabel}`);
        }

        if (parts.length === 0) {
            parts.push('No limits set');
        }
        tooltipParts.push(`Alert from ${cfg.alertStartPct || 75}%`);

        const toneClass = maxPct >= 100
            ? ' is-over'
            : (maxPct >= (cfg.alertStartPct || 75) ? ' is-warn' : '');

        return `
            <div class="tut-cost-quota-row${toneClass}" data-tut-cost-quota="${escapeHtml(source)}" title="${escapeHtml(tooltipParts.join(' · '))}">
                <span class="tut-legend-swatch" style="background:${escapeHtml(badgeColor)};"></span>
                <span class="tut-cost-quota-provider">${escapeHtml(safeLabel)}:</span>
                <span class="tut-cost-quota-metrics tut-num">${escapeHtml(parts.join(' · '))}</span>
            </div>
        `;
    }).join('');

    return `
        <div class="tut-cost-quota-head">
            <span class="tut-cost-quota-title">Provider Quotas</span>
        </div>
        <div class="tut-cost-quota-list">${rowsHtml}</div>
    `;
}

export function buildDashboardMarkup() {
    const periodCardsHtml = PERIOD_DEFS.map(def => renderStatCardHtml(def.label, def.key)).join('');

    const periodToggleHtml = PERIOD_DEFS.map(def => `
        <label class="tut-period-chip">
            <input type="checkbox" data-tut-period-toggle="${def.key}">
            <span>${escapeHtml(def.label)}</span>
        </label>
    `).join('');

    const quotaProviderOptionsHtml = buildQuotaProviderOptionsHtml(getAvailableQuotaProviders());
    const emptyQuotaTableHtml = buildQuotaTableHtml([]);

    return `
        <div class="tut-root">
            <!-- Live DeepSeek Peak Banner -->
            <div class="tut-peak-banner" data-tut="peak-banner" style="display:none;"></div>

            <!-- Chart Card -->
            <div class="tut-chart-card" data-tut="chart-card">
                <div class="tut-chart-toolbar">
                    <div class="tut-toolbar-left">
                        <div class="tut-segmented" role="group" aria-label="Chart Metric">
                            <button type="button" class="tut-seg-btn" data-tut-metric="tokens">Tokens</button>
                            <button type="button" class="tut-seg-btn" data-tut-metric="cost">Cost ($)</button>
                        </div>
                        <div class="tut-chart-hatch-legend" data-tut="chart-hatch-legend" style="display:none;"></div>
                    </div>
                    <div class="tut-segmented" role="group" aria-label="Chart Date Range">
                        <button type="button" class="tut-seg-btn" data-tut-range="1">24H</button>
                        <button type="button" class="tut-seg-btn" data-tut-range="7">7D</button>
                        <button type="button" class="tut-seg-btn" data-tut-range="30">30D</button>
                        <button type="button" class="tut-seg-btn" data-tut-range="90">90D</button>
                        <button type="button" class="tut-seg-btn" data-tut-range="365">365D</button>
                    </div>
                </div>
                <div class="tut-chart-canvas" data-tut="chart-canvas"></div>
                <div class="tut-chart-legend" data-tut="chart-legend" style="display:none;"></div>
            </div>

            <!-- Configurable Period Cost Tables -->
            <div class="tut-periods-stack" data-tut="periods-stack">
                ${periodCardsHtml}
                <div class="tut-periods-empty" data-tut="periods-empty-hint" style="display:none;">
                    No cost tables selected. Enable periods under Extension Configuration &rarr; Display Settings.
                </div>
                <div class="tut-cost-quota-status" data-tut="cost-tables-quota-status" style="display:none;"></div>
            </div>

            <!-- Extension Configuration -->
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Extension Configuration</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="tut-config-controls">
                        <!-- Display Settings -->
                        <div class="tut-config-section">
                            <div class="tut-section-title">Display Settings</div>

                            <label class="tut-option-check">
                                <input type="checkbox" data-tut="disp-show-chart">
                                <span class="tut-check-content">
                                    <span class="tut-check-title">Show Chart</span>
                                    <span class="tut-control-desc">Display the interactive usage and cost chart above the Cost Tables.</span>
                                </span>
                            </label>

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Displayed Cost Tables</div>
                                <div class="tut-period-toggles">${periodToggleHtml}</div>
                            </div>

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Date &amp; Time Formatting</div>
                                <div class="tut-format-grid">
                                    <div class="tut-mini-select">
                                        <label>Time Format</label>
                                        <select data-tut="disp-time-format">
                                            <option value="12h">12-hour (AM/PM)</option>
                                            <option value="24h">24-hour</option>
                                        </select>
                                    </div>
                                    <div class="tut-mini-select">
                                        <label>Month Name</label>
                                        <select data-tut="disp-month-format">
                                            <option value="short">Trimmed (Jan, Feb)</option>
                                            <option value="long">Full (January, February)</option>
                                        </select>
                                    </div>
                                    <div class="tut-mini-select">
                                        <label>Date Order</label>
                                        <select data-tut="disp-date-order">
                                            <option value="MDY">M/D/Y</option>
                                            <option value="DMY">D/M/Y</option>
                                            <option value="YMD">Y/M/D</option>
                                        </select>
                                    </div>
                                </div>
                            </div>

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Cost Table Date Windows</div>
                                <label class="tut-option-check">
                                    <input type="checkbox" data-tut="disp-show-table-dates">
                                    <span class="tut-check-content">
                                        <span class="tut-check-title">Display date windows on Cost Tables</span>
                                        <span class="tut-control-desc">Shows the active calendar date or range alongside Today, This Week, This Month, This Year, and All Time.</span>
                                    </span>
                                </label>
                                <div class="tut-format-grid" data-tut="disp-table-date-options">
                                    <div class="tut-mini-select">
                                        <label>Day of Week</label>
                                        <select data-tut="disp-table-weekday">
                                            <option value="off">Off</option>
                                            <option value="short">Trimmed (Fri)</option>
                                            <option value="long">Full (Friday)</option>
                                        </select>
                                    </div>
                                    <div class="tut-mini-select">
                                        <label>Date Style</label>
                                        <select data-tut="disp-table-style">
                                            <option value="human">Human-readable</option>
                                            <option value="numerical">Numerical</option>
                                        </select>
                                    </div>
                                    <div class="tut-mini-select">
                                        <label>Year</label>
                                        <select data-tut="disp-table-year">
                                            <option value="hide">Omit Year</option>
                                            <option value="show">Include Year</option>
                                        </select>
                                    </div>
                                </div>
                            </div>

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Breakdown Grouping by Provider</div>
                                <div class="tut-grouping-list" data-tut="provider-grouping-list"></div>
                            </div>

                            <div class="tut-select-group">
                                <label class="tut-peak-alert-label">Chat Bar Cost View</label>
                                <select data-tut="wand-period-select" title="Select whether the Chat Bar Extensions menu badge displays Current Session or a selected time period">
                                    <option value="1d">Current day (Today)</option>
                                    <option value="session">Current session</option>
                                    <option value="7d">7D period</option>
                                    <option value="30d">30D period</option>
                                    <option value="365d">365D period</option>
                                </select>
                            </div>
                        </div>

                        <!-- Model Colors & Pricing -->
                        <div class="tut-config-section">
                            <div class="tut-pricing-header-row">
                                <span class="tut-section-title tut-section-title-inline">Model Colors &amp; Pricing</span>
                                <div class="tut-sync-wrap">
                                    <span class="tut-sync-meta tut-num" data-tut="sync-meta">(Synced: Never)</span>
                                    <button type="button" class="menu_button tut-btn tut-btn-sm" data-tut="refresh-pricing" title="Attempt to fetch current model pricing from public catalogs">
                                        <i class="fa-solid fa-arrows-rotate" data-tut="refresh-icon"></i>
                                        <span data-tut="refresh-label">Refresh Pricing</span>
                                    </button>
                                </div>
                            </div>
                            <div class="tut-control-desc">
                                Attempts to fetch current model pricing from public catalogs (OpenRouter, Chutes, models.dev, and LiteLLM) for your tracked providers. Manually locked prices below are preserved.
                            </div>
                            <div class="tut-select-group">
                                <label class="tut-peak-alert-label">Auto-Refresh Pricing</label>
                                <select data-tut="pricing-auto-refresh" title="Automatically refresh model pricing catalogs in the background">
                                    <option value="daily">Daily (24h)</option>
                                    <option value="weekly">Weekly (7d)</option>
                                    <option value="manual">Manual Only</option>
                                </select>
                            </div>
                            <div class="tut-config-list" data-tut="config-list"></div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Collapsible Provider Settings -->
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Provider Settings</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="tut-config-controls">
                        <!-- Generic Provider Spend & Request Quotas -->
                        <div class="tut-config-section">
                            <div class="tut-section-title">Spend &amp; Request Quotas</div>
                            <div class="tut-control-desc">
                                Configure optional spend or request limits for any API provider, with progressive alerts as usage approaches your cap.
                            </div>

                            <div class="tut-quota-add-bar">
                                <label class="tut-quota-add-label">Provider</label>
                                <div class="tut-quota-add-controls">
                                    <select data-tut="quota-provider-select" class="tut-quota-provider-select">
                                        ${quotaProviderOptionsHtml}
                                    </select>
                                    <button type="button" class="menu_button tut-btn tut-quota-add-btn" data-tut="quota-add-btn" title="Add provider quota alert" aria-label="Add provider quota alert">+</button>
                                </div>
                            </div>

                            <div class="tut-quota-table-wrap" data-tut="quota-table-wrap">
                                ${emptyQuotaTableHtml}
                            </div>
                        </div>

                        <!-- DeepSeek -->
                        <div class="tut-config-section" data-tut="provider-deepseek-section">
                            <div class="tut-section-title">DeepSeek</div>
                            <div class="tut-select-group">
                                <label class="tut-peak-alert-label">Peak Alert</label>
                                <select data-tut="peak-notify-select" title="Alert when sending DeepSeek API requests during 2x Peak Surcharge hours">
                                    <option value="window">Once per peak window</option>
                                    <option value="every">Every message during peak</option>
                                    <option value="off">Off (banner only)</option>
                                </select>
                            </div>
                            <div class="tut-select-group">
                                <label class="tut-peak-alert-label">Banner Display</label>
                                <select data-tut="opt-deepseek-banner-mode" title="Control when the DeepSeek Peak / Normal Pricing banner appears">
                                    <option value="peak_and_holiday">Peak &amp; Holiday</option>
                                    <option value="peak_only">Peak Only</option>
                                    <option value="always">Always</option>
                                    <option value="off">Off</option>
                                </select>
                            </div>
                            <label class="tut-option-check">
                                <input type="checkbox" data-tut="opt-deepseek-disable-peak">
                                <span class="tut-check-content">
                                    <span class="tut-check-title">Disable Peak Pricing (Promo Override)</span>
                                    <span class="tut-control-desc">Manually suspend the 2&times; peak surcharge during promotional periods.</span>
                                </span>
                            </label>
                            <div class="tut-promo-date-row" data-tut="deepseek-promo-row" style="display:none;">
                                <label class="tut-promo-date-label">End by (optional)</label>
                                <div class="tut-promo-date-inputs">
                                    <input type="date" data-tut="opt-deepseek-promo-end" title="Optional local date after which peak pricing resumes">
                                    <button type="button" class="menu_button tut-btn tut-btn-xs" data-tut="opt-deepseek-promo-clear" title="Clear end date">Clear</button>
                                </div>
                            </div>
                        </div>

                        <!-- OpenRouter -->
                        <div class="tut-config-section">
                            <div class="tut-section-title">OpenRouter</div>
                            <label class="tut-option-check">
                                <input type="checkbox" data-tut="opt-openrouter-flex">
                                <span class="tut-check-content">
                                    <span class="tut-check-title">Prioritize Cheapest Endpoint</span>
                                    <span class="tut-control-desc">Sends requests via <code>:floor</code>, routing to the lowest-cost provider. May use Flex pricing, when available.</span>
                                </span>
                            </label>
                            <div data-tut="openrouter-force-provider-wrap" style="display:none;">
                                <label class="tut-option-check">
                                    <input type="checkbox" data-tut="opt-openrouter-force-provider">
                                    <span class="tut-check-content">
                                        <span class="tut-check-title">Force Provider Order</span>
                                        <span class="tut-control-desc">Required when specific model providers are set. Disable to turn off routing to Flex endpoints.</span>
                                    </span>
                                </label>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Collapsible Data Management -->
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Data Management</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="tut-data-mgmt-box">
                        <div class="tut-data-mgmt-actions">
                            <button type="button" class="menu_button tut-btn" data-tut="export-csv" title="Download full usage history as CSV">
                                <i class="fa-solid fa-download"></i>
                                <span>Export CSV</span>
                            </button>
                            <button type="button" class="menu_button tut-btn" data-tut="reset-session" title="Reset session counters">
                                <i class="fa-solid fa-rotate-left"></i>
                                <span>Reset Session</span>
                            </button>
                            <button type="button" class="menu_button tut-btn tut-btn-reset-all" data-tut="reset-all" title="Reset all tracked usage data">
                                <i class="fa-solid fa-trash"></i>
                                <span>Reset All</span>
                            </button>
                        </div>
                        <div class="tut-reset-confirm-bar" data-tut="reset-confirm-bar" style="display:none;">
                            <span class="tut-reset-confirm-msg">Permanently wipe all tracked token &amp; cost data?</span>
                            <div class="tut-reset-confirm-btns">
                                <button type="button" class="menu_button tut-btn tut-btn-reset-confirm" data-tut="reset-all-confirm" disabled>
                                    Confirm Reset All (3s)
                                </button>
                                <button type="button" class="menu_button tut-btn" data-tut="reset-all-cancel">
                                    Cancel
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Collapsible About -->
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>About</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="tut-about-box">
                        <div class="tut-section-title">${escapeHtml(EXTENSION_DISPLAY_NAME)} v${escapeHtml(EXTENSION_VERSION)}</div>
                        <p class="tut-about-text">
                            Forked from @Vibecoder9000's Token Usage Tracker (commit <code>aa40c45</code>). Their original idea laid the groundwork for this extension!
                        </p>
                        <p class="tut-about-text">
                            Maintained by @ITSundae (Discord: @it_sundae). Please forward issues / feedback through the SillyTavern Discord's thread.
                        </p>
                    </div>
                </div>
            </div>
        </div>
    `;
}

/**
 * Mount both the Settings Drawer dashboard, Chat Bar Wand menu item,
 * and draggable Floating Panel.
 * @param {object} controller
 */
export function mountExtensionUI(controller) {
    const instances = new Set();
    const hiddenModels = new Set();
    let highlightedModel = null;
    let isSyncingPrices = false;
    let floatingPanelEl = null;
    let floatingInstance = null;

    function q(root, key) {
        return root.querySelector(`[data-tut="${key}"]`);
    }

    function computeChartSeries(rangeDays) {
        const stats = controller.getStats();
        const settings = controller.getSettings();
        return computeChartSeriesForData({
            byDay: stats.byDay || {},
            byHour: stats.byHour || {},
            rangeDays,
            settings,
            getDayKey: controller.getDayKey,
            getHourKey: controller.getHourKey,
            getModelColor: controller.getModelColor,
            hiddenModels,
            now: new Date(),
        });
    }

    function renderPeriodBreakdownHtml(data, settings) {
        const models = data?.models || {};
        const entries = Object.entries(models).filter(([, b]) =>
            b && ((b.input || 0) > 0 || (b.output || 0) > 0 || (b.messageCount || 0) > 0),
        );
        if (entries.length === 0) return '';

        const groupingMap = settings.display?.providerGrouping || {};
        const rowFinList = [];

        for (const [modelKey, bucket] of entries) {
            const parsed = parseModelKey(modelKey);
            const fin = evaluateBucketFinancials(bucket, modelKey, settings);
            const reqs = bucket.messageCount || 0;
            const peakReqs = Math.min(reqs, bucket.peakRequests || 0);
            const flexReqs = Math.min(reqs, bucket.flexRequests || 0);
            rowFinList.push({ modelKey, parsed, bucket, fin, reqs, peakReqs, flexReqs });
        }

        const displayRows = [];
        const providerRollups = new Map();

        for (const item of rowFinList) {
            const mode = groupingMap[item.parsed.source] === 'provider' ? 'provider' : 'model';
            if (mode === 'provider') {
                let agg = providerRollups.get(item.parsed.source);
                if (!agg) {
                    const meta = SOURCE_METADATA[item.parsed.source] || {};
                    agg = {
                        type: 'provider',
                        source: item.parsed.source,
                        label: item.parsed.sourceLabel,
                        color: meta.badgeColor || item.parsed.badgeColor || '#64748b',
                        modelCount: 0,
                        input: 0,
                        cached: 0,
                        output: 0,
                        reqs: 0,
                        cost: 0,
                        peakReqs: 0,
                        peakTokens: 0,
                        peakCost: 0,
                        flexReqs: 0,
                        flexTokens: 0,
                        flexCost: 0,
                    };
                    providerRollups.set(item.parsed.source, agg);
                    displayRows.push(agg);
                }
                const inp = item.bucket.input || 0;
                const cached = Math.min(inp, item.bucket.cachedInput || 0);
                agg.modelCount += 1;
                agg.input += inp;
                agg.cached += cached;
                agg.output += item.bucket.output || 0;
                agg.reqs += item.reqs;
                agg.cost += item.fin.cost;
                agg.peakReqs += item.peakReqs;
                agg.peakTokens += item.fin.peakTokens;
                agg.peakCost += item.fin.peakCost;
                agg.flexReqs += item.flexReqs;
                agg.flexTokens += item.fin.flexTokens;
                agg.flexCost += item.fin.flexCost;
            } else {
                const inp = item.bucket.input || 0;
                const cached = Math.min(inp, item.bucket.cachedInput || 0);
                displayRows.push({
                    type: 'model',
                    source: item.parsed.source,
                    sourceLabel: item.parsed.sourceLabel,
                    modelId: item.parsed.modelId,
                    color: controller.getModelColor(item.modelKey),
                    input: inp,
                    cached,
                    output: item.bucket.output || 0,
                    reqs: item.reqs,
                    cost: item.fin.cost,
                    peakReqs: item.peakReqs,
                    peakTokens: item.fin.peakTokens,
                    peakCost: item.fin.peakCost,
                    flexReqs: item.flexReqs,
                    flexTokens: item.fin.flexTokens,
                    flexCost: item.fin.flexCost,
                });
            }
        }

        displayRows.sort((a, b) => (b.cost - a.cost) || ((b.input + b.output) - (a.input + a.output)));

        const rowsHtml = displayRows.map((r) => {
            const hitStr = formatCacheHitPct(r.cached, r.input);
            const titleHtml = r.type === 'provider'
                ? `<span class="tut-source-badge">${escapeHtml(r.label)}</span><span class="tut-bd-model-name">${r.modelCount} ${r.modelCount === 1 ? 'model' : 'models'}</span>`
                : `<span class="tut-source-badge">${escapeHtml(r.sourceLabel)}</span><span class="tut-bd-model-name" title="${escapeHtml(r.modelId)}">${escapeHtml(r.modelId)}</span>`;
            const peakSub = (r.peakReqs > 0 || r.peakTokens > 0)
                ? `<div class="tut-bd-peak-sub tut-num">Peak surcharge: ${r.peakReqs} requests &middot; ${formatCompactNumber(r.peakTokens)} tokens &middot; ${formatUsd(r.peakCost)}</div>`
                : '';
            const flexSub = (r.flexReqs > 0 || r.flexTokens > 0)
                ? `<div class="tut-bd-flex-sub tut-num">Flex: ${r.flexReqs} requests &middot; ${formatCompactNumber(r.flexTokens)} tokens &middot; ${formatUsd(r.flexCost)}</div>`
                : '';

            return `
                <div class="tut-bd-row">
                    <div class="tut-bd-top">
                        <div class="tut-bd-title">
                            <span class="tut-legend-swatch" style="background:${escapeHtml(r.color)};"></span>
                            ${titleHtml}
                        </div>
                        <span class="tut-bd-cost tut-num">${formatUsd(r.cost)}</span>
                    </div>
                    <div class="tut-bd-stats tut-num">
                        ${formatCompactNumber(r.input)} input &middot; ${formatCompactNumber(r.cached)} cached (${hitStr}) &middot; ${formatCompactNumber(r.output)} output &middot; ${r.reqs} requests
                    </div>
                    ${peakSub}
                    ${flexSub}
                </div>
            `;
        }).join('');

        return `<div class="tut-bd-list">${rowsHtml}</div>`;
    }

    function updateStatCards(root, stats, costs) {
        const settings = controller.getSettings();
        const visiblePeriods = settings.display?.visiblePeriods || DEFAULT_DISPLAY_SETTINGS.visiblePeriods;
        const now = new Date();
        let visibleCount = 0;

        for (const def of PERIOD_DEFS) {
            const cardEl = root.querySelector(`[data-tut-card="${def.key}"]`);
            const isVisible = Boolean(visiblePeriods[def.key]);
            if (cardEl) {
                cardEl.style.display = isVisible ? '' : 'none';
            }
            if (!isVisible) continue;
            visibleCount++;

            const data = stats[def.statsKey] || {};
            const fin = costs[def.finKey] || { cost: 0, normalCost: 0, peakCost: 0, cacheSavings: 0 };
            const reconciled = reconcilePeriodTotals(data);
            const hitStr = formatCacheHitPct(reconciled.cached, reconciled.input);

            const windowEl = q(root, `${def.key}-window`);
            const inputTotalEl = q(root, `${def.key}-input-total`);
            const cachedEl = q(root, `${def.key}-cached`);
            const hitEl = q(root, `${def.key}-hitrate`);
            const outEl = q(root, `${def.key}-out`);
            const reqsEl = q(root, `${def.key}-reqs`);
            const costEl = q(root, `${def.key}-cost`);
            const savedEl = q(root, `${def.key}-saved`);
            const bdEl = q(root, `${def.key}-breakdown`);

            if (windowEl) {
                windowEl.textContent = formatCostTableWindow(def.key, {
                    now,
                    sessionStartTime: stats.session?.startTime,
                    byDay: stats.byDay,
                    displaySettings: settings.display,
                });
            }
            if (inputTotalEl) {
                inputTotalEl.textContent = formatCompactNumber(reconciled.input);
                inputTotalEl.title = `${formatExactNumber(reconciled.input)} total input tokens (${formatExactNumber(reconciled.uncached)} uncached + ${formatExactNumber(reconciled.cached)} cached)`;
            }
            if (cachedEl) {
                cachedEl.textContent = formatCompactNumber(reconciled.cached);
                cachedEl.title = `${formatExactNumber(reconciled.cached)} cached input tokens`;
            }
            if (hitEl) {
                hitEl.textContent = `(${hitStr})`;
                hitEl.title = `${hitStr} prompt cache hit rate`;
            }
            if (outEl) {
                outEl.textContent = formatCompactNumber(reconciled.output);
                outEl.title = `${formatExactNumber(reconciled.output)} output tokens`;
            }
            if (reqsEl) {
                reqsEl.textContent = formatCompactNumber(reconciled.requests);
                reqsEl.title = `${formatExactNumber(reconciled.requests)} requests`;
            }
            if (costEl) {
                costEl.textContent = formatUsd(fin.cost);
                costEl.title = `$${fin.cost.toFixed(6)}`;
            }
            if (savedEl) {
                if (fin.cacheSavings > 0.0001) {
                    savedEl.style.display = 'inline-block';
                    savedEl.textContent = `Saved ${formatUsd(fin.cacheSavings)}`;
                    savedEl.title = `Prompt cache saved $${fin.cacheSavings.toFixed(6)}`;
                } else {
                    savedEl.style.display = 'none';
                }
            }
            if (bdEl) {
                const bdHtml = renderPeriodBreakdownHtml(data, settings);
                if (bdHtml) {
                    bdEl.style.display = 'flex';
                    bdEl.innerHTML = bdHtml;
                } else {
                    bdEl.style.display = 'none';
                    bdEl.innerHTML = '';
                }
            }
        }

        const emptyHint = q(root, 'periods-empty-hint');
        if (emptyHint) {
            emptyHint.style.display = visibleCount === 0 ? 'block' : 'none';
        }
    }

    function updatePeakBanner(root) {
        const banner = q(root, 'peak-banner');
        if (!banner) return;

        const sourceInfo = controller.getActiveSourceInfo();
        const stats = controller.getStats();
        const settings = controller.getSettings();
        const dsSettings = settings.providerSettings?.deepseek || {};
        const peak = getDeepSeekPeakStatus(new Date(), settings.holidayCache, {
            ...dsSettings,
            timeFormat: settings.display?.timeFormat || '12h',
        });

        if (!shouldDisplayDeepSeekBanner(sourceInfo, stats, {
            bannerMode: dsSettings.bannerMode,
            peakStatus: peak,
        })) {
            banner.style.display = 'none';
            banner.classList.remove('is-peak', 'is-offpeak', 'is-exception');
            return;
        }

        const isException = peak.promoActive || peak.reason === 'holiday';

        banner.style.display = 'flex';
        banner.classList.toggle('is-peak', peak.isPeak);
        banner.classList.toggle('is-offpeak', !peak.isPeak && !isException);
        banner.classList.toggle('is-exception', isException);

        let pillText = '<i class="fa-solid fa-circle-check"></i> DeepSeek &middot; Normal Pricing';
        let detailText = `Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;

        if (peak.isPeak) {
            pillText = '<i class="fa-solid fa-triangle-exclamation"></i> DeepSeek &middot; Peak Surcharge (2&times; Tax)';
            detailText = `Normal pricing in <b>${escapeHtml(peak.countdown)}</b>`;
        } else if (peak.promoActive) {
            pillText = '<i class="fa-solid fa-circle-check"></i> DeepSeek &middot; Peak Disabled';
            detailText = escapeHtml(peak.exceptionMessage || 'Peak surcharge manually disabled.');
        } else if (peak.reason === 'holiday') {
            pillText = `<i class="fa-solid fa-circle-check"></i> DeepSeek &middot; ${escapeHtml(peak.holidayName || 'Chinese Holiday')}`;
            detailText = `${escapeHtml(peak.exceptionMessage || 'Peak pricing suspended today.')} &middot; Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;
        } else if (peak.reason === 'weekend') {
            detailText = `Weekend &middot; Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;
        }

        banner.innerHTML = `
            <div class="tut-peak-top">
                <span class="tut-peak-pill">${pillText}</span>
                <span class="tut-peak-countdown">${detailText}</span>
            </div>
            <div class="tut-peak-schedule">
                <span class="tut-peak-schedule-label">Peak Pricing (local):</span> ${escapeHtml(peak.localScheduleText)}
            </div>
        `;
    }

    function renderChartForInstance(instance) {
        const { root } = instance;
        const chartCard = q(root, 'chart-card');
        const settings = controller.getSettings();
        const showChart = settings.display?.showChart !== false;
        if (chartCard) {
            chartCard.style.display = showChart ? 'flex' : 'none';
        }
        if (!showChart) {
            hideDayTooltip();
            return;
        }

        const canvas = q(root, 'chart-canvas');
        const legendEl = q(root, 'chart-legend');
        const hatchLegendEl = q(root, 'chart-hatch-legend');
        if (!canvas) return;

        const metric = settings.options?.chartMetric === 'cost' ? 'cost' : 'tokens';
        const range = Number(settings.options?.chartRange) || 30;
        const isCurrency = metric === 'cost';

        root.querySelectorAll('[data-tut-metric]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tut-metric') === metric);
        });
        root.querySelectorAll('[data-tut-range]').forEach(btn => {
            btn.classList.toggle('active', Number(btn.getAttribute('data-tut-range')) === range);
        });

        const { points, legendModels, hasPeakSegments, hasFlexSegments, isHourly } = computeChartSeries(range);

        const hatchHtml = buildChartHatchLegendHtml({ hasPeakSegments, hasFlexSegments });
        if (hatchLegendEl) {
            if (hatchHtml) {
                hatchLegendEl.style.display = 'inline-flex';
                hatchLegendEl.innerHTML = hatchHtml;
            } else {
                hatchLegendEl.style.display = 'none';
                hatchLegendEl.innerHTML = '';
            }
        }

        if (legendEl) {
            if (legendModels.length === 0) {
                legendEl.style.display = 'none';
                legendEl.innerHTML = '';
            } else {
                legendEl.style.display = 'flex';
                const pillsHtml = legendModels.map((modelKey) => {
                    const parsed = parseModelKey(modelKey);
                    const color = controller.getModelColor(modelKey);
                    const muted = hiddenModels.has(modelKey);
                    return `
                        <button type="button" class="tut-legend-pill ${muted ? 'is-muted' : ''}" data-tut-legend-key="${escapeHtml(modelKey)}" title="Click to toggle ${escapeHtml(parsed.displayLabel)}">
                            <span class="tut-legend-swatch" style="background:${escapeHtml(color)};"></span>
                            <span class="tut-legend-source">${escapeHtml(parsed.sourceLabel)}</span>
                            <span class="tut-legend-name">${escapeHtml(parsed.modelId)}</span>
                        </button>
                    `;
                }).join('');
                legendEl.innerHTML = pillsHtml;

                legendEl.querySelectorAll('[data-tut-legend-key]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const key = btn.getAttribute('data-tut-legend-key');
                        if (!key) return;
                        if (hiddenModels.has(key)) hiddenModels.delete(key);
                        else hiddenModels.add(key);
                        highlightedModel = null;
                        refreshAllCharts();
                    });
                    btn.addEventListener('mouseenter', () => {
                        highlightedModel = btn.getAttribute('data-tut-legend-key');
                        applySeriesHighlight(root);
                    });
                    btn.addEventListener('mouseleave', () => {
                        highlightedModel = null;
                        applySeriesHighlight(root);
                    });
                });
            }
        }

        const rect = canvas.getBoundingClientRect();
        const liveW = Math.round(rect.width || 0);
        const liveH = Math.round(rect.height || 0);

        if (liveW > 10 && liveH > 10) {
            instance.lastKnownWidth = liveW;
            instance.lastKnownHeight = liveH;
            controller.saveChartWidth?.(instance.mode, liveW);
        }

        const savedW = controller.getSavedChartWidth?.(instance.mode) || 0;
        const width = liveW > 10 ? liveW : (instance.lastKnownWidth || savedW || 0);
        const height = liveH > 10 ? liveH : (instance.lastKnownHeight || 240);

        if (width <= 10 || height <= 10) {
            instance.renderedWidth = 0;
            return;
        }

        instance.renderedWidth = liveW > 10 ? width : 0;
        canvas.innerHTML = '';

        const margin = { top: 10, right: 10, bottom: 26, left: isCurrency ? 52 : 50 };
        const chartW = Math.max(40, width - margin.left - margin.right);
        const chartH = Math.max(40, height - margin.top - margin.bottom);

        const maxVal = Math.max(...points.map(p => (isCurrency ? p.visibleCost : p.visibleTokens)), 0);
        const { step, niceMax } = computeNiceScale(maxVal, isCurrency);

        const svg = createSvgElement('svg', {
            width,
            height,
            viewBox: `0 0 ${width} ${height}`,
        });

        const defs = createSvgElement('defs');
        const createdPatterns = new Set();
        const ensureHatchPattern = (color, hatchType) => {
            const safeHex = String(color || '#4f8ff7').replace(/[^a-zA-Z0-9]/g, '');
            const stripeColor = hatchType === 'flex' ? '#22c55e' : '#fbbf24';
            const patternId = `tut-${hatchType}-hatch-${instance.mode}-${safeHex}`;
            if (!createdPatterns.has(patternId)) {
                createdPatterns.add(patternId);
                const pattern = createSvgElement('pattern', {
                    id: patternId,
                    width: '6',
                    height: '6',
                    patternUnits: 'userSpaceOnUse',
                    patternTransform: 'rotate(45)',
                });
                pattern.appendChild(createSvgElement('rect', {
                    width: '6',
                    height: '6',
                    fill: color,
                    'fill-opacity': '0.84',
                }));
                pattern.appendChild(createSvgElement('line', {
                    x1: '0',
                    y1: '0',
                    x2: '0',
                    y2: '6',
                    stroke: stripeColor,
                    'stroke-width': '2.1',
                    'stroke-opacity': '0.94',
                }));
                defs.appendChild(pattern);
            }
            return patternId;
        };

        const cursorGroup = createSvgElement('g', { class: 'tut-cursors' });
        const gridGroup = createSvgElement('g', { class: 'tut-grid' });
        const barGroup = createSvgElement('g', { class: 'tut-bars' });
        const labelGroup = createSvgElement('g', { class: 'tut-labels' });

        svg.appendChild(defs);
        svg.appendChild(cursorGroup);
        svg.appendChild(gridGroup);
        svg.appendChild(barGroup);
        svg.appendChild(labelGroup);

        for (let val = 0; val <= niceMax + step * 0.001; val += step) {
            const clampedVal = Math.min(val, niceMax);
            const y = margin.top + (chartH - (clampedVal / niceMax) * chartH);
            gridGroup.appendChild(createSvgElement('line', {
                x1: margin.left,
                y1: y,
                x2: width - margin.right,
                y2: y,
                stroke: 'var(--SmartThemeBorderColor)',
                'stroke-opacity': '0.45',
                'stroke-width': '1',
                'stroke-dasharray': '3 4',
            }));

            const tickLabel = createSvgElement('text', {
                x: margin.left - 8,
                y: y + 4,
                'text-anchor': 'end',
                fill: 'var(--SmartThemeBodyColor)',
                opacity: '0.75',
                'font-size': '12',
                'font-family': 'ui-sans-serif, system-ui, sans-serif',
                style: 'font-variant-numeric: tabular-nums;',
            });
            tickLabel.textContent = isCurrency ? formatUsdAxis(clampedVal) : formatCompactNumber(clampedVal);
            labelGroup.appendChild(tickLabel);
        }

        const slotW = chartW / points.length;
        const barW = Math.min(36, Math.max(2, slotW * 0.76));
        const gap = slotW - barW;
        const labelStep = isHourly
            ? 4
            : (range >= 365 ? 30 : range >= 90 ? 7 : range >= 30 ? 3 : 1);

        points.forEach((pt, idx) => {
            const slotX = margin.left + idx * slotW;
            const barX = slotX + gap / 2;
            const val = isCurrency ? pt.visibleCost : pt.visibleTokens;
            let barH = val > 0 ? (val / niceMax) * chartH : 0;
            if (val > 0 && barH < 2) barH = 2;
            const barY = margin.top + (chartH - barH);

            const cursor = createSvgElement('rect', {
                x: slotX,
                y: margin.top,
                width: slotW,
                height: chartH,
                fill: 'transparent',
                opacity: '0.12',
                class: 'tut-cursor-rect',
                style: 'cursor: pointer;',
            });
            cursor.addEventListener('mouseenter', () => {
                cursor.setAttribute('fill', 'var(--SmartThemeBodyColor)');
                showDayTooltip(pt, controller, hiddenModels);
            });
            cursor.addEventListener('mousemove', moveDayTooltip);
            cursor.addEventListener('mouseleave', () => {
                cursor.setAttribute('fill', 'transparent');
                hideDayTooltip();
            });
            cursorGroup.appendChild(cursor);

            if (barH > 0) {
                if (pt.segments.length > 0) {
                    const sorted = [...pt.segments].sort((a, b) => {
                        const modelCmp = isCurrency
                            ? (b.modelTotalCost - a.modelTotalCost)
                            : (b.modelTotalTokens - a.modelTotalTokens);
                        if (modelCmp !== 0) return modelCmp;
                        if (a.modelKey !== b.modelKey) return a.modelKey.localeCompare(b.modelKey);
                        const hatchOrder = { flex: 1, peak: 2 };
                        return (hatchOrder[a.hatchType] || 0) - (hatchOrder[b.hatchType] || 0);
                    }).filter(seg => (isCurrency ? seg.cost : seg.tokens) > 0);

                    let cumY = barY + barH;
                    const r = Math.min(3, barW / 4);

                    for (let sIdx = 0; sIdx < sorted.length; sIdx++) {
                        const seg = sorted[sIdx];
                        const segVal = isCurrency ? seg.cost : seg.tokens;
                        if (segVal <= 0 || val <= 0) continue;
                        const segH = (segVal / val) * barH;
                        const segY = cumY - segH;
                        const isTop = sIdx === sorted.length - 1;
                        let pathD;
                        if (segH < r * 2 || !isTop) {
                            pathD = `M ${barX},${cumY} v-${segH} h${barW} v${segH} z`;
                        } else {
                            pathD = `M ${barX},${cumY} v-${segH - r} a${r},${r} 0 0 1 ${r},-${r} h${barW - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${segH - r} z`;
                        }

                        const fillVal = seg.hatchType
                            ? `url(#${ensureHatchPattern(seg.color, seg.hatchType)})`
                            : seg.color;
                        const attrs = {
                            d: pathD,
                            fill: fillVal,
                            'data-tut-bar-model': seg.modelKey,
                            'pointer-events': 'none',
                            'shape-rendering': 'geometricPrecision',
                        };
                        if (seg.hatchType === 'peak') {
                            attrs.stroke = 'rgba(251, 191, 36, 0.8)';
                            attrs['stroke-width'] = '0.6';
                        } else if (seg.hatchType === 'flex') {
                            attrs.stroke = 'rgba(34, 197, 94, 0.85)';
                            attrs['stroke-width'] = '0.6';
                        }

                        barGroup.appendChild(createSvgElement('path', attrs));
                        cumY = segY;
                    }
                } else {
                    barGroup.appendChild(createSvgElement('rect', {
                        x: barX,
                        y: barY,
                        width: barW,
                        height: barH,
                        rx: Math.min(3, barW / 4),
                        fill: 'var(--SmartThemeQuoteColor, #4f8ff7)',
                        'pointer-events': 'none',
                    }));
                }
            }

            const shouldShowTick = isHourly
                ? (idx % labelStep === 0 || idx === points.length - 1)
                : (idx % labelStep === 0);
            if (shouldShowTick) {
                const xText = createSvgElement('text', {
                    x: barX + barW / 2,
                    y: height - 6,
                    'text-anchor': 'middle',
                    fill: 'var(--SmartThemeBodyColor)',
                    opacity: '0.68',
                    'font-size': '11.5',
                    'font-family': 'ui-sans-serif, system-ui, sans-serif',
                });
                xText.textContent = pt.displayDate;
                labelGroup.appendChild(xText);
            }
        });

        canvas.appendChild(svg);
        applySeriesHighlight(root);
    }

    function applySeriesHighlight(root) {
        root.querySelectorAll('[data-tut-bar-model]').forEach((el) => {
            if (!highlightedModel) {
                el.setAttribute('opacity', '1');
            } else {
                const match = el.getAttribute('data-tut-bar-model') === highlightedModel;
                el.setAttribute('opacity', match ? '1' : '0.22');
            }
        });
    }

    function renderProviderGroupingControls(root) {
        const listEl = q(root, 'provider-grouping-list');
        if (!listEl) return;

        const stats = controller.getStats();
        const settings = controller.getSettings();
        const groupingMap = settings.display?.providerGrouping || {};

        const providerMap = new Map();
        for (const key of Object.keys(stats.byModel || {})) {
            const parsed = parseModelKey(key);
            if (!providerMap.has(parsed.source)) {
                providerMap.set(parsed.source, parsed.sourceLabel);
            }
        }

        const providers = Array.from(providerMap.entries()).sort((a, b) => a[1].localeCompare(b[1]));
        if (providers.length === 0) {
            listEl.innerHTML = '<div class="tut-control-desc">No tracked providers yet.</div>';
            return;
        }

        const currentSources = Array.from(listEl.querySelectorAll('[data-tut-group-source]'))
            .map(el => el.getAttribute('data-tut-group-source'));
        const sameProviders = currentSources.length === providers.length &&
            currentSources.every((s, idx) => s === providers[idx][0]);

        if (!sameProviders) {
            listEl.innerHTML = providers.map(([source, label]) => `
                <div class="tut-grouping-row" data-tut-group-source="${escapeHtml(source)}">
                    <span class="tut-grouping-label">${escapeHtml(label)}</span>
                    <div class="tut-segmented tut-segmented-xs" role="group">
                        <button type="button" class="tut-seg-btn" data-tut-group-mode="model">Model</button>
                        <button type="button" class="tut-seg-btn" data-tut-group-mode="provider">Provider</button>
                    </div>
                </div>
            `).join('');

            listEl.querySelectorAll('[data-tut-group-source]').forEach((row) => {
                const source = row.getAttribute('data-tut-group-source');
                row.querySelectorAll('[data-tut-group-mode]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const mode = btn.getAttribute('data-tut-group-mode') === 'provider' ? 'provider' : 'model';
                        controller.setProviderGrouping(source, mode);
                        refreshAllInstances({ skipConfigRebuild: true });
                    });
                });
            });
        }

        listEl.querySelectorAll('[data-tut-group-source]').forEach((row) => {
            const source = row.getAttribute('data-tut-group-source');
            const activeMode = groupingMap[source] === 'provider' ? 'provider' : 'model';
            row.querySelectorAll('[data-tut-group-mode]').forEach((btn) => {
                btn.classList.toggle('active', btn.getAttribute('data-tut-group-mode') === activeMode);
            });
        });
    }

    function clearPendingQuotaTimers(targetSource = null, targetField = null) {
        for (const inst of instances) {
            if (!inst.pendingQuotaCommits) continue;
            for (const [key, entry] of inst.pendingQuotaCommits.entries()) {
                const matchSource = !targetSource || key.startsWith(`${targetSource}:`);
                const matchField = !targetField || key === `${targetSource}:${targetField}`;
                if (matchSource && matchField) {
                    clearTimeout(entry.timer);
                    inst.pendingQuotaCommits.delete(key);
                }
            }
        }
    }

    function flushPendingQuotaTimers(instance) {
        if (!instance?.pendingQuotaCommits) return;
        for (const [key, entry] of Array.from(instance.pendingQuotaCommits.entries())) {
            clearTimeout(entry.timer);
            instance.pendingQuotaCommits.delete(key);
            entry.commit();
        }
    }

    function clearQuotaDeleteCountdown(instance, source) {
        const entry = instance?.quotaDeleteCountdowns?.get(source);
        if (!entry) return;
        instance.quotaDeleteCountdowns.delete(source);
        entry.detachListeners?.();
        entry.countdown?.cancel();
    }

    function clearAllQuotaDeleteCountdowns(instance) {
        if (!instance?.quotaDeleteCountdowns) return;
        for (const source of Array.from(instance.quotaDeleteCountdowns.keys())) {
            clearQuotaDeleteCountdown(instance, source);
        }
    }

    function wireQuotaNumericField(instance, container, source, fieldName, isInt = false) {
        const input = container.querySelector(`[data-tut-quota-field="${fieldName}"]`);
        if (!input) return;
        const timerKey = `${source}:${fieldName}`;
        const commit = () => {
            const raw = input.value.trim();
            const num = isInt ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
            controller.updateProviderQuotaConfig(source, {
                [fieldName]: raw !== '' && Number.isFinite(num) && num > 0 ? num : null,
            });
            refreshAllInstances({ skipConfigRebuild: true });
        };

        input.addEventListener('input', () => {
            const existing = instance.pendingQuotaCommits.get(timerKey);
            if (existing) clearTimeout(existing.timer);
            const timer = setTimeout(() => {
                instance.pendingQuotaCommits.delete(timerKey);
                commit();
            }, 250);
            instance.pendingQuotaCommits.set(timerKey, { timer, commit });
        });

        input.addEventListener('change', () => {
            const existing = instance.pendingQuotaCommits.get(timerKey);
            if (existing) {
                clearTimeout(existing.timer);
                instance.pendingQuotaCommits.delete(timerKey);
            }
            commit();
        });
    }

    function wireQuotaSelectField(container, source, fieldName, parseVal = v => v, onBeforeCommit = null) {
        const sel = container.querySelector(`[data-tut-quota-field="${fieldName}"]`);
        if (!sel) return;
        sel.addEventListener('change', () => {
            onBeforeCommit?.(sel.value);
            controller.updateProviderQuotaConfig(source, { [fieldName]: parseVal(sel.value) });
            refreshAllInstances({ skipConfigRebuild: true });
        });
    }

    function parseQuotaWeekdayValue(val) {
        const num = Number.parseInt(val, 10);
        return Number.isInteger(num) && num >= 0 && num <= 6 ? num : 1;
    }

    function bindQuotaWindowCellEvents(instance, winCell, source, kindKey) {
        if (!winCell) return;
        const isSpend = kindKey === 'spend';
        wireQuotaNumericField(instance, winCell, source, isSpend ? 'spendWindowValue' : 'requestWindowValue', false);
        wireQuotaSelectField(winCell, source, isSpend ? 'spendWindowTz' : 'requestWindowTz');
        wireQuotaSelectField(
            winCell,
            source,
            isSpend ? 'spendResetWeekday' : 'requestResetWeekday',
            parseQuotaWeekdayValue,
        );
    }

    function startQuotaDeleteCountdown(instance, row, source, triggerEvent) {
        const wrap = row.querySelector(`[data-tut-quota-remove-wrap="${source}"]`);
        const removeBtn = row.querySelector('[data-tut-quota-remove]');
        const confirmBar = row.querySelector(`[data-tut-quota-confirm-bar="${source}"]`);
        const confirmBtn = row.querySelector(`[data-tut-quota-confirm="${source}"]`);
        if (!wrap || !removeBtn || !confirmBar || !confirmBtn) return;

        for (const otherSrc of Array.from(instance.quotaDeleteCountdowns.keys())) {
            if (otherSrc !== source) {
                clearQuotaDeleteCountdown(instance, otherSrc);
            }
        }
        if (instance.quotaDeleteCountdowns.has(source)) {
            return;
        }

        let detached = false;
        const onDocKeydown = (e) => {
            if (e.key === 'Escape') {
                entry.countdown.cancel();
            }
        };
        const onDocClickAway = (e) => {
            if (e === triggerEvent) return;
            if (!wrap.contains(e.target)) {
                entry.countdown.cancel();
            }
        };
        const detachListeners = () => {
            if (detached) return;
            detached = true;
            document.removeEventListener('keydown', onDocKeydown);
            document.removeEventListener('click', onDocClickAway, true);
        };

        const countdown = createResetAllCountdown({
            durationSec: 3,
            onStateChange: (st) => {
                removeBtn.style.display = st.active ? 'none' : 'inline-flex';
                confirmBar.style.display = st.active ? 'inline-flex' : 'none';
                if (st.active) {
                    confirmBtn.disabled = !st.ready;
                    confirmBtn.textContent = st.ready ? 'Confirm' : `${st.remaining}s`;
                } else {
                    detachListeners();
                    if (instance.quotaDeleteCountdowns.get(source)?.countdown === countdown) {
                        instance.quotaDeleteCountdowns.delete(source);
                    }
                }
            },
            onConfirm: () => {
                clearPendingQuotaTimers(source);
                detachListeners();
                instance.quotaDeleteCountdowns.delete(source);
                controller.updateProviderQuotaConfig(source, { ...createDefaultProviderQuotaConfig(), enabled: false });
                refreshAllInstances({ skipConfigRebuild: true });
            },
        });

        const entry = { countdown, detachListeners };
        instance.quotaDeleteCountdowns.set(source, entry);
        document.addEventListener('keydown', onDocKeydown);
        document.addEventListener('click', onDocClickAway, true);
        countdown.start();
    }

    function bindQuotaTableEvents(instance, tableWrap) {
        tableWrap.querySelectorAll('[data-tut-quota-row]').forEach((row) => {
            const source = row.getAttribute('data-tut-quota-row');
            if (!source) return;

            const removeBtn = row.querySelector('[data-tut-quota-remove]');
            const confirmBtn = row.querySelector('[data-tut-quota-confirm]');
            const cancelBtn = row.querySelector('[data-tut-quota-cancel]');

            if (removeBtn) {
                removeBtn.addEventListener('click', (e) => {
                    flushPendingQuotaTimers(instance);
                    const currentCfg = controller.getProviderQuotaConfig(source);
                    if (!hasPopulatedQuotaFields(currentCfg)) {
                        clearPendingQuotaTimers(source);
                        clearQuotaDeleteCountdown(instance, source);
                        controller.updateProviderQuotaConfig(source, { ...createDefaultProviderQuotaConfig(), enabled: false });
                        refreshAllInstances({ skipConfigRebuild: true });
                        return;
                    }
                    startQuotaDeleteCountdown(instance, row, source, e);
                });
            }

            if (confirmBtn) {
                confirmBtn.addEventListener('click', () => {
                    instance.quotaDeleteCountdowns.get(source)?.countdown?.confirm();
                });
            }

            if (cancelBtn) {
                cancelBtn.addEventListener('click', () => {
                    clearQuotaDeleteCountdown(instance, source);
                });
            }

            wireQuotaNumericField(instance, row, source, 'spendLimitUsd', false);
            wireQuotaNumericField(instance, row, source, 'requestLimit', true);

            const spendWinCell = row.querySelector('[data-tut-quota-win-cell="spend"]');
            const reqWinCell = row.querySelector('[data-tut-quota-win-cell="requests"]');
            bindQuotaWindowCellEvents(instance, spendWinCell, source, 'spend');
            bindQuotaWindowCellEvents(instance, reqWinCell, source, 'requests');

            wireQuotaSelectField(row, source, 'spendWindowMode', v => normalizeUiQuotaMode(v), () => {
                clearPendingQuotaTimers(source, 'spendWindowValue');
            });
            wireQuotaSelectField(row, source, 'requestWindowMode', v => normalizeUiQuotaMode(v), () => {
                clearPendingQuotaTimers(source, 'requestWindowValue');
            });
            wireQuotaSelectField(row, source, 'alertStartPct', v => Number(v) || 75);
        });
    }

    function syncQuotaTableRows(instance, tableWrap, enabledEntries) {
        const rowBySource = new Map();
        tableWrap.querySelectorAll('[data-tut-quota-row]').forEach((row) => {
            const src = row.getAttribute('data-tut-quota-row');
            if (src) rowBySource.set(src, row);
        });

        for (const { source, label, config } of enabledEntries) {
            const row = rowBySource.get(source);
            if (!row) continue;

            const syncValue = (field, nextVal) => {
                const el = row.querySelector(`[data-tut-quota-field="${field}"]`);
                if (el && document.activeElement !== el) {
                    el.value = nextVal;
                }
            };

            const syncWindowCell = (kindKey, mode, value, tz, weekday) => {
                const winCell = row.querySelector(`[data-tut-quota-win-cell="${kindKey}"]`);
                if (!winCell) return;
                const normMode = normalizeUiQuotaMode(mode);
                const nextKind = getQuotaWindowKind(normMode);
                const currentKind = winCell.getAttribute('data-tut-quota-win-kind');
                const safeLabel = label || row.getAttribute('data-tut-quota-label') || getProviderDisplayLabel(source);
                const cfgSlice = kindKey === 'spend'
                    ? { spendWindowMode: normMode, spendWindowValue: value, spendWindowTz: tz, spendResetWeekday: weekday }
                    : { requestWindowMode: normMode, requestWindowValue: value, requestWindowTz: tz, requestResetWeekday: weekday };

                if (currentKind !== nextKind) {
                    winCell.setAttribute('data-tut-quota-win-kind', nextKind);
                    winCell.innerHTML = buildQuotaWindowCellHtml(kindKey, safeLabel, cfgSlice);
                    bindQuotaWindowCellEvents(instance, winCell, source, kindKey);
                    return;
                }

                if (nextKind === 'rolling') {
                    const valueField = kindKey === 'spend' ? 'spendWindowValue' : 'requestWindowValue';
                    syncValue(valueField, Number(value) > 0 ? String(value) : '');
                } else {
                    const tzField = kindKey === 'spend' ? 'spendWindowTz' : 'requestWindowTz';
                    syncValue(tzField, tz || 'UTC');
                    if (nextKind === 'weekly') {
                        const wdField = kindKey === 'spend' ? 'spendResetWeekday' : 'requestResetWeekday';
                        syncValue(wdField, String(weekday ?? 1));
                    }
                }
            };

            syncValue('spendLimitUsd', config.spendLimitUsd > 0 ? String(config.spendLimitUsd) : '');
            syncWindowCell(
                'spend',
                config.spendWindowMode,
                config.spendWindowValue,
                config.spendWindowTz,
                config.spendResetWeekday,
            );
            syncValue('spendWindowMode', normalizeUiQuotaMode(config.spendWindowMode));

            syncValue('requestLimit', config.requestLimit > 0 ? String(config.requestLimit) : '');
            syncWindowCell(
                'requests',
                config.requestWindowMode,
                config.requestWindowValue,
                config.requestWindowTz,
                config.requestResetWeekday,
            );
            syncValue('requestWindowMode', normalizeUiQuotaMode(config.requestWindowMode));

            syncValue('alertStartPct', String(config.alertStartPct || 75));
        }
    }

    function updateQuotaControls(instance, stats, settings) {
        const { root } = instance;
        const providerSel = q(root, 'quota-provider-select');
        const addBtn = q(root, 'quota-add-btn');
        const tableWrap = q(root, 'quota-table-wrap');

        const providers = getAvailableQuotaProviders(stats, settings);
        const enabledEntries = getEnabledProviderQuotas(settings.providerQuotas);
        const enabledSet = new Set(enabledEntries.map(e => e.source));

        if (providerSel) {
            const currentValue = providerSel.value;
            const existingOptions = Array.from(providerSel.options);
            const listChanged =
                existingOptions.length !== providers.length ||
                existingOptions.some((opt, idx) =>
                    opt.value !== providers[idx].source ||
                    opt.textContent !== providers[idx].label,
                );

            if (listChanged && document.activeElement !== providerSel) {
                providerSel.innerHTML = buildQuotaProviderOptionsHtml(providers, enabledSet);
            } else {
                for (const opt of providerSel.options) {
                    opt.disabled = enabledSet.has(opt.value);
                }
            }

            const firstAvailable = providers.find(p => !enabledSet.has(p.source));
            if (currentValue && providers.some(p => p.source === currentValue) && !enabledSet.has(currentValue)) {
                providerSel.value = currentValue;
            } else if (firstAvailable) {
                providerSel.value = firstAvailable.source;
            }

            if (addBtn) {
                addBtn.disabled = !firstAvailable;
            }
        }

        if (!tableWrap) return;

        const currentRowSources = Array.from(tableWrap.querySelectorAll('[data-tut-quota-row]'))
            .map(el => el.getAttribute('data-tut-quota-row'));
        const nextSources = enabledEntries.map(e => e.source);
        const sameRows = currentRowSources.length === nextSources.length &&
            currentRowSources.every((src, idx) => src === nextSources[idx]);
        const hasEmptyState = Boolean(tableWrap.querySelector('[data-tut="quota-empty-state"]'));
        const needsTableRebuild = nextSources.length === 0 ? !hasEmptyState : !sameRows;

        if (needsTableRebuild) {
            clearAllQuotaDeleteCountdowns(instance);
            tableWrap.innerHTML = buildQuotaTableHtml(enabledEntries);
            bindQuotaTableEvents(instance, tableWrap);
        } else if (nextSources.length > 0) {
            syncQuotaTableRows(instance, tableWrap, enabledEntries);
        }
    }

    function updateCostTablesQuotaStatus(root, settings) {
        const statusEl = q(root, 'cost-tables-quota-status');
        if (!statusEl) return;

        const snapshots = typeof controller.getAllEnabledQuotaSnapshots === 'function'
            ? controller.getAllEnabledQuotaSnapshots()
            : getAllEnabledQuotaSnapshots(settings);

        const html = buildCostTablesQuotaStatusHtml(snapshots);
        if (!html) {
            statusEl.style.display = 'none';
            statusEl.innerHTML = '';
            return;
        }
        statusEl.style.display = 'flex';
        statusEl.innerHTML = html;
    }

    function createModelConfigRowElement(modelKey, settings) {
        const parsed = parseModelKey(modelKey);
        const color = controller.getModelColor(modelKey);
        const priceInfo = resolveCompositePrice(modelKey, settings);
        const isDeepSeek = parsed.source === 'deepseek';
        const isOpenRouter = parsed.source === 'openrouter';

        const row = document.createElement('div');
        row.className = 'tut-provider-model-row';
        row.setAttribute('data-tut-config-key', modelKey);

        const peakInputsHtml = isDeepSeek
            ? `
                <div class="tut-peak-subrow">
                    <div class="tut-peak-subrow-head">
                        <span>Peak Pricing</span>
                        <span class="tut-peak-rate-mode" data-tut-peak-mode-label></span>
                        <button type="button" class="tut-peak-reset-btn" data-tut-peak-reset title="Restore auto-calculated 2x peak rates" style="display:none;">
                            Reset 2&times;
                        </button>
                    </div>
                    <div class="tut-config-inputs">
                        <div class="tut-price-field">
                            <label title="DeepSeek Peak input rate per 1M tokens (auto 2x Normal Input unless edited)">Peak Input</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-peak-in step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.peakIn))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="DeepSeek Peak cache hit rate per 1M tokens (auto 2x Cache Hit unless edited)">Peak Cache Hit</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-peak-cache step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.peakCacheRead))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="DeepSeek Peak output rate per 1M tokens (auto 2x Normal Output unless edited)">Peak Output</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-peak-out step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.peakOut))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                    </div>
                </div>
            `
            : '';

        const flexInputsHtml = isOpenRouter
            ? `
                <div class="tut-flex-subrow" data-tut-flex-subrow style="display:${settings.options?.openRouterFlex ? 'flex' : 'none'};">
                    <div class="tut-flex-subrow-head">
                        <span>Flex Pricing</span>
                        <span class="tut-flex-rate-mode" data-tut-flex-mode-label></span>
                        <button type="button" class="tut-flex-reset-btn" data-tut-flex-reset title="Restore auto-synced Flex rates" style="display:none;">
                            Reset Auto
                        </button>
                    </div>
                    <div class="tut-config-inputs">
                        <div class="tut-price-field">
                            <label title="OpenRouter Flex input rate per 1M tokens">Flex Input</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-flex-in step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.flexIn))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="OpenRouter Flex cache hit rate per 1M tokens">Flex Cache Hit</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-flex-cache step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.flexCacheRead))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="OpenRouter Flex output rate per 1M tokens">Flex Output</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-flex-out step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.flexOut))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                    </div>
                </div>
            `
            : '';

        row.innerHTML = `
            <div class="tut-config-head">
                <input type="color" class="tut-color-picker" value="${escapeHtml(color)}" title="Bar color for ${escapeHtml(parsed.displayLabel)}">
                <span class="tut-config-model" title="${escapeHtml(parsed.modelId)}">${escapeHtml(parsed.modelId)}</span>
                <span class="tut-price-tag ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-tag style="display:none;"></span>
                <button type="button" class="tut-lock-btn ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-lock title=""></button>
            </div>
            <div class="tut-config-inputs">
                <div class="tut-price-field">
                    <label title="${isDeepSeek ? 'Normal (1x) input rate per 1M tokens' : 'Uncached input rate per 1M tokens'}">
                        ${isDeepSeek ? 'Normal Input' : 'Uncached Input'}
                    </label>
                    <div class="tut-price-input-box">
                        <span class="tut-price-prefix" aria-hidden="true">$</span>
                        <input type="number" data-tut-pin step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.in))}">
                        <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                    </div>
                </div>
                <div class="tut-price-field">
                    <label title="Prompt cache read / hit rate per 1M tokens">Cache Hit</label>
                    <div class="tut-price-input-box">
                        <span class="tut-price-prefix" aria-hidden="true">$</span>
                        <input type="number" data-tut-pcache step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.cacheRead))}">
                        <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                    </div>
                </div>
                <div class="tut-price-field">
                    <label title="${isDeepSeek ? 'Normal (1x) output rate per 1M tokens' : 'Output rate per 1M tokens'}">
                        ${isDeepSeek ? 'Normal Output' : 'Output'}
                    </label>
                    <div class="tut-price-input-box">
                        <span class="tut-price-prefix" aria-hidden="true">$</span>
                        <input type="number" data-tut-pout step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.out))}">
                        <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                    </div>
                </div>
            </div>
            ${peakInputsHtml}
            ${flexInputsHtml}
        `;

        const colorInput = row.querySelector('.tut-color-picker');
        const inEl = row.querySelector('[data-tut-pin]');
        const cacheEl = row.querySelector('[data-tut-pcache]');
        const outEl = row.querySelector('[data-tut-pout]');
        const lockBtn = row.querySelector('[data-tut-row-lock]');

        colorInput.addEventListener('change', () => {
            controller.setModelColor(modelKey, colorInput.value);
            refreshAllCharts();
            syncConfigRowValues(row, modelKey);
        });

        let debounceTimer = null;
        const commitNormalPrices = () => {
            controller.setManualModelPrice(modelKey, {
                in: inEl.value,
                cacheRead: cacheEl.value,
                out: outEl.value,
            });
            refreshAllInstances({ skipConfigRebuild: false });
        };

        [inEl, cacheEl, outEl].forEach((inp) => {
            inp.addEventListener('input', () => {
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(commitNormalPrices, 350);
            });
        });

        if (isDeepSeek) {
            const pInEl = row.querySelector('[data-tut-peak-in]');
            const pCacheEl = row.querySelector('[data-tut-peak-cache]');
            const pOutEl = row.querySelector('[data-tut-peak-out]');
            const pResetBtn = row.querySelector('[data-tut-peak-reset]');

            let peakDebounce = null;
            const commitPeakPrices = () => {
                controller.setManualPeakPrice(modelKey, {
                    peakIn: pInEl.value,
                    peakCacheRead: pCacheEl.value,
                    peakOut: pOutEl.value,
                });
                refreshAllInstances({ skipConfigRebuild: false });
            };

            [pInEl, pCacheEl, pOutEl].forEach((inp) => {
                inp.addEventListener('input', () => {
                    clearTimeout(peakDebounce);
                    peakDebounce = setTimeout(commitPeakPrices, 350);
                });
            });

            if (pResetBtn) {
                pResetBtn.addEventListener('click', () => {
                    controller.resetManualPeakPrice(modelKey);
                    refreshAllInstances();
                });
            }
        }

        if (isOpenRouter) {
            const fInEl = row.querySelector('[data-tut-flex-in]');
            const fCacheEl = row.querySelector('[data-tut-flex-cache]');
            const fOutEl = row.querySelector('[data-tut-flex-out]');
            const fResetBtn = row.querySelector('[data-tut-flex-reset]');

            let flexDebounce = null;
            const commitFlexPrices = () => {
                controller.setManualFlexPrice(modelKey, {
                    flexIn: fInEl.value,
                    flexCacheRead: fCacheEl.value,
                    flexOut: fOutEl.value,
                });
                refreshAllInstances({ skipConfigRebuild: false });
            };

            [fInEl, fCacheEl, fOutEl].forEach((inp) => {
                inp.addEventListener('input', () => {
                    clearTimeout(flexDebounce);
                    flexDebounce = setTimeout(commitFlexPrices, 350);
                });
            });

            if (fResetBtn) {
                fResetBtn.addEventListener('click', () => {
                    controller.resetManualFlexPrice(modelKey);
                    refreshAllInstances();
                });
            }
        }

        lockBtn.addEventListener('click', () => {
            const current = resolveCompositePrice(modelKey, controller.getSettings());
            if (current.manualLocked) {
                controller.unlockModelPrice(modelKey);
            } else {
                controller.setManualModelPrice(modelKey, {
                    in: inEl.value || 0,
                    cacheRead: cacheEl.value || inEl.value || 0,
                    out: outEl.value || 0,
                });
            }
            refreshAllInstances();
        });

        syncConfigRowValues(row, modelKey);
        return row;
    }

    function renderConfigRows(root) {
        const listEl = q(root, 'config-list');
        if (!listEl) return;

        const stats = controller.getStats();
        const settings = controller.getSettings();
        const rawKeys = Object.keys(stats.byModel || {});

        if (rawKeys.length === 0) {
            listEl.innerHTML = '<div style="font-size:13px;opacity:0.6;padding:10px;text-align:center;">No models tracked yet</div>';
            return;
        }

        const groupsMap = new Map();
        for (const modelKey of rawKeys) {
            const parsed = parseModelKey(modelKey);
            if (!groupsMap.has(parsed.source)) {
                groupsMap.set(parsed.source, {
                    source: parsed.source,
                    sourceLabel: parsed.sourceLabel,
                    keys: [],
                });
            }
            groupsMap.get(parsed.source).keys.push(modelKey);
        }

        const sortedGroups = Array.from(groupsMap.values())
            .sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel));
        const expectedKeys = [];
        for (const grp of sortedGroups) {
            grp.keys.sort((a, b) => parseModelKey(a).modelId.localeCompare(parseModelKey(b).modelId));
            expectedKeys.push(...grp.keys);
        }

        const existingKeys = Array.from(listEl.querySelectorAll('[data-tut-config-key]'))
            .map(el => el.getAttribute('data-tut-config-key'));
        const sameKeyList = existingKeys.length === expectedKeys.length &&
            existingKeys.every((k, i) => k === expectedKeys[i]);

        if (!sameKeyList) {
            listEl.innerHTML = '';
            for (const grp of sortedGroups) {
                const box = document.createElement('div');
                box.className = 'tut-provider-price-box';
                box.setAttribute('data-tut-provider-box', grp.source);

                const head = document.createElement('div');
                head.className = 'tut-provider-price-head';
                head.innerHTML = `
                    <span class="tut-source-badge">${escapeHtml(grp.sourceLabel)}</span>
                    <span class="tut-provider-price-count">${grp.keys.length} ${grp.keys.length === 1 ? 'model' : 'models'}</span>
                `;
                box.appendChild(head);

                const body = document.createElement('div');
                body.className = 'tut-provider-price-models';
                for (const modelKey of grp.keys) {
                    body.appendChild(createModelConfigRowElement(modelKey, settings));
                }
                box.appendChild(body);
                listEl.appendChild(box);
            }
            return;
        }

        listEl.querySelectorAll('[data-tut-config-key]').forEach((row) => {
            const key = row.getAttribute('data-tut-config-key');
            if (!key) return;
            syncConfigRowValues(row, key);
        });
    }

    function syncConfigRowValues(row, modelKey) {
        const settings = controller.getSettings();
        const parsed = parseModelKey(modelKey);
        const priceInfo = resolveCompositePrice(modelKey, settings);
        const colorInput = row.querySelector('.tut-color-picker');
        const tagEl = row.querySelector('[data-tut-row-tag]');
        const lockBtn = row.querySelector('[data-tut-row-lock]');
        const inEl = row.querySelector('[data-tut-pin]');
        const cacheEl = row.querySelector('[data-tut-pcache]');
        const outEl = row.querySelector('[data-tut-pout]');

        if (colorInput && document.activeElement !== colorInput) {
            colorInput.value = controller.getModelColor(modelKey);
        }

        const isDeepSeek = parsed.source === 'deepseek';
        const isOpenRouter = parsed.source === 'openrouter';

        // Only show tag when Locked or Unpriced (no orphaned models.dev / sourceTag badges)
        if (tagEl) {
            tagEl.classList.toggle('is-locked', Boolean(priceInfo.manualLocked));
            if (priceInfo.manualLocked) {
                tagEl.textContent = 'Locked';
                tagEl.style.display = 'inline-block';
            } else if (!priceInfo.resolved) {
                tagEl.textContent = 'Unpriced';
                tagEl.style.display = 'inline-block';
            } else {
                tagEl.textContent = '';
                tagEl.style.display = 'none';
            }
        }

        if (lockBtn) {
            lockBtn.classList.toggle('is-locked', Boolean(priceInfo.manualLocked));
            lockBtn.innerHTML = priceInfo.manualLocked
                ? '<i class="fa-solid fa-lock"></i>'
                : '<i class="fa-solid fa-lock-open"></i>';
            lockBtn.title = priceInfo.manualLocked
                ? 'Locked to manual price (click to unlock & restore auto pricing)'
                : 'Auto-synced price (click to lock current values)';
        }

        if (inEl && document.activeElement !== inEl) {
            inEl.value = formatPriceInputValue(priceInfo.in);
        }
        if (cacheEl && document.activeElement !== cacheEl) {
            cacheEl.value = formatPriceInputValue(priceInfo.cacheRead);
        }
        if (outEl && document.activeElement !== outEl) {
            outEl.value = formatPriceInputValue(priceInfo.out);
        }

        if (isDeepSeek) {
            const pInEl = row.querySelector('[data-tut-peak-in]');
            const pCacheEl = row.querySelector('[data-tut-peak-cache]');
            const pOutEl = row.querySelector('[data-tut-peak-out]');
            const pModeLabel = row.querySelector('[data-tut-peak-mode-label]');
            const pResetBtn = row.querySelector('[data-tut-peak-reset]');

            if (pInEl && document.activeElement !== pInEl) {
                pInEl.value = formatPriceInputValue(priceInfo.peakIn);
            }
            if (pCacheEl && document.activeElement !== pCacheEl) {
                pCacheEl.value = formatPriceInputValue(priceInfo.peakCacheRead);
            }
            if (pOutEl && document.activeElement !== pOutEl) {
                pOutEl.value = formatPriceInputValue(priceInfo.peakOut);
            }
            if (pModeLabel) {
                pModeLabel.textContent = priceInfo.customPeak ? '(custom)' : '(auto 2\u00d7)';
            }
            if (pResetBtn) {
                pResetBtn.style.display = priceInfo.customPeak ? 'inline-flex' : 'none';
            }
        }

        if (isOpenRouter) {
            const flexSubrow = row.querySelector('[data-tut-flex-subrow]');
            const fInEl = row.querySelector('[data-tut-flex-in]');
            const fCacheEl = row.querySelector('[data-tut-flex-cache]');
            const fOutEl = row.querySelector('[data-tut-flex-out]');
            const fModeLabel = row.querySelector('[data-tut-flex-mode-label]');
            const fResetBtn = row.querySelector('[data-tut-flex-reset]');

            if (flexSubrow) {
                flexSubrow.style.display = settings.options?.openRouterFlex ? 'flex' : 'none';
            }
            if (fInEl && document.activeElement !== fInEl) {
                fInEl.value = formatPriceInputValue(priceInfo.flexIn);
            }
            if (fCacheEl && document.activeElement !== fCacheEl) {
                fCacheEl.value = formatPriceInputValue(priceInfo.flexCacheRead);
            }
            if (fOutEl && document.activeElement !== fOutEl) {
                fOutEl.value = formatPriceInputValue(priceInfo.flexOut);
            }
            if (fModeLabel) {
                fModeLabel.textContent = priceInfo.customFlex ? '(custom)' : '(auto)';
            }
            if (fResetBtn) {
                fResetBtn.style.display = priceInfo.customFlex ? 'inline-flex' : 'none';
            }
        }
    }

    function updateInstance(instance, { skipConfigRebuild = false } = {}) {
        const { root } = instance;
        const stats = controller.getStats();
        const costs = controller.getPeriodFinancials();
        const settings = controller.getSettings();
        const ds = settings.display || DEFAULT_DISPLAY_SETTINGS;

        try {
            const rootStyle = getComputedStyle(root);
            const bodyStyle = getComputedStyle(document.body);
            const mainTextColor = rootStyle.getPropertyValue('--SmartThemeBodyColor').trim() ||
                bodyStyle.getPropertyValue('--SmartThemeBodyColor').trim() ||
                bodyStyle.color;
            root.style.setProperty('--tut-reset-all-color', pickAposematicResetColor(mainTextColor));
        } catch {
            root.style.setProperty('--tut-reset-all-color', '#ff4d2e');
        }

        updatePeakBanner(root);
        updateStatCards(root, stats, costs);
        updateCostTablesQuotaStatus(root, settings);
        renderChartForInstance(instance);
        renderProviderGroupingControls(root);
        updateQuotaControls(instance, stats, settings);
        if (!skipConfigRebuild) {
            renderConfigRows(root);
        } else {
            root.querySelectorAll('[data-tut-config-key]').forEach((row) => {
                const key = row.getAttribute('data-tut-config-key');
                if (key) syncConfigRowValues(row, key);
            });
        }

        // Display settings
        const showChartCheck = q(root, 'disp-show-chart');
        if (showChartCheck) showChartCheck.checked = ds.showChart !== false;

        const visiblePeriods = ds.visiblePeriods || DEFAULT_DISPLAY_SETTINGS.visiblePeriods;
        root.querySelectorAll('[data-tut-period-toggle]').forEach((cb) => {
            const key = cb.getAttribute('data-tut-period-toggle');
            cb.checked = Boolean(visiblePeriods[key]);
        });

        const timeFmtSel = q(root, 'disp-time-format');
        if (timeFmtSel) timeFmtSel.value = ds.timeFormat || '12h';

        const monthFmtSel = q(root, 'disp-month-format');
        if (monthFmtSel) monthFmtSel.value = ds.monthFormat || 'short';

        const dateOrderSel = q(root, 'disp-date-order');
        if (dateOrderSel) dateOrderSel.value = ds.dateOrder || 'MDY';

        const showDatesCheck = q(root, 'disp-show-table-dates');
        const tableDateOpts = q(root, 'disp-table-date-options');
        const showDates = ds.showCostTableDates !== false;
        if (showDatesCheck) showDatesCheck.checked = showDates;
        if (tableDateOpts) tableDateOpts.style.display = showDates ? 'grid' : 'none';

        const tableWeekdaySel = q(root, 'disp-table-weekday');
        if (tableWeekdaySel) tableWeekdaySel.value = ds.tableWeekday || 'short';

        const tableStyleSel = q(root, 'disp-table-style');
        if (tableStyleSel) tableStyleSel.value = ds.tableDateStyle || 'human';

        const tableYearSel = q(root, 'disp-table-year');
        if (tableYearSel) tableYearSel.value = ds.tableShowYear ? 'show' : 'hide';

        const wandSel = q(root, 'wand-period-select');
        if (wandSel) wandSel.value = settings.options?.wandCostPeriod || '1d';

        // Provider settings: DeepSeek
        const notifySel = q(root, 'peak-notify-select');
        if (notifySel) notifySel.value = settings.options?.peakNotifyMode || 'window';

        const dsSettings = settings.providerSettings?.deepseek || {};
        const bannerModeSel = q(root, 'opt-deepseek-banner-mode');
        if (bannerModeSel && document.activeElement !== bannerModeSel) {
            bannerModeSel.value = normalizeDeepSeekBannerMode(dsSettings.bannerMode);
        }

        const dsPromoCheck = q(root, 'opt-deepseek-disable-peak');
        const dsPromoEnd = q(root, 'opt-deepseek-promo-end');
        const dsPromoRow = q(root, 'deepseek-promo-row');
        if (dsPromoCheck) dsPromoCheck.checked = Boolean(dsSettings.disablePeakPricing);
        if (dsPromoRow) dsPromoRow.style.display = dsSettings.disablePeakPricing ? 'flex' : 'none';
        if (dsPromoEnd && document.activeElement !== dsPromoEnd) {
            dsPromoEnd.value = dsSettings.promoEndBy || '';
        }

        // Provider settings: OpenRouter
        const flexCheck = q(root, 'opt-openrouter-flex');
        const forceWrap = q(root, 'openrouter-force-provider-wrap');
        const forceCheck = q(root, 'opt-openrouter-force-provider');
        const isFloorEnabled = Boolean(settings.options?.openRouterFlex);
        if (flexCheck) flexCheck.checked = isFloorEnabled;
        if (forceWrap) forceWrap.style.display = isFloorEnabled ? 'block' : 'none';
        if (forceCheck) forceCheck.checked = settings.options?.openRouterForceProviderFlex !== false;

        const autoRefreshSel = q(root, 'pricing-auto-refresh');
        if (autoRefreshSel && document.activeElement !== autoRefreshSel) {
            autoRefreshSel.value = settings.options?.pricingAutoRefresh || 'daily';
        }

        const refreshLabel = q(root, 'refresh-label');
        if (refreshLabel) {
            refreshLabel.textContent = isSyncingPrices ? 'Syncing...' : 'Refresh Pricing';
        }

        const refreshIcon = q(root, 'refresh-icon');
        if (refreshIcon) {
            refreshIcon.classList.toggle('fa-spin', isSyncingPrices);
        }

        const syncMeta = q(root, 'sync-meta');
        if (syncMeta) {
            syncMeta.textContent = formatSyncedTimestamp(settings.lastPriceRefreshAt, ds);
        }
    }

    function refreshAllCharts() {
        for (const inst of instances) {
            renderChartForInstance(inst);
        }
    }

    function updateWandAndFloatingChrome() {
        const quick = controller.getQuickCostSummary();
        const sourceInfo = controller.getActiveSourceInfo();
        const settings = controller.getSettings();
        const peak = sourceInfo.isDeepSeek
            ? getDeepSeekPeakStatus(new Date(), settings.holidayCache, settings.providerSettings?.deepseek)
            : null;

        const quickCostStr = formatUsd(quick.cost);
        const wandBadge = document.querySelector('[data-tut-wand-badge]');
        if (wandBadge) {
            wandBadge.title = `${quick.label}: $${quick.cost.toFixed(4)} (${formatExactNumber(quick.tokens)} tokens)`;
            wandBadge.innerHTML = peak?.isPeak
                ? `${escapeHtml(quickCostStr)} <span class="tut-wand-peak-dot" title="DeepSeek Peak Surcharge active (2x rate)">2&times;</span>`
                : escapeHtml(quickCostStr);
        }

        if (floatingPanelEl) {
            const miniEl = floatingPanelEl.querySelector('[data-tut-floating-mini]');
            if (miniEl) {
                const tokStr = formatCompactNumber(quick.tokens || 0);
                miniEl.innerHTML = peak?.isPeak
                    ? `${escapeHtml(tokStr)} &middot; ${escapeHtml(quickCostStr)} <span class="tut-wand-peak-dot">2&times;</span>`
                    : `${escapeHtml(tokStr)} &middot; ${escapeHtml(quickCostStr)}`;
            }
        }
    }

    function refreshAllInstances(opts = {}) {
        for (const inst of instances) {
            updateInstance(inst, opts);
        }
        updateWandAndFloatingChrome();
    }

    function createDashboardInstance(hostEl, mode) {
        hostEl.innerHTML = buildDashboardMarkup();
        const instance = {
            root: hostEl,
            mode,
            lastKnownWidth: controller.getSavedChartWidth?.(mode) || 0,
            lastKnownHeight: 240,
            renderedWidth: 0,
            pendingQuotaCommits: new Map(),
            quotaDeleteCountdowns: new Map(),
        };
        instances.add(instance);

        // Chart metric & range
        hostEl.querySelectorAll('[data-tut-metric]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const metric = btn.getAttribute('data-tut-metric');
                controller.setOption('chartMetric', metric === 'cost' ? 'cost' : 'tokens');
                refreshAllCharts();
            });
        });

        hostEl.querySelectorAll('[data-tut-range]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const range = Number(btn.getAttribute('data-tut-range')) || 30;
                controller.setOption('chartRange', range);
                refreshAllCharts();
            });
        });

        // Display settings: Show Chart + Cost table toggles + Date/Time formatting
        const showChartCheck = q(hostEl, 'disp-show-chart');
        if (showChartCheck) {
            showChartCheck.addEventListener('change', () => {
                controller.updateDisplaySettings({ showChart: showChartCheck.checked });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        hostEl.querySelectorAll('[data-tut-period-toggle]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const key = cb.getAttribute('data-tut-period-toggle');
                controller.setDisplayPeriodVisible(key, cb.checked);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        });

        const timeFmtSel = q(hostEl, 'disp-time-format');
        if (timeFmtSel) {
            timeFmtSel.addEventListener('change', () => {
                controller.updateDisplaySettings({ timeFormat: timeFmtSel.value === '24h' ? '24h' : '12h' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const monthFmtSel = q(hostEl, 'disp-month-format');
        if (monthFmtSel) {
            monthFmtSel.addEventListener('change', () => {
                controller.updateDisplaySettings({ monthFormat: monthFmtSel.value === 'long' ? 'long' : 'short' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const dateOrderSel = q(hostEl, 'disp-date-order');
        if (dateOrderSel) {
            dateOrderSel.addEventListener('change', () => {
                const val = ['MDY', 'DMY', 'YMD'].includes(dateOrderSel.value) ? dateOrderSel.value : 'MDY';
                controller.updateDisplaySettings({ dateOrder: val });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const showDatesCheck = q(hostEl, 'disp-show-table-dates');
        if (showDatesCheck) {
            showDatesCheck.addEventListener('change', () => {
                controller.updateDisplaySettings({ showCostTableDates: showDatesCheck.checked });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const tableWeekdaySel = q(hostEl, 'disp-table-weekday');
        if (tableWeekdaySel) {
            tableWeekdaySel.addEventListener('change', () => {
                const val = ['off', 'short', 'long'].includes(tableWeekdaySel.value) ? tableWeekdaySel.value : 'short';
                controller.updateDisplaySettings({ tableWeekday: val });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const tableStyleSel = q(hostEl, 'disp-table-style');
        if (tableStyleSel) {
            tableStyleSel.addEventListener('change', () => {
                controller.updateDisplaySettings({ tableDateStyle: tableStyleSel.value === 'numerical' ? 'numerical' : 'human' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const tableYearSel = q(hostEl, 'disp-table-year');
        if (tableYearSel) {
            tableYearSel.addEventListener('change', () => {
                controller.updateDisplaySettings({ tableShowYear: tableYearSel.value === 'show' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const wandSel = q(hostEl, 'wand-period-select');
        if (wandSel) {
            wandSel.addEventListener('change', () => {
                controller.setOption('wandCostPeriod', wandSel.value);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        // Provider Settings: Generic Spend & Request Quotas
        const quotaProviderSel = q(hostEl, 'quota-provider-select');
        const quotaAddBtn = q(hostEl, 'quota-add-btn');
        if (quotaAddBtn && quotaProviderSel) {
            quotaAddBtn.addEventListener('click', () => {
                const rawSrc = quotaProviderSel.value;
                const cleanSrc = normalizeSource(rawSrc);
                if (!cleanSrc || cleanSrc === 'unknown') return;
                const existingCfg = controller.getProviderQuotaConfig(cleanSrc);
                if (existingCfg?.enabled) return;
                flushPendingQuotaTimers(instance);
                controller.updateProviderQuotaConfig(cleanSrc, { enabled: true });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        // Provider Settings: DeepSeek
        const notifySel = q(hostEl, 'peak-notify-select');
        if (notifySel) {
            notifySel.addEventListener('change', () => {
                controller.setOption('peakNotifyMode', notifySel.value);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const bannerModeSel = q(hostEl, 'opt-deepseek-banner-mode');
        if (bannerModeSel) {
            bannerModeSel.addEventListener('change', () => {
                const bannerMode = normalizeDeepSeekBannerMode(bannerModeSel.value);
                controller.updateProviderSettings('deepseek', { bannerMode });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const dsPromoCheck = q(hostEl, 'opt-deepseek-disable-peak');
        if (dsPromoCheck) {
            dsPromoCheck.addEventListener('change', () => {
                controller.updateProviderSettings('deepseek', { disablePeakPricing: dsPromoCheck.checked });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const dsPromoEnd = q(hostEl, 'opt-deepseek-promo-end');
        if (dsPromoEnd) {
            dsPromoEnd.addEventListener('change', () => {
                controller.updateProviderSettings('deepseek', { promoEndBy: dsPromoEnd.value || '' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const dsPromoClear = q(hostEl, 'opt-deepseek-promo-clear');
        if (dsPromoClear) {
            dsPromoClear.addEventListener('click', () => {
                controller.updateProviderSettings('deepseek', { promoEndBy: '' });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        // Provider Settings: OpenRouter
        const flexCheck = q(hostEl, 'opt-openrouter-flex');
        if (flexCheck) {
            flexCheck.addEventListener('change', () => {
                controller.setOption('openRouterFlex', flexCheck.checked);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const forceCheck = q(hostEl, 'opt-openrouter-force-provider');
        if (forceCheck) {
            forceCheck.addEventListener('change', () => {
                controller.setOption('openRouterForceProviderFlex', forceCheck.checked);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        // Auto-Refresh Pricing cadence
        const autoRefreshSel = q(hostEl, 'pricing-auto-refresh');
        if (autoRefreshSel) {
            autoRefreshSel.addEventListener('change', () => {
                const mode = ['daily', 'weekly', 'manual'].includes(autoRefreshSel.value)
                    ? autoRefreshSel.value
                    : 'daily';
                controller.setOption('pricingAutoRefresh', mode);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        // Refresh Pricing button
        const refreshBtn = q(hostEl, 'refresh-pricing');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                if (isSyncingPrices) return;
                isSyncingPrices = true;
                refreshAllInstances({ skipConfigRebuild: true });
                try {
                    await controller.refreshPricing();
                } finally {
                    isSyncingPrices = false;
                    refreshAllInstances();
                }
            });
        }

        // Data Management buttons + 3-second countdown Reset All confirmation
        const exportBtn = q(hostEl, 'export-csv');
        if (exportBtn) exportBtn.addEventListener('click', () => controller.exportCsv());

        const resetSessionBtn = q(hostEl, 'reset-session');
        if (resetSessionBtn) {
            resetSessionBtn.addEventListener('click', () => {
                controller.resetSession();
                refreshAllInstances();
                globalThis.toastr?.success?.('Session token usage reset');
            });
        }

        const resetAllBtn = q(hostEl, 'reset-all');
        const confirmBar = q(hostEl, 'reset-confirm-bar');
        const confirmBtn = q(hostEl, 'reset-all-confirm');
        const cancelBtn = q(hostEl, 'reset-all-cancel');

        const countdown = createResetAllCountdown({
            durationSec: 3,
            onStateChange: (st) => {
                if (!confirmBar || !confirmBtn) return;
                confirmBar.style.display = st.active ? 'flex' : 'none';
                if (resetAllBtn) resetAllBtn.disabled = st.active;
                if (st.active) {
                    confirmBtn.disabled = !st.ready;
                    confirmBtn.textContent = st.ready
                        ? 'Confirm Reset All'
                        : `Confirm Reset All (${st.remaining}s)`;
                }
            },
            onConfirm: () => {
                controller.resetAll();
                refreshAllInstances();
                globalThis.toastr?.success?.('All token usage stats reset');
            },
        });

        if (resetAllBtn) {
            resetAllBtn.addEventListener('click', () => countdown.start());
        }
        if (confirmBtn) {
            confirmBtn.addEventListener('click', () => countdown.confirm());
        }
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => countdown.cancel());
        }

        const canvas = q(hostEl, 'chart-canvas');
        if (canvas && typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver((entries) => {
                for (const entry of entries) {
                    const w = Math.round(entry.contentRect.width || 0);
                    if (w > 10 && Math.abs(w - instance.renderedWidth) > 2) {
                        renderChartForInstance(instance);
                    }
                }
            });
            ro.observe(canvas);
        }

        updateInstance(instance);
        return instance;
    }

    // --- 1. Mount into Extensions Settings Drawer ---
    const settingsContainer = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (settingsContainer) {
        const wrapper = document.createElement('div');
        wrapper.id = 'token_usage_tracker_container';
        wrapper.className = 'extension_container';
        wrapper.innerHTML = `
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Token Usage Tracker</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content" data-tut-drawer-mount></div>
            </div>
        `;
        settingsContainer.appendChild(wrapper);
        const mountTarget = wrapper.querySelector('[data-tut-drawer-mount]');
        if (mountTarget) {
            createDashboardInstance(mountTarget, 'drawer');
        }
    }

    // --- 2. Draggable Non-Blocking Floating Panel ---
    function clampFloatingPosition(panel) {
        const rect = panel.getBoundingClientRect();
        const maxX = Math.max(8, window.innerWidth - Math.min(rect.width || 360, window.innerWidth - 16));
        const maxY = Math.max(8, window.innerHeight - 48);
        const curX = Number.parseFloat(panel.style.left);
        const curY = Number.parseFloat(panel.style.top);
        const x = Number.isFinite(curX) ? Math.min(Math.max(8, curX), maxX) : Math.max(16, Math.round((window.innerWidth - 640) / 2));
        const y = Number.isFinite(curY) ? Math.min(Math.max(8, curY), maxY) : 64;
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
    }

    function ensureFloatingPanel() {
        if (floatingPanelEl && document.body.contains(floatingPanelEl)) {
            return floatingPanelEl;
        }
        const fpSettings = controller.getSettings().floatingPanel || {};
        const panel = document.createElement('div');
        panel.id = 'tut_floating_panel';
        panel.className = `tut-floating-panel${fpSettings.isMinimized ? ' is-minimized' : ''}`;
        panel.style.display = fpSettings.isOpen ? 'flex' : 'none';
        if (Number.isFinite(fpSettings.width) && fpSettings.width >= 360) {
            panel.style.width = `${fpSettings.width}px`;
        }
        if (Number.isFinite(fpSettings.x) && Number.isFinite(fpSettings.y)) {
            panel.style.left = `${fpSettings.x}px`;
            panel.style.top = `${fpSettings.y}px`;
        } else {
            panel.style.left = `${Math.max(16, Math.round((window.innerWidth - 640) / 2))}px`;
            panel.style.top = '64px';
        }

        panel.innerHTML = `
            <div class="tut-floating-header" data-tut-drag-handle>
                <div class="tut-floating-title">
                    <i class="fa-solid fa-chart-column"></i>
                    <span>Token Usage Tracker</span>
                    <span class="tut-floating-mini-summary tut-num" data-tut-floating-mini></span>
                </div>
                <div class="tut-floating-controls">
                    <button type="button" class="tut-floating-btn" data-tut-fp-min title="Minimize / Expand">
                        <i class="fa-solid ${fpSettings.isMinimized ? 'fa-window-maximize' : 'fa-window-minimize'}"></i>
                    </button>
                    <button type="button" class="tut-floating-btn" data-tut-fp-close title="Close">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            </div>
            <div class="tut-floating-body" data-tut-fp-body></div>
        `;

        document.body.appendChild(panel);
        floatingPanelEl = panel;
        clampFloatingPosition(panel);

        const bodyTarget = panel.querySelector('[data-tut-fp-body]');
        if (bodyTarget) {
            floatingInstance = createDashboardInstance(bodyTarget, 'floating');
        }

        const dragHandle = panel.querySelector('[data-tut-drag-handle]');
        let dragState = null;
        if (dragHandle) {
            dragHandle.addEventListener('pointerdown', (e) => {
                if (e.target.closest('button')) return;
                const rect = panel.getBoundingClientRect();
                dragState = {
                    pointerId: e.pointerId,
                    offsetX: e.clientX - rect.left,
                    offsetY: e.clientY - rect.top,
                };
                dragHandle.setPointerCapture(e.pointerId);
            });

            dragHandle.addEventListener('pointermove', (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId) return;
                const x = Math.min(Math.max(8, e.clientX - dragState.offsetX), Math.max(8, window.innerWidth - 120));
                const y = Math.min(Math.max(8, e.clientY - dragState.offsetY), Math.max(8, window.innerHeight - 44));
                panel.style.left = `${x}px`;
                panel.style.top = `${y}px`;
            });

            const finishDrag = (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId) return;
                dragState = null;
                controller.updateFloatingPanelState({
                    x: Number.parseFloat(panel.style.left),
                    y: Number.parseFloat(panel.style.top),
                });
            };
            dragHandle.addEventListener('pointerup', finishDrag);
            dragHandle.addEventListener('pointercancel', finishDrag);
        }

        if (typeof ResizeObserver !== 'undefined') {
            let resizeDebounce = null;
            const panelRo = new ResizeObserver((entries) => {
                if (!panel.classList.contains('is-minimized') && panel.style.display !== 'none') {
                    const w = Math.round(entries[0]?.contentRect?.width || 0);
                    if (w >= 360) {
                        clearTimeout(resizeDebounce);
                        resizeDebounce = setTimeout(() => {
                            controller.updateFloatingPanelState({ width: w });
                        }, 300);
                    }
                }
            });
            panelRo.observe(panel);
        }

        const minBtn = panel.querySelector('[data-tut-fp-min]');
        if (minBtn) {
            minBtn.addEventListener('click', () => {
                const minimized = panel.classList.toggle('is-minimized');
                minBtn.innerHTML = `<i class="fa-solid ${minimized ? 'fa-window-maximize' : 'fa-window-minimize'}"></i>`;
                controller.updateFloatingPanelState({ isMinimized: minimized });
                if (!minimized && floatingInstance) {
                    setTimeout(() => renderChartForInstance(floatingInstance), 30);
                }
            });
        }

        const closeBtn = panel.querySelector('[data-tut-fp-close]');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                panel.style.display = 'none';
                controller.updateFloatingPanelState({ isOpen: false });
            });
        }

        return panel;
    }

    function toggleFloatingPanel(forceState = null) {
        const panel = ensureFloatingPanel();
        const shouldOpen = forceState !== null ? Boolean(forceState) : panel.style.display === 'none';
        panel.style.display = shouldOpen ? 'flex' : 'none';
        controller.updateFloatingPanelState({ isOpen: shouldOpen });
        if (shouldOpen) {
            clampFloatingPosition(panel);
            if (floatingInstance) {
                updateInstance(floatingInstance);
                setTimeout(() => renderChartForInstance(floatingInstance), 30);
            }
        }
        updateWandAndFloatingChrome();
    }

    if (controller.getSettings().floatingPanel?.isOpen) {
        ensureFloatingPanel();
    }

    // --- 3. Chat Bar Extensions ("Wand") Menu Item ---
    function attachWandMenuItem() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu || document.getElementById('tut_wand_menu_item')) return Boolean(menu);

        const item = document.createElement('div');
        item.id = 'tut_wand_menu_item';
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.title = 'Open mirrored Token Usage Tracker floating panel';
        item.innerHTML = `
            <div class="fa-solid fa-chart-column extensionsMenuExtensionButton"></div>
            <span>Token Usage Tracker</span>
            <span class="tut-wand-badge" data-tut-wand-badge>$0.00</span>
        `;
        item.addEventListener('click', () => {
            toggleFloatingPanel();
        });
        menu.appendChild(item);
        updateWandAndFloatingChrome();
        return true;
    }

    if (!attachWandMenuItem() && typeof MutationObserver !== 'undefined') {
        const menuObserver = new MutationObserver(() => {
            if (attachWandMenuItem()) {
                menuObserver.disconnect();
            }
        });
        menuObserver.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => menuObserver.disconnect(), 30000);
    }

    const handleConnectionDomChange = () => {
        for (const inst of instances) {
            updatePeakBanner(inst.root);
        }
        updateWandAndFloatingChrome();
    };
    document.addEventListener('change', (e) => {
        const id = e.target?.id;
        if (id === 'chat_completion_source' || id === 'main_api') {
            handleConnectionDomChange();
        }
    });

    window.addEventListener('resize', () => {
        if (floatingPanelEl && floatingPanelEl.style.display !== 'none') {
            clampFloatingPosition(floatingPanelEl);
        }
        refreshAllCharts();
    });

    setInterval(() => {
        for (const inst of instances) {
            updatePeakBanner(inst.root);
        }
        updateWandAndFloatingChrome();
    }, 30000);

    updateWandAndFloatingChrome();

    return {
        refreshAll: refreshAllInstances,
        toggleFloatingPanel,
        attachWandMenuItem,
    };
}
