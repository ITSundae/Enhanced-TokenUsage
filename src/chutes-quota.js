/**
 * Chutes legacy subscriber quota tracker.
 *
 * Monitors a rolling 4-hour USD spend window and a 00:00 UTC daily request count
 * against user-configured limits, alerting at 80% and 100% thresholds.
 */

export const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

export function createEmptyChutesQuotaState() {
    return {
        events: [], // Array of [timestampMs, costUsd]
        utcDay: '',
        dailyCount: 0,
        notified: {
            window80: false,
            window100: false,
            daily80Day: '',
            daily100Day: '',
        },
    };
}

export function pruneChutesWindowEvents(events, nowMs = Date.now()) {
    if (!Array.isArray(events)) return [];
    const cutoff = nowMs - FOUR_HOURS_MS;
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

export function sanitizeChutesQuotaState(raw, now = new Date()) {
    const base = createEmptyChutesQuotaState();
    if (!raw || typeof raw !== 'object') return base;

    const nowMs = now.getTime();
    base.events = pruneChutesWindowEvents(raw.events, nowMs);
    base.utcDay = typeof raw.utcDay === 'string' ? raw.utcDay : '';
    base.dailyCount = Number.isFinite(Number(raw.dailyCount)) && Number(raw.dailyCount) >= 0
        ? Math.floor(Number(raw.dailyCount))
        : 0;

    if (raw.notified && typeof raw.notified === 'object') {
        base.notified = {
            window80: Boolean(raw.notified.window80),
            window100: Boolean(raw.notified.window100),
            daily80Day: typeof raw.notified.daily80Day === 'string' ? raw.notified.daily80Day : '',
            daily100Day: typeof raw.notified.daily100Day === 'string' ? raw.notified.daily100Day : '',
        };
    }

    return base;
}

export function getChutesQuotaSnapshot(rawState, now = new Date()) {
    const state = sanitizeChutesQuotaState(rawState, now);
    const utcDay = now.toISOString().slice(0, 10);
    let windowSpendUsd = 0;
    for (const [, cost] of state.events) {
        windowSpendUsd += cost;
    }
    const dailyCount = state.utcDay === utcDay ? state.dailyCount : 0;
    return {
        windowSpendUsd,
        windowCount: state.events.length,
        dailyCount,
        utcDay,
    };
}

/**
 * Record a Chutes request for rolling 4-hour spend and UTC daily request tracking.
 * Alerts are emitted only when `chutesSettings.legacySubscriber` is enabled and the
 * user has configured a positive threshold.
 *
 * @param {object} rawState
 * @param {object} [params]
 * @param {number} [params.costUsd=0]
 * @param {Date} [params.now]
 * @param {{ legacySubscriber?: boolean, windowSpendCapUsd?: number|null, dailyRequestCap?: number|null }} [params.chutesSettings]
 */
export function recordChutesQuotaEvent(rawState, {
    costUsd = 0,
    now = new Date(),
    chutesSettings = {},
} = {}) {
    const nowMs = now.getTime();
    const utcDay = now.toISOString().slice(0, 10);
    const state = sanitizeChutesQuotaState(rawState, now);
    const safeCost = Number.isFinite(Number(costUsd)) && Number(costUsd) > 0 ? Number(costUsd) : 0;

    let priorSpend = 0;
    for (const [, c] of state.events) {
        priorSpend += c;
    }

    const spendCap = Number(chutesSettings?.windowSpendCapUsd);
    const hasSpendCap = Number.isFinite(spendCap) && spendCap > 0;
    if (hasSpendCap) {
        if (priorSpend < spendCap * 0.8) state.notified.window80 = false;
        if (priorSpend < spendCap) state.notified.window100 = false;
    } else {
        state.notified.window80 = false;
        state.notified.window100 = false;
    }

    state.events.push([nowMs, safeCost]);
    const newSpend = priorSpend + safeCost;

    if (state.utcDay !== utcDay) {
        state.utcDay = utcDay;
        state.dailyCount = 0;
    }
    state.dailyCount += 1;

    const alerts = [];
    if (chutesSettings?.legacySubscriber) {
        if (hasSpendCap) {
            if (newSpend >= spendCap && !state.notified.window100) {
                state.notified.window100 = true;
                state.notified.window80 = true;
                alerts.push({
                    type: 'window-100',
                    message: `Chutes 4-hour spend reached $${newSpend.toFixed(2)} / $${spendCap.toFixed(2)} (100% of configured window limit).`,
                });
            } else if (newSpend >= spendCap * 0.8 && !state.notified.window80) {
                state.notified.window80 = true;
                alerts.push({
                    type: 'window-80',
                    message: `Chutes 4-hour spend reached $${newSpend.toFixed(2)} / $${spendCap.toFixed(2)} (80% of configured window limit).`,
                });
            }
        }

        const reqCap = Number(chutesSettings?.dailyRequestCap);
        const hasReqCap = Number.isFinite(reqCap) && reqCap > 0;
        if (hasReqCap) {
            if (state.dailyCount >= reqCap && state.notified.daily100Day !== utcDay) {
                state.notified.daily100Day = utcDay;
                state.notified.daily80Day = utcDay;
                alerts.push({
                    type: 'daily-100',
                    message: `Chutes daily UTC requests reached ${state.dailyCount} / ${reqCap} (100% of configured daily quota).`,
                });
            } else if (state.dailyCount >= reqCap * 0.8 && state.notified.daily80Day !== utcDay) {
                state.notified.daily80Day = utcDay;
                alerts.push({
                    type: 'daily-80',
                    message: `Chutes daily UTC requests reached ${state.dailyCount} / ${reqCap} (80% of configured daily quota).`,
                });
            }
        }
    }

    return {
        state,
        alerts,
        snapshot: {
            windowSpendUsd: newSpend,
            windowCount: state.events.length,
            dailyCount: state.dailyCount,
            utcDay,
        },
    };
}
