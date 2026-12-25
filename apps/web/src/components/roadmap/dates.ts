import { DAY_HOURS as DAY } from "@dms/shared";

/** Wording for roadmap times, which are hours since 1970 without a time zone. */

const formats = new Map<string, Intl.DateTimeFormat>();

export function hoursLabel(hour: number, options: Intl.DateTimeFormatOptions): string {
  const key = JSON.stringify(options);
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
    formats.set(key, format);
  }
  return format.format(hour * 3_600_000);
}

/** "3 Mar 2026", with the time when it is not midnight. */
export function timeLabel(hour: number): string {
  const day = hoursLabel(hour, { day: "numeric", month: "short", year: "numeric" });
  return hour % DAY ? `${day} ${hoursLabel(hour, { hour: "2-digit", minute: "2-digit" })}` : day;
}

/** The end of a block as people say it: the last day it covers. */
export function lastDayLabel(end: number): string {
  return end % DAY ? timeLabel(end) : timeLabel(end - DAY);
}

export function lengthLabel(start: number, end: number): string {
  const hours = end - start;
  const days = hours / DAY;
  if (Number.isInteger(days)) return `${days} ${days === 1 ? "day" : "days"}`;
  if (hours >= 48) return `${days.toFixed(1)} days`;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}
