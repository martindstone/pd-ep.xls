// Calendar days, local times and time zones. A Day is a whole number of days since 1970-01-01
// (no time zone); a time of day is minutes since midnight. Instants are luxon DateTimes.
import { DateTime } from 'luxon';

export type Day = number;
export type Minutes = number;

const MS_PER_DAY = 86_400_000;

export function dayOf(y: number, m: number, d: number): Day {
  return Math.round(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

/** Calendar date of a JS Date read in UTC (how ExcelJS returns spreadsheet dates). */
export function dayFromDate(d: Date): Day {
  return dayOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function dayParts(day: Day): { year: number; month: number; day: number } {
  const d = new Date(day * MS_PER_DAY);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function dayISO(day: Day): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Monday = 0 ... Sunday = 6 (Python's date.weekday()). */
export function weekday(day: Day): number {
  return (((day + 3) % 7) + 7) % 7;
}

export function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

export function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** The instant of local wall time `minutes` on `day` in zone `tz` (like datetime.combine(..., tzinfo)). */
export function zoned(day: Day, minutes: Minutes, tz: string): DateTime {
  const p = dayParts(day + floorDiv(minutes, 1440));
  const m = mod(minutes, 1440);
  return DateTime.fromObject({ year: p.year, month: p.month, day: p.day, hour: Math.floor(m / 60), minute: m % 60 },
    { zone: tz });
}

/** Wall-clock addition, as Python does for aware datetimes: start local time + length, same zone. */
export function zonedPlus(day: Day, minutes: Minutes, length: Minutes, tz: string): DateTime {
  return zoned(day, minutes + length, tz);
}

export function iso(t: DateTime): string {
  return t.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'");
}

export function parseISO(s: string): DateTime {
  return DateTime.fromISO(s, { setZone: true });
}

export function utcDay(t: DateTime): Day {
  const u = t.toUTC();
  return dayOf(u.year, u.month, u.day);
}

export function isValidZone(tz: string): boolean {
  return DateTime.local().setZone(tz).isValid;
}
