import test from 'node:test';
import assert from 'node:assert/strict';
import {
    QUOTA_TIMEZONES,
    QUOTA_WEEKDAYS,
    createDefaultProviderQuotaConfig,
    createEmptyProviderQuotaState,
    getAllEnabledQuotaSnapshots,
    getEnabledProviderQuotas,
    getProviderDisplayLabel,
    getProviderQuotaSnapshot,
    hasPopulatedQuotaFields,
    migrateLegacyChutesQuota,
    recordProviderQuotaEvent,
    resolveQuotaWindow,
    sanitizeProviderQuotaConfig,
} from '../src/provider-quota.js';

test('createDefaultProviderQuotaConfig has zero hardcoded caps and stays silent when disabled', () => {
    const cfg = createDefaultProviderQuotaConfig();
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.spendLimitUsd, null);
    assert.equal(cfg.spendWindowValue, null);
    assert.equal(cfg.requestLimit, null);
    assert.equal(cfg.requestWindowValue, null);

    const res = recordProviderQuotaEvent(createEmptyProviderQuotaState(), {
        source: 'openrouter',
        costUsd: 25,
        now: new Date('2026-12-04T12:00:00Z'),
        config: { ...cfg, enabled: false, spendLimitUsd: 10, spendWindowValue: 4 },
    });
    assert.equal(res.alerts.length, 0);
});

test('progressive alerts fire at each milestone from alertStartPct upward (50 -> 75 -> 90 -> 95 -> 100) and rearm after expiry', () => {
    let state = createEmptyProviderQuotaState();
    const cfg = {
        enabled: true,
        alertStartPct: 50,
        spendLimitUsd: 10,
        spendWindowMode: 'rolling-hours',
        spendWindowValue: 4,
        requestLimit: null,
        requestWindowMode: 'daily-utc',
        requestWindowValue: null,
    };

    // 40% -> no alert
    let out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 4.0,
        now: new Date('2026-12-04T01:00:00Z'),
        config: cfg,
    });
    state = out.state;
    assert.equal(out.alerts.length, 0);

    // 55% -> 50% tier alert
    out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 1.5,
        now: new Date('2026-12-04T01:30:00Z'),
        config: cfg,
    });
    state = out.state;
    assert.equal(out.alerts.length, 1);
    assert.equal(out.alerts[0].tier, 50);

    // 78% -> 75% tier alert
    out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 2.3,
        now: new Date('2026-12-04T02:00:00Z'),
        config: cfg,
    });
    state = out.state;
    assert.equal(out.alerts.length, 1);
    assert.equal(out.alerts[0].tier, 75);

    // Jump straight from 78% -> 96% -> single 95% alert (marks 90% and 95% notified without double-toasting)
    out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 1.8,
        now: new Date('2026-12-04T02:30:00Z'),
        config: cfg,
    });
    state = out.state;
    assert.equal(out.alerts.length, 1);
    assert.equal(out.alerts[0].tier, 95);

    // 102% -> 100% tier alert
    out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 0.6,
        now: new Date('2026-12-04T03:00:00Z'),
        config: cfg,
    });
    state = out.state;
    assert.equal(out.alerts.length, 1);
    assert.equal(out.alerts[0].tier, 100);

    // At 06:05 UTC, 01:00 ($4.0) + 01:30 ($1.5) + 02:00 ($2.3) have expired (>4h ago).
    // Remaining in 4h window: 02:30 ($1.8) + 03:00 ($0.6) = $2.4 (24%).
    const snap = getProviderQuotaSnapshot(state, cfg, new Date('2026-12-04T06:05:00Z'));
    assert.ok(Math.abs(snap.spendUsd - 2.4) < 1e-9);

    // Adding $3.0 brings window spend to $5.4 (54%) -> 50% milestone rearmed and fires again!
    out = recordProviderQuotaEvent(state, {
        source: 'chutes',
        costUsd: 3.0,
        now: new Date('2026-12-04T06:06:00Z'),
        config: cfg,
    });
    assert.equal(out.alerts.length, 1);
    assert.equal(out.alerts[0].tier, 50);
});

test('daily-utc request limit honors alertStartPct=90 and resets cleanly at 00:00 UTC', () => {
    let state = createEmptyProviderQuotaState();
    const cfg = {
        enabled: true,
        alertStartPct: 90,
        spendLimitUsd: null,
        spendWindowMode: 'rolling-hours',
        spendWindowValue: null,
        requestLimit: 10,
        requestWindowMode: 'daily-utc',
        requestWindowValue: null,
    };

    // First 8 requests (80%) -> silent because alertStartPct is 90%
    for (let i = 1; i <= 8; i++) {
        const res = recordProviderQuotaEvent(state, {
            source: 'deepseek',
            costUsd: 0.01,
            now: new Date(`2026-12-04T23:0${i}:00Z`),
            config: cfg,
        });
        state = res.state;
        assert.equal(res.alerts.length, 0);
    }

    // 9th request = 90% -> fires 90% alert
    let res9 = recordProviderQuotaEvent(state, {
        source: 'deepseek',
        costUsd: 0.01,
        now: new Date('2026-12-04T23:40:00Z'),
        config: cfg,
    });
    state = res9.state;
    assert.equal(res9.alerts.length, 1);
    assert.equal(res9.alerts[0].tier, 90);

    // 10th request = 100% -> fires 100% alert
    let res10 = recordProviderQuotaEvent(state, {
        source: 'deepseek',
        costUsd: 0.01,
        now: new Date('2026-12-04T23:50:00Z'),
        config: cfg,
    });
    state = res10.state;
    assert.equal(res10.alerts.length, 1);
    assert.equal(res10.alerts[0].tier, 100);

    // Next UTC day resets count to 1
    let resNextDay = recordProviderQuotaEvent(state, {
        source: 'deepseek',
        costUsd: 0.01,
        now: new Date('2026-12-05T00:02:00Z'),
        config: cfg,
    });
    assert.equal(resNextDay.snapshot.requests, 1);
    assert.equal(resNextDay.alerts.length, 0);
});

test('migrateLegacyChutesQuota migrates v2.1.0 Chutes settings into generic providerQuotas', () => {
    const settings = {
        providerSettings: {
            deepseek: { disablePeakPricing: false, promoEndBy: '' },
            chutes: { legacySubscriber: true, windowSpendCapUsd: 12, dailyRequestCap: 250 },
        },
        chutesQuota: {
            events: [[Date.now() - 1000, 1.5]],
        },
    };

    migrateLegacyChutesQuota(settings);
    assert.equal(settings.providerSettings.chutes, undefined);
    assert.equal(settings.chutesQuota, undefined);
    assert.equal(settings.providerQuotas.chutes.enabled, true);
    assert.equal(settings.providerQuotas.chutes.spendLimitUsd, 12);
    assert.equal(settings.providerQuotas.chutes.spendWindowMode, 'rolling-hours');
    assert.equal(settings.providerQuotas.chutes.spendWindowValue, 4);
    assert.equal(settings.providerQuotas.chutes.requestLimit, 250);
    assert.equal(settings.providerQuotas.chutes.requestWindowMode, 'daily');
    assert.equal(settings.providerQuotas.chutes.requestWindowTz, 'UTC');
    assert.equal(settings.providerQuotaState.chutes.events.length, 1);
});

test('QUOTA_TIMEZONES and QUOTA_WEEKDAYS expose compact options and sanitizeProviderQuotaConfig migrates legacy modes', () => {
    assert.deepEqual(QUOTA_TIMEZONES, [
        { value: 'UTC', label: 'UTC' },
        { value: 'local', label: 'Local' },
        { value: 'America/Los_Angeles', label: 'PT' },
        { value: 'America/New_York', label: 'ET' },
        { value: 'Europe/Berlin', label: 'CET' },
        { value: 'Asia/Shanghai', label: 'UTC+8' },
        { value: 'Asia/Tokyo', label: 'JST' },
    ]);
    assert.deepEqual(QUOTA_WEEKDAYS, [
        { value: 1, label: 'Mon' },
        { value: 2, label: 'Tue' },
        { value: 3, label: 'Wed' },
        { value: 4, label: 'Thu' },
        { value: 5, label: 'Fri' },
        { value: 6, label: 'Sat' },
        { value: 0, label: 'Sun' },
    ]);

    const migratedUtc = sanitizeProviderQuotaConfig({
        enabled: true,
        spendWindowMode: 'daily-utc',
        requestWindowMode: 'daily-local',
    });
    assert.equal(migratedUtc.spendWindowMode, 'daily');
    assert.equal(migratedUtc.spendWindowTz, 'UTC');
    assert.equal(migratedUtc.requestWindowMode, 'daily');
    assert.equal(migratedUtc.requestWindowTz, 'local');

    // Weekday 0 (Sunday) is falsy in JS and must be preserved accurately
    const sundayWeekly = sanitizeProviderQuotaConfig({
        enabled: true,
        spendWindowMode: 'weekly',
        spendWindowTz: 'America/New_York',
        spendResetWeekday: 0,
        requestWindowMode: 'days',
        requestWindowValue: 7,
    });
    assert.equal(sundayWeekly.spendWindowMode, 'weekly');
    assert.equal(sundayWeekly.spendWindowTz, 'America/New_York');
    assert.equal(sundayWeekly.spendResetWeekday, 0);
    assert.equal(sundayWeekly.requestWindowMode, 'rolling-days');
    assert.equal(sundayWeekly.requestWindowValue, 7);
});

test('hasPopulatedQuotaFields checks only fillable numeric inputs and rolling limits default safely to 1 when window is unset', () => {
    const blank = { ...createDefaultProviderQuotaConfig(), enabled: true };
    assert.equal(hasPopulatedQuotaFields(blank), false);

    // Dropdown-only edits (Period, Timezone, Weekday, Alert Window) must stay false
    assert.equal(hasPopulatedQuotaFields({
        ...blank,
        alertStartPct: 50,
        spendWindowMode: 'weekly',
        spendWindowTz: 'America/Los_Angeles',
        spendResetWeekday: 0,
        requestWindowMode: 'daily',
        requestWindowTz: 'Asia/Tokyo',
        // Hidden leftover rolling number while Period is daily/weekly is ignored
        spendWindowValue: 4,
        requestWindowValue: 7,
    }), false);

    assert.equal(hasPopulatedQuotaFields({ ...blank, spendLimitUsd: 10 }), true);
    assert.equal(hasPopulatedQuotaFields({ ...blank, requestLimit: 100 }), true);
    assert.equal(hasPopulatedQuotaFields({ ...blank, spendWindowMode: 'rolling-hours', spendWindowValue: 4 }), true);
    assert.equal(hasPopulatedQuotaFields({ ...blank, requestWindowMode: 'rolling-days', requestWindowValue: 7 }), true);

    // Limit set with null rolling window defaults evaluation safely to 1h / 1d
    const now = new Date('2026-12-14T12:00:00Z');
    const state = {
        events: [
            [new Date('2026-12-14T11:30:00Z').getTime(), 5.0],
            [new Date('2026-12-14T09:00:00Z').getTime(), 20.0],
        ],
    };
    const snap = getProviderQuotaSnapshot(state, {
        enabled: true,
        spendLimitUsd: 10,
        spendWindowMode: 'rolling-hours',
        spendWindowValue: null,
        requestLimit: 5,
        requestWindowMode: 'rolling-days',
        requestWindowValue: null,
    }, now);
    assert.equal(snap.spendWindowValid, true);
    assert.equal(snap.spendWindowLabel, '1h rolling window');
    assert.ok(Math.abs(snap.spendUsd - 5.0) < 1e-9);
    assert.ok(Math.abs(snap.spendPct - 50) < 1e-9);
    assert.equal(snap.requestWindowValid, true);
    assert.equal(snap.requestWindowLabel, '1d rolling window');
    assert.equal(snap.requests, 2);
});

test('resolveQuotaWindow handles Daily across UTC, local, America/Los_Angeles (DST-safe), and Asia/Shanghai', () => {
    // UTC
    const utcNow = new Date('2026-12-14T00:05:00Z');
    const utcWin = resolveQuotaWindow('daily', null, utcNow, 'UTC');
    assert.equal(utcWin.label, 'Daily (UTC)');
    assert.equal(utcWin.key, 'daily:UTC:2026-12-14');
    assert.equal(utcWin.startMs, Date.UTC(2026, 11, 14, 0, 0, 0, 0));

    // local
    const localWin = resolveQuotaWindow('daily', null, utcNow, 'local');
    assert.equal(localWin.label, 'Daily (Local)');
    assert.equal(localWin.startMs, new Date(utcNow.getFullYear(), utcNow.getMonth(), utcNow.getDate(), 0, 0, 0, 0).getTime());

    // America/Los_Angeles standard time (PST, UTC-8): 07:59:59Z is still Dec 13 in PT; 08:00:00Z is Dec 14 in PT
    const laBeforeMidnight = resolveQuotaWindow('daily', null, new Date('2026-12-14T07:59:59Z'), 'America/Los_Angeles');
    assert.equal(laBeforeMidnight.label, 'Daily (PT)');
    assert.equal(laBeforeMidnight.key, 'daily:America/Los_Angeles:2026-12-13');
    assert.equal(laBeforeMidnight.startMs, Date.UTC(2026, 11, 13, 8, 0, 0, 0));

    const laAtMidnight = resolveQuotaWindow('daily', null, new Date('2026-12-14T08:00:00Z'), 'America/Los_Angeles');
    assert.equal(laAtMidnight.key, 'daily:America/Los_Angeles:2026-12-14');
    assert.equal(laAtMidnight.startMs, Date.UTC(2026, 11, 14, 8, 0, 0, 0));

    // America/Los_Angeles DST spring-forward (2026-03-08 02:00 PST -> 03:00 PDT)
    // Mar 8 midnight is still PST (08:00Z); Mar 9 midnight is PDT (07:00Z)
    const laSpringDay = resolveQuotaWindow('daily', null, new Date('2026-03-08T18:00:00Z'), 'America/Los_Angeles');
    assert.equal(laSpringDay.key, 'daily:America/Los_Angeles:2026-03-08');
    assert.equal(laSpringDay.startMs, Date.UTC(2026, 2, 8, 8, 0, 0, 0));

    const laAfterSpringBeforePdtMidnight = resolveQuotaWindow('daily', null, new Date('2026-03-09T06:59:59Z'), 'America/Los_Angeles');
    assert.equal(laAfterSpringBeforePdtMidnight.key, 'daily:America/Los_Angeles:2026-03-08');
    assert.equal(laAfterSpringBeforePdtMidnight.startMs, Date.UTC(2026, 2, 8, 8, 0, 0, 0));

    const laAfterSpringAtPdtMidnight = resolveQuotaWindow('daily', null, new Date('2026-03-09T07:00:00Z'), 'America/Los_Angeles');
    assert.equal(laAfterSpringAtPdtMidnight.key, 'daily:America/Los_Angeles:2026-03-09');
    assert.equal(laAfterSpringAtPdtMidnight.startMs, Date.UTC(2026, 2, 9, 7, 0, 0, 0));

    // America/Los_Angeles DST fall-back (2026-11-01 02:00 PDT -> 01:00 PST: 25-hour day)
    const laFallBackLate = resolveQuotaWindow('daily', null, new Date('2026-11-02T07:30:00Z'), 'America/Los_Angeles');
    assert.equal(laFallBackLate.key, 'daily:America/Los_Angeles:2026-11-01');
    assert.equal(laFallBackLate.startMs, Date.UTC(2026, 10, 1, 7, 0, 0, 0));

    // Asia/Shanghai (UTC+8): 15:59:59Z is 23:59:59 Dec 14; 16:00:00Z is 00:00:00 Dec 15
    const shBefore = resolveQuotaWindow('daily', null, new Date('2026-12-14T15:59:59Z'), 'Asia/Shanghai');
    assert.equal(shBefore.label, 'Daily (UTC+8)');
    assert.equal(shBefore.key, 'daily:Asia/Shanghai:2026-12-14');
    assert.equal(shBefore.startMs, Date.UTC(2026, 11, 13, 16, 0, 0, 0));

    const shAfter = resolveQuotaWindow('daily', null, new Date('2026-12-14T16:00:00Z'), 'Asia/Shanghai');
    assert.equal(shAfter.key, 'daily:Asia/Shanghai:2026-12-15');
    assert.equal(shAfter.startMs, Date.UTC(2026, 11, 14, 16, 0, 0, 0));
});

test('Weekly quota resets at exact weekday boundary (NanoGPT UTC + Mon before and after Monday 00:00 UTC)', () => {
    const nanogptCfg = {
        enabled: true,
        alertStartPct: 50,
        spendLimitUsd: null,
        spendWindowMode: 'rolling-hours',
        spendWindowValue: null,
        requestLimit: 20,
        requestWindowMode: 'weekly',
        requestWindowTz: 'UTC',
        requestResetWeekday: 1, // Mon
    };

    let state = createEmptyProviderQuotaState();
    // Monday 2026-12-07 00:00 UTC through Sunday 2026-12-13 23:59:59 UTC share the same week
    for (let i = 0; i < 10; i++) {
        const ts = i < 9
            ? new Date(`2026-12-0${7 + Math.min(2, i)}T12:0${i}:00Z`)
            : new Date('2026-12-13T23:59:59Z');
        const res = recordProviderQuotaEvent(state, {
            source: 'nanogpt',
            costUsd: 0.01,
            now: ts,
            config: nanogptCfg,
        });
        state = res.state;
        assert.equal(res.snapshot.requestWindowLabel, 'Weekly (UTC Mon)');
        if (i === 9) {
            assert.equal(res.snapshot.requests, 10);
            assert.equal(res.alerts.length, 1);
            assert.equal(res.alerts[0].tier, 50);
            assert.match(res.alerts[0].message, /Weekly \(UTC Mon\)/);
        }
    }

    // Just before Monday 00:00 UTC reset -> still 10 requests
    const snapBefore = getProviderQuotaSnapshot(state, nanogptCfg, new Date('2026-12-13T23:59:59Z'));
    assert.equal(snapBefore.requests, 10);
    assert.equal(snapBefore.requestWindowLabel, 'Weekly (UTC Mon)');

    // Exactly Monday 2026-12-14 00:00:00 UTC -> resets to 0 before event, 1 after new request, milestones rearmed
    const snapAtReset = getProviderQuotaSnapshot(state, nanogptCfg, new Date('2026-12-14T00:00:00Z'));
    assert.equal(snapAtReset.requests, 0);

    const resAfterReset = recordProviderQuotaEvent(state, {
        source: 'nanogpt',
        costUsd: 0.01,
        now: new Date('2026-12-14T00:00:00Z'),
        config: nanogptCfg,
    });
    assert.equal(resAfterReset.snapshot.requests, 1);
    assert.equal(resAfterReset.alerts.length, 0);
    assert.equal(resAfterReset.state.reqWindowKey, 'weekly:UTC:1:2026-12-14');

    // Sunday reset (weekday = 0) in ET
    const sunEtWin = resolveQuotaWindow('weekly', null, new Date('2026-12-14T04:59:59Z'), 'America/New_York', 0);
    // 2026-12-14 04:59:59Z is 2026-12-13 23:59:59 EST (Sunday), so start is 2026-12-13 00:00 EST = 05:00Z
    assert.equal(sunEtWin.label, 'Weekly (ET Sun)');
    assert.equal(sunEtWin.key, 'weekly:America/New_York:0:2026-12-13');
    assert.equal(sunEtWin.startMs, Date.UTC(2026, 11, 13, 5, 0, 0, 0));
});

test('getEnabledProviderQuotas and getAllEnabledQuotaSnapshots list enabled providers sorted with computed window totals', () => {
    const now = new Date('2026-12-14T10:00:00Z');
    const settings = {
        providerQuotas: {
            openrouter: {
                enabled: true,
                alertStartPct: 75,
                spendLimitUsd: 20,
                spendWindowMode: 'rolling-hours',
                spendWindowValue: 24,
                requestLimit: null,
                requestWindowMode: 'daily-utc',
                requestWindowValue: null,
            },
            deepseek: {
                enabled: false,
                spendLimitUsd: 10,
            },
            anthropic: {
                enabled: true,
                alertStartPct: 90,
                spendLimitUsd: null,
                spendWindowMode: 'rolling-hours',
                spendWindowValue: null,
                requestLimit: 100,
                requestWindowMode: 'daily-utc',
                requestWindowValue: null,
            },
        },
        providerQuotaState: {
            openrouter: {
                events: [
                    [new Date('2026-12-14T08:00:00Z').getTime(), 5.0],
                    [new Date('2026-12-12T08:00:00Z').getTime(), 99.0],
                ],
            },
            anthropic: {
                events: [
                    [new Date('2026-12-14T01:00:00Z').getTime(), 0.5],
                    [new Date('2026-12-14T02:00:00Z').getTime(), 0.5],
                ],
            },
        },
    };

    assert.deepEqual(getEnabledProviderQuotas({}), []);
    assert.equal(getProviderDisplayLabel('openrouter'), 'OpenRouter');
    assert.equal(getProviderDisplayLabel('anthropic'), 'Claude');

    const enabled = getEnabledProviderQuotas(settings.providerQuotas);
    assert.deepEqual(enabled.map(e => [e.source, e.label]), [
        ['claude', 'Claude'],
        ['openrouter', 'OpenRouter'],
    ]);

    const snapshots = getAllEnabledQuotaSnapshots(settings, now);
    assert.equal(snapshots.length, 2);

    assert.equal(snapshots[0].source, 'claude');
    assert.equal(snapshots[0].snapshot.requests, 2);
    assert.equal(snapshots[0].snapshot.requestLimit, 100);
    assert.equal(snapshots[0].snapshot.requestPct, 2);

    assert.equal(snapshots[1].source, 'openrouter');
    assert.ok(Math.abs(snapshots[1].snapshot.spendUsd - 5.0) < 1e-9);
    assert.equal(snapshots[1].snapshot.spendLimitUsd, 20);
    assert.ok(Math.abs(snapshots[1].snapshot.spendPct - 25) < 1e-9);
});
