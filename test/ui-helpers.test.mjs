import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    DEFAULT_DISPLAY_SETTINGS,
    DEFAULT_OPTIONS,
    DEFAULT_PROVIDER_SETTINGS,
    EXTENSION_DISPLAY_NAME,
    EXTENSION_VERSION,
    PERIOD_DEFS,
} from '../src/constants.js';
import {
    buildChartHatchLegendHtml,
    buildCostTablesQuotaStatusHtml,
    buildDashboardMarkup,
    buildQuotaProviderOptionsHtml,
    buildQuotaTableHtml,
    computeChartSeriesForData,
    createResetAllCountdown,
    formatCacheHitPct,
    getAvailableQuotaProviders,
    hasPopulatedQuotaFields,
    pickAposematicResetColor,
    reconcilePeriodTotals,
} from '../src/ui.js';
import { createDefaultProviderQuotaConfig, getAllEnabledQuotaSnapshots, getEnabledProviderQuotas } from '../src/provider-quota.js';
import { addBucketUsage, createEmptyBucket } from '../storage.js';

test('DEFAULT_DISPLAY_SETTINGS enables Session and Today by default and includes This Year', () => {
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.session, true);
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.today, true);
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.week, false);
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.month, false);
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.year, false);
    assert.equal(DEFAULT_DISPLAY_SETTINGS.visiblePeriods.alltime, false);
    assert.ok(PERIOD_DEFS.some(p => p.key === 'year' && p.label === 'This Year'));
});

test('pickAposematicResetColor contrasts with active SillyTavern Main Text color', () => {
    // Chartreuse, green, cyan, blue, and neutral white text -> aposematic orange-red #ff4d2e
    assert.equal(pickAposematicResetColor('#7fff00'), '#ff4d2e');
    assert.equal(pickAposematicResetColor('rgb(132, 204, 22)'), '#ff4d2e');
    assert.equal(pickAposematicResetColor('#00e5ff'), '#ff4d2e');
    assert.equal(pickAposematicResetColor('#ffffff'), '#ff4d2e');

    // Red / orange main text shifts away from orange-red to maximum-contrast complementary aposematic tone
    const onRed = pickAposematicResetColor('#ff3b30');
    assert.notEqual(onRed, '#ff4d2e');
    assert.equal(onRed, '#00f5d4');
});

test('createResetAllCountdown enforces a 3-second countdown lockout before Reset All executes', () => {
    let tickCb = null;
    let cleared = 0;
    let confirmedCount = 0;
    const states = [];

    const machine = createResetAllCountdown({
        durationSec: 3,
        setIntervalFn: (fn) => {
            tickCb = fn;
            return 42;
        },
        clearIntervalFn: () => {
            cleared++;
        },
        onStateChange: (st) => states.push(st),
        onConfirm: () => {
            confirmedCount++;
        },
    });

    // Click Reset All -> 3s remaining, locked
    machine.start();
    assert.deepEqual(machine.getState(), { active: true, remaining: 3, ready: false });
    assert.equal(machine.confirm(), false);
    assert.equal(confirmedCount, 0);

    // Tick 1 -> 2s remaining, still locked
    tickCb();
    assert.deepEqual(machine.getState(), { active: true, remaining: 2, ready: false });
    assert.equal(machine.confirm(), false);

    // Tick 2 -> 1s remaining, still locked
    tickCb();
    assert.deepEqual(machine.getState(), { active: true, remaining: 1, ready: false });
    assert.equal(machine.confirm(), false);

    // Tick 3 -> 0s remaining, unlocked and ready
    tickCb();
    assert.deepEqual(machine.getState(), { active: true, remaining: 0, ready: true });
    assert.equal(machine.confirm(), true);
    assert.equal(confirmedCount, 1);
    assert.ok(cleared >= 1);
    assert.equal(states[states.length - 1].active, false);

    // Cancel aborts cleanly before expiry
    machine.start();
    assert.equal(machine.getState().active, true);
    machine.cancel();
    assert.equal(machine.getState().active, false);
    assert.equal(machine.confirm(), false);
    assert.equal(confirmedCount, 1);
});

test('computeChartSeriesForData splits DeepSeek Peak usage into Normal + Peak segments in tokens and cost', () => {
    const dsBucket = createEmptyBucket();
    // Normal: 1M uncached in + 1M out => 2M tokens, cost $0.75 ($0.15 + $0.60)
    addBucketUsage(dsBucket, { input: 1_000_000, cachedInput: 0, output: 1_000_000, isPeak: false });
    // Peak (2x): 500K uncached in + 500K out => 1M tokens, cost $0.75 (2 * ($0.075 + $0.30))
    addBucketUsage(dsBucket, { input: 500_000, cachedInput: 0, output: 500_000, isPeak: true });

    const now = new Date(2026, 11, 2, 12, 0, 0);
    const getDayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const res = computeChartSeriesForData({
        byDay: {
            [getDayKey(now)]: {
                input: 1_500_000,
                output: 1_500_000,
                total: 3_000_000,
                messageCount: 2,
                models: { 'deepseek::deepseek-flash': dsBucket },
            },
        },
        rangeDays: 7,
        settings: {},
        getDayKey,
        getModelColor: () => '#3b82f6',
        hiddenModels: new Set(),
        now,
    });

    assert.equal(res.hasPeakSegments, true);
    const todayPt = res.points[res.points.length - 1];
    assert.equal(todayPt.segments.length, 2);

    const normalSeg = todayPt.segments.find(s => !s.isPeakSegment);
    const peakSeg = todayPt.segments.find(s => s.isPeakSegment);
    assert.ok(normalSeg);
    assert.ok(peakSeg);
    assert.equal(normalSeg.tokens, 2_000_000);
    assert.equal(peakSeg.tokens, 1_000_000);
    assert.ok(Math.abs(normalSeg.cost - 0.75) < 1e-9);
    assert.ok(Math.abs(peakSeg.cost - 0.75) < 1e-9);
});

test('reconcilePeriodTotals and formatCacheHitPct never falsely display 100% when another model has <100% cache hit', () => {
    // Reproduces user bug scenario: deepseek-v4-pro at 100% cached + deepseek-flash at 54% cached
    const v4Pro = createEmptyBucket();
    addBucketUsage(v4Pro, { input: 300_000, cachedInput: 300_000, output: 2_000 });
    const flash = createEmptyBucket();
    addBucketUsage(flash, { input: 1_500, cachedInput: 810, output: 300 }); // 54% hit

    const sessionData = {
        input: 301_500,
        cachedInput: 300_810,
        output: 2_300,
        messageCount: 2,
        models: {
            'deepseek::deepseek-v4-pro': v4Pro,
            'deepseek::deepseek-flash': flash,
        },
    };

    const totals = reconcilePeriodTotals(sessionData);
    assert.equal(totals.input, 301_500);
    assert.equal(totals.cached, 300_810);
    assert.equal(totals.uncached, 690);

    const hitStr = formatCacheHitPct(totals.cached, totals.input);
    assert.notEqual(hitStr, '100%');
    assert.equal(hitStr, '99.7%');

    // Exact 100% still displays 100%
    assert.equal(formatCacheHitPct(300_000, 300_000), '100%');
    assert.equal(formatCacheHitPct(0, 300_000), '0%');
});

test('computeChartSeriesForData supports 24H hourly mode and green OpenRouter Flex hatched segments', () => {
    const orBucket = createEmptyBucket();
    addBucketUsage(orBucket, { input: 100_000, cachedInput: 50_000, output: 10_000, cost: 0.20, isFlex: false });
    addBucketUsage(orBucket, { input: 100_000, cachedInput: 50_000, output: 10_000, cost: 0.10, isFlex: true });

    const now = new Date(2026, 11, 4, 18, 30, 0);
    const getDayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const getHourKey = (d) => `${getDayKey(d)}T${String(d.getHours()).padStart(2, '0')}`;

    const res = computeChartSeriesForData({
        byDay: {},
        byHour: {
            [getHourKey(now)]: {
                input: 200_000,
                cachedInput: 100_000,
                output: 20_000,
                total: 220_000,
                messageCount: 2,
                models: { 'openrouter::openai/gpt-5.2': orBucket },
            },
        },
        rangeDays: 1,
        settings: { display: { timeFormat: '24h', dateOrder: 'YMD', monthFormat: 'short' } },
        getDayKey,
        getHourKey,
        getModelColor: () => '#6366f1',
        hiddenModels: new Set(),
        now,
    });

    assert.equal(res.isHourly, true);
    assert.equal(res.points.length, 24);
    assert.equal(res.hasFlexSegments, true);

    const lastPt = res.points[23];
    assert.equal(lastPt.displayDate, '18:00');
    assert.equal(lastPt.segments.length, 2);
    const stdSeg = lastPt.segments.find(s => !s.isFlexSegment);
    const flexSeg = lastPt.segments.find(s => s.isFlexSegment);
    assert.ok(stdSeg);
    assert.ok(flexSeg);
    assert.equal(flexSeg.hatchType, 'flex');
    assert.equal(stdSeg.tokens, 110_000);
    assert.equal(flexSeg.tokens, 110_000);
});

test('Wave 2 defaults, dashboard layout, About drawer, and copy invariants hold', () => {
    const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(EXTENSION_DISPLAY_NAME, manifest.display_name);
    assert.equal(EXTENSION_VERSION, manifest.version);
    assert.equal(pkg.version, manifest.version);
    assert.equal(DEFAULT_OPTIONS.pricingAutoRefresh, 'daily');
    assert.equal(DEFAULT_OPTIONS.openRouterForceProviderFlex, true);

    const html = buildDashboardMarkup();

    // Mirrored UI invariant: zero static DOM IDs inside buildDashboardMarkup
    assert.doesNotMatch(html, /\sid\s*=/i);

    // Top-level collapsible drawers order: Extension Configuration -> Provider Settings -> Data Management -> About
    const idxConfig = html.indexOf('<b>Extension Configuration</b>');
    const idxProvider = html.indexOf('<b>Provider Settings</b>');
    const idxData = html.indexOf('<b>Data Management</b>');
    const idxAbout = html.indexOf('<b>About</b>');
    assert.ok(idxConfig > 0);
    assert.ok(idxProvider > idxConfig);
    assert.ok(idxData > idxProvider);
    assert.ok(idxAbout > idxData);

    // Auto-Refresh Pricing control
    assert.match(html, /data-tut="pricing-auto-refresh"/);
    assert.match(html, /value="daily">Daily \(24h\)</);
    assert.match(html, /value="weekly">Weekly \(7d\)</);
    assert.match(html, /value="manual">Manual Only</);

    // OpenRouter split toggles & clean copy
    assert.match(html, /data-tut="opt-openrouter-flex"[\s\S]*Prioritize Cheapest Endpoint/);
    assert.match(html, /data-tut="openrouter-force-provider-wrap"[^>]*style="display:none;"/);
    assert.match(html, /data-tut="opt-openrouter-force-provider"[\s\S]*Force Provider Order/);

    // Chart header has hatch legend slot and no chart-summary
    assert.match(html, /data-tut="chart-hatch-legend"/);
    assert.doesNotMatch(html, /data-tut="chart-summary"/);

    // Cost tables keep cached count and hit % inline inside .tut-metric-val-inline
    assert.match(html, /tut-metric-val-inline[\s\S]*data-tut="session-cached"[\s\S]*data-tut="session-hitrate"/);

    // About copy & removal of Tokenizer readout and Flex (:floor) pairings
    assert.ok(html.includes(`${EXTENSION_DISPLAY_NAME} v${EXTENSION_VERSION}`));
    assert.ok(html.includes("Forked from @Vibecoder9000's Token Usage Tracker (commit <code>aa40c45</code>). Their original idea laid the groundwork for this extension!"));
    assert.ok(html.includes("Maintained by @ITSundae (Discord: @it_sundae). Please forward issues / feedback through the SillyTavern Discord's thread."));
    assert.doesNotMatch(html, /Tokenizer:/i);
    assert.doesNotMatch(html, /Flex\s*\(:floor\)/i);
    assert.doesNotMatch(html, /Flex Pricing\s*\(:floor\)/i);
});

test('Batch 1 (B-05, F-10, F-07) defaults, markup, OpenRouter Peak+Flex chart segments, and Peak legend copy hold', () => {
    assert.equal(DEFAULT_DISPLAY_SETTINGS.showChart, true);
    assert.equal(DEFAULT_PROVIDER_SETTINGS.deepseek.bannerMode, 'peak_and_holiday');

    const html = buildDashboardMarkup();
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // Mirrored UI invariant: zero static DOM IDs
    assert.doesNotMatch(html, /\sid\s*=/i);

    // F-07: Show Chart toggle placed right before Displayed Cost Tables
    const idxShowChart = html.indexOf('data-tut="disp-show-chart"');
    const idxDisplayedTables = html.indexOf('Displayed Cost Tables');
    assert.ok(idxShowChart > 0);
    assert.ok(idxDisplayedTables > idxShowChart);

    // F-07: Force Provider Order flush alignment (no .tut-child-option indentation) while hidden when :floor is off
    assert.match(html, /<div data-tut="openrouter-force-provider-wrap" style="display:none;">/);
    assert.doesNotMatch(html, /tut-child-option/);
    assert.doesNotMatch(css, /\.tut-child-option\b/);

    // F-10: DeepSeek Banner Display dropdown with exact options
    assert.match(html, /data-tut="opt-deepseek-banner-mode"/);
    assert.match(html, /value="peak_and_holiday">Peak &amp; Holiday<\/option>/);
    assert.match(html, /value="peak_only">Peak Only<\/option>/);
    assert.match(html, /value="always">Always<\/option>/);
    assert.match(html, /value="off">Off<\/option>/);

    // F-07: Chart header legend reads "Peak" without "(2×)"
    const hatchHtml = buildChartHatchLegendHtml({ hasPeakSegments: true, hasFlexSegments: true });
    assert.match(hatchHtml, /<span class="tut-legend-hatch-swatch"><\/span>Peak<\/span>/);
    assert.match(hatchHtml, /<span class="tut-legend-flex-swatch"><\/span>Flex<\/span>/);
    assert.doesNotMatch(hatchHtml.replace(/title="[^"]*"/g, ''), /Peak\s*\(2/i);

    // B-05: OpenRouter bucket with Normal + Flex + Peak renders solid, Flex, and amber Peak hatched segments
    const orBucket = createEmptyBucket();
    addBucketUsage(orBucket, { input: 100_000, output: 20_000, cost: 0.12, isPeak: false, isFlex: false, subProvider: 'DeepInfra' });
    addBucketUsage(orBucket, { input: 100_000, output: 20_000, cost: 0.08, isPeak: false, isFlex: true, subProvider: 'DeepInfra' });
    addBucketUsage(orBucket, { input: 100_000, output: 20_000, cost: 0.24, isPeak: true, isFlex: false, subProvider: 'DeepSeek' });

    const now = new Date(2026, 11, 2, 12, 0, 0);
    const getDayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const series = computeChartSeriesForData({
        byDay: {
            [getDayKey(now)]: {
                input: 300_000,
                output: 60_000,
                total: 360_000,
                messageCount: 3,
                models: { 'openrouter::deepseek/deepseek-v4-pro': orBucket },
            },
        },
        rangeDays: 7,
        settings: {},
        getDayKey,
        getModelColor: () => '#6366f1',
        hiddenModels: new Set(),
        now,
    });

    assert.equal(series.hasPeakSegments, true);
    assert.equal(series.hasFlexSegments, true);
    const pt = series.points[series.points.length - 1];
    assert.equal(pt.segments.length, 3);
    const baseSeg = pt.segments.find(s => s.hatchType === null);
    const flexSeg = pt.segments.find(s => s.hatchType === 'flex');
    const peakSeg = pt.segments.find(s => s.hatchType === 'peak');
    assert.ok(baseSeg && flexSeg && peakSeg);
    assert.equal(baseSeg.tokens, 120_000);
    assert.equal(flexSeg.tokens, 120_000);
    assert.equal(peakSeg.tokens, 120_000);
    assert.equal(peakSeg.isPeakSegment, true);
    assert.equal(flexSeg.isFlexSegment, true);
    assert.ok(Math.abs((baseSeg.cost + flexSeg.cost + peakSeg.cost) - 0.44) < 1e-9);
});

test('Batch 2 (F-05) add-provider bar, empty & populated quota table, Cost Tables quota status, and zero-ID/copy invariants hold', () => {
    const html = buildDashboardMarkup();

    // Mirrored UI invariant: zero static DOM IDs inside buildDashboardMarkup
    assert.doesNotMatch(html, /\sid\s*=/i);

    // Privacy & copy invariants
    assert.doesNotMatch(html, /legacy\s*subscri/i);
    assert.doesNotMatch(html, /\(active\)/i);

    // Add-provider bar with Provider dropdown + inline '+' button, no old single-provider checkbox/status
    assert.match(html, /data-tut="quota-provider-select"/);
    assert.match(html, /<option value="openrouter">OpenRouter<\/option>/);
    assert.match(html, /<option value="deepseek">DeepSeek<\/option>/);
    assert.match(html, /<option value="chutes">Chutes<\/option>/);
    assert.match(html, /<button[^>]*data-tut="quota-add-btn"[^>]*title="Add provider quota alert"[^>]*>\+<\/button>/);
    assert.doesNotMatch(html, /data-tut="quota-enabled"/);
    assert.doesNotMatch(html, /data-tut="quota-fields"/);
    assert.doesNotMatch(html, /data-tut="quota-live-status"/);

    // Empty table state in unpopulated box
    assert.match(html, /data-tut="quota-table-wrap"[\s\S]*No alerts for provider quotas or spend limits set\./);
    assert.equal(
        buildQuotaTableHtml([]),
        '<div class="tut-quota-empty" data-tut="quota-empty-state">No alerts for provider quotas or spend limits set.</div>',
    );

    // Cost Tables section includes hidden-by-default live quota status block
    const idxPeriodsStack = html.indexOf('data-tut="periods-stack"');
    const idxConfig = html.indexOf('<b>Extension Configuration</b>');
    const idxCostStatus = html.indexOf('data-tut="cost-tables-quota-status"');
    assert.ok(idxPeriodsStack > 0 && idxCostStatus > idxPeriodsStack && idxCostStatus < idxConfig);
    assert.match(html, /data-tut="cost-tables-quota-status"[^>]*style="display:none;"/);

    // Provider options helper filters out local/non-quota backends & aliases and disables already-added providers
    const providers = getAvailableQuotaProviders({
        byModel: {
            'ollama::llama3': {},
            'llamacpp::mistral': {},
            'kobold::model': {},
            'koboldhorde::model': {},
            'horde::model': {},
            'textgenerationwebui::model': {},
            'vllm::qwen': {},
            'tabby::exl2': {},
            'unknown::x': {},
        },
    });
    assert.ok(providers.some(p => p.source === 'openrouter' && p.label === 'OpenRouter'));
    assert.ok(providers.some(p => p.source === 'novel' && p.label === 'NovelAI'));
    assert.ok(providers.some(p => p.source === 'electronhub' && p.label === 'ElectronHub'));
    for (const excluded of ['kobold', 'koboldhorde', 'horde', 'textgenerationwebui', 'llamacpp', 'ollama', 'vllm', 'tabby', 'unknown', 'anthropic', 'workersai']) {
        assert.equal(providers.some(p => p.source === excluded), false, `Expected ${excluded} to be excluded`);
    }
    for (const excludedLabel of ['AI Horde', 'Ollama', 'KoboldAI', 'llama.cpp', 'vLLM', 'TabbyAPI', 'TextGen WebUI', 'Unknown']) {
        assert.equal(providers.some(p => p.label === excludedLabel), false, `Expected label ${excludedLabel} to be excluded`);
    }
    const optsHtml = buildQuotaProviderOptionsHtml(providers, new Set(['openrouter']));
    assert.match(optsHtml, /<option value="openrouter" disabled>OpenRouter<\/option>/);
    assert.doesNotMatch(optsHtml, /\(active\)/i);

    // Populated 5-column table with Row 1 ({provider} + Alert Window) & Row 2 (× + 3s confirm) alignment
    const sampleSettings = {
        providerQuotas: {
            openrouter: {
                enabled: true,
                alertStartPct: 90,
                spendLimitUsd: 25,
                spendWindowMode: 'rolling-hours',
                spendWindowValue: 12,
                requestLimit: 500,
                requestWindowMode: 'daily-utc',
                requestWindowValue: null,
            },
            chutes: {
                enabled: true,
                alertStartPct: 75,
                spendLimitUsd: null,
                spendWindowMode: 'rolling-hours',
                spendWindowValue: null,
                requestLimit: null,
                requestWindowMode: 'daily-local',
                requestWindowValue: null,
            },
        },
        providerQuotaState: {
            openrouter: {
                events: [
                    [new Date('2026-12-14T08:00:00Z').getTime(), 5.0],
                    [new Date('2026-12-14T09:00:00Z').getTime(), 7.5],
                ],
            },
        },
    };

    const enabledEntries = getEnabledProviderQuotas(sampleSettings.providerQuotas);
    const tableHtml = buildQuotaTableHtml(enabledEntries);

    assert.doesNotMatch(tableHtml, /\sid\s*=/i);
    assert.doesNotMatch(tableHtml, /legacy\s*subscri/i);
    assert.doesNotMatch(tableHtml, /rowspan="2"/);
    assert.match(tableHtml, /<colgroup>[\s\S]*<col class="tut-quota-col-provider">[\s\S]*<col class="tut-quota-col-quota">[\s\S]*<col class="tut-quota-col-window">[\s\S]*<col class="tut-quota-col-period">[\s\S]*<col class="tut-quota-col-alert">[\s\S]*<\/colgroup>/);
    assert.match(tableHtml, /<th[^>]*class="tut-quota-col-provider"[^>]*><\/th>/);
    assert.match(tableHtml, /<th[^>]*>Quota<\/th>/);
    assert.match(tableHtml, /<th[^>]*>Window<\/th>/);
    assert.match(tableHtml, /<th[^>]*>Period<\/th>/);
    assert.match(tableHtml, /<th[^>]*>Alert Window<\/th>/);

    // Row 1 (Spend) holds {provider} name in Col 1 and Alert Window dropdown in Col 5
    assert.match(tableHtml, /<tbody class="tut-quota-entry" data-tut-quota-row="openrouter"[^>]*>[\s\S]*<tr class="tut-quota-row-spend">[\s\S]*<td class="tut-quota-cell-provider">[\s\S]*OpenRouter[\s\S]*<td class="tut-quota-cell-alert">[\s\S]*<option value="90" selected>90%<\/option>[\s\S]*<\/tr>/);
    // Row 2 (Requests) holds × button + hidden 3s aposematic delete confirmation in Col 1 and empty Col 5
    assert.match(tableHtml, /<tr class="tut-quota-row-requests">[\s\S]*<td class="tut-quota-cell-remove">[\s\S]*data-tut-quota-remove="openrouter"[^>]*>×<\/button>[\s\S]*data-tut-quota-confirm-bar="openrouter"[^>]*style="display:none;"[\s\S]*data-tut-quota-confirm="openrouter"[^>]*disabled[^>]*>3s<\/button>[\s\S]*data-tut-quota-cancel="openrouter"[^>]*>Cancel<\/button>[\s\S]*<td class="tut-quota-cell-alert-empty"><\/td>[\s\S]*<\/tr>/);

    assert.match(tableHtml, /placeholder="Not Set"/);
    assert.match(tableHtml, /<span class="tut-price-prefix" aria-hidden="true">\$<\/span>[\s\S]*data-tut-quota-field="spendLimitUsd"[\s\S]*<span class="tut-price-suffix" aria-hidden="true">USD<\/span>/);
    assert.match(tableHtml, /data-tut-quota-field="requestLimit"[\s\S]*<span class="tut-price-suffix" aria-hidden="true">requests<\/span>/);
    assert.match(tableHtml, />Rolling Hours</);
    assert.match(tableHtml, />Rolling Days</);
    assert.match(tableHtml, />Daily</);
    assert.match(tableHtml, />Weekly</);
    assert.doesNotMatch(tableHtml, />Daily \(UTC\)</);
    assert.doesNotMatch(tableHtml, />Daily \(Local\)</);
    // Daily mode swaps Window cell into compact Timezone dropdown (preserving migrated 'local' for Chutes)
    assert.match(tableHtml, /data-tut-quota-row="chutes"[\s\S]*data-tut-quota-win-cell="requests" data-tut-quota-win-kind="daily"[\s\S]*data-tut-quota-field="requestWindowTz"[\s\S]*<option value="local" selected>Local<\/option>/);

    // Cost Tables quota status summary
    assert.equal(buildCostTablesQuotaStatusHtml([]), '');
    const snapshots = getAllEnabledQuotaSnapshots(sampleSettings, new Date('2026-12-14T10:00:00Z'));
    const statusHtml = buildCostTablesQuotaStatusHtml(snapshots);
    assert.doesNotMatch(statusHtml, /\sid\s*=/i);
    assert.match(statusHtml, /OpenRouter:/);
    assert.match(statusHtml, /\$12\.50 \/ \$25\.00 \(50%\)/);
    assert.match(statusHtml, /2 \/ 500 requests \(0%\)/);
    assert.match(statusHtml, /Requests: Daily \(UTC\)/);
    assert.match(statusHtml, /Chutes:/);
    assert.match(statusHtml, /No limits set/);
});

test('F-05b & F-11: Weekly [Timezone] before [Weekday] ordering, CSS column caps, and 3s aposematic delete confirmation hold', () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // Column 1 capped (~120px with left padding), table-layout: fixed, uniform 30px control height, and aposematic delete confirm
    assert.match(css, /\.tut-quota-table\s*\{[^}]*table-layout:\s*fixed;/);
    assert.match(css, /\.tut-quota-col-provider\s*\{[^}]*width:\s*120px;[^}]*max-width:\s*120px;/);
    assert.match(css, /\.tut-quota-cell-provider\s*\{[^}]*max-width:\s*120px;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*break-word;/);
    assert.match(css, /\.tut-quota-input-box\s*\{[^}]*height:\s*30px;/);
    assert.match(css, /\.tut-quota-weekday-select\s*\{[^}]*height:\s*30px;/);
    assert.match(css, /\.tut-quota-confirm-btn\s*\{[^}]*var\(--tut-reset-all-color/);

    // Freshly added blank row has Not Set and hasPopulatedQuotaFields === false
    const blankRowCfg = { ...createDefaultProviderQuotaConfig(), enabled: true };
    assert.equal(hasPopulatedQuotaFields(blankRowCfg), false);
    const blankHtml = buildQuotaTableHtml([{ source: 'makersuite', label: 'Google AI Studio', config: blankRowCfg }]);
    assert.match(blankHtml, /<span class="tut-quota-provider-name" title="Google AI Studio">Google AI Studio<\/span>/);
    assert.match(blankHtml, /data-tut-quota-field="spendLimitUsd"[^>]*placeholder="Not Set" value=""/);
    assert.match(blankHtml, /data-tut-quota-field="spendWindowValue"[^>]*placeholder="Not Set" value=""/);
    assert.match(blankHtml, /data-tut-quota-field="requestLimit"[^>]*placeholder="Not Set" value=""/);

    // Weekly mode renders [Timezone] strictly before [Weekday] inside Window cell
    const nanoSettings = {
        providerQuotas: {
            nanogpt: {
                enabled: true,
                alertStartPct: 75,
                spendLimitUsd: 15,
                spendWindowMode: 'weekly',
                spendWindowTz: 'America/Los_Angeles',
                spendResetWeekday: 5,
                requestLimit: 2000,
                requestWindowMode: 'weekly',
                requestWindowTz: 'UTC',
                requestResetWeekday: 1,
            },
        },
    };
    assert.equal(hasPopulatedQuotaFields(nanoSettings.providerQuotas.nanogpt), true);
    const nanoEntries = getEnabledProviderQuotas(nanoSettings.providerQuotas);
    const nanoHtml = buildQuotaTableHtml(nanoEntries);

    const spendWinStart = nanoHtml.indexOf('data-tut-quota-win-cell="spend"');
    const spendTzIdx = nanoHtml.indexOf('data-tut-quota-field="spendWindowTz"', spendWinStart);
    const spendWdIdx = nanoHtml.indexOf('data-tut-quota-field="spendResetWeekday"', spendWinStart);
    const spendPeriodIdx = nanoHtml.indexOf('data-tut-quota-field="spendWindowMode"', spendWinStart);
    assert.ok(spendWinStart > 0 && spendTzIdx > spendWinStart && spendWdIdx > spendTzIdx && spendPeriodIdx > spendWdIdx);
    assert.match(nanoHtml, /data-tut-quota-field="spendWindowTz"[\s\S]*<option value="America\/Los_Angeles" selected>PT<\/option>/);
    assert.match(nanoHtml, /data-tut-quota-field="spendResetWeekday"[\s\S]*<option value="5" selected>Fri<\/option>/);

    const reqWinStart = nanoHtml.indexOf('data-tut-quota-win-cell="requests"');
    const reqTzIdx = nanoHtml.indexOf('data-tut-quota-field="requestWindowTz"', reqWinStart);
    const reqWdIdx = nanoHtml.indexOf('data-tut-quota-field="requestResetWeekday"', reqWinStart);
    const reqPeriodIdx = nanoHtml.indexOf('data-tut-quota-field="requestWindowMode"', reqWinStart);
    assert.ok(reqWinStart > 0 && reqTzIdx > reqWinStart && reqWdIdx > reqTzIdx && reqPeriodIdx > reqWdIdx);
    assert.match(nanoHtml, /data-tut-quota-field="requestWindowTz"[\s\S]*<option value="UTC" selected>UTC<\/option>/);
    assert.match(nanoHtml, /data-tut-quota-field="requestResetWeekday"[\s\S]*<option value="1" selected>Mon<\/option>/);

    // 3s aposematic delete countdown flow mirrors createResetAllCountdown (3s -> 2s -> 1s -> Confirm)
    let tickCb = null;
    let deleted = 0;
    const labelLog = [];
    const deleteCountdown = createResetAllCountdown({
        durationSec: 3,
        setIntervalFn: (fn) => {
            tickCb = fn;
            return 7;
        },
        clearIntervalFn: () => {},
        onStateChange: (st) => {
            if (st.active) {
                labelLog.push(st.ready ? 'Remove' : `${st.remaining}s`);
            }
        },
        onConfirm: () => {
            deleted++;
        },
    });
    deleteCountdown.start();
    assert.equal(deleteCountdown.confirm(), false);
    tickCb();
    assert.equal(deleteCountdown.confirm(), false);
    tickCb();
    assert.equal(deleteCountdown.confirm(), false);
    tickCb();
    assert.deepEqual(labelLog, ['3s', '2s', '1s', 'Remove']);
    assert.equal(deleteCountdown.confirm(), true);
    assert.equal(deleted, 1);

    // Cost Tables status tooltip includes Weekly (UTC Mon)
    const nanoSnaps = getAllEnabledQuotaSnapshots(nanoSettings, new Date('2026-12-14T10:00:00Z'));
    const nanoStatusHtml = buildCostTablesQuotaStatusHtml(nanoSnaps);
    assert.match(nanoStatusHtml, /Weekly \(UTC Mon\)/);
    assert.match(nanoStatusHtml, /Weekly \(PT Fri\)/);
});
