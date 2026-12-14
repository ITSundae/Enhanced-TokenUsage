/**
 * DeepSeek Peak / Off-Peak schedule & Chinese public holiday detection.
 *
 * DeepSeek API pricing schedule:
 * - Peak hours (2x off-peak): 01:00–04:00 UTC and 06:00–10:00 UTC, Monday through Friday,
 *   excluding Chinese public holidays.
 * - Off-peak hours (1x base rate / 50% off peak): all other hours, including weekends in full
 *   and Chinese public holidays in full.
 */

import { parseModelKey } from './constants.js';
import { formatTime } from './date-format.js';

const HOLIDAY_CN_RAW_BASE = 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master';

/**
 * Bundled official PRC State Council statutory holiday off-days (isOffDay === true).
 * Covers 2025, 2026, and 2027 so offline or air-gapped instances stay accurate.
 */
export const BUNDLED_CN_HOLIDAY_OFF_DAYS = {
    2025: [
        // New Year's Day
        '2025-01-01',
        // Spring Festival
        '2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31',
        '2025-02-01', '2025-02-02', '2025-02-03', '2025-02-04',
        // Qingming Festival
        '2025-04-04', '2025-04-05', '2025-04-06',
        // Labor Day
        '2025-05-01', '2025-05-02', '2025-05-03', '2025-05-04', '2025-05-05',
        // Dragon Boat Festival
        '2025-05-31', '2025-06-01', '2025-06-02',
        // National Day + Mid-Autumn Festival
        '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-04',
        '2025-10-05', '2025-10-06', '2025-10-07', '2025-10-08',
    ],
    2026: [
        // New Year's Day
        '2026-01-01', '2026-01-02', '2026-01-03',
        // Spring Festival
        '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18',
        '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
        // Qingming Festival
        '2026-04-04', '2026-04-05', '2026-04-06',
        // Labor Day
        '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
        // Dragon Boat Festival
        '2026-06-19', '2026-06-20', '2026-06-21',
        // Mid-Autumn Festival
        '2026-09-25', '2026-09-26', '2026-09-27',
        // National Day
        '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
        '2026-10-05', '2026-10-06', '2026-10-07',
    ],
    2027: [
        // New Year's Day
        '2027-01-01', '2027-01-02', '2027-01-03',
        // Spring Festival
        '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08',
        '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
        // Qingming Festival
        '2027-04-03', '2027-04-04', '2027-04-05',
        // Labor Day
        '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
        // Dragon Boat Festival
        '2027-06-09',
        // Mid-Autumn Festival
        '2027-09-15',
        // National Day
        '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04',
        '2027-10-05', '2027-10-06', '2027-10-07',
    ],
};

function buildHolidaySet(extraHolidayDates = {}) {
    const set = new Set();
    for (const dates of Object.values(BUNDLED_CN_HOLIDAY_OFF_DAYS)) {
        for (const d of dates) set.add(d);
    }
    if (extraHolidayDates && typeof extraHolidayDates === 'object') {
        for (const value of Object.values(extraHolidayDates)) {
            if (Array.isArray(value)) {
                for (const d of value) {
                    if (typeof d === 'string') set.add(d);
                }
            }
        }
    }
    return set;
}

/**
 * Fetch official Chinese statutory holiday off-days for a year from holiday-cn.
 * @param {number} year
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string[]|null>}
 */
export async function fetchHolidayYear(year, fetchImpl = globalThis.fetch) {
    if (typeof fetchImpl !== 'function') return null;
    try {
        const res = await fetchImpl(`${HOLIDAY_CN_RAW_BASE}/${year}.json`, {
            headers: { accept: 'application/json' },
        });
        if (!res.ok) return null;
        const json = await res.json();
        const days = Array.isArray(json?.days) ? json.days : [];
        return days
            .filter(item => item && item.isOffDay === true && typeof item.date === 'string')
            .map(item => item.date);
    } catch {
        return null;
    }
}

/**
 * Format a duration in milliseconds into a concise human countdown ("38m", "2h 14m", "1d 3h").
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationShort(ms) {
    const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    const minutes = totalMinutes % 60;

    if (days > 0) {
        return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    }
    if (hours > 0) {
        return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    }
    return `${minutes}m`;
}

/**
 * Format DeepSeek's two UTC peak windows in the user's local timezone.
 * @param {Date} [refDate]
 * @param {'12h'|'24h'} [timeFormat='12h']
 * @returns {string}
 */
export function getLocalPeakScheduleText(refDate = new Date(), timeFormat = '12h') {
    try {
        const y = refDate.getUTCFullYear();
        const m = refDate.getUTCMonth();
        const d = refDate.getUTCDate();
        const w1Start = formatTime(new Date(Date.UTC(y, m, d, 1, 0, 0)), { timeFormat });
        const w1End = formatTime(new Date(Date.UTC(y, m, d, 4, 0, 0)), { timeFormat });
        const w2Start = formatTime(new Date(Date.UTC(y, m, d, 6, 0, 0)), { timeFormat });
        const w2End = formatTime(new Date(Date.UTC(y, m, d, 10, 0, 0)), { timeFormat });
        return `${w1Start}–${w1End} & ${w2Start}–${w2End}`;
    } catch {
        return '01:00–04:00 & 06:00–10:00 UTC';
    }
}

function isPeakDayUTC(date, holidaySet) {
    const day = date.getUTCDay();
    if (day === 0 || day === 6) return { ok: false, reason: 'weekend' };
    const dateStr = date.toISOString().slice(0, 10);
    if (holidaySet.has(dateStr)) return { ok: false, reason: 'holiday' };
    return { ok: true, reason: 'weekday' };
}

function getLocalDayStr(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function getChineseHolidayInfo(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return {
            id: 'cn-holiday',
            name: 'Chinese Public Holiday',
            greeting: 'Chinese Public Holiday — DeepSeek peak pricing is suspended today.',
        };
    }

    // 2025 combined Golden Week + Mid-Autumn had Oct 6 as Mid-Autumn
    if (dateStr === '2025-10-06') {
        return {
            id: 'mid-autumn',
            name: 'Mid-Autumn Festival',
            greeting: 'Happy Mid-Autumn Festival! DeepSeek peak pricing is suspended for the holiday.',
        };
    }

    const mmdd = dateStr.slice(5);
    if (mmdd >= '01-01' && mmdd <= '01-05') {
        return {
            id: 'new-year',
            name: "New Year's Day",
            greeting: "Happy New Year! DeepSeek peak pricing is suspended for the holiday.",
        };
    }
    if (mmdd >= '01-20' && mmdd <= '02-28') {
        return {
            id: 'spring-festival',
            name: 'Lunar New Year',
            greeting: 'Happy Lunar New Year! DeepSeek peak pricing is suspended for Spring Festival.',
        };
    }
    if (mmdd >= '04-01' && mmdd <= '04-10') {
        return {
            id: 'qingming',
            name: 'Qingming Festival',
            greeting: 'Observing Qingming Festival — DeepSeek peak pricing is suspended today.',
        };
    }
    if (mmdd >= '05-01' && mmdd <= '05-07') {
        return {
            id: 'labor-day',
            name: 'Labor Day',
            greeting: 'Happy Labor Day! DeepSeek peak pricing is suspended for the holiday.',
        };
    }
    if (mmdd >= '05-25' && mmdd <= '06-30') {
        return {
            id: 'dragon-boat',
            name: 'Dragon Boat Festival',
            greeting: 'Wishing you well this Dragon Boat Festival! DeepSeek peak pricing is suspended.',
        };
    }
    if (mmdd >= '09-01' && mmdd <= '09-30') {
        return {
            id: 'mid-autumn',
            name: 'Mid-Autumn Festival',
            greeting: 'Happy Mid-Autumn Festival! DeepSeek peak pricing is suspended for the holiday.',
        };
    }
    if (mmdd >= '10-01' && mmdd <= '10-10') {
        return {
            id: 'national-day',
            name: 'National Day Holiday',
            greeting: 'Happy Golden Week! DeepSeek peak pricing is suspended for National Day.',
        };
    }

    return {
        id: 'cn-holiday',
        name: 'Chinese Public Holiday',
        greeting: 'Chinese Public Holiday — DeepSeek peak pricing is suspended today.',
    };
}

export function isDeepSeekPromoOverrideActive(now = new Date(), deepseekSettings = {}) {
    if (!deepseekSettings || !deepseekSettings.disablePeakPricing) {
        return { active: false, expired: false, promoEndBy: '' };
    }
    const endBy = typeof deepseekSettings.promoEndBy === 'string' ? deepseekSettings.promoEndBy.trim() : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(endBy)) {
        const localDateStr = getLocalDayStr(now);
        const utcDateStr = now.toISOString().slice(0, 10);
        // Active if neither local date nor UTC date is needed to block; check localDateStr > endBy
        if (localDateStr > endBy && utcDateStr > endBy) {
            return { active: false, expired: true, promoEndBy: endBy };
        }
        // Per plan: active while localDateStr <= endBy
        if (localDateStr > endBy) {
            return { active: false, expired: true, promoEndBy: endBy };
        }
    }
    return { active: true, expired: false, promoEndBy: endBy };
}

function findNextPeakStart(now, holidaySet) {
    const startYear = now.getUTCFullYear();
    const startMonth = now.getUTCMonth();
    const startDate = now.getUTCDate();
    const nowMs = now.getTime();

    for (let offset = 0; offset <= 30; offset++) {
        const dayMidnight = new Date(Date.UTC(startYear, startMonth, startDate + offset, 0, 0, 0, 0));
        const check = isPeakDayUTC(dayMidnight, holidaySet);
        if (!check.ok) continue;

        const w1Start = new Date(Date.UTC(startYear, startMonth, startDate + offset, 1, 0, 0, 0));
        if (w1Start.getTime() > nowMs) return w1Start;

        const w2Start = new Date(Date.UTC(startYear, startMonth, startDate + offset, 6, 0, 0, 0));
        if (w2Start.getTime() > nowMs) return w2Start;
    }
    return null;
}

/**
 * Compute DeepSeek Peak vs. Off-Peak status for any timestamp.
 * @param {Date} [now]
 * @param {Record<string|number, string[]>} [extraHolidayDates]
 * @param {{ disablePeakPricing?: boolean, promoEndBy?: string }} [deepseekSettings]
 * @returns {{
 *   isPeak: boolean,
 *   multiplier: number,
 *   reason: 'peak-w1'|'peak-w2'|'weekend'|'holiday'|'promo-disabled'|'off-peak-hours',
 *   promoActive: boolean,
 *   promoEndBy: string,
 *   holidayName: string|null,
 *   holidayGreeting: string|null,
 *   exceptionMessage: string|null,
 *   wouldBePeakWindow: string|null,
 *   windowName: string|null,
 *   peakWindowId: string|null,
 *   utcDateStr: string,
 *   nextChangeDate: Date|null,
 *   msUntilChange: number,
 *   countdown: string,
 *   localScheduleText: string,
 * }}
 */
export function getDeepSeekPeakStatus(now = new Date(), extraHolidayDates = {}, deepseekSettings = {}) {
    const holidaySet = buildHolidaySet(extraHolidayDates);
    const utcDateStr = now.toISOString().slice(0, 10);
    const dayCheck = isPeakDayUTC(now, holidaySet);
    const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    const localScheduleText = getLocalPeakScheduleText(now, deepseekSettings?.timeFormat || '12h');
    const holidayInfo = dayCheck.reason === 'holiday' ? getChineseHolidayInfo(utcDateStr) : null;
    const promo = isDeepSeekPromoOverrideActive(now, deepseekSettings);
    const wouldBePeakWindow = utcMinutes >= 60 && utcMinutes < 240
        ? '01:00–04:00 UTC'
        : (utcMinutes >= 360 && utcMinutes < 600 ? '06:00–10:00 UTC' : null);

    if (promo.active) {
        const exceptionMessage = promo.promoEndBy
            ? `Peak surcharge manually disabled through ${promo.promoEndBy}.`
            : 'Peak surcharge manually disabled (promotional override).';
        return {
            isPeak: false,
            multiplier: 1,
            reason: dayCheck.reason === 'holiday' ? 'holiday' : 'promo-disabled',
            promoActive: true,
            promoEndBy: promo.promoEndBy,
            holidayName: holidayInfo?.name || null,
            holidayGreeting: holidayInfo?.greeting || null,
            exceptionMessage,
            wouldBePeakWindow,
            windowName: null,
            peakWindowId: null,
            utcDateStr,
            nextChangeDate: null,
            msUntilChange: 0,
            countdown: '—',
            localScheduleText,
        };
    }

    if (dayCheck.ok) {
        if (utcMinutes >= 60 && utcMinutes < 240) {
            const nextChangeDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 4, 0, 0, 0));
            const msUntilChange = Math.max(0, nextChangeDate.getTime() - now.getTime());
            return {
                isPeak: true,
                multiplier: 2,
                reason: 'peak-w1',
                promoActive: false,
                promoEndBy: '',
                holidayName: null,
                holidayGreeting: null,
                exceptionMessage: null,
                wouldBePeakWindow,
                windowName: '01:00–04:00 UTC',
                peakWindowId: `${utcDateStr}-W1`,
                utcDateStr,
                nextChangeDate,
                msUntilChange,
                countdown: formatDurationShort(msUntilChange),
                localScheduleText,
            };
        }

        if (utcMinutes >= 360 && utcMinutes < 600) {
            const nextChangeDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 10, 0, 0, 0));
            const msUntilChange = Math.max(0, nextChangeDate.getTime() - now.getTime());
            return {
                isPeak: true,
                multiplier: 2,
                reason: 'peak-w2',
                promoActive: false,
                promoEndBy: '',
                holidayName: null,
                holidayGreeting: null,
                exceptionMessage: null,
                wouldBePeakWindow,
                windowName: '06:00–10:00 UTC',
                peakWindowId: `${utcDateStr}-W2`,
                utcDateStr,
                nextChangeDate,
                msUntilChange,
                countdown: formatDurationShort(msUntilChange),
                localScheduleText,
            };
        }
    }

    const nextChangeDate = findNextPeakStart(now, holidaySet);
    const msUntilChange = nextChangeDate ? Math.max(0, nextChangeDate.getTime() - now.getTime()) : 0;

    return {
        isPeak: false,
        multiplier: 1,
        reason: dayCheck.ok ? 'off-peak-hours' : dayCheck.reason,
        promoActive: false,
        promoEndBy: '',
        holidayName: holidayInfo?.name || null,
        holidayGreeting: holidayInfo?.greeting || null,
        exceptionMessage: holidayInfo?.greeting || null,
        wouldBePeakWindow,
        windowName: null,
        peakWindowId: null,
        utcDateStr,
        nextChangeDate,
        msUntilChange,
        countdown: nextChangeDate ? formatDurationShort(msUntilChange) : '—',
        localScheduleText,
    };
}

export const DEEPSEEK_BANNER_MODES = ['peak_and_holiday', 'peak_only', 'always', 'off'];

/**
 * Determine whether an OpenRouter upstream provider string refers to DeepSeek's official endpoint.
 * @param {string|null|undefined} upstreamProvider
 * @returns {boolean}
 */
export function isDeepSeekUpstream(upstreamProvider) {
    return /^deepseek$/i.test(String(upstreamProvider || '').trim());
}

/**
 * Normalize a DeepSeek banner visibility mode string, defaulting to 'peak_and_holiday'.
 * @param {string|null|undefined} mode
 * @returns {'peak_and_holiday'|'peak_only'|'always'|'off'}
 */
export function normalizeDeepSeekBannerMode(mode) {
    const clean = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
    return DEEPSEEK_BANNER_MODES.includes(clean) ? clean : 'peak_and_holiday';
}

/**
 * Check whether tracked usage contains direct DeepSeek data (`deepseek::*`) or
 * OpenRouter buckets routed to DeepSeek's official upstream (`subProviders.DeepSeek`).
 * Accepts a stats object (`{ byModel }`), a raw `byModel` map, or an array of composite keys.
 *
 * @param {object|string[]|null|undefined} statsOrByModel
 * @returns {boolean}
 */
export function hasDeepSeekData(statsOrByModel) {
    if (!statsOrByModel) return false;
    if (Array.isArray(statsOrByModel)) {
        return statsOrByModel.some(key => parseModelKey(key).source === 'deepseek');
    }
    if (typeof statsOrByModel !== 'object') return false;

    const byModel = Object.prototype.hasOwnProperty.call(statsOrByModel, 'byModel')
        ? statsOrByModel.byModel
        : statsOrByModel;
    if (!byModel || typeof byModel !== 'object') return false;

    for (const [key, bucket] of Object.entries(byModel)) {
        const { source } = parseModelKey(key);
        if (source === 'deepseek') return true;
        if (source === 'openrouter' && bucket && typeof bucket === 'object') {
            const subs = bucket.subProviders;
            if (subs && typeof subs === 'object') {
                for (const [subName, subVal] of Object.entries(subs)) {
                    if (subVal && isDeepSeekUpstream(subName)) {
                        return true;
                    }
                }
            }
        }
    }
    return false;
}

/**
 * Evaluate whether the DeepSeek banner should display for a given banner mode and peak status.
 * @param {string|null|undefined} bannerMode
 * @param {{ isPeak?: boolean, reason?: string, promoActive?: boolean }|null|undefined} peakStatus
 * @returns {boolean}
 */
export function shouldShowDeepSeekBannerForMode(bannerMode, peakStatus) {
    const mode = normalizeDeepSeekBannerMode(bannerMode);
    if (mode === 'off') return false;
    if (mode === 'always') return true;
    if (!peakStatus || typeof peakStatus !== 'object') return false;
    if (mode === 'peak_only') return Boolean(peakStatus.isPeak);
    return Boolean(peakStatus.isPeak || peakStatus.reason === 'holiday' || peakStatus.promoActive);
}

/**
 * Determine whether the DeepSeek Normal Pricing / Peak Surcharge banner should be visible:
 * requires DeepSeek to be active OR DeepSeek API usage data (`deepseek::*` or `openrouter::*`
 * with `subProviders.DeepSeek`) to exist, and when banner options/status are provided,
 * evaluates the configured `bannerMode` (`peak_and_holiday` | `peak_only` | `always` | `off`).
 *
 * @param {{ isDeepSeek?: boolean }|null|undefined} sourceInfo
 * @param {{ byModel?: Record<string, any> }|Record<string, any>|string[]|null|undefined} statsOrByModel
 * @param {{ bannerMode?: string, peakStatus?: object, deepseekSettings?: object, holidayCache?: object, now?: Date }|string|null} [optionsOrMode]
 * @param {object} [maybePeakStatus]
 * @returns {boolean}
 */
export function shouldDisplayDeepSeekBanner(sourceInfo, statsOrByModel, optionsOrMode = undefined, maybePeakStatus = undefined) {
    const hasPresence = Boolean(sourceInfo?.isDeepSeek || hasDeepSeekData(statsOrByModel));
    if (!hasPresence) return false;

    if (optionsOrMode === undefined || optionsOrMode === null) {
        return true;
    }

    if (typeof optionsOrMode === 'string') {
        const status = maybePeakStatus !== undefined ? maybePeakStatus : getDeepSeekPeakStatus(new Date());
        return shouldShowDeepSeekBannerForMode(optionsOrMode, status);
    }

    if (typeof optionsOrMode === 'object') {
        const mode = optionsOrMode.bannerMode !== undefined
            ? optionsOrMode.bannerMode
            : optionsOrMode.deepseekSettings?.bannerMode;
        const status = Object.prototype.hasOwnProperty.call(optionsOrMode, 'peakStatus')
            ? optionsOrMode.peakStatus
            : getDeepSeekPeakStatus(
                optionsOrMode.now instanceof Date ? optionsOrMode.now : new Date(),
                optionsOrMode.holidayCache || {},
                optionsOrMode.deepseekSettings || {},
            );
        return shouldShowDeepSeekBannerForMode(mode, status);
    }

    return true;
}
