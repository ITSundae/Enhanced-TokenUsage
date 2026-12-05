import test from 'node:test';
import assert from 'node:assert/strict';
import {
    formatCostTableWindow,
    formatDisplayDate,
    formatHourSlot,
    formatShorthandDate,
    formatStartedTimestamp,
    formatSyncedTimestamp,
    formatTime,
} from '../src/date-format.js';

test('formatTime and formatHourSlot honor 12h and 24h settings', () => {
    const dt = new Date(2026, 11, 4, 18, 5, 0); // Dec 4, 2026, 6:05 PM local
    assert.equal(formatTime(dt, { timeFormat: '12h' }), '6:05 PM');
    assert.equal(formatTime(dt, { timeFormat: '24h' }), '18:05');

    const midnight = new Date(2026, 11, 4, 0, 9, 0);
    assert.equal(formatTime(midnight, { timeFormat: '12h' }), '12:09 AM');
    assert.equal(formatTime(midnight, { timeFormat: '24h' }), '00:09');

    assert.equal(formatHourSlot(dt, { timeFormat: '12h', showRange: false }), '6 PM');
    assert.equal(formatHourSlot(dt, { timeFormat: '24h', showRange: false }), '18:00');
    assert.equal(formatHourSlot(dt, { timeFormat: '24h', showRange: true }), '18:00–18:59');
});

test('formatDisplayDate and formatShorthandDate support MDY, DMY, YMD in human and numerical modes', () => {
    const dt = new Date(2026, 11, 4, 14, 30, 0); // Friday, Dec 4, 2026

    // Numerical orderings
    assert.equal(formatShorthandDate(dt, { dateOrder: 'MDY', includeYear: true }), '12/04/2026');
    assert.equal(formatShorthandDate(dt, { dateOrder: 'DMY', includeYear: true }), '04/12/2026');
    assert.equal(formatShorthandDate(dt, { dateOrder: 'YMD', includeYear: true }), '2026/12/04');
    assert.equal(formatShorthandDate(dt, { dateOrder: 'DMY', includeYear: false }), '04/12');

    // Human-readable trimmed vs full month + orderings + weekday
    assert.equal(
        formatDisplayDate(dt, { dateOrder: 'MDY', dateStyle: 'human', monthFormat: 'short', weekday: 'short', includeYear: true }),
        'Fri, Dec 4, 2026',
    );
    assert.equal(
        formatDisplayDate(dt, { dateOrder: 'DMY', dateStyle: 'human', monthFormat: 'long', weekday: 'long', includeYear: true }),
        'Friday, 4 December 2026',
    );
    assert.equal(
        formatDisplayDate(dt, { dateOrder: 'YMD', dateStyle: 'human', monthFormat: 'short', weekday: 'off', includeYear: true }),
        '2026 Dec 4',
    );
    assert.equal(
        formatDisplayDate(dt, { dateOrder: 'DMY', dateStyle: 'numerical', weekday: 'short', includeYear: false }),
        'Fri, 04/12',
    );
});

test('formatStartedTimestamp, formatSyncedTimestamp, and formatCostTableWindow format labels accurately', () => {
    const dt = new Date(2026, 11, 4, 9, 30, 0);
    assert.equal(
        formatStartedTimestamp(dt, { timeFormat: '12h', dateOrder: 'MDY' }),
        '(Started: 9:30 AM 12/04/2026)',
    );
    assert.equal(
        formatSyncedTimestamp(dt, { timeFormat: '24h', dateOrder: 'DMY' }),
        '(Synced: 09:30 04/12/2026)',
    );
    assert.equal(formatSyncedTimestamp(null, {}), '(Synced: Never)');

    // Session always displays Started label even when showCostTableDates is false
    assert.equal(
        formatCostTableWindow('session', {
            now: dt,
            sessionStartTime: dt.toISOString(),
            displaySettings: { showCostTableDates: false, timeFormat: '24h', dateOrder: 'YMD' },
        }),
        '(Started: 09:30 2026/12/04)',
    );

    assert.equal(
        formatCostTableWindow('today', {
            now: dt,
            displaySettings: { showCostTableDates: false },
        }),
        '',
    );

    assert.equal(
        formatCostTableWindow('today', {
            now: dt,
            displaySettings: {
                showCostTableDates: true,
                tableWeekday: 'short',
                tableDateStyle: 'human',
                monthFormat: 'short',
                dateOrder: 'MDY',
                tableShowYear: false,
            },
        }),
        '(Fri, Dec 4)',
    );

    assert.equal(
        formatCostTableWindow('alltime', {
            now: dt,
            byDay: { '2026-11-29': {}, '2026-12-04': {} },
            displaySettings: {
                showCostTableDates: true,
                tableWeekday: 'off',
                tableDateStyle: 'numerical',
                dateOrder: 'YMD',
                tableShowYear: true,
            },
        }),
        '(2026/11/29 – 2026/12/04)',
    );
});
