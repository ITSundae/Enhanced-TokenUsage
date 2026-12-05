/**
 * Date & time formatting utilities controlled by Display Settings:
 * - 12h / 24h time
 * - Short (trimmed) / Full month names
 * - M/D/Y, D/M/Y, and Y/M/D date ordering (human-readable & numerical)
 * - Cost Table date window labels + Session / Synced timestamps
 */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(num) {
    return String(num).padStart(2, '0');
}

function toValidDate(input) {
    if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null : input;
    }
    if (typeof input === 'string' || typeof input === 'number') {
        const dt = new Date(input);
        return Number.isNaN(dt.getTime()) ? null : dt;
    }
    return null;
}

function parseLocalDayKey(dayKey) {
    if (typeof dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;
    const [y, m, d] = dayKey.split('-').map(Number);
    return new Date(y, m - 1, d);
}

/**
 * Format hours & minutes according to 12h or 24h preference.
 * @param {Date|string|number} dateInput
 * @param {{ timeFormat?: '12h'|'24h' }} [opts]
 * @returns {string}
 */
export function formatTime(dateInput, { timeFormat = '12h' } = {}) {
    const dt = toValidDate(dateInput);
    if (!dt) return '';
    const hours = dt.getHours();
    const minutes = pad2(dt.getMinutes());
    if (timeFormat === '24h') {
        return `${pad2(hours)}:${minutes}`;
    }
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const h12 = hours % 12 || 12;
    return `${h12}:${minutes} ${ampm}`;
}

/**
 * Format an hourly bucket timestamp for the 24H chart axis or tooltip.
 * @param {Date|string|number} dateInput
 * @param {{ timeFormat?: '12h'|'24h', showRange?: boolean }} [opts]
 * @returns {string}
 */
export function formatHourSlot(dateInput, { timeFormat = '12h', showRange = false } = {}) {
    const dt = toValidDate(dateInput);
    if (!dt) return '';
    const hours = dt.getHours();
    if (timeFormat === '24h') {
        const hh = pad2(hours);
        return showRange ? `${hh}:00–${hh}:59` : `${hh}:00`;
    }
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const h12 = hours % 12 || 12;
    return showRange ? `${h12}:00 ${ampm}–${h12}:59 ${ampm}` : `${h12} ${ampm}`;
}

/**
 * Format a numerical shorthand date honoring M/D/Y, D/M/Y, or Y/M/D order.
 * @param {Date|string|number} dateInput
 * @param {{ dateOrder?: 'MDY'|'DMY'|'YMD', includeYear?: boolean }} [opts]
 * @returns {string}
 */
export function formatShorthandDate(dateInput, { dateOrder = 'MDY', includeYear = true } = {}) {
    const dt = toValidDate(dateInput);
    if (!dt) return '';
    const yyyy = dt.getFullYear();
    const mm = pad2(dt.getMonth() + 1);
    const dd = pad2(dt.getDate());
    const order = String(dateOrder || 'MDY').toUpperCase();

    if (includeYear) {
        if (order === 'DMY') return `${dd}/${mm}/${yyyy}`;
        if (order === 'YMD') return `${yyyy}/${mm}/${dd}`;
        return `${mm}/${dd}/${yyyy}`;
    }

    if (order === 'DMY') return `${dd}/${mm}`;
    return `${mm}/${dd}`;
}

/**
 * Format a display date in either human-readable or numerical style,
 * respecting dateOrder ('MDY'|'DMY'|'YMD'), monthFormat ('short'|'long'),
 * weekday ('off'|'short'|'long'), and includeYear (boolean).
 */
export function formatDisplayDate(dateInput, {
    dateOrder = 'MDY',
    dateStyle = 'human',
    monthFormat = 'short',
    weekday = 'off',
    includeYear = true,
} = {}) {
    const dt = toValidDate(dateInput);
    if (!dt) return '';

    let weekdayPrefix = '';
    if (weekday === 'long') {
        weekdayPrefix = `${WEEKDAYS_LONG[dt.getDay()]}, `;
    } else if (weekday === 'short') {
        weekdayPrefix = `${WEEKDAYS_SHORT[dt.getDay()]}, `;
    }

    if (dateStyle === 'numerical') {
        return `${weekdayPrefix}${formatShorthandDate(dt, { dateOrder, includeYear })}`;
    }

    const monthName = monthFormat === 'long' ? MONTHS_LONG[dt.getMonth()] : MONTHS_SHORT[dt.getMonth()];
    const dayNum = dt.getDate();
    const yearNum = dt.getFullYear();
    const order = String(dateOrder || 'MDY').toUpperCase();

    let core;
    if (includeYear) {
        if (order === 'DMY') {
            core = `${dayNum} ${monthName} ${yearNum}`;
        } else if (order === 'YMD') {
            core = `${yearNum} ${monthName} ${dayNum}`;
        } else {
            core = `${monthName} ${dayNum}, ${yearNum}`;
        }
    } else if (order === 'DMY') {
        core = `${dayNum} ${monthName}`;
    } else {
        core = `${monthName} ${dayNum}`;
    }

    return `${weekdayPrefix}${core}`;
}

/**
 * Format `(Started: {time} {shorthand date})` for the Session Cost Table.
 */
export function formatStartedTimestamp(isoOrDate, displaySettings = {}) {
    const dt = toValidDate(isoOrDate);
    if (!dt) return '';
    const timeStr = formatTime(dt, { timeFormat: displaySettings?.timeFormat || '12h' });
    const dateStr = formatShorthandDate(dt, {
        dateOrder: displaySettings?.dateOrder || 'MDY',
        includeYear: true,
    });
    return `(Started: ${timeStr} ${dateStr})`;
}

/**
 * Format `(Synced: {time} {shorthand date})` for Model Colors & Pricing.
 */
export function formatSyncedTimestamp(isoOrDate, displaySettings = {}) {
    if (!isoOrDate) return '(Synced: Never)';
    const dt = toValidDate(isoOrDate);
    if (!dt) return '(Synced: Never)';
    const timeStr = formatTime(dt, { timeFormat: displaySettings?.timeFormat || '12h' });
    const dateStr = formatShorthandDate(dt, {
        dateOrder: displaySettings?.dateOrder || 'MDY',
        includeYear: true,
    });
    return `(Synced: ${timeStr} ${dateStr})`;
}

/**
 * Format the header window label for any Cost Table period.
 * Session always shows `(Started: {time} {shorthand date})`.
 * Other periods honor `displaySettings.showCostTableDates` and its dropdowns.
 */
export function formatCostTableWindow(periodKey, {
    now = new Date(),
    sessionStartTime = null,
    byDay = {},
    displaySettings = {},
} = {}) {
    const ds = displaySettings || {};
    const refNow = toValidDate(now) || new Date();

    if (periodKey === 'session') {
        return formatStartedTimestamp(sessionStartTime || refNow, ds);
    }

    if (ds.showCostTableDates === false) {
        return '';
    }

    const opts = {
        dateOrder: ds.dateOrder || 'MDY',
        dateStyle: ds.tableDateStyle || 'human',
        monthFormat: ds.monthFormat || 'short',
        weekday: ds.tableWeekday || 'short',
        includeYear: Boolean(ds.tableShowYear),
    };

    if (periodKey === 'today') {
        return `(${formatDisplayDate(refNow, opts)})`;
    }

    if (periodKey === 'week') {
        const weekStart = new Date(refNow.getFullYear(), refNow.getMonth(), refNow.getDate() - refNow.getDay());
        const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
        return `(${formatDisplayDate(weekStart, opts)} – ${formatDisplayDate(weekEnd, opts)})`;
    }

    if (periodKey === 'month') {
        if (opts.dateStyle === 'numerical') {
            const monthStart = new Date(refNow.getFullYear(), refNow.getMonth(), 1);
            const monthEnd = new Date(refNow.getFullYear(), refNow.getMonth() + 1, 0);
            const startStr = formatShorthandDate(monthStart, { dateOrder: opts.dateOrder, includeYear: opts.includeYear });
            const endStr = formatShorthandDate(monthEnd, { dateOrder: opts.dateOrder, includeYear: opts.includeYear });
            return `(${startStr} – ${endStr})`;
        }
        const monthName = opts.monthFormat === 'long'
            ? MONTHS_LONG[refNow.getMonth()]
            : MONTHS_SHORT[refNow.getMonth()];
        if (opts.includeYear) {
            return String(opts.dateOrder).toUpperCase() === 'YMD'
                ? `(${refNow.getFullYear()} ${monthName})`
                : `(${monthName} ${refNow.getFullYear()})`;
        }
        return `(${monthName})`;
    }

    if (periodKey === 'year') {
        return `(${refNow.getFullYear()})`;
    }

    if (periodKey === 'alltime') {
        const dayKeys = Object.keys(byDay || {})
            .filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k))
            .sort();
        if (dayKeys.length === 0) return '';
        const firstDate = parseLocalDayKey(dayKeys[0]);
        const lastDate = parseLocalDayKey(dayKeys[dayKeys.length - 1]);
        if (!firstDate || !lastDate) return '';
        if (dayKeys.length === 1) {
            return `(${formatDisplayDate(firstDate, opts)})`;
        }
        return `(${formatDisplayDate(firstDate, opts)} – ${formatDisplayDate(lastDate, opts)})`;
    }

    return '';
}
