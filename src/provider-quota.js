/**
 * Generic per-provider Spend & Request Quota tracker.
 *
 * Supports rolling hour/day windows as well as timezone-aware Daily and Weekly
 * calendar resets, with progressive milestone alerts (50% -> 75% -> 90% -> 95% -> 100%)
 * starting from the user's chosen alert threshold.
 */

import { SOURCE_METADATA, normalizeSource } from './constants.js';

export const QUOTA_MILESTONES = [50, 75, 90, 95, 100];

export const QUOTA_TIMEZONES = [
    { value: 'UTC', label: 'UTC' },
    { value: 'local', label: 'Local' },
    { value: 'America/Los_Angeles', label: 'PT' },
    { value: 'America/New_York', label: 'ET' },
    { value: 'Europe/Berlin', label: 'CET' },
    { value: 'Asia/Shanghai', label: 'UTC+8' },
    { value: 'Asia/Tokyo', label: 'JST' },
];

export const QUOTA_WEEKDAYS = [
    { value: 1, label: 'Mon' },
    { value: 2, label: 'Tue' },
    { value: 3, label: 'Wed' },
    { value: 4, label: 'Thu' },
    { value: 5, label: 'Fri' },
    { value: 6, label: 'Sat' },
    { value: 0, label: 'Sun' },
];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_RETENTION_MS = 31 * DAY_MS;

const VALID_TIMEZONES = new Set(QUOTA_TIMEZONES.map(t => t.value));
const TIMEZONE_LABELS = new Map(QUOTA_TIMEZONES.map(t => [t.value, t.label]));
const WEEKDAY_LABELS = new Map(QUOTA_WEEKDAYS.map(w => [w.value, w.label]));
const SHORT_WEEKDAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const dtfCache = new Map();

function isRollingQuotaMode(mode) {
    return mode === 'rolling-hours' || mode === 'rolling-days' || mode === 'hours' || mode === 'days';
}

function sanitizeQuotaTimezone(tz, fallback = 'UTC') {
    if (typeof tz !== 'string') return fallback;
    const trimmed = tz.trim();
    if (VALID_TIMEZONES.has(trimmed)) return trimmed;
    return fallback;
}

function sanitizeResetWeekday(val, fallback = 1) {
    if (val === null || val === undefined || val === '') return fallback;
    const num = Number(val);
    return Number.isInteger(num) && num >= 0 && num <= 6 ? num : fallback;
}

function normalizeWindowConfig(rawMode, rawTz, defaultMode, defaultTz = 'UTC') {
    if (rawMode === 'daily-utc') {
        return { mode: 'daily', tz: 'UTC' };
    }
    if (rawMode === 'daily-local') {
        return { mode: 'daily', tz: 'local' };
    }
    if (rawMode === 'hours' || rawMode === 'rolling-hours') {
        return { mode: 'rolling-hours', tz: sanitizeQuotaTimezone(rawTz, defaultTz) };
    }
    if (rawMode === 'days' || rawMode === 'rolling-days') {
        return { mode: 'rolling-days', tz: sanitizeQuotaTimezone(rawTz, defaultTz) };
    }
    if (rawMode === 'daily' || rawMode === 'weekly') {
        return { mode: rawMode, tz: sanitizeQuotaTimezone(rawTz, defaultTz) };
    }
    return { mode: defaultMode, tz: sanitizeQuotaTimezone(rawTz, defaultTz) };
}

export function createDefaultProviderQuotaConfig() {
    return {
        enabled: false,
        alertStartPct: 75,              // 50 | 75 | 90 | 95 | 100
        spendLimitUsd: null,            // number | null
        spendWindowMode: 'rolling-hours', // 'rolling-hours' | 'rolling-days' | 'daily' | 'weekly'
        spendWindowValue: null,         // number | null (for rolling modes)
        spendWindowTz: 'UTC',           // 'UTC' | 'local' | IANA zone in QUOTA_TIMEZONES
        spendResetWeekday: 1,           // 0..6 (1 = Mon default)
        requestLimit: null,             // number | null
        requestWindowMode: 'daily',     // 'rolling-hours' | 'rolling-days' | 'daily' | 'weekly'
        requestWindowValue: null,       // number | null (for rolling modes)
        requestWindowTz: 'UTC',         // 'UTC' | 'local' | IANA zone in QUOTA_TIMEZONES
        requestResetWeekday: 1,         // 0..6 (1 = Mon default)
    };
}

export function sanitizeProviderQuotaConfig(raw) {
    const base = createDefaultProviderQuotaConfig();
    if (!raw || typeof raw !== 'object') return base;

    base.enabled = Boolean(raw.enabled);
    const startPct = Number(raw.alertStartPct);
    base.alertStartPct = QUOTA_MILESTONES.includes(startPct) ? startPct : 75;

    const spendWin = normalizeWindowConfig(raw.spendWindowMode, raw.spendWindowTz, 'rolling-hours', 'UTC');
    base.spendWindowMode = spendWin.mode;
    base.spendWindowTz = spendWin.tz;
    base.spendResetWeekday = sanitizeResetWeekday(raw.spendResetWeekday, 1);

    const reqWin = normalizeWindowConfig(raw.requestWindowMode, raw.requestWindowTz, 'daily', 'UTC');
    base.requestWindowMode = reqWin.mode;
    base.requestWindowTz = reqWin.tz;
    base.requestResetWeekday = sanitizeResetWeekday(raw.requestResetWeekday, 1);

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

/**
 * Returns true if any fillable numeric box in a provider's quota row has a
 * positive value (excluding dropdowns like Period, Timezone, Weekday, Alert Window).
 * @param {object|null|undefined} cfg
 * @returns {boolean}
 */
export function hasPopulatedQuotaFields(cfg) {
    if (!cfg || typeof cfg !== 'object') return false;
    const safe = sanitizeProviderQuotaConfig(cfg);
    if (safe.spendLimitUsd !== null && safe.spendLimitUsd > 0) return true;
    if (safe.requestLimit !== null && safe.requestLimit > 0) return true;
    if (isRollingQuotaMode(safe.spendWindowMode) && safe.spendWindowValue !== null && safe.spendWindowValue > 0) {
        return true;
    }
    if (isRollingQuotaMode(safe.requestWindowMode) && safe.requestWindowValue !== null && safe.requestWindowValue > 0) {
        return true;
    }
    return false;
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

function formatYmd(year, month, day) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getIanaFormatter(timeZone) {
    let fmt = dtfCache.get(timeZone);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            weekday: 'short',
        });
        dtfCache.set(timeZone, fmt);
    }
    return fmt;
}

function resolveRuntimeZone(tz) {
    if (!tz || tz === 'UTC') return 'UTC';
    if (tz === 'local') return 'local';
    try {
        getIanaFormatter(tz);
        return tz;
    } catch {
        return 'UTC';
    }
}

function getZonedDateParts(date, timeZone) {
    const parts = {};
    for (const p of getIanaFormatter(timeZone).formatToParts(date)) {
        if (p.type !== 'literal') parts[p.type] = p.value;
    }
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour) % 24,
        minute: Number(parts.minute),
        second: Number(parts.second),
        weekday: SHORT_WEEKDAY_MAP[parts.weekday] ?? 0,
    };
}

function getCalendarPartsInZone(date, tz) {
    if (tz === 'local') {
        return {
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
            weekday: date.getDay(),
        };
    }
    if (tz === 'UTC') {
        return {
            year: date.getUTCFullYear(),
            month: date.getUTCMonth() + 1,
            day: date.getUTCDate(),
            weekday: date.getUTCDay(),
        };
    }
    const p = getZonedDateParts(date, tz);
    return {
        year: p.year,
        month: p.month,
        day: p.day,
        weekday: p.weekday,
    };
}

function getMidnightMsInZone(year, month, day, tz) {
    if (tz === 'local') {
        return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
    }
    if (tz === 'UTC') {
        return Date.UTC(year, month - 1, day, 0, 0, 0, 0);
    }
    const norm = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    const targetY = norm.getUTCFullYear();
    const targetM = norm.getUTCMonth() + 1;
    const targetD = norm.getUTCDate();
    const targetUtc = norm.getTime();

    let utcMs = targetUtc;
    for (let i = 0; i < 2; i++) {
        const p = getZonedDateParts(new Date(utcMs), tz);
        const zonedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
        const delta = targetUtc - zonedAsUtc;
        if (delta === 0) break;
        utcMs += delta;
    }

    const finalParts = getZonedDateParts(new Date(utcMs), tz);
    if (finalParts.year !== targetY || finalParts.month !== targetM || finalParts.day !== targetD) {
        utcMs += HOUR_MS;
    }
    return utcMs;
}

function getTimezoneLabel(tz) {
    return TIMEZONE_LABELS.get(tz) || tz;
}

export function resolveQuotaWindow(mode, value, now = new Date(), tzOrOpts = 'UTC', resetWeekdayArg = 1) {
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();

    let rawTz = 'UTC';
    let rawWeekday = 1;
    if (tzOrOpts && typeof tzOrOpts === 'object') {
        rawTz = tzOrOpts.tz ?? 'UTC';
        rawWeekday = tzOrOpts.resetWeekday ?? 1;
    } else {
        if (typeof tzOrOpts === 'string' && tzOrOpts) rawTz = tzOrOpts;
        rawWeekday = resetWeekdayArg;
    }

    let effMode = mode;
    if (mode === 'daily-utc') {
        effMode = 'daily';
        rawTz = 'UTC';
    } else if (mode === 'daily-local') {
        effMode = 'daily';
        rawTz = 'local';
    } else if (mode === 'hours') {
        effMode = 'rolling-hours';
    } else if (mode === 'days') {
        effMode = 'rolling-days';
    }

    if (effMode === 'daily') {
        const safeTz = resolveRuntimeZone(rawTz);
        const cal = getCalendarPartsInZone(nowDate, safeTz);
        const dayStr = formatYmd(cal.year, cal.month, cal.day);
        const startMs = getMidnightMsInZone(cal.year, cal.month, cal.day, safeTz);
        return {
            valid: true,
            isRolling: false,
            key: `daily:${safeTz}:${dayStr}`,
            startMs,
            retentionMs: 2 * DAY_MS,
            label: `Daily (${getTimezoneLabel(safeTz)})`,
        };
    }

    if (effMode === 'weekly') {
        const safeTz = resolveRuntimeZone(rawTz);
        const safeWeekday = sanitizeResetWeekday(rawWeekday, 1);
        const cal = getCalendarPartsInZone(nowDate, safeTz);
        const daysBack = (cal.weekday - safeWeekday + 7) % 7;
        const anchorUtc = new Date(Date.UTC(cal.year, cal.month - 1, cal.day - daysBack, 0, 0, 0, 0));
        const anchorY = anchorUtc.getUTCFullYear();
        const anchorM = anchorUtc.getUTCMonth() + 1;
        const anchorD = anchorUtc.getUTCDate();
        const anchorStr = formatYmd(anchorY, anchorM, anchorD);
        const startMs = getMidnightMsInZone(anchorY, anchorM, anchorD, safeTz);
        const wdLabel = WEEKDAY_LABELS.get(safeWeekday) || 'Mon';
        return {
            valid: true,
            isRolling: false,
            key: `weekly:${safeTz}:${safeWeekday}:${anchorStr}`,
            startMs,
            retentionMs: 8 * DAY_MS,
            label: `Weekly (${getTimezoneLabel(safeTz)} ${wdLabel})`,
        };
    }

    const numVal = Number(value);
    if (!Number.isFinite(numVal) || numVal <= 0) {
        return {
            valid: false,
            isRolling: true,
            key: `${effMode}:unset`,
            startMs: nowMs,
            retentionMs: DAY_MS,
            label: effMode === 'rolling-days' ? 'Rolling days (unset)' : 'Rolling hours (unset)',
        };
    }

    if (effMode === 'rolling-days') {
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

function resolveConfigWindow(mode, value, limit, tz, resetWeekday, now) {
    const effectiveVal = isRollingQuotaMode(mode) && !(Number(value) > 0) && Number(limit) > 0
        ? 1
        : value;
    return resolveQuotaWindow(mode, effectiveVal, now, tz, resetWeekday);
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
    const spendWin = resolveConfigWindow(
        cfg.spendWindowMode,
        cfg.spendWindowValue,
        cfg.spendLimitUsd,
        cfg.spendWindowTz,
        cfg.spendResetWeekday,
        now,
    );
    const reqWin = resolveConfigWindow(
        cfg.requestWindowMode,
        cfg.requestWindowValue,
        cfg.requestLimit,
        cfg.requestWindowTz,
        cfg.requestResetWeekday,
        now,
    );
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
    const spendWin = resolveConfigWindow(
        cfg.spendWindowMode,
        cfg.spendWindowValue,
        cfg.spendLimitUsd,
        cfg.spendWindowTz,
        cfg.spendResetWeekday,
        now,
    );
    const reqWin = resolveConfigWindow(
        cfg.requestWindowMode,
        cfg.requestWindowValue,
        cfg.requestLimit,
        cfg.requestWindowTz,
        cfg.requestResetWeekday,
        now,
    );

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

    const spendWin = resolveConfigWindow(
        cfg.spendWindowMode,
        cfg.spendWindowValue,
        cfg.spendLimitUsd,
        cfg.spendWindowTz,
        cfg.spendResetWeekday,
        now,
    );
    const reqWin = resolveConfigWindow(
        cfg.requestWindowMode,
        cfg.requestWindowValue,
        cfg.requestLimit,
        cfg.requestWindowTz,
        cfg.requestResetWeekday,
        now,
    );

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
                requestWindowMode: 'daily',
                requestWindowTz: 'UTC',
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
