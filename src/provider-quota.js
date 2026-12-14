/**
 * Generic per-provider Spend & Request Quota tracker.
 *
 * Supports rolling hour/day windows as well as 00:00 UTC and local midnight
 * daily resets, with progressive milestone alerts (50% -> 75% -> 90% -> 95% -> 100%)
 * starting from the user's chosen alert threshold.
 */

import { SOURCE_METADATA, normalizeSource } from './constants.js';

export const QUOTA_MILESTONES = [50, 75, 90, 95, 100];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_RETENTION_MS = 31 * DAY_MS;

export function createDefaultProviderQuotaConfig() {
    return {
        enabled: false,
        alertStartPct: 75,              // 50 | 75 | 90 | 95 | 100
        spendLimitUsd: null,            // number | null
        spendWindowMode: 'rolling-hours', // 'rolling-hours' | 'rolling-days' | 'daily-utc' | 'daily-local'
        spendWindowValue: null,         // number | null (for rolling modes)
        requestLimit: null,             // number | null
        requestWindowMode: 'daily-utc', // 'rolling-hours' | 'rolling-days' | 'daily-utc' | 'daily-local'
        requestWindowValue: null,       // number | null (for rolling modes)
    };
}

export function sanitizeProviderQuotaConfig(raw) {
    const base = createDefaultProviderQuotaConfig();
    if (!raw || typeof raw !== 'object') return base;

    base.enabled = Boolean(raw.enabled);
    const startPct = Number(raw.alertStartPct);
    base.alertStartPct = QUOTA_MILESTONES.includes(startPct) ? startPct : 75;

    const validModes = new Set(['rolling-hours', 'rolling-days', 'daily-utc', 'daily-local']);
    base.spendWindowMode = validModes.has(raw.spendWindowMode) ? raw.spendWindowMode : 'rolling-hours';
    base.requestWindowMode = validModes.has(raw.requestWindowMode) ? raw.requestWindowMode : 'daily-utc';

    const sLimit = Number(raw.spendLimitUsd);
    base.spendLimitUsd = Number.isFinite(sLimit) && sLimit > 0 ? sLimit : null;

    const sVal = Number(raw.spendWindowValue);
    base.spendWindowValue = Number.isFinite(sVal) && sVal > 0 ? sVal : null;

    const rLimit = Number(raw.requestLimit);
    base.requestLimit = Number.isFinite(rLimit) && rLimit > 0 ? Math.floor(rLimit) : null;

    const rVal = Number(raw.requestWindowValue);
    base.requestWindowValue = Number.isFinite(rVal) && rVal > 0 ? rVal : null;

    return base;
}

export function createEmptyProviderQuotaState() {
    return {
        events: [], // Array of [timestampMs, costUsd]
        spendWindowKey: '',
        spendNotified: [],
        reqWindowKey: '',
        reqNotified: [],
    };
}

function localDayStr(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function resolveQuotaWindow(mode, value, now = new Date()) {
    const nowMs = now.getTime();
    if (mode === 'daily-utc') {
        const utcDay = now.toISOString().slice(0, 10);
        const startMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
        return {
            valid: true,
            isRolling: false,
            key: `daily-utc:${utcDay}`,
            startMs,
            retentionMs: DAY_MS,
            label: 'Daily (00:00 UTC)',
        };
    }

    if (mode === 'daily-local') {
        const dayStr = localDayStr(now);
        const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
        return {
            valid: true,
            isRolling: false,
            key: `daily-local:${dayStr}`,
            startMs,
            retentionMs: DAY_MS,
            label: 'Daily (Local)',
        };
    }

    const numVal = Number(value);
    if (!Number.isFinite(numVal) || numVal <= 0) {
        return {
            valid: false,
            isRolling: true,
            key: `${mode}:unset`,
            startMs: nowMs,
            retentionMs: DAY_MS,
            label: mode === 'rolling-days' ? 'Rolling days (unset)' : 'Rolling hours (unset)',
        };
    }

    if (mode === 'rolling-days') {
        const durationMs = Math.min(MAX_RETENTION_MS, numVal * DAY_MS);
        return {
            valid: true,
            isRolling: true,
            key: `rolling-days:${numVal}`,
            startMs: nowMs - durationMs,
            retentionMs: durationMs,
            label: `${numVal}d rolling window`,
        };
    }

    const durationMs = Math.min(MAX_RETENTION_MS, numVal * HOUR_MS);
    return {
        valid: true,
        isRolling: true,
        key: `rolling-hours:${numVal}`,
        startMs: nowMs - durationMs,
        retentionMs: durationMs,
        label: `${numVal}h rolling window`,
    };
}

function pruneEvents(events, nowMs, retentionMs) {
    if (!Array.isArray(events)) return [];
    const safeRetention = Math.min(MAX_RETENTION_MS, Math.max(DAY_MS, retentionMs || DAY_MS));
    const cutoff = nowMs - safeRetention;
    const maxFuture = nowMs + 60_000;
    const out = [];
    for (const item of events) {
        if (!Array.isArray(item) || item.length < 2) continue;
        const ts = Number(item[0]);
        const cost = Number(item[1]);
        if (!Number.isFinite(ts) || !Number.isFinite(cost) || cost < 0) continue;
        if (ts > cutoff && ts <= maxFuture) {
            out.push([ts, cost]);
        }
    }
    return out;
}

function measureWindowUsage(events, win) {
    if (!win.valid) return { spendUsd: 0, requests: 0 };
    let spendUsd = 0;
    let requests = 0;
    for (const [ts, cost] of events) {
        const inWin = win.isRolling ? ts > win.startMs : ts >= win.startMs;
        if (inWin) {
            spendUsd += cost;
            requests += 1;
        }
    }
    return { spendUsd, requests };
}

export function sanitizeProviderQuotaState(rawState, rawConfig = {}, now = new Date()) {
    const base = createEmptyProviderQuotaState();
    if (!rawState || typeof rawState !== 'object') return base;

    const cfg = sanitizeProviderQuotaConfig(rawConfig);
    const spendWin = resolveQuotaWindow(cfg.spendWindowMode, cfg.spendWindowValue, now);
    const reqWin = resolveQuotaWindow(cfg.requestWindowMode, cfg.requestWindowValue, now);
    const maxRetention = Math.max(spendWin.retentionMs, reqWin.retentionMs, DAY_MS);

    base.events = pruneEvents(rawState.events, now.getTime(), maxRetention);
    base.spendWindowKey = typeof rawState.spendWindowKey === 'string' ? rawState.spendWindowKey : '';
    base.reqWindowKey = typeof rawState.reqWindowKey === 'string' ? rawState.reqWindowKey : '';
    base.spendNotified = Array.isArray(rawState.spendNotified)
        ? rawState.spendNotified.map(Number).filter(n => QUOTA_MILESTONES.includes(n))
        : [];
    base.reqNotified = Array.isArray(rawState.reqNotified)
        ? rawState.reqNotified.map(Number).filter(n => QUOTA_MILESTONES.includes(n))
        : [];

    return base;
}

export function getProviderQuotaSnapshot(rawState, rawConfig = {}, now = new Date()) {
    const cfg = sanitizeProviderQuotaConfig(rawConfig);
    const state = sanitizeProviderQuotaState(rawState, cfg, now);
    const spendWin = resolveQuotaWindow(cfg.spendWindowMode, cfg.spendWindowValue, now);
    const reqWin = resolveQuotaWindow(cfg.requestWindowMode, cfg.requestWindowValue, now);

    const spendUsage = measureWindowUsage(state.events, spendWin);
    const reqUsage = measureWindowUsage(state.events, reqWin);

    return {
        enabled: cfg.enabled,
        spendUsd: spendUsage.spendUsd,
        spendLimitUsd: cfg.spendLimitUsd,
        spendPct: cfg.spendLimitUsd && spendWin.valid ? (spendUsage.spendUsd / cfg.spendLimitUsd) * 100 : null,
        spendWindowLabel: spendWin.label,
        spendWindowValid: spendWin.valid,
        requests: reqUsage.requests,
        requestLimit: cfg.requestLimit,
        requestPct: cfg.requestLimit && reqWin.valid ? (reqUsage.requests / cfg.requestLimit) * 100 : null,
        requestWindowLabel: reqWin.label,
        requestWindowValid: reqWin.valid,
    };
}

export function getProviderDisplayLabel(source) {
    const clean = normalizeSource(source);
    if (SOURCE_METADATA[clean]?.label) {
        return SOURCE_METADATA[clean].label;
    }
    return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function getEnabledProviderQuotas(providerQuotas) {
    if (!providerQuotas || typeof providerQuotas !== 'object') return [];
    const bySource = new Map();
    for (const [rawSrc, rawCfg] of Object.entries(providerQuotas)) {
        const clean = normalizeSource(rawSrc);
        if (!clean || clean === 'unknown') continue;
        // Prefer canonical key if both an alias and canonical key exist.
        if (!bySource.has(clean) || rawSrc === clean) {
            bySource.set(clean, {
                source: clean,
                rawKey: rawSrc,
                label: getProviderDisplayLabel(clean),
                config: sanitizeProviderQuotaConfig(rawCfg),
            });
        }
    }
    return Array.from(bySource.values())
        .filter(entry => entry.config.enabled)
        .sort((a, b) => a.label.localeCompare(b.label));
}

export function getAllEnabledQuotaSnapshots(settings, now = new Date()) {
    const quotas = settings?.providerQuotas;
    const states = settings?.providerQuotaState || {};
    return getEnabledProviderQuotas(quotas).map(({ source, rawKey, label, config }) => {
        const state = states[source] || (rawKey && rawKey !== source ? states[rawKey] : undefined);
        return {
            source,
            label,
            config,
            snapshot: getProviderQuotaSnapshot(state, config, now),
        };
    });
}

/**
 * Record a provider generation event and evaluate progressive quota milestones
 * (`50% -> 75% -> 90% -> 95% -> 100%` starting from `config.alertStartPct`).
 */
export function recordProviderQuotaEvent(rawState, {
    source = 'unknown',
    costUsd = 0,
    now = new Date(),
    config: rawConfig = {},
} = {}) {
    const cleanSource = normalizeSource(source);
    const providerLabel = getProviderDisplayLabel(cleanSource);
    const cfg = sanitizeProviderQuotaConfig(rawConfig);
    const state = sanitizeProviderQuotaState(rawState, cfg, now);
    const nowMs = now.getTime();
    const safeCost = Number.isFinite(Number(costUsd)) && Number(costUsd) > 0 ? Number(costUsd) : 0;

    const spendWin = resolveQuotaWindow(cfg.spendWindowMode, cfg.spendWindowValue, now);
    const reqWin = resolveQuotaWindow(cfg.requestWindowMode, cfg.requestWindowValue, now);

    // Reset or rearm Spend milestones based on prior usage in active window
    if (state.spendWindowKey !== spendWin.key) {
        state.spendWindowKey = spendWin.key;
        state.spendNotified = [];
    } else if (spendWin.valid && cfg.spendLimitUsd) {
        const priorSpendPct = (measureWindowUsage(state.events, spendWin).spendUsd / cfg.spendLimitUsd) * 100;
        state.spendNotified = state.spendNotified.filter(tier => priorSpendPct >= tier);
    } else {
        state.spendNotified = [];
    }

    // Reset or rearm Request milestones based on prior usage in active window
    if (state.reqWindowKey !== reqWin.key) {
        state.reqWindowKey = reqWin.key;
        state.reqNotified = [];
    } else if (reqWin.valid && cfg.requestLimit) {
        const priorReqPct = (measureWindowUsage(state.events, reqWin).requests / cfg.requestLimit) * 100;
        state.reqNotified = state.reqNotified.filter(tier => priorReqPct >= tier);
    } else {
        state.reqNotified = [];
    }

    state.events.push([nowMs, safeCost]);

    const spendAfter = measureWindowUsage(state.events, spendWin);
    const reqAfter = measureWindowUsage(state.events, reqWin);
    const activeMilestones = QUOTA_MILESTONES.filter(m => m >= cfg.alertStartPct);
    const alerts = [];

    if (cfg.enabled) {
        if (spendWin.valid && cfg.spendLimitUsd) {
            const pct = (spendAfter.spendUsd / cfg.spendLimitUsd) * 100;
            const crossed = activeMilestones.filter(m => pct >= m && !state.spendNotified.includes(m));
            if (crossed.length > 0) {
                state.spendNotified.push(...crossed);
                const topTier = crossed[crossed.length - 1];
                alerts.push({
                    kind: 'spend',
                    tier: topTier,
                    provider: cleanSource,
                    providerLabel,
                    message: `${providerLabel} spend reached $${spendAfter.spendUsd.toFixed(2)} / $${cfg.spendLimitUsd.toFixed(2)} (${topTier}% of ${spendWin.label} quota).`,
                });
            }
        }

        if (reqWin.valid && cfg.requestLimit) {
            const pct = (reqAfter.requests / cfg.requestLimit) * 100;
            const crossed = activeMilestones.filter(m => pct >= m && !state.reqNotified.includes(m));
            if (crossed.length > 0) {
                state.reqNotified.push(...crossed);
                const topTier = crossed[crossed.length - 1];
                alerts.push({
                    kind: 'requests',
                    tier: topTier,
                    provider: cleanSource,
                    providerLabel,
                    message: `${providerLabel} requests reached ${reqAfter.requests} / ${cfg.requestLimit} (${topTier}% of ${reqWin.label} limit).`,
                });
            }
        }
    }

    return {
        state,
        alerts,
        snapshot: getProviderQuotaSnapshot(state, cfg, now),
    };
}

/**
 * Migrate any v2.1.0 Chutes-specific quota config/events into generic providerQuotas.
 * @param {object} settings
 */
export function migrateLegacyChutesQuota(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (!settings.providerQuotas || typeof settings.providerQuotas !== 'object') {
        settings.providerQuotas = {};
    }
    if (!settings.providerQuotaState || typeof settings.providerQuotaState !== 'object') {
        settings.providerQuotaState = {};
    }

    const legacyCfg = settings.providerSettings?.chutes;
    if (legacyCfg && typeof legacyCfg === 'object') {
        const hasAny = Boolean(legacyCfg.legacySubscriber || legacyCfg.windowSpendCapUsd || legacyCfg.dailyRequestCap);
        if (hasAny && !settings.providerQuotas.chutes) {
            settings.providerQuotas.chutes = sanitizeProviderQuotaConfig({
                enabled: Boolean(legacyCfg.legacySubscriber),
                alertStartPct: 75,
                spendLimitUsd: legacyCfg.windowSpendCapUsd ?? null,
                spendWindowMode: 'rolling-hours',
                spendWindowValue: legacyCfg.windowSpendCapUsd ? 4 : null,
                requestLimit: legacyCfg.dailyRequestCap ?? null,
                requestWindowMode: 'daily-utc',
                requestWindowValue: null,
            });
        }
        delete settings.providerSettings.chutes;
    }

    if (settings.chutesQuota && typeof settings.chutesQuota === 'object') {
        if (Array.isArray(settings.chutesQuota.events) && settings.chutesQuota.events.length > 0 && !settings.providerQuotaState.chutes) {
            settings.providerQuotaState.chutes = sanitizeProviderQuotaState(
                { events: settings.chutesQuota.events },
                settings.providerQuotas.chutes,
            );
        }
        delete settings.chutesQuota;
    }
}
