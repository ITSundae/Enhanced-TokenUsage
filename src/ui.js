/**
 * Mirrored Dashboard UI, SVG Stacked Chart, Options, Config,
 * Chat Bar Wand Menu Item, and Draggable Floating Panel.
 *
 * Uses data-tut="..." scoped queries rather than duplicate global IDs so
 * the Settings Drawer and Floating Panel stay synchronized in real time.
 */

import { parseModelKey } from './constants.js';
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
            flexRequests: bucket.flexRequests || 0,
            subProviders: bucket.subProviders || {},
            cost: fin.cost,
            saved: fin.cacheSavings,
        });
    }

    // If day has unattributed usage (no models breakdown) and nothing is hidden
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
        if (row.peakRequests > 0) tags.push(`${row.peakRequests} peak`);
        if (row.flexRequests > 0) tags.push(`${row.flexRequests} flex`);
        const tagSuffix = tags.length > 0 ? ` · ${tags.join(', ')}` : '';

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

function renderStatCardHtml(title, periodKey, { extraClass = '', extraHeadHtml = '' } = {}) {
    return `
        <div class="tut-stat-card ${extraClass}" data-tut-card="${periodKey}">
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
        </div>
    `;
}

function buildDashboardMarkup() {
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

            <!-- Current Session Card -->
            ${renderStatCardHtml('Current Session', 'session', {
                extraClass: 'tut-session-card',
                extraHeadHtml: '<span class="tut-session-since" data-tut="session-since"></span>',
            })}

            <!-- Stats Grid -->
            <div class="tut-stats-grid">
                ${renderStatCardHtml('Today', 'today')}
                ${renderStatCardHtml('This Week', 'week')}
                ${renderStatCardHtml('This Month', 'month')}
                ${renderStatCardHtml('All Time', 'alltime')}
            </div>

            <!-- Config -->
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Config</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="tut-config-controls">
                        <div class="tut-config-block">
                            <div class="tut-sync-wrap">
                                <button type="button" class="menu_button tut-btn" data-tut="refresh-pricing" title="Attempt to fetch current model pricing from public catalogs">
                                    <i class="fa-solid fa-arrows-rotate" data-tut="refresh-icon"></i>
                                    <span data-tut="refresh-label">Refresh Pricing</span>
                                </button>
                                <span class="tut-sync-meta" data-tut="sync-meta">Not synced yet</span>
                            </div>
                            <div class="tut-control-desc">
                                Attempts to fetch current model pricing from public catalogs (OpenRouter, models.dev, and LiteLLM) for your tracked providers. Manually locked prices below are preserved.
                            </div>
                        </div>

                        <label class="tut-option-check">
                            <input type="checkbox" data-tut="opt-openrouter-flex">
                            <span class="tut-check-content">
                                <span class="tut-check-title">Prefer OpenRouter Flex pricing (<code>:floor</code>)</span>
                                <span class="tut-control-desc">Automatically routes OpenRouter requests via <code>:floor</code> (admits lower-cost Flex endpoints with standard fallback) and tracks Flex rates.</span>
                            </span>
                        </label>

                        <div class="tut-select-group">
                            <label class="tut-peak-alert-label"><b>Peak Alert</b></label>
                            <select data-tut="peak-notify-select" title="Alert when sending DeepSeek API requests during 2x Peak Surcharge hours">
                                <option value="window">Once per peak window</option>
                                <option value="every">Every message during peak</option>
                                <option value="off">Off (banner only)</option>
                            </select>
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

                    <div class="tut-config-subheader">Model Colors &amp; Pricing ($USD/1m tokens)</div>
                    <div class="tut-config-list" data-tut="config-list"></div>
                </div>
            </div>

            <!-- Footer Controls -->
            <div class="tut-footer">
                <div class="tut-footer-meta">
                    <span data-tut="tokenizer-label">Tokenizer: Unknown</span>
                    <span class="tut-footer-credit">
                        Token Usage Tracker &middot; Vibecoder9000<br>
                        (Fork by ITSundae)
                    </span>
                </div>
                <div class="tut-footer-actions">
                    <button type="button" class="menu_button tut-btn" data-tut="export-csv" title="Download full usage history as CSV">
                        <i class="fa-solid fa-download"></i>
                        <span>Export CSV</span>
                    </button>
                    <button type="button" class="menu_button tut-btn" data-tut="reset-session" title="Reset session counters">
                        <i class="fa-solid fa-rotate-left"></i>
                        <span>Reset Session</span>
                    </button>
                    <button type="button" class="menu_button tut-btn" data-tut="reset-all" title="Reset all tracked usage data">
                        <i class="fa-solid fa-trash"></i>
                        <span>Reset All</span>
                    </button>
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
        const byDay = stats.byDay || {};
        const today = new Date();
        const points = [];
        const activeModelTotals = new Map();

        for (let i = rangeDays - 1; i >= 0; i--) {
            const date = new Date(today);
            date.setDate(date.getDate() - i);
            const dayKey = controller.getDayKey(date);
            const dayData = byDay[dayKey] || { input: 0, cachedInput: 0, output: 0, total: 0, messageCount: 0, models: {} };
            const models = dayData.models || {};

            let visibleTokens = 0;
            let visibleCost = 0;
            const segments = [];

            const modelEntries = Object.entries(models);
            if (modelEntries.length > 0) {
                for (const [modelKey, bucket] of modelEntries) {
                    const tokens = (bucket.input || 0) + (bucket.output || 0);
                    const fin = evaluateBucketFinancials(bucket, modelKey, settings);
                    activeModelTotals.set(modelKey, (activeModelTotals.get(modelKey) || 0) + tokens);

                    if (hiddenModels.has(modelKey)) continue;
                    visibleTokens += tokens;
                    visibleCost += fin.cost;
                    segments.push({
                        modelKey,
                        tokens,
                        cost: fin.cost,
                        color: controller.getModelColor(modelKey),
                    });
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

        return { points, legendModels };
    }

    function updateStatCards(root, stats, costs) {
        const applyPeriod = (periodKey, data, fin) => {
            const inp = data.input || 0;
            const cached = Math.min(inp, data.cachedInput || 0);
            const uncached = Math.max(0, inp - cached);
            const out = data.output || 0;
            const reqs = data.messageCount || 0;
            const hitPct = inp > 0 ? Math.round((cached / inp) * 100) : 0;

            const uncachedEl = q(root, `${periodKey}-uncached`);
            const cachedEl = q(root, `${periodKey}-cached`);
            const hitEl = q(root, `${periodKey}-hitrate`);
            const outEl = q(root, `${periodKey}-out`);
            const reqsEl = q(root, `${periodKey}-reqs`);
            const costEl = q(root, `${periodKey}-cost`);
            const savedEl = q(root, `${periodKey}-saved`);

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
        };

        applyPeriod('session', stats.session || {}, costs.session || { cost: 0, cacheSavings: 0 });
        applyPeriod('today', stats.today, costs.today);
        applyPeriod('week', stats.thisWeek, costs.thisWeek);
        applyPeriod('month', stats.thisMonth, costs.thisMonth);
        applyPeriod('alltime', stats.allTime, costs.allTime);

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
            banner.classList.remove('is-peak', 'is-offpeak');
            return;
        }

        const settings = controller.getSettings();
        const peak = getDeepSeekPeakStatus(new Date(), settings.holidayCache);
        banner.style.display = 'flex';
        banner.classList.toggle('is-peak', peak.isPeak);
        banner.classList.toggle('is-offpeak', !peak.isPeak);

        const pillText = peak.isPeak
            ? '<i class="fa-solid fa-triangle-exclamation"></i> DeepSeek &middot; Peak Surcharge (2&times; Tax)'
            : '<i class="fa-solid fa-circle-check"></i> DeepSeek &middot; Normal Pricing';

        let detailText = '';
        if (peak.isPeak) {
            detailText = `Normal pricing in <b>${escapeHtml(peak.countdown)}</b>`;
        } else if (peak.reason === 'weekend') {
            detailText = `Weekend &middot; Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;
        } else if (peak.reason === 'holiday') {
            detailText = `Chinese holiday &middot; Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;
        } else {
            detailText = `Next peak window in <b>${escapeHtml(peak.countdown)}</b>`;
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

        // Update active toolbar buttons
        root.querySelectorAll('[data-tut-metric]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tut-metric') === metric);
        });
        root.querySelectorAll('[data-tut-range]').forEach(btn => {
            btn.classList.toggle('active', Number(btn.getAttribute('data-tut-range')) === range);
        });

        const { points, legendModels } = computeChartSeries(range);

        let rangeTokens = 0;
        let rangeCost = 0;
        for (const p of points) {
            rangeTokens += p.visibleTokens;
            rangeCost += p.visibleCost;
        }
        if (summaryEl) {
            summaryEl.textContent = `${range}D: ${formatCompactNumber(rangeTokens)} · ${formatUsd(rangeCost)}`;
        }

        // Render clickable legend
        if (legendEl) {
            if (legendModels.length === 0) {
                legendEl.style.display = 'none';
                legendEl.innerHTML = '';
            } else {
                legendEl.style.display = 'flex';
                legendEl.innerHTML = legendModels.map((modelKey) => {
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

        // Render SVG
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

        // If rendered while hidden (liveW <= 10), keep renderedWidth = 0 so ResizeObserver
        // immediately re-renders at exact live dimensions once reopened.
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

        const cursorGroup = createSvgElement('g', { class: 'tut-cursors' });
        const gridGroup = createSvgElement('g', { class: 'tut-grid' });
        const barGroup = createSvgElement('g', { class: 'tut-bars' });
        const labelGroup = createSvgElement('g', { class: 'tut-labels' });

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
                    const sorted = [...pt.segments].sort((a, b) =>
                        (isCurrency ? b.cost - a.cost : b.tokens - a.tokens));
                    let cumY = barY + barH;
                    const r = Math.min(3, barW / 4);

                    for (let sIdx = 0; sIdx < sorted.length; sIdx++) {
                        const seg = sorted[sIdx];
                        const segVal = isCurrency ? seg.cost : seg.tokens;
                        if (segVal <= 0 || val <= 0) continue;
                        const segH = (segVal / val) * barH;
                        const segY = cumY - segH;
                        const isTop = segY <= barY + 0.05;
                        let pathD;
                        if (segH < r * 2 || !isTop) {
                            pathD = `M ${barX},${cumY} v-${segH} h${barW} v${segH} z`;
                        } else {
                            pathD = `M ${barX},${cumY} v-${segH - r} a${r},${r} 0 0 1 ${r},-${r} h${barW - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${segH - r} z`;
                        }

                        barGroup.appendChild(createSvgElement('path', {
                            d: pathD,
                            fill: seg.color,
                            'data-tut-bar-model': seg.modelKey,
                            'pointer-events': 'none',
                            'shape-rendering': 'geometricPrecision',
                        }));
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

    function renderConfigRows(root) {
        const listEl = q(root, 'config-list');
        if (!listEl) return;

        const stats = controller.getStats();
        const settings = controller.getSettings();
        const modelKeys = Object.keys(stats.byModel || {}).sort((a, b) => a.localeCompare(b));

        if (modelKeys.length === 0) {
            listEl.innerHTML = '<div style="font-size:12px;opacity:0.6;padding:10px;text-align:center;">No models tracked yet</div>';
            return;
        }

        const existingKeys = Array.from(listEl.querySelectorAll('[data-tut-config-key]'))
            .map(el => el.getAttribute('data-tut-config-key'));
        const sameKeyList = existingKeys.length === modelKeys.length &&
            existingKeys.every((k, i) => k === modelKeys[i]);

        if (!sameKeyList) {
            listEl.innerHTML = '';
            for (const modelKey of modelKeys) {
                const parsed = parseModelKey(modelKey);
                const color = controller.getModelColor(modelKey);
                const priceInfo = resolveCompositePrice(modelKey, settings);

                const row = document.createElement('div');
                row.className = 'tut-config-row';
                row.setAttribute('data-tut-config-key', modelKey);

                const isDeepSeek = parsed.source === 'deepseek';
                const hasFlex = parsed.source === 'openrouter' && Number.isFinite(priceInfo.flexIn);

                row.innerHTML = `
                    <div class="tut-config-head">
                        <input type="color" class="tut-color-picker" value="${escapeHtml(color)}" title="Bar color for ${escapeHtml(parsed.displayLabel)}">
                        <span class="tut-source-badge">${escapeHtml(parsed.sourceLabel)}</span>
                        <span class="tut-config-model" title="${escapeHtml(parsed.modelId)}">${escapeHtml(parsed.modelId)}</span>
                        <span class="tut-price-tag ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-tag></span>
                        <button type="button" class="tut-lock-btn ${priceInfo.manualLocked ? 'is-locked' : ''}" data-tut-row-lock title=""></button>
                    </div>
                    <div class="tut-config-inputs">
                        <div class="tut-price-field">
                            <label title="${isDeepSeek ? 'Normal (1x) input rate per 1M tokens — Peak hours add a 2x surcharge' : 'Uncached input rate per 1M tokens'}">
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
                            <label title="${isDeepSeek ? 'Normal (1x) output rate per 1M tokens — Peak hours add a 2x surcharge' : 'Output rate per 1M tokens'}">
                                ${isDeepSeek ? 'Normal Out' : 'Output'}
                            </label>
                            <div class="tut-price-input-box">
                                <span class="tut-price-prefix" aria-hidden="true">$</span>
                                <input type="number" data-tut-pout step="any" min="0" placeholder="0" value="${escapeHtml(formatPriceInputValue(priceInfo.out))}">
                                <span class="tut-price-suffix" aria-hidden="true">/1m tokens</span>
                            </div>
                        </div>
                    </div>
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
                const commitPrices = () => {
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
                        debounceTimer = setTimeout(commitPrices, 350);
                    });
                });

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

                syncConfigRowValues(row, modelKey, isDeepSeek, hasFlex);
                listEl.appendChild(row);
            }
            return;
        }

        // Update existing rows in-place without destroying active input focus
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
                tagEl.textContent = isDeepSeek ? 'Locked · 2× Peak Tax' : 'Locked';
            } else if (isDeepSeek) {
                tagEl.textContent = '2× Peak Tax auto';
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
    }

    function updateInstance(instance, { skipConfigRebuild = false } = {}) {
        const { root } = instance;
        const stats = controller.getStats();
        const costs = controller.getPeriodFinancials();
        const settings = controller.getSettings();
        const sourceInfo = controller.getActiveSourceInfo();

        updatePeakBanner(root);
        updateStatCards(root, stats, costs);
        renderChartForInstance(instance);
        if (!skipConfigRebuild) {
            renderConfigRows(root);
        }

        const tokEl = q(root, 'tokenizer-label');
        if (tokEl) tokEl.textContent = `Tokenizer: ${stats.tokenizer || 'Unknown'}`;

        const flexCheck = q(root, 'opt-openrouter-flex');
        if (flexCheck) flexCheck.checked = Boolean(settings.options?.openRouterFlex);

        const notifySel = q(root, 'peak-notify-select');
        if (notifySel) notifySel.value = settings.options?.peakNotifyMode || 'window';

        const wandSel = q(root, 'wand-period-select');
        if (wandSel) wandSel.value = settings.options?.wandCostPeriod || '1d';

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
            ? getDeepSeekPeakStatus(new Date(), settings.holidayCache)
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

        // Wire toolbar controls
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

        // Options & Sync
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

        const flexCheck = q(hostEl, 'opt-openrouter-flex');
        if (flexCheck) {
            flexCheck.addEventListener('change', () => {
                controller.setOption('openRouterFlex', flexCheck.checked);
                refreshAllInstances({ skipConfigRebuild: true });
            });
        }

        const notifySel = q(hostEl, 'peak-notify-select');
        if (notifySel) {
            notifySel.addEventListener('change', () => {
                controller.setOption('peakNotifyMode', notifySel.value);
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

        // Footer buttons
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
        if (resetAllBtn) {
            resetAllBtn.addEventListener('click', () => {
                if (confirm('Are you sure you want to reset ALL token usage data? This cannot be undone.')) {
                    controller.resetAll();
                    refreshAllInstances();
                    globalThis.toastr?.success?.('All token usage stats reset');
                }
            });
        }

        // ResizeObserver per chart canvas so opening collapsed drawers or resizing floating panel re-renders cleanly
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

        // Dragging via pointer events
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

        // Persist width changes on resize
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

    // Mount floating panel if it was previously left open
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

    // Watch connection source dropdowns + window resize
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

    // Periodic 30s tick to keep DeepSeek Peak countdowns accurate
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
