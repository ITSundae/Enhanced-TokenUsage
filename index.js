/**
 * Token Usage Tracker (Enhanced Fork) for SillyTavern
 *
 * Tracks per-provider + per-model input/cached/output token usage and cost across
 * SillyTavern's Chat Completion and Text Completion pipelines, with live pricing
 * sync, DeepSeek Peak/Off-Peak tracking & alerts, OpenRouter Flex (:floor) support,
 * and a mirrored draggable Floating Panel accessible from the Chat Bar Extensions menu.
 */

import {
    eventSource,
    event_types,
    main_api,
    streamingProcessor,
    saveSettingsDebounced,
    getGeneratingModel,
} from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { getTokenCountAsync, getFriendlyTokenizerName } from '../../../tokenizers.js';
import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import {
    DEFAULT_DISPLAY_SETTINGS,
    DEFAULT_FLOATING_PANEL,
    DEFAULT_OPTIONS,
    DEFAULT_PROVIDER_SETTINGS,
    EXTENSION_NAME,
    PERIOD_DEFS,
    SOURCE_METADATA,
    makeModelKey,
    normalizeSource,
    stripRoutingVariant,
} from './src/constants.js';
import { getDeepSeekPeakStatus, isDeepSeekUpstream, normalizeDeepSeekBannerMode } from './src/deepseek-peak.js';
import {
    createDefaultProviderQuotaConfig,
    getProviderQuotaSnapshot,
    migrateLegacyChutesQuota,
    recordProviderQuotaEvent,
    sanitizeProviderQuotaConfig,
    sanitizeProviderQuotaState,
} from './src/provider-quota.js';
import {
    computeQuickPeriodSummary,
    evaluateBucketFinancials,
    formatRefreshSummaryToast,
    migrateLegacyPriceAndColorMaps,
    refreshAllPricing,
    resolveCompositePrice,
    sanitizePriceEntry,
    shouldAutoRefreshPricing,
} from './src/pricing.js';
import {
    awaitLatestCapture,
    extractUsageFromPayload,
    getLastCapture,
    installFetchTap,
    resetCaptureState,
    resolveFlexFlag,
} from './src/capture.js';
import {
    addBucketUsage,
    buildUsageCsv,
    createEmptyBucket,
    createEmptyRuntime,
    deserializeUsage,
    mergeBuckets,
    migrateToV3,
    serializeUsage,
} from './storage.js';
import { formatCacheHitPct, mountExtensionUI } from './src/ui.js';

const defaultSettings = {
    showInTopBar: true,
    modelColors: {},
    modelPrices: {},
    fetchedPrices: {},
    holidayCache: {},
    lastPriceRefreshAt: null,
    lastNotifiedPeakWindow: null,
    lastNotifiedExceptionKey: null,
    options: { ...DEFAULT_OPTIONS },
    display: structuredClone(DEFAULT_DISPLAY_SETTINGS),
    providerSettings: structuredClone(DEFAULT_PROVIDER_SETTINGS),
    providerQuotas: {},
    providerQuotaState: {},
    floatingPanel: { ...DEFAULT_FLOATING_PANEL },
    chartWidths: { drawer: 0, floating: 0 },
    usage: serializeUsage(createEmptyRuntime()),
};

let usageRuntime = null;
let uiController = null;
let lastPeakAlertMs = 0;

function getSettings() {
    return extension_settings[EXTENSION_NAME];
}

function saveSettings() {
    saveSettingsDebounced();
}

function loadSettings() {
    if (!extension_settings[EXTENSION_NAME] || typeof extension_settings[EXTENSION_NAME] !== 'object') {
        extension_settings[EXTENSION_NAME] = structuredClone(defaultSettings);
    }

    const settings = extension_settings[EXTENSION_NAME];
    if (!settings.modelColors || typeof settings.modelColors !== 'object') settings.modelColors = {};
    if (!settings.modelPrices || typeof settings.modelPrices !== 'object') settings.modelPrices = {};
    if (!settings.fetchedPrices || typeof settings.fetchedPrices !== 'object') settings.fetchedPrices = {};
    if (!settings.holidayCache || typeof settings.holidayCache !== 'object') settings.holidayCache = {};
    if (!settings.options || typeof settings.options !== 'object') settings.options = { ...DEFAULT_OPTIONS };
    for (const [k, v] of Object.entries(DEFAULT_OPTIONS)) {
        if (settings.options[k] === undefined) settings.options[k] = v;
    }
    if (!['daily', 'weekly', 'manual'].includes(settings.options.pricingAutoRefresh)) {
        settings.options.pricingAutoRefresh = DEFAULT_OPTIONS.pricingAutoRefresh;
    }
    if (!settings.floatingPanel || typeof settings.floatingPanel !== 'object') {
        settings.floatingPanel = { ...DEFAULT_FLOATING_PANEL };
    }
    for (const [k, v] of Object.entries(DEFAULT_FLOATING_PANEL)) {
        if (settings.floatingPanel[k] === undefined) settings.floatingPanel[k] = v;
    }
    if (!settings.chartWidths || typeof settings.chartWidths !== 'object') {
        settings.chartWidths = { drawer: 0, floating: 0 };
    }
    if (!settings.display || typeof settings.display !== 'object') {
        settings.display = structuredClone(DEFAULT_DISPLAY_SETTINGS);
    }
    if (!settings.display.visiblePeriods || typeof settings.display.visiblePeriods !== 'object') {
        settings.display.visiblePeriods = { ...DEFAULT_DISPLAY_SETTINGS.visiblePeriods };
    }
    for (const def of PERIOD_DEFS) {
        if (settings.display.visiblePeriods[def.key] === undefined) {
            settings.display.visiblePeriods[def.key] = Boolean(DEFAULT_DISPLAY_SETTINGS.visiblePeriods[def.key]);
        }
    }
    if (!settings.display.providerGrouping || typeof settings.display.providerGrouping !== 'object') {
        settings.display.providerGrouping = {};
    }
    for (const [k, v] of Object.entries(DEFAULT_DISPLAY_SETTINGS)) {
        if (k === 'visiblePeriods' || k === 'providerGrouping') continue;
        if (settings.display[k] === undefined) {
            settings.display[k] = v;
        }
    }
    settings.display.showChart = settings.display.showChart !== false;
    if (!settings.providerSettings || typeof settings.providerSettings !== 'object') {
        settings.providerSettings = structuredClone(DEFAULT_PROVIDER_SETTINGS);
    }
    if (!settings.providerSettings.selectedQuotaProvider) {
        settings.providerSettings.selectedQuotaProvider = DEFAULT_PROVIDER_SETTINGS.selectedQuotaProvider;
    }
    if (!settings.providerSettings.deepseek || typeof settings.providerSettings.deepseek !== 'object') {
        settings.providerSettings.deepseek = { ...DEFAULT_PROVIDER_SETTINGS.deepseek };
    }
    for (const [k, v] of Object.entries(DEFAULT_PROVIDER_SETTINGS.deepseek)) {
        if (settings.providerSettings.deepseek[k] === undefined) {
            settings.providerSettings.deepseek[k] = v;
        }
    }
    settings.providerSettings.deepseek.bannerMode = normalizeDeepSeekBannerMode(
        settings.providerSettings.deepseek.bannerMode,
    );
    migrateLegacyChutesQuota(settings);
    if (!settings.providerQuotas || typeof settings.providerQuotas !== 'object') {
        settings.providerQuotas = {};
    }
    if (!settings.providerQuotaState || typeof settings.providerQuotaState !== 'object') {
        settings.providerQuotaState = {};
    }
    for (const [src, qCfg] of Object.entries(settings.providerQuotas)) {
        settings.providerQuotas[src] = sanitizeProviderQuotaConfig(qCfg);
    }
    for (const [src, qState] of Object.entries(settings.providerQuotaState)) {
        settings.providerQuotaState[src] = sanitizeProviderQuotaState(qState, settings.providerQuotas[src]);
    }
    if (settings.lastNotifiedExceptionKey === undefined) {
        settings.lastNotifiedExceptionKey = null;
    }

    const needsMigration = !settings.usage || settings.usage.v !== 3;
    if (needsMigration) {
        if (settings.usage && !settings.usageV2Backup && (settings.usage.v === 2 || settings.usage.byDay)) {
            settings.usageV2Backup = structuredClone(settings.usage);
        }
        settings.usage = migrateToV3(settings.usage || {});
        migrateLegacyPriceAndColorMaps(settings);
        saveSettings();
        console.log('[Token Usage Tracker] Migrated usage data to v3 provider+cache schema');
    }

    usageRuntime = deserializeUsage(settings.usage);
    if (!usageRuntime.session.startTime) {
        usageRuntime.session.startTime = new Date().toISOString();
        persistUsage();
    }

    return settings;
}

function persistUsage() {
    const settings = getSettings();
    settings.usage = serializeUsage(usageRuntime);
    saveSettings();
}

function getDayKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function getHourKey(date = new Date()) {
    const hour = String(date.getHours()).padStart(2, '0');
    return `${getDayKey(date)}T${hour}`;
}

function getWeekKey(date = new Date()) {
    const year = date.getFullYear();
    const startOfYear = new Date(year, 0, 1);
    const days = Math.floor((date.getTime() - startOfYear.getTime()) / (24 * 60 * 60 * 1000));
    const weekNumber = Math.ceil((days + startOfYear.getDay() + 1) / 7);
    return `${year}-W${String(weekNumber).padStart(2, '0')}`;
}

function getMonthKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
}

function getYearKey(date = new Date()) {
    return String(date.getFullYear());
}

function getActiveSourceInfo() {
    let context = null;
    try {
        context = getContext();
    } catch {
        context = null;
    }

    const api = context?.mainApi || main_api || 'unknown';
    let source = api;
    if (api === 'openai') {
        const domSource = typeof document !== 'undefined'
            ? document.getElementById('chat_completion_source')?.value
            : null;
        source = context?.chatCompletionSettings?.chat_completion_source || domSource || 'openai';
    }

    const normalized = normalizeSource(source);
    const meta = SOURCE_METADATA[normalized] || {
        label: normalized.charAt(0).toUpperCase() + normalized.slice(1),
    };

    let modelId = null;
    try {
        modelId = stripRoutingVariant(getGeneratingModel?.() || '');
    } catch {
        modelId = null;
    }

    return {
        source: normalized,
        sourceLabel: meta.label,
        modelId: modelId && modelId !== 'unknown' ? modelId : null,
        isDeepSeek: normalized === 'deepseek',
    };
}

function maybeNotifyDeepSeekPeak({ source, upstreamProvider = null, timestamp = new Date() } = {}) {
    const normalized = normalizeSource(source);
    const isDirectDeepSeek = normalized === 'deepseek';
    const isOpenRouterDeepSeek = normalized === 'openrouter' && isDeepSeekUpstream(upstreamProvider);
    if (!isDirectDeepSeek && !isOpenRouterDeepSeek) return;

    const settings = getSettings();
    const mode = settings.options?.peakNotifyMode || 'window';
    if (mode === 'off') return;

    const nowMs = Date.now();
    if (nowMs - lastPeakAlertMs < 2000) return;

    const peak = getDeepSeekPeakStatus(timestamp, settings.holidayCache, settings.providerSettings?.deepseek);

    if (peak.isPeak) {
        const shouldToast = mode === 'every' ||
            (mode === 'window' && settings.lastNotifiedPeakWindow !== peak.peakWindowId);
        if (!shouldToast) return;

        lastPeakAlertMs = nowMs;
        settings.lastNotifiedPeakWindow = peak.peakWindowId;
        saveSettings();

        if (globalThis.toastr?.warning) {
            const message = isOpenRouterDeepSeek
                ? `OpenRouter routed via DeepSeek during Peak Surcharge (+100% / 2× rate). Normal pricing resumes in ${peak.countdown}.`
                : `DeepSeek Peak Surcharge is active (+100% / 2× rate). Normal pricing resumes in ${peak.countdown}.`;
            globalThis.toastr.warning(
                message,
                'Token Usage Tracker · Peak Surcharge',
                { timeOut: 6000, preventDuplicates: true },
            );
        }
        return;
    }

    if ((peak.reason === 'holiday' || peak.promoActive) && peak.exceptionMessage) {
        const exceptionKey = `${peak.reason}:${peak.utcDateStr}:${peak.promoEndBy || ''}`;
        const shouldToastException = mode === 'every' || settings.lastNotifiedExceptionKey !== exceptionKey;
        if (!shouldToastException) return;

        lastPeakAlertMs = nowMs;
        settings.lastNotifiedExceptionKey = exceptionKey;
        saveSettings();

        if (globalThis.toastr?.info) {
            globalThis.toastr.info(
                peak.exceptionMessage,
                'Token Usage Tracker · Peak Exception',
                { timeOut: 6000, preventDuplicates: true },
            );
        }
    }
}

async function countTokens(text) {
    if (!text || typeof text !== 'string') return 0;
    try {
        return await getTokenCountAsync(text);
    } catch (error) {
        console.error('[Token Usage Tracker] Error counting tokens:', error);
        return Math.ceil(text.length / 3.35);
    }
}

// --- Colors & Manual Pricing ---

function hslToHex(h, s, l) {
    s /= 100;
    l /= 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
        const k = (n + h / 30) % 12;
        const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

function colorDistance(c1, c2) {
    const r1 = parseInt(c1.slice(1, 3), 16);
    const g1 = parseInt(c1.slice(3, 5), 16);
    const b1 = parseInt(c1.slice(5, 7), 16);
    const r2 = parseInt(c2.slice(1, 3), 16);
    const g2 = parseInt(c2.slice(3, 5), 16);
    const b2 = parseInt(c2.slice(5, 7), 16);
    return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

function isTooSimilar(newColor, existingColors) {
    for (const existing of existingColors) {
        if (typeof existing === 'string' && existing.length === 7 && colorDistance(newColor, existing) < 50) {
            return true;
        }
    }
    return false;
}

function getModelColor(modelKey) {
    const settings = getSettings();
    if (settings.modelColors[modelKey]) return settings.modelColors[modelKey];

    const existing = Object.values(settings.modelColors);
    let newColor;
    let attempts = 0;
    do {
        const hue = Math.floor(Math.random() * 360);
        const sat = 62 + Math.floor(Math.random() * 20);
        const light = 46 + Math.floor(Math.random() * 18);
        newColor = hslToHex(hue, sat, light);
        attempts++;
    } while (attempts < 50 && isTooSimilar(newColor, existing));

    settings.modelColors[modelKey] = newColor;
    saveSettings();
    return newColor;
}

function setModelColor(modelKey, color) {
    const settings = getSettings();
    settings.modelColors[modelKey] = color;
    saveSettings();
}

function setManualModelPrice(modelKey, { in: priceIn, cacheRead, out: priceOut }) {
    const settings = getSettings();
    const existing = settings.modelPrices[modelKey];
    const entry = sanitizePriceEntry({
        in: priceIn === '' || priceIn === null || priceIn === undefined ? 0 : priceIn,
        cacheRead: cacheRead === '' || cacheRead === null || cacheRead === undefined ? priceIn || 0 : cacheRead,
        out: priceOut === '' || priceOut === null || priceOut === undefined ? 0 : priceOut,
        manualLocked: true,
        sourceTag: 'manual',
        updatedAt: new Date().toISOString(),
        ...(existing?.customPeak ? {
            customPeak: true,
            peakIn: existing.peakIn,
            peakCacheRead: existing.peakCacheRead,
            peakOut: existing.peakOut,
        } : {}),
        ...(existing?.customFlex ? {
            customFlex: true,
            flexIn: existing.flexIn,
            flexCacheRead: existing.flexCacheRead,
            flexOut: existing.flexOut,
        } : {}),
    }, 'manual');
    if (entry) {
        settings.modelPrices[modelKey] = entry;
        saveSettings();
    }
}

function setManualPeakPrice(modelKey, { peakIn, peakCacheRead, peakOut }) {
    const settings = getSettings();
    const existing = settings.modelPrices[modelKey];
    const current = resolveCompositePrice(modelKey, settings);
    const baseIn = existing?.in ?? current.in ?? 0;
    const baseCache = existing?.cacheRead ?? current.cacheRead ?? baseIn;
    const baseOut = existing?.out ?? current.out ?? 0;

    const entry = sanitizePriceEntry({
        in: baseIn,
        cacheRead: baseCache,
        out: baseOut,
        manualLocked: Boolean(existing?.manualLocked),
        sourceTag: existing?.sourceTag || 'manual',
        updatedAt: new Date().toISOString(),
        customPeak: true,
        peakIn: peakIn === '' || peakIn === null || peakIn === undefined ? baseIn * 2 : peakIn,
        peakCacheRead: peakCacheRead === '' || peakCacheRead === null || peakCacheRead === undefined
            ? (peakIn === '' || peakIn === null || peakIn === undefined ? baseCache * 2 : peakIn)
            : peakCacheRead,
        peakOut: peakOut === '' || peakOut === null || peakOut === undefined ? baseOut * 2 : peakOut,
    }, 'manual');

    if (entry) {
        settings.modelPrices[modelKey] = entry;
        saveSettings();
    }
}

function resetManualPeakPrice(modelKey) {
    const settings = getSettings();
    const existing = settings.modelPrices[modelKey];
    if (!existing) return;

    if (!existing.manualLocked) {
        delete settings.modelPrices[modelKey];
    } else {
        const entry = sanitizePriceEntry({
            in: existing.in,
            cacheRead: existing.cacheRead,
            cacheWrite: existing.cacheWrite,
            out: existing.out,
            manualLocked: true,
            sourceTag: existing.sourceTag || 'manual',
            updatedAt: new Date().toISOString(),
        }, 'manual');
        if (entry) {
            settings.modelPrices[modelKey] = entry;
        } else {
            delete settings.modelPrices[modelKey];
        }
    }
    saveSettings();
}

function setManualFlexPrice(modelKey, { flexIn, flexCacheRead, flexOut }) {
    const settings = getSettings();
    const existing = settings.modelPrices[modelKey];
    const current = resolveCompositePrice(modelKey, settings);
    const baseIn = existing?.in ?? current.in ?? 0;
    const baseCache = existing?.cacheRead ?? current.cacheRead ?? baseIn;
    const baseOut = existing?.out ?? current.out ?? 0;

    const entry = sanitizePriceEntry({
        in: baseIn,
        cacheRead: baseCache,
        out: baseOut,
        manualLocked: Boolean(existing?.manualLocked),
        sourceTag: existing?.sourceTag || 'manual',
        updatedAt: new Date().toISOString(),
        customFlex: true,
        flexIn: flexIn === '' || flexIn === null || flexIn === undefined ? (current.flexIn ?? baseIn) : flexIn,
        flexCacheRead: flexCacheRead === '' || flexCacheRead === null || flexCacheRead === undefined
            ? (flexIn === '' || flexIn === null || flexIn === undefined ? (current.flexCacheRead ?? baseCache) : flexIn)
            : flexCacheRead,
        flexOut: flexOut === '' || flexOut === null || flexOut === undefined ? (current.flexOut ?? baseOut) : flexOut,
    }, 'manual');

    if (entry) {
        settings.modelPrices[modelKey] = entry;
        saveSettings();
    }
}

function resetManualFlexPrice(modelKey) {
    const settings = getSettings();
    const existing = settings.modelPrices[modelKey];
    if (!existing) return;

    if (!existing.manualLocked) {
        delete settings.modelPrices[modelKey];
    } else {
        const entry = sanitizePriceEntry({
            in: existing.in,
            cacheRead: existing.cacheRead,
            cacheWrite: existing.cacheWrite,
            out: existing.out,
            manualLocked: true,
            sourceTag: existing.sourceTag || 'manual',
            updatedAt: new Date().toISOString(),
        }, 'manual');
        if (entry) {
            settings.modelPrices[modelKey] = entry;
        } else {
            delete settings.modelPrices[modelKey];
        }
    }
    saveSettings();
}

function unlockModelPrice(modelKey) {
    const settings = getSettings();
    if (settings.modelPrices[modelKey]) {
        delete settings.modelPrices[modelKey];
        saveSettings();
    }
}

// --- Usage Recording & Aggregation ---

function recordUsage(inputTokens, outputTokens, _chatId = null, modelId = null, metadata = {}) {
    const settings = getSettings();
    const now = new Date();
    const source = normalizeSource(metadata?.source || getActiveSourceInfo().source);
    const cleanModel = modelId ? stripRoutingVariant(modelId) : null;
    const compositeKey = cleanModel ? makeModelKey(source, cleanModel) : null;
    const inputNum = Math.max(0, Number(inputTokens) || 0);
    const cachedNum = Math.max(0, Number(metadata?.cachedInput) || 0);
    const outputNum = Math.max(0, Number(outputTokens) || 0);
    const costNum = Number.isFinite(metadata?.cost) && metadata.cost >= 0 ? metadata.cost : null;
    const isOpenRouterDeepSeek = source === 'openrouter' && isDeepSeekUpstream(metadata?.upstreamProvider);
    const isPeak = (source === 'deepseek' || isOpenRouterDeepSeek) &&
        getDeepSeekPeakStatus(now, settings.holidayCache, settings.providerSettings?.deepseek).isPeak;

    let isFlex = Boolean(metadata?.isFlex);
    if (source === 'openrouter' && (metadata?.serviceTier !== undefined || metadata?.flexRequested !== undefined)) {
        isFlex = resolveFlexFlag(
            { serviceTier: metadata?.serviceTier ?? null },
            { flexRequested: Boolean(metadata?.flexRequested) },
        );
    }

    const delta = {
        input: inputNum,
        cachedInput: cachedNum,
        cacheWriteInput: Math.max(0, Number(metadata?.cacheWriteInput) || 0),
        output: outputNum,
        messageCount: 1,
        cost: costNum,
        isPeak,
        isFlex,
        subProvider: metadata?.upstreamProvider || null,
    };

    addBucketUsage(usageRuntime.session, delta);
    addBucketUsage(usageRuntime.allTime, delta);

    const dayKey = getDayKey(now);
    if (!usageRuntime.byDay[dayKey]) {
        usageRuntime.byDay[dayKey] = createEmptyBucket({ models: {} });
    }
    addBucketUsage(usageRuntime.byDay[dayKey], delta);

    const hourKey = getHourKey(now);
    if (!usageRuntime.byHour) usageRuntime.byHour = {};
    if (!usageRuntime.byHour[hourKey]) {
        usageRuntime.byHour[hourKey] = createEmptyBucket({ models: {} });
    }
    addBucketUsage(usageRuntime.byHour[hourKey], delta);

    if (compositeKey) {
        if (!usageRuntime.session.models) usageRuntime.session.models = {};
        if (!usageRuntime.session.models[compositeKey]) {
            usageRuntime.session.models[compositeKey] = createEmptyBucket();
        }
        addBucketUsage(usageRuntime.session.models[compositeKey], delta);

        if (!usageRuntime.byDay[dayKey].models) usageRuntime.byDay[dayKey].models = {};
        if (!usageRuntime.byDay[dayKey].models[compositeKey]) {
            usageRuntime.byDay[dayKey].models[compositeKey] = createEmptyBucket();
        }
        addBucketUsage(usageRuntime.byDay[dayKey].models[compositeKey], delta);

        if (!usageRuntime.byHour[hourKey].models) usageRuntime.byHour[hourKey].models = {};
        if (!usageRuntime.byHour[hourKey].models[compositeKey]) {
            usageRuntime.byHour[hourKey].models[compositeKey] = createEmptyBucket();
        }
        addBucketUsage(usageRuntime.byHour[hourKey].models[compositeKey], delta);

        if (!usageRuntime.byModel[compositeKey]) {
            usageRuntime.byModel[compositeKey] = createEmptyBucket();
        }
        addBucketUsage(usageRuntime.byModel[compositeKey], delta);
    }

    if (source && source !== 'unknown') {
        const turnBucket = createEmptyBucket();
        addBucketUsage(turnBucket, delta);
        const turnFin = evaluateBucketFinancials(turnBucket, compositeKey, settings);
        const providerCfg = settings.providerQuotas?.[source];
        const quotaRes = recordProviderQuotaEvent(settings.providerQuotaState?.[source], {
            source,
            costUsd: turnFin.cost,
            now,
            config: providerCfg,
        });
        if (!settings.providerQuotaState) settings.providerQuotaState = {};
        settings.providerQuotaState[source] = quotaRes.state;
        for (const alert of quotaRes.alerts) {
            globalThis.toastr?.warning?.(
                alert.message,
                `Token Usage Tracker · ${alert.providerLabel} Quota`,
                { timeOut: 7000, preventDuplicates: true },
            );
        }
    }

    persistUsage();
    eventSource.emit('tokenUsageUpdated', getUsageStats());

    if (isOpenRouterDeepSeek) {
        maybeNotifyDeepSeekPeak({
            source,
            upstreamProvider: metadata?.upstreamProvider,
            timestamp: now,
        });
    }

    const autoRefreshMode = settings.options?.pricingAutoRefresh || DEFAULT_OPTIONS.pricingAutoRefresh;
    if (
        compositeKey &&
        autoRefreshMode !== 'manual' &&
        !resolveCompositePrice(compositeKey, settings).resolved &&
        (Date.now() - lastAutoRefreshAttemptMs) >= AUTO_REFRESH_COOLDOWN_MS
    ) {
        lastAutoRefreshAttemptMs = Date.now();
        void handleRefreshPricing({ silent: true });
    }
}

function mergeDayIntoPeriod(target, dayData) {
    mergeBuckets(target, dayData);
    if (!target.models) target.models = {};
    for (const [mKey, mBucket] of Object.entries(dayData?.models || {})) {
        if (!target.models[mKey]) target.models[mKey] = createEmptyBucket();
        mergeBuckets(target.models[mKey], mBucket);
    }
}

function getUsageStats() {
    const usage = usageRuntime;
    const now = new Date();
    const currentWeekKey = getWeekKey(now);
    const currentMonthKey = getMonthKey(now);
    const currentYearKey = getYearKey(now);
    const thisWeek = createEmptyBucket({ models: {} });
    const thisMonth = createEmptyBucket({ models: {} });
    const thisYear = createEmptyBucket({ models: {} });

    let tokenizerInfo = { tokenizerName: 'Unknown' };
    try {
        tokenizerInfo = getFriendlyTokenizerName(main_api);
    } catch {
        // Ignore if API isn't initialized yet
    }

    for (const [dayKey, data] of Object.entries(usage.byDay)) {
        const [year, month, day] = dayKey.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        if (getWeekKey(date) === currentWeekKey) mergeDayIntoPeriod(thisWeek, data);
        if (getMonthKey(date) === currentMonthKey) mergeDayIntoPeriod(thisMonth, data);
        if (getYearKey(date) === currentYearKey) mergeDayIntoPeriod(thisYear, data);
    }

    const totalIn = usage.allTime.input || 0;
    const cachedIn = Math.min(totalIn, usage.allTime.cachedInput || 0);

    return {
        session: { ...usage.session },
        allTime: { ...usage.allTime, models: { ...(usage.byModel || {}) } },
        today: usage.byDay[getDayKey(now)] || createEmptyBucket({ models: {} }),
        thisWeek,
        thisMonth,
        thisYear,
        cachedInput: cachedIn,
        uncachedInput: Math.max(0, totalIn - cachedIn),
        cacheHitRate: totalIn > 0 ? cachedIn / totalIn : 0,
        tokenizer: tokenizerInfo.tokenizerName,
        byDay: { ...usage.byDay },
        byHour: { ...(usage.byHour || {}) },
        byModel: { ...usage.byModel },
        byProviderModel: { ...usage.byModel },
    };
}

function getPeriodFinancials() {
    const settings = getSettings();
    const now = new Date();
    const todayKey = getDayKey(now);
    const currentWeekKey = getWeekKey(now);
    const currentMonthKey = getMonthKey(now);
    const currentYearKey = getYearKey(now);

    const sumDayModels = (dayData) => {
        let cost = 0;
        let normalCost = 0;
        let peakCost = 0;
        let cacheSavings = 0;
        const models = dayData?.models || {};
        const entries = Object.entries(models);
        if (entries.length > 0) {
            for (const [modelKey, bucket] of entries) {
                const fin = evaluateBucketFinancials(bucket, modelKey, settings);
                cost += fin.cost;
                normalCost += fin.normalCost;
                peakCost += fin.peakCost;
                cacheSavings += fin.cacheSavings;
            }
        } else if (Number.isFinite(dayData?.cost)) {
            cost += dayData.cost;
            normalCost += dayData.cost;
        }
        return { cost, normalCost, peakCost, cacheSavings };
    };

    const session = sumDayModels(usageRuntime.session);
    const today = sumDayModels(usageRuntime.byDay[todayKey]);
    const thisWeek = { cost: 0, normalCost: 0, peakCost: 0, cacheSavings: 0 };
    const thisMonth = { cost: 0, normalCost: 0, peakCost: 0, cacheSavings: 0 };
    const thisYear = { cost: 0, normalCost: 0, peakCost: 0, cacheSavings: 0 };

    for (const [dayKey, dayData] of Object.entries(usageRuntime.byDay)) {
        const [year, month, day] = dayKey.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        const dayFin = sumDayModels(dayData);
        if (getWeekKey(date) === currentWeekKey) {
            thisWeek.cost += dayFin.cost;
            thisWeek.normalCost += dayFin.normalCost;
            thisWeek.peakCost += dayFin.peakCost;
            thisWeek.cacheSavings += dayFin.cacheSavings;
        }
        if (getMonthKey(date) === currentMonthKey) {
            thisMonth.cost += dayFin.cost;
            thisMonth.normalCost += dayFin.normalCost;
            thisMonth.peakCost += dayFin.peakCost;
            thisMonth.cacheSavings += dayFin.cacheSavings;
        }
        if (getYearKey(date) === currentYearKey) {
            thisYear.cost += dayFin.cost;
            thisYear.normalCost += dayFin.normalCost;
            thisYear.peakCost += dayFin.peakCost;
            thisYear.cacheSavings += dayFin.cacheSavings;
        }
    }

    const allTime = { cost: 0, normalCost: 0, peakCost: 0, cacheSavings: 0 };
    for (const [modelKey, bucket] of Object.entries(usageRuntime.byModel)) {
        const fin = evaluateBucketFinancials(bucket, modelKey, settings);
        allTime.cost += fin.cost;
        allTime.normalCost += fin.normalCost;
        allTime.peakCost += fin.peakCost;
        allTime.cacheSavings += fin.cacheSavings;
    }

    return { session, today, thisWeek, thisMonth, thisYear, allTime };
}

function getUsageForRange(startDate, endDate) {
    const result = createEmptyBucket();
    for (const [day, data] of Object.entries(usageRuntime.byDay)) {
        if (day >= startDate && day <= endDate) {
            mergeBuckets(result, data);
        }
    }
    return result;
}

function resetSession() {
    usageRuntime.session = createEmptyBucket({ startTime: new Date().toISOString(), models: {} });
    persistUsage();
    eventSource.emit('tokenUsageUpdated', getUsageStats());

    if (isOpenRouterDeepSeek) {
        maybeNotifyDeepSeekPeak({
            source,
            upstreamProvider: metadata?.upstreamProvider,
            timestamp: now,
        });
    }
}

function resetAllUsage() {
    const settings = getSettings();
    usageRuntime = createEmptyRuntime();
    usageRuntime.session.startTime = new Date().toISOString();
    settings.providerQuotaState = {};
    persistUsage();
    eventSource.emit('tokenUsageUpdated', getUsageStats());

    if (isOpenRouterDeepSeek) {
        maybeNotifyDeepSeekPeak({
            source,
            upstreamProvider: metadata?.upstreamProvider,
            timestamp: now,
        });
    }
}

function exportUsageCsv() {
    const settings = getSettings();
    const csv = buildUsageCsv(usageRuntime, (bucket, modelKey) => evaluateBucketFinancials(bucket, modelKey, settings));
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `token-usage-${getDayKey()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    globalThis.toastr?.success?.('Usage CSV downloaded');
}

const AUTO_REFRESH_COOLDOWN_MS = 60 * 60 * 1000;
let inFlightPricingRefresh = null;
let lastAutoRefreshAttemptMs = 0;

async function handleRefreshPricing(opts = {}) {
    const silent = Boolean(opts && opts.silent);

    if (!inFlightPricingRefresh) {
        lastAutoRefreshAttemptMs = Date.now();
        const settings = getSettings();
        const activeInfo = getActiveSourceInfo();
        const trackedCompositeKeys = Object.keys(usageRuntime?.byModel || {});

        inFlightPricingRefresh = (async () => {
            try {
                const summary = await refreshAllPricing({
                    settings,
                    activeSource: activeInfo.source,
                    activeModelId: activeInfo.modelId,
                    trackedCompositeKeys,
                });
                saveSettings();
                eventSource.emit('tokenUsageUpdated', getUsageStats());
                return { summary, error: null };
            } catch (error) {
                return { summary: null, error };
            } finally {
                inFlightPricingRefresh = null;
            }
        })();
    }

    const { summary, error } = await inFlightPricingRefresh;
    if (error) {
        if (silent) {
            console.warn('[Token Usage Tracker] Background pricing refresh failed:', error);
        } else {
            console.error('[Token Usage Tracker] Pricing refresh failed:', error);
            globalThis.toastr?.error?.(
                error instanceof Error ? error.message : 'Failed to refresh pricing catalogs.',
                'Pricing Sync Failed',
            );
        }
        return null;
    }

    if (!silent) {
        globalThis.toastr?.success?.(
            formatRefreshSummaryToast(summary),
            'Pricing Synced',
        );
    }
    return summary;
}

// --- Generation Lifecycle Handlers ---

let pendingInputTokensPromise = null;
let pendingModelId = null;
let pendingSource = null;
let preContinueTokenCount = 0;
let isQuietGeneration = false;
let isTrackingBackground = false;
let isRecordingPendingTurn = false;

async function countInputTokens(generateData) {
    let inputTokens = 0;
    if (!generateData?.prompt) return 0;

    if (typeof generateData.prompt === 'string') {
        return await countTokens(generateData.prompt);
    }

    if (Array.isArray(generateData.prompt)) {
        for (const message of generateData.prompt) {
            if (message.content) {
                if (typeof message.content === 'string') {
                    inputTokens += await countTokens(message.content);
                } else if (Array.isArray(message.content)) {
                    for (const part of message.content) {
                        if (part.type === 'text' && part.text) {
                            inputTokens += await countTokens(part.text);
                        } else if (part.type === 'image_url' || part.type === 'image') {
                            inputTokens += 765;
                        }
                    }
                }
            }
            if (message.role) inputTokens += 1;
            if (message.name) inputTokens += await countTokens(message.name);
            for (const field of [message.tool_calls, message.invocations]) {
                if (Array.isArray(field)) {
                    for (const item of field) {
                        if (item?.function?.name) inputTokens += await countTokens(item.function.name);
                        if (item?.function?.arguments) inputTokens += await countTokens(item.function.arguments);
                    }
                }
            }
            if (message.function_call) {
                if (message.function_call.name) inputTokens += await countTokens(message.function_call.name);
                if (message.function_call.arguments) inputTokens += await countTokens(message.function_call.arguments);
            }
        }
        inputTokens += generateData.prompt.length * 3;
    }
    return inputTokens;
}

function handleGenerateAfterData(generateData, dryRun) {
    if (dryRun) return;
    const sourceInfo = getActiveSourceInfo();
    pendingSource = sourceInfo.source;
    try {
        pendingModelId = stripRoutingVariant(getGeneratingModel());
    } catch {
        pendingModelId = sourceInfo.modelId;
    }

    pendingInputTokensPromise = countInputTokens(generateData).catch((error) => {
        console.error('[Token Usage Tracker] Error counting input tokens:', error);
        return 0;
    });
}

async function handleGenerationStarted(type, _params, isDryRun) {
    if (isDryRun) return;

    const sourceInfo = getActiveSourceInfo();
    maybeNotifyDeepSeekPeak({ source: sourceInfo.source, timestamp: new Date() });

    isQuietGeneration = type === 'quiet';
    preContinueTokenCount = 0;

    if (type === 'continue') {
        try {
            const context = getContext();
            const lastMessage = context.chat[context.chat.length - 1];
            if (lastMessage) {
                if (typeof lastMessage.extra?.token_count === 'number') {
                    preContinueTokenCount = lastMessage.extra.token_count;
                } else {
                    let tokens = await countTokens(lastMessage.mes || '');
                    if (lastMessage.extra?.reasoning) {
                        tokens += await countTokens(lastMessage.extra.reasoning);
                    }
                    preContinueTokenCount = tokens;
                }
            }
        } catch {
            preContinueTokenCount = 0;
        }
    }
}

async function resolveCapturedApiMetrics(message) {
    const captured = await awaitLatestCapture(1500);
    const extraUsage = message?.extra?.api_usage
        ? extractUsageFromPayload({ usage: message.extra.api_usage })
        : null;

    if (!captured && !extraUsage) return null;

    return {
        source: captured?.source || pendingSource || getActiveSourceInfo().source,
        model: captured?.model || pendingModelId,
        input: captured?.input ?? extraUsage?.input ?? null,
        cachedInput: captured?.cachedInput || extraUsage?.cachedInput || 0,
        cacheWriteInput: captured?.cacheWriteInput || extraUsage?.cacheWriteInput || 0,
        output: captured?.output ?? extraUsage?.output ?? null,
        cost: captured?.cost ?? extraUsage?.cost ?? null,
        upstreamProvider: captured?.upstreamProvider || extraUsage?.upstreamProvider || null,
        serviceTier: captured?.serviceTier ?? extraUsage?.serviceTier ?? null,
        flexRequested: Boolean(captured?.flexRequested),
        isFlex: Boolean(captured?.isFlex),
    };
}

async function handleMessageReceived(messageIndex, type) {
    if (['command', 'first_message'].includes(type)) return;
    if (!pendingInputTokensPromise || isRecordingPendingTurn) return;

    isRecordingPendingTurn = true;
    try {
        const context = getContext();
        const message = context.chat[messageIndex];
        const apiMetrics = await resolveCapturedApiMetrics(message);
        const hasApiTokens = Boolean(apiMetrics && apiMetrics.input !== null && apiMetrics.output !== null);
        const hasMessageContent = Boolean(message && (message.mes || message.extra?.reasoning));

        // Allow reasoning-only / cut-off <think> replies (empty message.mes with reasoning or API usage)
        if (!hasMessageContent && !hasApiTokens) return;

        let inputTokens;
        let outputTokens;

        if (hasApiTokens) {
            inputTokens = apiMetrics.input;
            outputTokens = apiMetrics.output;
            pendingInputTokensPromise.catch(() => {});
        } else {
            inputTokens = await pendingInputTokensPromise;
            if (typeof message?.extra?.token_count === 'number') {
                outputTokens = message.extra.token_count;
            } else {
                outputTokens = message?.mes ? await countTokens(message.mes) : 0;
                if (message?.extra?.reasoning) {
                    outputTokens += await countTokens(message.extra.reasoning);
                }
            }
            if (type === 'continue' && preContinueTokenCount > 0) {
                outputTokens = Math.max(0, outputTokens - preContinueTokenCount);
            }
        }

        const modelId = apiMetrics?.model || pendingModelId;
        const source = apiMetrics?.source || pendingSource || getActiveSourceInfo().source;

        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
        preContinueTokenCount = 0;

        recordUsage(inputTokens, outputTokens, context.chatMetadata?.chat_id || null, modelId, {
            source,
            cachedInput: apiMetrics?.cachedInput || 0,
            cacheWriteInput: apiMetrics?.cacheWriteInput || 0,
            cost: apiMetrics?.cost ?? null,
            upstreamProvider: apiMetrics?.upstreamProvider || null,
            serviceTier: apiMetrics?.serviceTier ?? null,
            flexRequested: Boolean(apiMetrics?.flexRequested),
            isFlex: Boolean(apiMetrics?.isFlex),
        });
    } catch (error) {
        console.error('[Token Usage Tracker] Error in handleMessageReceived:', error);
        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
        preContinueTokenCount = 0;
    } finally {
        isRecordingPendingTurn = false;
    }
}

async function handleGenerationStopped() {
    if (!pendingInputTokensPromise || isRecordingPendingTurn) return;
    isRecordingPendingTurn = true;
    try {
        let outputTokens = 0;
        if (streamingProcessor) {
            if (streamingProcessor.result) {
                outputTokens = await countTokens(streamingProcessor.result);
            }
            if (streamingProcessor.reasoningHandler?.reasoning) {
                outputTokens += await countTokens(streamingProcessor.reasoningHandler.reasoning);
            }
        }

        const captured = await awaitLatestCapture(500);
        const inputTokens = captured?.input ?? await pendingInputTokensPromise;
        const modelId = captured?.model || pendingModelId;
        const source = captured?.source || pendingSource || getActiveSourceInfo().source;

        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
        preContinueTokenCount = 0;

        recordUsage(inputTokens, captured?.output ?? outputTokens, null, modelId, {
            source,
            cachedInput: captured?.cachedInput || 0,
            cacheWriteInput: captured?.cacheWriteInput || 0,
            cost: captured?.cost ?? null,
            upstreamProvider: captured?.upstreamProvider || null,
            serviceTier: captured?.serviceTier ?? null,
            flexRequested: Boolean(captured?.flexRequested),
            isFlex: Boolean(captured?.isFlex),
        });
    } catch (error) {
        console.error('[Token Usage Tracker] Error handling stopped generation:', error);
        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
        preContinueTokenCount = 0;
    } finally {
        isRecordingPendingTurn = false;
    }
}

/**
 * Safety-net handler for GENERATION_ENDED: catches streaming generations that
 * finish ("Streaming request finished") while cut off inside <think> reasoning
 * without firing MESSAGE_RECEIVED or GENERATION_STOPPED.
 */
function handleGenerationEnded() {
    if (!pendingInputTokensPromise || isQuietGeneration) return;
    setTimeout(async () => {
        if (!pendingInputTokensPromise || isQuietGeneration || isRecordingPendingTurn) return;
        isRecordingPendingTurn = true;
        try {
            const captured = await awaitLatestCapture(1500);
            let outputTokens = captured?.output ?? 0;
            if (captured?.output === null && streamingProcessor) {
                if (streamingProcessor.result) {
                    outputTokens += await countTokens(streamingProcessor.result);
                }
                if (streamingProcessor.reasoningHandler?.reasoning) {
                    outputTokens += await countTokens(streamingProcessor.reasoningHandler.reasoning);
                }
            }

            const inputTokens = captured?.input ?? await pendingInputTokensPromise;
            const modelId = captured?.model || pendingModelId;
            const source = captured?.source || pendingSource || getActiveSourceInfo().source;

            pendingInputTokensPromise = null;
            pendingModelId = null;
            pendingSource = null;
            preContinueTokenCount = 0;

            if (inputTokens > 0 || outputTokens > 0) {
                recordUsage(inputTokens, outputTokens, null, modelId, {
                    source,
                    cachedInput: captured?.cachedInput || 0,
                    cacheWriteInput: captured?.cacheWriteInput || 0,
                    cost: captured?.cost ?? null,
                    upstreamProvider: captured?.upstreamProvider || null,
                    serviceTier: captured?.serviceTier ?? null,
                    flexRequested: Boolean(captured?.flexRequested),
                    isFlex: Boolean(captured?.isFlex),
                });
            }
        } catch (error) {
            console.error('[Token Usage Tracker] Error in handleGenerationEnded fallback:', error);
            pendingInputTokensPromise = null;
            pendingModelId = null;
            pendingSource = null;
            preContinueTokenCount = 0;
        } finally {
            isRecordingPendingTurn = false;
        }
    }, 150);
}

function handleChatChanged() {
    pendingInputTokensPromise = null;
    pendingModelId = null;
    pendingSource = null;
    preContinueTokenCount = 0;
    isQuietGeneration = false;
    resetCaptureState();
    eventSource.emit('tokenUsageUpdated', getUsageStats());
}

async function handleImpersonateReady(text) {
    if (!pendingInputTokensPromise) return;
    try {
        const captured = await awaitLatestCapture(1000);
        const inputTokens = captured?.input ?? await pendingInputTokensPromise;
        const modelId = captured?.model || pendingModelId;
        const source = captured?.source || pendingSource || getActiveSourceInfo().source;

        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;

        const fallbackOut = text && typeof text === 'string' ? await countTokens(text) : 0;
        const outputTokens = captured?.output ?? fallbackOut;

        recordUsage(inputTokens, outputTokens, null, modelId, {
            source,
            cachedInput: captured?.cachedInput || 0,
            cacheWriteInput: captured?.cacheWriteInput || 0,
            cost: captured?.cost ?? null,
            upstreamProvider: captured?.upstreamProvider || null,
            serviceTier: captured?.serviceTier ?? null,
            flexRequested: Boolean(captured?.flexRequested),
            isFlex: Boolean(captured?.isFlex),
        });
    } catch (error) {
        console.error('[Token Usage Tracker] Error handling impersonate ready:', error);
        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
    }
}

async function flushQuietGeneration() {
    if (!pendingInputTokensPromise) return;
    try {
        const captured = await awaitLatestCapture(1000);
        const inputTokens = captured?.input ?? await pendingInputTokensPromise;
        const modelId = captured?.model || pendingModelId;
        const source = captured?.source || pendingSource || getActiveSourceInfo().source;

        let outputTokens = captured?.output ?? 0;
        if (captured?.output === null && streamingProcessor?.result) {
            outputTokens = await countTokens(streamingProcessor.result);
        }

        if (inputTokens > 0 || outputTokens > 0) {
            recordUsage(inputTokens, outputTokens, null, modelId, {
                source,
                cachedInput: captured?.cachedInput || 0,
                cacheWriteInput: captured?.cacheWriteInput || 0,
                cost: captured?.cost ?? null,
                upstreamProvider: captured?.upstreamProvider || null,
                serviceTier: captured?.serviceTier ?? null,
                flexRequested: Boolean(captured?.flexRequested),
                isFlex: Boolean(captured?.isFlex),
            });
        }
    } catch (error) {
        console.error('[Token Usage Tracker] Error flushing quiet generation:', error);
    } finally {
        pendingInputTokensPromise = null;
        pendingModelId = null;
        pendingSource = null;
        isQuietGeneration = false;
    }
}

function patchBackgroundGenerations() {
    eventSource.on(event_types.GENERATION_STARTED, async (_type, _params, dryRun) => {
        if (dryRun) return;
        if (isQuietGeneration && pendingInputTokensPromise) {
            await flushQuietGeneration();
        }
    });

    eventSource.on(event_types.CHAT_CHANGED, async () => {
        if (isQuietGeneration && pendingInputTokensPromise) {
            await flushQuietGeneration();
        }
    });

    const checkInterval = setInterval(() => {
        try {
            const context = getContext();
            const ServiceClass = context?.ConnectionManagerRequestService;
            if (!ServiceClass || typeof ServiceClass.sendRequest !== 'function') return;
            if (ServiceClass.sendRequest._isPatched) {
                clearInterval(checkInterval);
                return;
            }

            const originalSendRequest = ServiceClass.sendRequest.bind(ServiceClass);
            ServiceClass.sendRequest = async function (profileId, messages, maxTokens, custom, overridePayload) {
                if (isTrackingBackground) {
                    return await originalSendRequest(profileId, messages, maxTokens, custom, overridePayload);
                }

                let inputTokens = 0;
                const sourceInfo = getActiveSourceInfo();
                const modelId = sourceInfo.modelId || 'unknown';

                try {
                    isTrackingBackground = true;
                    inputTokens = await countInputTokens({ prompt: messages }).catch(() => 0);
                    const result = await originalSendRequest(profileId, messages, maxTokens, custom, overridePayload);
                    const captured = await awaitLatestCapture(500);

                    let outputTokens = captured?.output ?? 0;
                    if (captured?.output === null) {
                        if (result && typeof result.content === 'string') {
                            outputTokens = await countTokens(result.content);
                        } else if (typeof result === 'string') {
                            outputTokens = await countTokens(result);
                        }
                    }

                    const finalIn = captured?.input ?? inputTokens;
                    if (finalIn > 0 || outputTokens > 0) {
                        recordUsage(finalIn, outputTokens, null, captured?.model || modelId, {
                            source: captured?.source || sourceInfo.source,
                            cachedInput: captured?.cachedInput || 0,
                            cacheWriteInput: captured?.cacheWriteInput || 0,
                            cost: captured?.cost ?? null,
                            upstreamProvider: captured?.upstreamProvider || null,
                            serviceTier: captured?.serviceTier ?? null,
                            flexRequested: Boolean(captured?.flexRequested),
                            isFlex: Boolean(captured?.isFlex),
                        });
                    }
                    return result;
                } finally {
                    isTrackingBackground = false;
                }
            };
            ServiceClass.sendRequest._isPatched = true;
            clearInterval(checkInterval);
        } catch (error) {
            console.error('[Token Usage Tracker] Error patching ConnectionManagerRequestService:', error);
        }
    }, 1000);

    setTimeout(() => clearInterval(checkInterval), 30000);
}

function registerSlashCommands() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'tokenusage',
        callback: async () => {
            const stats = getUsageStats();
            const financials = getPeriodFinancials();
            const hitStr = formatCacheHitPct(stats.cachedInput, stats.allTime.input || 0);
            return [
                `Tokenizer: ${stats.tokenizer}`,
                `Session: ${stats.session.total} tokens (${stats.session.input} input, ${stats.session.output} output)`,
                `Today: ${stats.today.total} tokens · $${financials.today.cost.toFixed(4)}`,
                `This Week: ${stats.thisWeek.total} tokens · $${financials.thisWeek.cost.toFixed(4)}`,
                `This Month: ${stats.thisMonth.total} tokens · $${financials.thisMonth.cost.toFixed(4)}`,
                `This Year: ${stats.thisYear.total} tokens · $${financials.thisYear.cost.toFixed(4)}`,
                `All Time: ${stats.allTime.total} tokens (${hitStr} cached) · $${financials.allTime.cost.toFixed(4)} (saved $${financials.allTime.cacheSavings.toFixed(4)})`,
            ].join('\n');
        },
        returns: 'Token usage statistics',
        helpString: 'Displays current token usage, prompt cache hit rate, and estimated cost statistics.',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'tokenreset',
        callback: async (args) => {
            const scope = String(args || '').trim().toLowerCase() || 'session';
            if (scope === 'all') {
                resetAllUsage();
                return 'All token usage data has been reset.';
            }
            resetSession();
            return 'Session token usage has been reset.';
        },
        returns: 'Confirmation message',
        helpString: 'Resets token usage. Use /tokenreset for session only, or /tokenreset all for all data.',
    }));
}

window['TokenUsageTracker'] = {
    getStats: getUsageStats,
    getPeriodFinancials,
    getUsageForRange,
    getLastCapture,
    resetSession,
    resetAllUsage,
    recordUsage,
    countTokens,
    refreshPricing: handleRefreshPricing,
    toggleFloatingPanel: () => uiController?.toggleFloatingPanel?.(),
    onUpdate: (callback) => eventSource.on('tokenUsageUpdated', callback),
    offUpdate: (callback) => eventSource.removeListener('tokenUsageUpdated', callback),
};

jQuery(async () => {
    console.log('[Token Usage Tracker] Initializing Enhanced Fork...');

    loadSettings();
    registerSlashCommands();

    installFetchTap({
        getOptions: () => getSettings().options,
        getFallbackSource: () => getActiveSourceInfo().source,
        onOutboundGeneration: ({ source, timestamp }) => {
            maybeNotifyDeepSeekPeak({ source, timestamp });
        },
    });

    uiController = mountExtensionUI({
        getSettings,
        getStats: getUsageStats,
        getPeriodFinancials,
        getQuickCostSummary: (period) => computeQuickPeriodSummary(
            usageRuntime,
            getSettings(),
            period || getSettings().options?.wandCostPeriod || '1d',
        ),
        getActiveSourceInfo,
        getDayKey,
        getHourKey,
        getModelColor,
        setModelColor,
        setManualModelPrice,
        setManualPeakPrice,
        resetManualPeakPrice,
        setManualFlexPrice,
        resetManualFlexPrice,
        unlockModelPrice,
        setOption: (key, value) => {
            const settings = getSettings();
            settings.options[key] = value;
            saveSettings();
        },
        setDisplayPeriodVisible: (periodKey, visible) => {
            const settings = getSettings();
            settings.display.visiblePeriods[periodKey] = Boolean(visible);
            saveSettings();
        },
        updateDisplaySettings: (patch) => {
            const settings = getSettings();
            Object.assign(settings.display, patch);
            saveSettings();
        },
        setProviderGrouping: (source, mode) => {
            const settings = getSettings();
            settings.display.providerGrouping[source] = mode === 'provider' ? 'provider' : 'model';
            saveSettings();
        },
        updateProviderSettings: (provider, patch) => {
            const settings = getSettings();
            if (!settings.providerSettings[provider]) settings.providerSettings[provider] = {};
            Object.assign(settings.providerSettings[provider], patch);
            saveSettings();
        },
        setSelectedQuotaProvider: (source) => {
            const settings = getSettings();
            settings.providerSettings.selectedQuotaProvider = normalizeSource(source);
            saveSettings();
        },
        getProviderQuotaConfig: (source) => {
            const settings = getSettings();
            const clean = normalizeSource(source);
            return sanitizeProviderQuotaConfig(settings.providerQuotas?.[clean] || createDefaultProviderQuotaConfig());
        },
        updateProviderQuotaConfig: (source, patch) => {
            const settings = getSettings();
            const clean = normalizeSource(source);
            if (!settings.providerQuotas) settings.providerQuotas = {};
            const merged = { ...(settings.providerQuotas[clean] || createDefaultProviderQuotaConfig()), ...patch };
            settings.providerQuotas[clean] = sanitizeProviderQuotaConfig(merged);
            saveSettings();
        },
        getProviderQuotaSnapshot: (source) => {
            const settings = getSettings();
            const clean = normalizeSource(source);
            return getProviderQuotaSnapshot(
                settings.providerQuotaState?.[clean],
                settings.providerQuotas?.[clean],
                new Date(),
            );
        },
        updateFloatingPanelState: (patch) => {
            const settings = getSettings();
            Object.assign(settings.floatingPanel, patch);
            saveSettings();
        },
        getSavedChartWidth: (mode) => Number(getSettings().chartWidths?.[mode]) || 0,
        saveChartWidth: (mode, width) => {
            const settings = getSettings();
            if (!settings.chartWidths || typeof settings.chartWidths !== 'object') {
                settings.chartWidths = { drawer: 0, floating: 0 };
            }
            if (width > 10 && settings.chartWidths[mode] !== width) {
                settings.chartWidths[mode] = width;
                saveSettings();
            }
        },
        refreshPricing: handleRefreshPricing,
        exportCsv: exportUsageCsv,
        resetSession,
        resetAll: resetAllUsage,
    });

    patchBackgroundGenerations();

    eventSource.on(event_types.GENERATION_STARTED, handleGenerationStarted);
    eventSource.on(event_types.GENERATE_AFTER_DATA, handleGenerateAfterData);
    eventSource.on(event_types.MESSAGE_RECEIVED, handleMessageReceived);
    eventSource.on(event_types.GENERATION_STOPPED, handleGenerationStopped);
    if (event_types.GENERATION_ENDED) {
        eventSource.on(event_types.GENERATION_ENDED, handleGenerationEnded);
    }
    eventSource.on(event_types.CHAT_CHANGED, handleChatChanged);
    eventSource.on(event_types.IMPERSONATE_READY, handleImpersonateReady);
    eventSource.on(event_types.APP_READY, () => {
        uiController?.attachWandMenuItem?.();
        uiController?.refreshAll?.();
    });
    eventSource.on('tokenUsageUpdated', () => {
        uiController?.refreshAll?.();
    });

    const initSettings = getSettings();
    if (shouldAutoRefreshPricing(initSettings.lastPriceRefreshAt, initSettings.options?.pricingAutoRefresh)) {
        void handleRefreshPricing({ silent: true });
    }

    setTimeout(() => {
        eventSource.emit('tokenUsageUpdated', getUsageStats());
    }, 1000);
});
