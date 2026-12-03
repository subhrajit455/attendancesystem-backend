const { env } = require('../config/env');

let customClockFn = null;

function now() {
  if (customClockFn && process.env.NODE_ENV === 'test') {
    return new Date(customClockFn());
  }
  return new Date();
}

function setTestClock(fnOrDate) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Test clock can only be set in test environment');
  }
  if (typeof fnOrDate === 'function') {
    customClockFn = fnOrDate;
  } else if (fnOrDate instanceof Date || typeof fnOrDate === 'string' || typeof fnOrDate === 'number') {
    const fixed = new Date(fnOrDate).getTime();
    customClockFn = () => new Date(fixed);
  } else {
    customClockFn = null;
  }
}

function resetTestClock() {
  customClockFn = null;
}

function getZonedParts(date, timeZone = env.TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(d);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === '24' ? 0 : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    dateKey: `${map.year}-${map.month}-${map.day}`,
  };
}

function formatDateKey(date, timeZone = env.TIMEZONE) {
  return getZonedParts(date, timeZone).dateKey;
}

function formatTimeDisplay(date, timeZone = env.TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

function formatDurationMinutes(totalMinutes) {
  const safe = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  return `${hours}h ${minutes}m`;
}

function parseShiftTimeMinutes(shiftStartTime = '09:00') {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(shiftStartTime).trim());
  if (!match) return 9 * 60;
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return h * 60 + m;
}

function evaluateArrivalStatus(
  checkInDate,
  { shiftStartTime = '09:00', gracePeriodMinutes = 0, timezone = env.TIMEZONE } = {}
) {
  const parts = getZonedParts(checkInDate, timezone);
  const arrivalMinutes = parts.hour * 60 + parts.minute;
  const cutoffMinutes =
    parseShiftTimeMinutes(shiftStartTime) + Math.max(0, Number(gracePeriodMinutes) || 0);
  return arrivalMinutes <= cutoffMinutes ? 'on_time' : 'late';
}

function calculateDurationSplit(
  checkInDate,
  checkOutDate,
  { standardWorkHours = 12, allowExtraHours = true } = {}
) {
  const startMs = new Date(checkInDate).getTime();
  const endMs = new Date(checkOutDate).getTime();
  const totalMinutes = Math.max(0, Math.floor((endMs - startMs) / 60000));
  const standardMinutes = Math.max(0, Math.round(Number(standardWorkHours) * 60));

  const regularMinutes = Math.min(totalMinutes, standardMinutes);
  const extraMinutes = allowExtraHours
    ? Math.max(0, totalMinutes - standardMinutes)
    : 0;

  const regularHours = Number((regularMinutes / 60).toFixed(2));
  const extraHours = Number((extraMinutes / 60).toFixed(2));

  return {
    totalMinutes,
    regularMinutes,
    extraMinutes,
    regularHours,
    extraHours,
    formattedTotal: formatDurationMinutes(totalMinutes),
    formattedRegular: formatDurationMinutes(regularMinutes),
    formattedExtra: formatDurationMinutes(extraMinutes),
  };
}

module.exports = {
  now,
  setTestClock,
  resetTestClock,
  getZonedParts,
  formatDateKey,
  formatTimeDisplay,
  formatDurationMinutes,
  parseShiftTimeMinutes,
  evaluateArrivalStatus,
  calculateDurationSplit,
};
