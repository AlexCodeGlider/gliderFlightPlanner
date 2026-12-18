import { HOUR } from '../data/windTypes.ts';

const two = (n: number) => String(n).padStart(2, '0');

export const nextFullHour = (now: number): number => Math.ceil((now + 1) / HOUR) * HOUR;

/** Value for a datetime-local input, in UTC or in this device's zone. */
export function toInput(ms: number, zulu: boolean): string {
  const d = new Date(ms);
  return zulu
    ? d.toISOString().slice(0, 16)
    : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function fromInput(value: string, zulu: boolean): number | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return null;
  const ms = Date.parse(zulu ? `${value.slice(0, 16)}Z` : value);
  return Number.isFinite(ms) ? ms : null;
}

/** e.g. "Fri 18 Dec 2200Z" */
export function zuluText(ms: number): string {
  const d = new Date(ms);
  const date = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
  return `${date} ${two(d.getUTCHours())}${two(d.getUTCMinutes())}Z`;
}

/** e.g. "Fri 18 Dec 14:00 PST" */
export function localText(ms: number): string {
  const d = new Date(ms);
  const date = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  return `${date} ${two(d.getHours())}:${two(d.getMinutes())} ${zoneName(ms)}`;
}

export function zoneName(ms: number): string {
  return new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? 'local';
}
