import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createDefaultProviderQuotaConfig,
    createEmptyProviderQuotaState,
    getAllEnabledQuotaSnapshots,
    getEnabledProviderQuotas,
    getProviderDisplayLabel,
    getProviderQuotaSnapshot,
    migrateLegacyChutesQuota,
    recordProviderQuotaEvent,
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
    assert.equal(settings.providerQuotas.chutes.requestWindowMode, 'daily-utc');
    assert.equal(settings.providerQuotaState.chutes.events.length, 1);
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
