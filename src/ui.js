/**
 * Mirrored Dashboard UI, SVG Stacked Chart (with DeepSeek Peak Hatching),
 * Configurable Period & Breakdown Tables, Extension Configuration,
 * Collapsible Data Management, Chat Bar Wand Menu Item, and Floating Panel.
 *
 * Uses data-tut="..." scoped queries rather than duplicate global IDs so
 * the Settings Drawer and Floating Panel stay synchronized in real time.
 */

import {
    DEFAULT_DISPLAY_SETTINGS,
    PERIOD_DEFS,
    SOURCE_METADATA,
    parseModelKey,
} from './constants.js';
import { getDeepSeekPeakStatus, shouldDisplayDeepSeekBanner } from './deepseek-peak.js';
import { evaluateBucketFinancials, resolveCompositePrice } from './pricing.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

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

function formatPriceInputValue(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return '';
    const num = Number(val);
    if (!Number.isFinite(num)) return '';
    return String(Math.round(num * 1_000_000) / 1_000_000);
}

function formatRelativeTime(iso) {
    if (!iso) return 'Not synced yet';
    try {
        const dt = new Date(iso);
        if (Number.isNaN(dt.getTime())) return 'Not synced yet';
        return `Synced ${dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
        return 'Synced';
    }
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

/**
 * Parse CSS hex (#rgb, #rrggbb, #rrggbbaa) or rgb()/rgba() string into { r, g, b }.
 * @param {string} colorStr
 * @returns {{ r: number, g: number, b: number }|null}
 */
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

/**
 * Choose an aposematic contrasting danger text color for "Reset All" given the active
 * SillyTavern Main Text color (`--SmartThemeBodyColor`).
 * Returns `#ff4d2e` (aposematic orange-red) for chartreuse/green/blue/neutral text,
 * shifting to `#ffd60a` / `#00f5d4` / `#ff2d95` when Main Text is already red/orange.
 *
 * @param {string} mainTextColorStr
 * @returns {string}
 */
export function pickAposematicResetColor(mainTextColorStr) {
    const defaultDanger = '#ff4d2e';
    const dangerRgb = { r: 255, g: 77, b: 46 }; // hue ~9 deg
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

/**
 * State machine for the 3-second countdown confirmation on "Reset All".
 * Enforces that confirm() cannot succeed until `remaining === 0` (`ready === true`).
 *
 * @param {object} [opts]
 */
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

/**
 * Compute daily chart points & segments, splitting DeepSeek usage into
 * Normal (solid) and Peak (hatched) segments in both Tokens and Cost modes.
 */
export function computeChartSeriesForData({
    byDay = {},
    rangeDays = 30,
    settings = {},
    getDayKey,
    getModelColor,
    hiddenModels = new Set(),
    now = new Date(),
}) {
    const points = [];
    const activeModelTotals = new Map();
    let hasPeakSegments = false;

    for (let i = rangeDays - 1; i >= 0; i--) {
        const date = new Date(now);
        date.setDate(date.getDate() - i);
        const dayKey = getDayKey(date);
        const dayData = byDay[dayKey] || { input: 0, cachedInput: 0, output: 0, total: 0, messageCount: 0, models: {} };
        const models = dayData.models || {};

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
                if (parsed.source === 'deepseek' && (fin.peakTokens > 0 || fin.peakCost > 0)) {
                    hasPeakSegments = true;
                    if (fin.normalTokens > 0 || fin.normalCost > 0) {
                        segments.push({
                            modelKey,
                            isPeakSegment: false,
                            tokens: fin.normalTokens,
                            cost: fin.normalCost,
                            modelTotalTokens: tokens,
                            modelTotalCost: fin.cost,
                            color,
                        });
                    }
                    segments.push({
                        modelKey,
                        isPeakSegment: true,
                        tokens: fin.peakTokens,
                        cost: fin.peakCost,
                        modelTotalTokens: tokens,
                        modelTotalCost: fin.cost,
                        color,
                    });
                } else {
                    segments.push({
                        modelKey,
                        isPeakSegment: false,
                        tokens,
                        cost: fin.cost,
                        modelTotalTokens: tokens,
                        modelTotalCost: fin.cost,
                        color,
                    });
                }
            }
        } else if ((dayData.total || 0) > 0) {
            visibleTokens = dayData.total || 0;
            visibleCost = Number.isFinite(dayData.cost) ? dayData.cost : 0;
        }

        points.push({
            date,
            dayKey,
            usage: dayData.total || 0,
            input: dayData.input || 0,
            cachedInput: dayData.cachedInput || 0,
            output: dayData.output || 0,
            messageCount: dayData.messageCount || 0,
            models,
            visibleTokens,
            visibleCost,
            segments,
            displayDate: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date),
            fullDate: new Intl.DateTimeFormat('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(date),
        });
    }

    const legendModels = Array.from(activeModelTotals.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([modelKey]) => modelKey);

    return { points, legendModels, hasPeakSegments };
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
        const uncached = Math.max(0, inp - cached);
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
            uncached,
            cached,
            out,
            total,
            reqs,
            peakRequests: bucket.peakRequests || 0,
            peakTokens: fin.peakTokens,
            normalCost: fin.normalCost,
            peakCost: fin.peakCost,
            flexRequests: bucket.flexRequests || 0,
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

    const visibleUncached = Math.max(0, visibleInput - visibleCached);
    const hitPct = visibleInput > 0 ? Math.round((visibleCached / visibleInput) * 100) : 0;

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

        const rowHit = row.inp > 0 ? Math.round((row.cached / row.inp) * 100) : 0;
        const tags = [];
        if (row.flexRequests > 0) tags.push(`${row.flexRequests} flex`);
        const tagSuffix = tags.length > 0 ? ` · ${tags.join(', ')}` : '';
        const peakLine = (row.peakCost > 0 || row.peakRequests > 0)
            ? `<div class="tut-tt-peak-split tut-num">Normal ${formatUsd(row.normalCost)} &middot; Peak ${formatUsd(row.peakCost)} (${row.peakRequests} peak reqs, ${formatCompactNumber(row.peakTokens)} tok)</div>`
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
                    ${formatExactNumber(row.uncached)} in · ${formatExactNumber(row.cached)} cached (${rowHit}%) · ${formatExactNumber(row.out)} out · ${formatExactNumber(row.reqs)} reqs${escapeHtml(tagSuffix)}
                </div>
                ${peakLine}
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
                <div class="tut-tt-summary-label">Uncached</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleUncached)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Cached (${hitPct}%)</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleCached)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Out</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleOutput)}</div>
            </div>
            <div>
                <div class="tut-tt-summary-label">Reqs</div>
                <div class="tut-tt-summary-val tut-num">${formatExactNumber(visibleRequests)}</div>
            </div>
        </div>
        ${visibleModels.length > 0 ? `<div class="tut-tt-models">${modelHtml}${extraCount > 0 ? `<div style="font-size:10.5px;opacity:0.6;">+${extraCount} more models</div>` : ''}</div>` : ''}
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

function renderStatCardHtml(title, periodKey, { extraHeadHtml = '' } = {}) {
    return `
        <div class="tut-stat-card" data-tut-card="${periodKey}">
            <div class="tut-stat-card-head">
                <div class="tut-stat-title-wrap">
                    <span class="tut-stat-title">${escapeHtml(title)}</span>
                    ${extraHeadHtml}
                </div>
                <div class="tut-stat-cost-wrap">
                    <span class="tut-stat-saved tut-num" data-tut="${periodKey}-saved" style="display:none;"></span>
                    <span class="tut-stat-cost tut-num" data-tut="${periodKey}-cost">$0.00</span>
                </div>
            </div>
            <div class="tut-stat-metrics">
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Uncached</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-uncached">0</span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Cached</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-cached">0</span>
                    <span class="tut-metric-sub tut-num" data-tut="${periodKey}-hitrate">0% hit</span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Out</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-out">0</span>
                </div>
                <div class="tut-metric-cell">
                    <span class="tut-metric-label">Reqs</span>
                    <span class="tut-metric-val tut-num" data-tut="${periodKey}-reqs">0</span>
                </div>
            </div>
            <div class="tut-breakdown" data-tut="${periodKey}-breakdown" style="display:none;"></div>
        </div>
    `;
}

function buildDashboardMarkup() {
    const periodCardsHtml = PERIOD_DEFS.map(def => renderStatCardHtml(
        def.key === 'session' ? 'Session' : def.label,
        def.key,
        def.key === 'session' ? { extraHeadHtml: '<span class="tut-session-since" data-tut="session-since"></span>' } : {},
    )).join('');

    const periodToggleHtml = PERIOD_DEFS.map(def => `
        <label class="tut-period-chip">
            <input type="checkbox" data-tut-period-toggle="${def.key}">
            <span>${escapeHtml(def.label)}</span>
        </label>
    `).join('');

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
                        <span class="tut-chart-summary tut-num" data-tut="chart-summary"></span>
                    </div>
                    <div class="tut-segmented" role="group" aria-label="Chart Date Range">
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

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Displayed Cost Tables</div>
                                <div class="tut-period-toggles">${periodToggleHtml}</div>
                            </div>

                            <div class="tut-config-block">
                                <div class="tut-field-subtitle">Breakdown Grouping by Provider</div>
                                <div class="tut-grouping-list" data-tut="provider-grouping-list"></div>
                            </div>

                            <div class="tut-select-group">
                                <label class="tut-peak-alert-label"><b>Chat Bar Cost View</b></label>
                                <select data-tut="wand-period-select" title="Select whether the Chat Bar Extensions menu badge displays Current Session or a selected time period">
                                    <option value="1d">Current day (Today)</option>
                                    <option value="session">Current session</option>
                                    <option value="7d">7D period</option>
                                    <option value="30d">30D period</option>
                                    <option value="365d">365D period</option>
                                </select>
                            </div>
                        </div>

                        <!-- Provider Settings -->
                        <div class="tut-config-section">
                            <div class="tut-section-title">Provider Settings</div>

                            <div class="tut-provider-subcard">
                                <div class="tut-provider-subhead">DeepSeek</div>
                                <div class="tut-select-group">
                                    <label class="tut-peak-alert-label"><b>Peak Alert</b></label>
                                    <select data-tut="peak-notify-select" title="Alert when sending DeepSeek API requests during 2x Peak Surcharge hours">
                                        <option value="window">Once per peak window</option>
                                        <option value="every">Every message during peak</option>
                                        <option value="off">Off (banner only)</option>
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

                            <div class="tut-provider-subcard">
                                <div class="tut-provider-subhead">OpenRouter</div>
                                <label class="tut-option-check">
                                    <input type="checkbox" data-tut="opt-openrouter-flex">
                                    <span class="tut-check-content">
                                        <span class="tut-check-title">Prefer OpenRouter Flex pricing (<code>:floor</code>)</span>
                                        <span class="tut-control-desc">Automatically routes OpenRouter requests via <code>:floor</code> (admits lower-cost Flex endpoints with standard fallback) and tracks Flex rates.</span>
                                    </span>
                                </label>
                            </div>

                            <div class="tut-provider-subcard">
                                <div class="tut-provider-subhead">Chutes</div>
                                <label class="tut-option-check">
                                    <input type="checkbox" data-tut="opt-chutes-legacy">
                                    <span class="tut-check-content">
                                        <span class="tut-check-title">Legacy Subscriber Account</span>
                                        <span class="tut-control-desc">Keep PAYG equivalent USD cost totals while alerting at 80% and 100% of your rolling 4-hour spend window or daily 00:00 UTC request quota.</span>
                                    </span>
                                </label>
                                <div class="tut-chutes-legacy-fields" data-tut="chutes-legacy-fields" style="display:none;">
                                    <div class="tut-config-inputs">
                                        <div class="tut-price-field">
                                            <label>4h Spend Window ($USD)</label>
                                            <div class="tut-price-input-box">
                                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                                <input type="number" data-tut="opt-chutes-spend-cap" step="any" min="0" placeholder="Not set">
                                            </div>
                                        </div>
                                        <div class="tut-price-field">
                                            <label>Daily Request Quota (UTC)</label>
                                            <div class="tut-price-input-box">
                                                <input type="number" data-tut="opt-chutes-req-cap" step="1" min="0" placeholder="Not set">
                                                <span class="tut-price-suffix" aria-hidden="true">reqs/day</span>
                                            </div>
                                        </div>
                                    </div>
                                    <div class="tut-quota-status tut-num" data-tut="chutes-quota-status"></div>
                                </div>
                            </div>
                        </div>

                        <!-- Model Colors & Pricing -->
                        <div class="tut-config-section">
                            <div class="tut-pricing-header-row">
                                <span class="tut-section-title">Model Colors &amp; Pricing ($USD/1m tokens)</span>
                                <div class="tut-sync-wrap">
                                    <span class="tut-sync-meta" data-tut="sync-meta">Not synced yet</span>
                                    <button type="button" class="menu_button tut-btn tut-btn-sm" data-tut="refresh-pricing" title="Attempt to fetch current model pricing from public catalogs">
                                        <i class="fa-solid fa-arrows-rotate" data-tut="refresh-icon"></i>
                                        <span data-tut="refresh-label">Refresh Pricing</span>
                                    </button>
                                </div>
                            </div>
                            <div class="tut-control-desc">
                                Attempts to fetch current model pricing from public catalogs (OpenRouter, Chutes, models.dev, and LiteLLM) for your tracked providers. Manually locked prices below are preserved.
                            </div>
                            <div class="tut-config-list" data-tut="config-list"></div>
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

            <!-- Footer Meta -->
            <div class="tut-footer">
                <div class="tut-footer-meta">
                    <span data-tut="tokenizer-label">Tokenizer: Unknown</span>
                    <span class="tut-footer-credit">
                        Token Usage Tracker &middot; Vibecoder9000<br>
                        (Fork by ITSundae)
                    </span>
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
            rangeDays,
            settings,
            getDayKey: controller.getDayKey,
            getModelColor: controller.getModelColor,
            hiddenModels,
            now: new Date(),
        });
    }

    function renderPeriodBreakdownHtml(data, settings, periodCost) {
        const models = data?.models || {};
        const entries = Object.entries(models).filter(([, b]) =>
            b && ((b.input || 0) > 0 || (b.output || 0) > 0 || (b.messageCount || 0) > 0),
        );
        if (entries.length === 0) return '';

        const groupingMap = settings.display?.providerGrouping || {};
        const rowFinList = [];
        let totalPeakReqs = 0;
        let totalPeakTokens = 0;
        let totalPeakCost = 0;
        let totalNormalReqs = 0;
        let totalNormalTokens = 0;
        let totalNormalCost = 0;

        for (const [modelKey, bucket] of entries) {
            const parsed = parseModelKey(modelKey);
            const fin = evaluateBucketFinancials(bucket, modelKey, settings);
            const reqs = bucket.messageCount || 0;
            const peakReqs = Math.min(reqs, bucket.peakRequests || 0);
            const normalReqs = Math.max(0, reqs - peakReqs);

            totalPeakReqs += peakReqs;
            totalPeakTokens += fin.peakTokens;
            totalPeakCost += fin.peakCost;
            totalNormalReqs += normalReqs;
            totalNormalTokens += fin.normalTokens;
            totalNormalCost += fin.normalCost;

            rowFinList.push({ modelKey, parsed, bucket, fin, reqs, peakReqs });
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
                });
            }
        }

        displayRows.sort((a, b) => (b.cost - a.cost) || ((b.input + b.output) - (a.input + a.output)));

        let peakSummaryHtml = '';
        if (totalPeakReqs > 0 || totalPeakTokens > 0 || (periodCost?.peakCost || 0) > 0) {
            peakSummaryHtml = `
                <div class="tut-peak-breakdown-bar tut-num">
                    <span class="tut-peak-split-item is-normal">
                        Normal: <b>${formatCompactNumber(totalNormalTokens)}</b> tok &middot; ${totalNormalReqs} reqs &middot; <b>${formatUsd(totalNormalCost)}</b>
                    </span>
                    <span class="tut-peak-split-item is-peak">
                        Peak (2&times;): <b>${formatCompactNumber(totalPeakTokens)}</b> tok &middot; ${totalPeakReqs} reqs &middot; <b>${formatUsd(totalPeakCost)}</b>
                    </span>
                </div>
            `;
        }

        const rowsHtml = displayRows.map((r) => {
            const uncached = Math.max(0, r.input - r.cached);
            const hitPct = r.input > 0 ? Math.round((r.cached / r.input) * 100) : 0;
            const titleHtml = r.type === 'provider'
                ? `<span class="tut-source-badge">${escapeHtml(r.label)}</span><span class="tut-bd-model-name">${r.modelCount} ${r.modelCount === 1 ? 'model' : 'models'}</span>`
                : `<span class="tut-source-badge">${escapeHtml(r.sourceLabel)}</span><span class="tut-bd-model-name" title="${escapeHtml(r.modelId)}">${escapeHtml(r.modelId)}</span>`;
            const peakSub = (r.peakReqs > 0 || r.peakTokens > 0)
                ? `<div class="tut-bd-peak-sub tut-num">Peak surcharge: ${r.peakReqs} reqs &middot; ${formatCompactNumber(r.peakTokens)} tok &middot; ${formatUsd(r.peakCost)}</div>`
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
                        ${formatCompactNumber(uncached)} in &middot; ${formatCompactNumber(r.cached)} cached (${hitPct}%) &middot; ${formatCompactNumber(r.output)} out &middot; ${r.reqs} reqs
                    </div>
                    ${peakSub}
                </div>
            `;
        }).join('');

        return `${peakSummaryHtml}<div class="tut-bd-list">${rowsHtml}</div>`;
    }

    function updateStatCards(root, stats, costs) {
        const settings = controller.getSettings();
        const visiblePeriods = settings.display?.visiblePeriods || DEFAULT_DISPLAY_SETTINGS.visiblePeriods;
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
            const inp = data.input || 0;
            const cached = Math.min(inp, data.cachedInput || 0);
            const uncached = Math.max(0, inp - cached);
            const out = data.output || 0;
            const reqs = data.messageCount || 0;
            const hitPct = inp > 0 ? Math.round((cached / inp) * 100) : 0;

            const uncachedEl = q(root, `${def.key}-uncached`);
            const cachedEl = q(root, `${def.key}-cached`);
            const hitEl = q(root, `${def.key}-hitrate`);
            const outEl = q(root, `${def.key}-out`);
            const reqsEl = q(root, `${def.key}-reqs`);
            const costEl = q(root, `${def.key}-cost`);
            const savedEl = q(root, `${def.key}-saved`);
            const bdEl = q(root, `${def.key}-breakdown`);

            if (uncachedEl) {
                uncachedEl.textContent = formatCompactNumber(uncached);
                uncachedEl.title = `${formatExactNumber(uncached)} uncached input tokens (${formatExactNumber(inp)} total in)`;
            }
            if (cachedEl) {
                cachedEl.textContent = formatCompactNumber(cached);
                cachedEl.title = `${formatExactNumber(cached)} cached input tokens`;
            }
            if (hitEl) {
                hitEl.textContent = `${hitPct}% hit`;
            }
            if (outEl) {
                outEl.textContent = formatCompactNumber(out);
                outEl.title = `${formatExactNumber(out)} output tokens`;
            }
            if (reqsEl) {
                reqsEl.textContent = formatCompactNumber(reqs);
                reqsEl.title = `${formatExactNumber(reqs)} requests`;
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
                const bdHtml = renderPeriodBreakdownHtml(data, settings, fin);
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

        const sinceEl = q(root, 'session-since');
        if (sinceEl) {
            const startIso = stats.session?.startTime;
            if (startIso) {
                const dt = new Date(startIso);
                sinceEl.textContent = Number.isNaN(dt.getTime())
                    ? ''
                    : `Since ${dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
            } else {
                sinceEl.textContent = '';
            }
        }
    }

    function updatePeakBanner(root) {
        const banner = q(root, 'peak-banner');
        if (!banner) return;

        const sourceInfo = controller.getActiveSourceInfo();
        const stats = controller.getStats();
        if (!shouldDisplayDeepSeekBanner(sourceInfo, stats)) {
            banner.style.display = 'none';
            banner.classList.remove('is-peak', 'is-offpeak', 'is-exception');
            return;
        }

        const settings = controller.getSettings();
        const peak = getDeepSeekPeakStatus(new Date(), settings.holidayCache, settings.providerSettings?.deepseek);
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
        const canvas = q(root, 'chart-canvas');
        const legendEl = q(root, 'chart-legend');
        const summaryEl = q(root, 'chart-summary');
        if (!canvas) return;

        const settings = controller.getSettings();
        const metric = settings.options?.chartMetric === 'cost' ? 'cost' : 'tokens';
        const range = Number(settings.options?.chartRange) || 30;
        const isCurrency = metric === 'cost';

        root.querySelectorAll('[data-tut-metric]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tut-metric') === metric);
        });
        root.querySelectorAll('[data-tut-range]').forEach(btn => {
            btn.classList.toggle('active', Number(btn.getAttribute('data-tut-range')) === range);
        });

        const { points, legendModels, hasPeakSegments } = computeChartSeries(range);

        let rangeTokens = 0;
        let rangeCost = 0;
        for (const p of points) {
            rangeTokens += p.visibleTokens;
            rangeCost += p.visibleCost;
        }
        if (summaryEl) {
            summaryEl.textContent = `${range}D: ${formatCompactNumber(rangeTokens)} · ${formatUsd(rangeCost)}`;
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
                const peakKeyHtml = hasPeakSegments
                    ? '<span class="tut-legend-peak-note" title="Hatched top segment represents DeepSeek Peak (2x) usage"><span class="tut-legend-hatch-swatch"></span>Peak (2&times;)</span>'
                    : '';
                legendEl.innerHTML = pillsHtml + peakKeyHtml;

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

        const margin = { top: 10, right: 10, bottom: 26, left: isCurrency ? 50 : 48 };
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
        const ensurePeakPattern = (color) => {
            const safeHex = String(color || '#4f8ff7').replace(/[^a-zA-Z0-9]/g, '');
            const patternId = `tut-peak-hatch-${instance.mode}-${safeHex}`;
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
                    'fill-opacity': '0.86',
                }));
                pattern.appendChild(createSvgElement('line', {
                    x1: '0',
                    y1: '0',
                    x2: '0',
                    y2: '6',
                    stroke: '#fbbf24',
                    'stroke-width': '2',
                    'stroke-opacity': '0.92',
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
                'font-size': '11',
                'font-family': 'ui-sans-serif, system-ui, sans-serif',
                style: 'font-variant-numeric: tabular-nums;',
            });
            tickLabel.textContent = isCurrency ? formatUsdAxis(clampedVal) : formatCompactNumber(clampedVal);
            labelGroup.appendChild(tickLabel);
        }

        const slotW = chartW / points.length;
        const barW = Math.min(36, Math.max(2, slotW * 0.76));
        const gap = slotW - barW;
        const labelStep = range >= 365 ? 30 : range >= 90 ? 7 : range >= 30 ? 3 : 1;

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
                        return Number(a.isPeakSegment) - Number(b.isPeakSegment);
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

                        const fillVal = seg.isPeakSegment
                            ? `url(#${ensurePeakPattern(seg.color)})`
                            : seg.color;
                        const attrs = {
                            d: pathD,
                            fill: fillVal,
                            'data-tut-bar-model': seg.modelKey,
                            'pointer-events': 'none',
                            'shape-rendering': 'geometricPrecision',
                        };
                        if (seg.isPeakSegment) {
                            attrs.stroke = 'rgba(251, 191, 36, 0.78)';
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

            if (idx % labelStep === 0) {
                const xText = createSvgElement('text', {
                    x: barX + barW / 2,
                    y: height - 6,
                    'text-anchor': 'middle',
                    fill: 'var(--SmartThemeBodyColor)',
                    opacity: '0.68',
                    'font-size': '10.5',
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

    function createModelConfigRowElement(modelKey, settings) {
        const parsed = parseModelKey(modelKey);
        const color = controller.getModelColor(modelKey);
        const priceInfo = resolveCompositePrice(modelKey, settings);
        const isDeepSeek = parsed.source === 'deepseek';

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
                            <label title="DeepSeek Peak input rate per 1M tokens (auto 2x Normal unless edited)">Peak In</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-peak-in step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.peakIn))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="DeepSeek Peak cache hit rate per 1M tokens (auto 2x Cache Hit unless edited)">Peak Cache</label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-peak-cache step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.peakCacheRead))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                        <div class="tut-price-field">
                            <label title="DeepSeek Peak output rate per 1M tokens (auto 2x Normal Out unless edited)">Peak Out</label>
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

        row.innerHTML = `
            <div class="tut-config-head">
                <input type="color" class="tut-color-picker" value="${escapeHtml(color)}" title="Bar color for ${escapeHtml(parsed.displayLabel)}">
                <span class="tut-config-model" title="${escapeHtml(parsed.modelId)}">${escapeHtml(parsed.modelId)}</span>
                <span class="tut-price-tag ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-tag></span>
                <button type="button" class="tut-lock-btn ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-lock title=""></button>
            </div>
            <div class="tut-config-inputs">
                <div class="tut-price-field">
                    <label title="${isDeepSeek ? 'Normal (1x) input rate per 1M tokens' : 'Uncached input rate per 1M tokens'}">
                        ${isDeepSeek ? 'Normal In' : 'Uncached In'}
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
                        ${isDeepSeek ? 'Normal Out' : 'Output'}
                    </label>
                    <div class="tut-price-input-box">
                        <span class="tut-price-prefix" aria-hidden="true">$</span>
                        <input type="number" data-tut-pout step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.out))}">
                        <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                    </div>
                </div>
            </div>
            ${peakInputsHtml}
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
            listEl.innerHTML = '<div style="font-size:12px;opacity:0.6;padding:10px;text-align:center;">No models tracked yet</div>';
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
        const hasFlex = parsed.source === 'openrouter' && Number.isFinite(priceInfo.flexIn);
        if (tagEl) {
            tagEl.classList.toggle('is-locked', Boolean(priceInfo.manualLocked));
            if (priceInfo.manualLocked) {
                tagEl.textContent = 'Locked';
            } else if (hasFlex) {
                tagEl.textContent = `Flex $${formatPriceInputValue(priceInfo.flexIn)}`;
            } else if (priceInfo.resolved) {
                tagEl.textContent = priceInfo.sourceTag || 'Auto';
            } else {
                tagEl.textContent = 'Unpriced';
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
    }

    function updateInstance(instance, { skipConfigRebuild = false } = {}) {
        const { root } = instance;
        const stats = controller.getStats();
        const costs = controller.getPeriodFinancials();
        const settings = controller.getSettings();
        const sourceInfo = controller.getActiveSourceInfo();

        // Sync aposematic Reset All text color against active SillyTavern Main Text theme color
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
        renderChartForInstance(instance);
        renderProviderGroupingControls(root);
        if (!skipConfigRebuild) {
            renderConfigRows(root);
        }

        const tokEl = q(root, 'tokenizer-label');
        if (tokEl) tokEl.textContent = `Tokenizer: ${stats.tokenizer || 'Unknown'}`;

        // Display settings checkboxes
        const visiblePeriods = settings.display?.visiblePeriods || DEFAULT_DISPLAY_SETTINGS.visiblePeriods;
        root.querySelectorAll('[data-tut-period-toggle]').forEach((cb) => {
            const key = cb.getAttribute('data-tut-period-toggle');
            cb.checked = Boolean(visiblePeriods[key]);
        });

        const wandSel = q(root, 'wand-period-select');
        if (wandSel) wandSel.value = settings.options?.wandCostPeriod || '1d';

        // Provider settings: DeepSeek
        const notifySel = q(root, 'peak-notify-select');
        if (notifySel) notifySel.value = settings.options?.peakNotifyMode || 'window';

        const dsPromoCheck = q(root, 'opt-deepseek-disable-peak');
        const dsPromoEnd = q(root, 'opt-deepseek-promo-end');
        const dsPromoRow = q(root, 'deepseek-promo-row');
        const dsSettings = settings.providerSettings?.deepseek || {};
        if (dsPromoCheck) dsPromoCheck.checked = Boolean(dsSettings.disablePeakPricing);
        if (dsPromoRow) dsPromoRow.style.display = dsSettings.disablePeakPricing ? 'flex' : 'none';
        if (dsPromoEnd && document.activeElement !== dsPromoEnd) {
            dsPromoEnd.value = dsSettings.promoEndBy || '';
        }

        // Provider settings: OpenRouter
        const flexCheck = q(root, 'opt-openrouter-flex');
        if (flexCheck) flexCheck.checked = Boolean(settings.options?.openRouterFlex);

        // Provider settings: Chutes
        const chutesSettings = settings.providerSettings?.chutes || {};
        const chutesLegacyCheck = q(root, 'opt-chutes-legacy');
        const chutesFields = q(root, 'chutes-legacy-fields');
        const chutesSpendEl = q(root, 'opt-chutes-spend-cap');
        const chutesReqEl = q(root, 'opt-chutes-req-cap');
        const chutesStatusEl = q(root, 'chutes-quota-status');

        if (chutesLegacyCheck) chutesLegacyCheck.checked = Boolean(chutesSettings.legacySubscriber);
        if (chutesFields) chutesFields.style.display = chutesSettings.legacySubscriber ? 'flex' : 'none';
        if (chutesSpendEl && document.activeElement !== chutesSpendEl) {
            chutesSpendEl.value = Number.isFinite(chutesSettings.windowSpendCapUsd) && chutesSettings.windowSpendCapUsd > 0
                ? String(chutesSettings.windowSpendCapUsd)
                : '';
        }
        if (chutesReqEl && document.activeElement !== chutesReqEl) {
            chutesReqEl.value = Number.isFinite(chutesSettings.dailyRequestCap) && chutesSettings.dailyRequestCap > 0
                ? String(chutesSettings.dailyRequestCap)
                : '';
        }
        if (chutesStatusEl && controller.getChutesQuotaSnapshot) {
            const snap = controller.getChutesQuotaSnapshot();
            chutesStatusEl.textContent = `4h window: $${snap.windowSpendUsd.toFixed(2)} (${snap.windowCount} reqs) · Today UTC: ${snap.dailyCount} reqs`;
        }

        const refreshLabel = q(root, 'refresh-label');
        if (refreshLabel) {
            refreshLabel.textContent = isSyncingPrices
                ? 'Syncing...'
                : `Refresh Pricing (${sourceInfo.sourceLabel})`;
        }

        const refreshIcon = q(root, 'refresh-icon');
        if (refreshIcon) {
            refreshIcon.classList.toggle('fa-spin', isSyncingPrices);
        }

        const syncMeta = q(root, 'sync-meta');
        if (syncMeta) {
            syncMeta.textContent = formatRelativeTime(settings.lastPriceRefreshAt);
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

        // Display settings: Displayed Cost Tables
        hostEl.querySelectorAll('[data-tut-period-toggle]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const key = cb.getAttribute('data-tut-period-toggle');
                controller.setDisplayPeriodVisible(key, cb.checked);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        });

        const wandSel = q(hostEl, 'wand-period-select');
        if (wandSel) {
            wandSel.addEventListener('change', () => {
                controller.setOption('wandCostPeriod', wandSel.value);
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

        // Provider Settings: Chutes
        const chutesLegacyCheck = q(hostEl, 'opt-chutes-legacy');
        if (chutesLegacyCheck) {
            chutesLegacyCheck.addEventListener('change', () => {
                controller.updateProviderSettings('chutes', { legacySubscriber: chutesLegacyCheck.checked });
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const chutesSpendEl = q(hostEl, 'opt-chutes-spend-cap');
        if (chutesSpendEl) {
            let spendTimer = null;
            chutesSpendEl.addEventListener('input', () => {
                clearTimeout(spendTimer);
                spendTimer = setTimeout(() => {
                    const num = Number.parseFloat(chutesSpendEl.value);
                    controller.updateProviderSettings('chutes', {
                        windowSpendCapUsd: Number.isFinite(num) && num > 0 ? num : null,
                    });
                    refreshAllInstances({ skipConfigRebuild: true });
                }, 300);
            });
        }

        const chutesReqEl = q(hostEl, 'opt-chutes-req-cap');
        if (chutesReqEl) {
            let reqTimer = null;
            chutesReqEl.addEventListener('input', () => {
                clearTimeout(reqTimer);
                reqTimer = setTimeout(() => {
                    const num = Number.parseInt(chutesReqEl.value, 10);
                    controller.updateProviderSettings('chutes', {
                        dailyRequestCap: Number.isFinite(num) && num > 0 ? num : null,
                    });
                    refreshAllInstances({ skipConfigRebuild: true });
                }, 300);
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

        // ResizeObserver per chart canvas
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
            const refreshLabel = q(inst.root, 'refresh-label');
            if (refreshLabel && !isSyncingPrices) {
                refreshLabel.textContent = `Refresh Pricing (${controller.getActiveSourceInfo().sourceLabel})`;
            }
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
