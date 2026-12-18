/** Loads forecast winds for sites and keeps them, per place and time, until they are an hour old. */
import { boxOf, HOUR, MAX_DAYS, MAX_POINTS, type WindPoint, type WindsError, type WindsResponse } from './windTypes.ts';

const FRESH_MS = HOUR;
const TIMEOUT_MS = 45_000;

type Place = { lat: number; lon: number };
export type Forecast = Omit<WindsResponse, 'points'> & { point: WindPoint };
type Entry = { state: 'loading' } | { state: 'ready'; at: number; forecast: Forecast } | { state: 'failed'; problem: string };
export type ForecastResult = { state: 'loading' } | { state: 'ready'; forecast: Forecast } | { state: 'failed'; problem: string };

/** Assumed wind error, knots. Planning values: HRRR is finer, and GFS is used further ahead, where winds are less certain. */
export function forecastErrorKt(forecast: Pick<Forecast, 'model' | 'run' | 'valid'>): number {
  if (forecast.model === 'HRRR') return 5;
  return Date.parse(forecast.valid) - Date.parse(forecast.run) <= 3 * 24 * HOUR ? 10 : 15;
}

export function timeProblem(timeMs: number, now: number): string | null {
  if (timeMs < now - HOUR / 2) return 'The planned time has passed. Pick a new one.';
  if (timeMs > now + MAX_DAYS * 24 * HOUR) return `Forecast winds are offered up to ${MAX_DAYS} days ahead. Pick an earlier time, or enter winds yourself.`;
  return null;
}

/** Checks the reply really is what was asked for. Anything odd counts as a failure. */
function usable(reply: WindsResponse, places: Place[], timeMs: number): boolean {
  return (
    (reply.model === 'HRRR' || reply.model === 'GFS') &&
    Date.parse(reply.valid) === timeMs &&
    Number.isFinite(Date.parse(reply.run)) &&
    Array.isArray(reply.points) &&
    reply.points.length === places.length &&
    reply.points.every((p) => p.levels.length > 0 && p.levels.every((l) => [l.altFt, l.dirTrue, l.speedKt].every(Number.isFinite)))
  );
}

export class WindStore {
  private readonly entries = new Map<string, Entry>();
  private readonly onChange: () => void;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;

  constructor(onChange: () => void, fetcher: typeof fetch = (...a) => fetch(...a), now: () => number = Date.now) {
    this.onChange = onChange;
    this.fetcher = fetcher;
    this.now = now;
  }

  private key(p: Place, timeMs: number): string {
    return `${p.lat.toFixed(4)},${p.lon.toFixed(4)}@${timeMs}`;
  }

  get(place: Place, timeMs: number): ForecastResult {
    const entry = this.entries.get(this.key(place, timeMs));
    if (!entry || (entry.state === 'ready' && this.now() - entry.at > FRESH_MS)) return { state: 'loading' };
    return entry;
  }

  /** Requests whatever is missing or out of date. Failures stay failed until `retry` is set. */
  load(places: readonly Place[], timeMs: number, retry = false): void {
    const groups = new Map<string, Place[]>();
    for (const place of places) {
      const entry = this.entries.get(this.key(place, timeMs));
      const needed = !entry || (entry.state === 'failed' && retry) || (entry.state === 'ready' && this.now() - entry.at > FRESH_MS);
      if (!needed) continue;
      this.entries.set(this.key(place, timeMs), { state: 'loading' });
      const box = boxOf(place.lat, place.lon);
      groups.set(box, [...(groups.get(box) ?? []), place]);
    }
    for (const group of groups.values())
      for (let i = 0; i < group.length; i += MAX_POINTS) void this.request(group.slice(i, i + MAX_POINTS), timeMs);
  }

  private async request(places: Place[], timeMs: number): Promise<void> {
    let problem = 'Forecast winds didn’t load. Check your connection and try again, or enter winds yourself.';
    let reply: WindsResponse | undefined;
    try {
      const at = places.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';');
      const time = new Date(timeMs).toISOString();
      const response = await this.fetcher(`/api/winds?time=${encodeURIComponent(time)}&at=${encodeURIComponent(at)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = (await response.json()) as WindsResponse | WindsError;
      if ('error' in body) problem = `${body.error} Try again, or enter winds yourself.`;
      else if (response.ok && usable(body, places, timeMs)) reply = body;
    } catch {
      // Keep the general wording.
    }
    places.forEach((place, i) => {
      const entry: Entry = reply
        ? { state: 'ready', at: this.now(), forecast: { model: reply.model, run: reply.run, valid: reply.valid, fallback: reply.fallback, point: reply.points[i]! } }
        : { state: 'failed', problem };
      this.entries.set(this.key(place, timeMs), entry);
    });
    this.onChange();
  }
}
