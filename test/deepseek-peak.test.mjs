import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getChineseHolidayInfo,
    getDeepSeekPeakStatus,
    fetchHolidayYear,
    hasDeepSeekData,
    isDeepSeekPromoOverrideActive,
    isDeepSeekUpstream,
    shouldDisplayDeepSeekBanner,
    shouldShowDeepSeekBannerForMode,
} from '../src/deepseek-peak.js';

test('weekday peak windows (01:00-04:00 and 06:00-10:00 UTC) return isPeak=true and multiplier=2', () => {
    // Tuesday 2026-12-01 (not a Chinese holiday)
    const w1Start = new Date('2026-12-01T01:00:00Z');
    const res1 = getDeepSeekPeakStatus(w1Start);
    assert.equal(res1.isPeak, true);
    assert.equal(res1.multiplier, 2);
    assert.equal(res1.reason, 'peak-w1');
    assert.equal(res1.peakWindowId, '2026-12-01-W1');
    assert.equal(res1.countdown, '3h');

    const w1EndEdge = new Date('2026-12-01T03:59:00Z');
    assert.equal(getDeepSeekPeakStatus(w1EndEdge).isPeak, true);

    const w2Start = new Date('2026-12-01T06:00:00Z');
    const res2 = getDeepSeekPeakStatus(w2Start);
    assert.equal(res2.isPeak, true);
    assert.equal(res2.multiplier, 2);
    assert.equal(res2.reason, 'peak-w2');
    assert.equal(res2.peakWindowId, '2026-12-01-W2');
    assert.equal(res2.countdown, '4h');
});

test('weekday off-peak hours including 04:00-06:00 UTC gap return isPeak=false and multiplier=1', () => {
    assert.equal(getDeepSeekPeakStatus(new Date('2026-12-01T00:59:00Z')).isPeak, false);

    const lunchGap = getDeepSeekPeakStatus(new Date('2026-12-01T04:00:00Z'));
    assert.equal(lunchGap.isPeak, false);
    assert.equal(lunchGap.multiplier, 1);
    assert.equal(lunchGap.reason, 'off-peak-hours');
    assert.equal(lunchGap.countdown, '2h');

    const evening = getDeepSeekPeakStatus(new Date('2026-12-01T10:00:00Z'));
    assert.equal(evening.isPeak, false);
    assert.equal(evening.multiplier, 1);
});

test('weekends are off-peak in full even during 01:00-10:00 UTC', () => {
    // Saturday 2026-12-05 and Sunday 2026-12-06
    const sat = getDeepSeekPeakStatus(new Date('2026-12-05T02:00:00Z'));
    assert.equal(sat.isPeak, false);
    assert.equal(sat.reason, 'weekend');
    assert.equal(sat.multiplier, 1);

    const sun = getDeepSeekPeakStatus(new Date('2026-12-06T08:00:00Z'));
    assert.equal(sun.isPeak, false);
    assert.equal(sun.reason, 'weekend');
    assert.equal(sun.multiplier, 1);
});

test('Chinese public holidays on weekdays (2026 and 2027) are off-peak in full', () => {
    // 2026-10-01 is Thursday (National Day)
    const oct1 = getDeepSeekPeakStatus(new Date('2026-10-01T02:30:00Z'));
    assert.equal(oct1.isPeak, false);
    assert.equal(oct1.reason, 'holiday');
    assert.equal(oct1.multiplier, 1);

    // 2027-02-08 is Monday (Spring Festival)
    const feb8 = getDeepSeekPeakStatus(new Date('2027-02-08T07:15:00Z'));
    assert.equal(feb8.isPeak, false);
    assert.equal(feb8.reason, 'holiday');
    assert.equal(feb8.multiplier, 1);
});

test('extra cached holiday dates and fetchHolidayYear override weekday peak status', async () => {
    const customDate = new Date('2028-05-01T02:00:00Z'); // Monday
    assert.equal(getDeepSeekPeakStatus(customDate).isPeak, true);

    const mockFetch = async () => ({
        ok: true,
        json: async () => ({
            year: 2028,
            days: [
                { name: 'Labor Day', date: '2028-05-01', isOffDay: true },
                { name: 'Makeup', date: '2028-05-06', isOffDay: false },
            ],
        }),
    });

    const offDays = await fetchHolidayYear(2028, mockFetch);
    assert.deepEqual(offDays, ['2028-05-01']);

    const withCache = getDeepSeekPeakStatus(customDate, { 2028: offDays });
    assert.equal(withCache.isPeak, false);
    assert.equal(withCache.reason, 'holiday');
});

test('shouldDisplayDeepSeekBanner shows when DeepSeek is active or direct DeepSeek API data exists', () => {
    assert.equal(shouldDisplayDeepSeekBanner({ isDeepSeek: true }, { byModel: {} }), true);
    assert.equal(
        shouldDisplayDeepSeekBanner({ isDeepSeek: false }, { byModel: { 'deepseek::deepseek-flash': {} } }),
        true,
    );
    assert.equal(
        shouldDisplayDeepSeekBanner(
            { isDeepSeek: false },
            {
                byModel: {
                    'openrouter::deepseek/deepseek-v4-pro': {},
                    'claude::claude-opus-5': {},
                },
            },
        ),
        false,
    );
});

test('all 7 Chinese statutory holidays return emoji-free appropriate greetings and suspend peak pricing', () => {
    const emojiRegex = /[\p{Extended_Pictographic}\uFE0F]/u;
    const sampleDates = [
        '2026-01-01', // New Year's Day
        '2026-02-17', // Lunar New Year / Spring Festival
        '2026-04-06', // Qingming Festival (weekday)
        '2026-05-01', // Labor Day
        '2026-06-19', // Dragon Boat Festival
        '2026-09-25', // Mid-Autumn Festival
        '2026-10-01', // National Day
    ];

    for (const dateStr of sampleDates) {
        const status = getDeepSeekPeakStatus(new Date(`${dateStr}T02:30:00Z`));
        assert.equal(status.isPeak, false);
        assert.equal(status.reason, 'holiday');
        assert.ok(status.holidayName);
        assert.ok(status.holidayGreeting && status.holidayGreeting.length > 5);
        assert.equal(emojiRegex.test(status.holidayGreeting), false, `Greeting should be emoji-free for ${dateStr}`);
        assert.equal(emojiRegex.test(status.holidayName), false, `Holiday name should be emoji-free for ${dateStr}`);
    }

    const qingming = getChineseHolidayInfo('2026-04-06');
    assert.equal(qingming.id, 'qingming');
    assert.equal(/\bhappy\b/i.test(qingming.greeting), false, 'Qingming message should remain respectful');
});

test('manual DeepSeek promo override disables peak pricing and expires after promoEndBy date', () => {
    const peakTuesday = new Date('2026-12-01T02:30:00Z');
    assert.equal(getDeepSeekPeakStatus(peakTuesday).isPeak, true);

    // Manual toggle off without end date
    const disabledIndefinite = getDeepSeekPeakStatus(peakTuesday, {}, {
        disablePeakPricing: true,
        promoEndBy: '',
    });
    assert.equal(disabledIndefinite.isPeak, false);
    assert.equal(disabledIndefinite.promoActive, true);
    assert.equal(disabledIndefinite.reason, 'promo-disabled');
    assert.match(disabledIndefinite.exceptionMessage, /manually disabled/i);

    // Active before/on end date
    const disabledUntilLater = getDeepSeekPeakStatus(peakTuesday, {}, {
        disablePeakPricing: true,
        promoEndBy: '2026-12-15',
    });
    assert.equal(disabledUntilLater.isPeak, false);
    assert.equal(disabledUntilLater.promoActive, true);
    assert.equal(disabledUntilLater.promoEndBy, '2026-12-15');

    // Expired when current date is strictly past promoEndBy across all timezones
    const expired = getDeepSeekPeakStatus(peakTuesday, {}, {
        disablePeakPricing: true,
        promoEndBy: '2026-11-29',
    });
    assert.equal(expired.promoActive, false);
    assert.equal(expired.isPeak, true);
    assert.equal(isDeepSeekPromoOverrideActive(peakTuesday, { disablePeakPricing: true, promoEndBy: '2026-11-29' }).expired, true);
});

test('isDeepSeekUpstream and hasDeepSeekData detect direct DeepSeek and OpenRouter upstream DeepSeek buckets', () => {
    assert.equal(isDeepSeekUpstream('DeepSeek'), true);
    assert.equal(isDeepSeekUpstream('  deepseek  '), true);
    assert.equal(isDeepSeekUpstream('DeepInfra'), false);
    assert.equal(isDeepSeekUpstream('Chutes'), false);
    assert.equal(isDeepSeekUpstream(null), false);
    assert.equal(isDeepSeekUpstream(''), false);

    assert.equal(hasDeepSeekData({ byModel: { 'deepseek::deepseek-chat': {} } }), true);
    assert.equal(
        hasDeepSeekData({
            byModel: {
                'openrouter::deepseek/deepseek-v4-pro': {
                    subProviders: { DeepSeek: { messageCount: 2 } },
                },
            },
        }),
        true,
    );
    assert.equal(
        hasDeepSeekData({
            'openrouter::deepseek/deepseek-v4-pro': {
                subProviders: { deepseek: { input: 500 } },
            },
        }),
        true,
    );
    assert.equal(
        hasDeepSeekData({
            byModel: {
                'openrouter::deepseek/deepseek-v4-pro': {
                    subProviders: { DeepInfra: { messageCount: 5 }, Chutes: { messageCount: 1 } },
                },
            },
        }),
        false,
    );
    assert.equal(hasDeepSeekData(['deepseek::deepseek-flash']), true);
    assert.equal(hasDeepSeekData(['openrouter::deepseek/deepseek-v4-pro']), false);

    // Backwards-compatible 2-arg shouldDisplayDeepSeekBanner recognizes OpenRouter -> DeepSeek subProviders
    assert.equal(
        shouldDisplayDeepSeekBanner(
            { isDeepSeek: false },
            {
                byModel: {
                    'openrouter::deepseek/deepseek-v4-pro': {
                        subProviders: { DeepSeek: { messageCount: 1 } },
                    },
                },
            },
        ),
        true,
    );
    assert.equal(
        shouldDisplayDeepSeekBanner({ isDeepSeek: false }, ['deepseek::deepseek-flash']),
        true,
    );
});

test('DeepSeek bannerMode evaluates peak_and_holiday, peak_only, always, and off across Peak, Holiday, Promo, and Normal states', () => {
    const peakStatus = getDeepSeekPeakStatus(new Date('2026-12-01T02:00:00Z')); // Weekday peak W1
    const holidayStatus = getDeepSeekPeakStatus(new Date('2026-10-01T02:00:00Z')); // National Day holiday
    const promoStatus = getDeepSeekPeakStatus(new Date('2026-12-01T02:00:00Z'), {}, { disablePeakPricing: true });
    const normalWeekdayStatus = getDeepSeekPeakStatus(new Date('2026-12-01T05:00:00Z')); // Off-peak gap
    const weekendStatus = getDeepSeekPeakStatus(new Date('2026-12-05T02:00:00Z')); // Saturday

    const expectedByMode = {
        peak_and_holiday: { peak: true, holiday: true, promo: true, normal: false, weekend: false },
        peak_only: { peak: true, holiday: false, promo: false, normal: false, weekend: false },
        always: { peak: true, holiday: true, promo: true, normal: true, weekend: true },
        off: { peak: false, holiday: false, promo: false, normal: false, weekend: false },
    };

    const states = {
        peak: peakStatus,
        holiday: holidayStatus,
        promo: promoStatus,
        normal: normalWeekdayStatus,
        weekend: weekendStatus,
    };

    const orDeepSeekStats = {
        byModel: {
            'openrouter::deepseek/deepseek-chat': { subProviders: { DeepSeek: { messageCount: 1 } } },
        },
    };
    const nonDeepSeekStats = {
        byModel: {
            'openrouter::anthropic/claude-sonnet-4': { subProviders: { Anthropic: { messageCount: 1 } } },
        },
    };

    for (const [mode, expectedMap] of Object.entries(expectedByMode)) {
        for (const [stateName, status] of Object.entries(states)) {
            const expected = expectedMap[stateName];
            assert.equal(
                shouldShowDeepSeekBannerForMode(mode, status),
                expected,
                `shouldShowDeepSeekBannerForMode(${mode}, ${stateName})`,
            );
            assert.equal(
                shouldDisplayDeepSeekBanner({ isDeepSeek: true }, { byModel: {} }, { bannerMode: mode, peakStatus: status }),
                expected,
                `direct DeepSeek active (${mode}, ${stateName})`,
            );
            assert.equal(
                shouldDisplayDeepSeekBanner({ isDeepSeek: false }, orDeepSeekStats, { bannerMode: mode, peakStatus: status }),
                expected,
                `OpenRouter -> DeepSeek data (${mode}, ${stateName})`,
            );
            assert.equal(
                shouldDisplayDeepSeekBanner({ isDeepSeek: false }, nonDeepSeekStats, { bannerMode: mode, peakStatus: status }),
                false,
                `non-DeepSeek user never shows banner (${mode}, ${stateName})`,
            );
        }
    }
});
