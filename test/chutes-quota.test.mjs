import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROVIDER_SETTINGS } from '../src/constants.js';
import {
    createEmptyChutesQuotaState,
    getChutesQuotaSnapshot,
    recordChutesQuotaEvent,
} from '../src/chutes-quota.js';

test('DEFAULT_PROVIDER_SETTINGS exposes zero hardcoded Chutes cap values and stays silent when disabled or unset', () => {
    assert.equal(DEFAULT_PROVIDER_SETTINGS.chutes.legacySubscriber, false);
    assert.equal(DEFAULT_PROVIDER_SETTINGS.chutes.windowSpendCapUsd, null);
    assert.equal(DEFAULT_PROVIDER_SETTINGS.chutes.dailyRequestCap, null);

    let state = createEmptyChutesQuotaState();
    const res1 = recordChutesQuotaEvent(state, {
        costUsd: 5.0,
        now: new Date('2026-12-01T10:00:00Z'),
        chutesSettings: { legacySubscriber: false, windowSpendCapUsd: 1, dailyRequestCap: 1 },
    });
    assert.equal(res1.alerts.length, 0);

    const res2 = recordChutesQuotaEvent(res1.state, {
        costUsd: 5.0,
        now: new Date('2026-12-01T10:01:00Z'),
        chutesSettings: { legacySubscriber: true, windowSpendCapUsd: null, dailyRequestCap: null },
    });
    assert.equal(res2.alerts.length, 0);
});

test('Chutes 4-hour rolling USD spend window alerts at 80% & 100%, deduplicates, and prunes after 4h', () => {
    let state = createEmptyChutesQuotaState();
    const caps = { legacySubscriber: true, windowSpendCapUsd: 10, dailyRequestCap: null };

    // Request 1: $5.00 (50% -> no alert)
    let out = recordChutesQuotaEvent(state, {
        costUsd: 5,
        now: new Date('2026-12-01T01:00:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.equal(out.alerts.length, 0);
    assert.equal(out.snapshot.windowSpendUsd, 5);

    // Request 2 at +1h: +$3.50 = $8.50 (85% -> 80% alert once)
    out = recordChutesQuotaEvent(state, {
        costUsd: 3.5,
        now: new Date('2026-12-01T02:00:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.deepEqual(out.alerts.map(a => a.type), ['window-80']);

    // Request 3 at +2h: +$0.50 = $9.00 (90% -> no duplicate 80% alert)
    out = recordChutesQuotaEvent(state, {
        costUsd: 0.5,
        now: new Date('2026-12-01T03:00:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.equal(out.alerts.length, 0);

    // Request 4 at +2h30m: +$1.50 = $10.50 (>= 100% -> window-100 alert once)
    out = recordChutesQuotaEvent(state, {
        costUsd: 1.5,
        now: new Date('2026-12-01T03:30:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.deepEqual(out.alerts.map(a => a.type), ['window-100']);

    // Request 5 at 05:31 UTC (events from 01:00 have expired past 4h; 02:00=$3.5 + 03:00=$0.5 + 03:30=$1.5 = $5.50 remaining)
    const snapBefore = getChutesQuotaSnapshot(state, new Date('2026-12-01T05:31:00Z'));
    assert.ok(Math.abs(snapBefore.windowSpendUsd - 5.5) < 1e-9);
    assert.equal(snapBefore.windowCount, 3);
});

test('Chutes daily request quota alerts at 80% & 100% and resets at 00:00 UTC', () => {
    let state = createEmptyChutesQuotaState();
    const caps = { legacySubscriber: true, windowSpendCapUsd: null, dailyRequestCap: 5 };

    // 4th request = 80% -> daily-80
    for (let i = 1; i <= 3; i++) {
        state = recordChutesQuotaEvent(state, {
            costUsd: 0.1,
            now: new Date(`2026-12-01T23:0${i}:00Z`),
            chutesSettings: caps,
        }).state;
    }

    let out = recordChutesQuotaEvent(state, {
        costUsd: 0.1,
        now: new Date('2026-12-01T23:50:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.deepEqual(out.alerts.map(a => a.type), ['daily-80']);
    assert.equal(out.snapshot.dailyCount, 4);

    // 5th request = 100% -> daily-100
    out = recordChutesQuotaEvent(state, {
        costUsd: 0.1,
        now: new Date('2026-12-01T23:55:00Z'),
        chutesSettings: caps,
    });
    state = out.state;
    assert.deepEqual(out.alerts.map(a => a.type), ['daily-100']);
    assert.equal(out.snapshot.dailyCount, 5);

    // Cross 00:00 UTC -> daily count resets to 1
    out = recordChutesQuotaEvent(state, {
        costUsd: 0.1,
        now: new Date('2026-12-02T00:01:00Z'),
        chutesSettings: caps,
    });
    assert.equal(out.alerts.length, 0);
    assert.equal(out.snapshot.dailyCount, 1);
    assert.equal(out.snapshot.utcDay, '2026-12-02');
});
