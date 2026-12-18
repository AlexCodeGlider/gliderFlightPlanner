/**
 * GET /api/winds?time=<ISO, Z>&at=<lat,lon>;<lat,lon>...   (all points in one half-degree box)
 *
 * Gets a small regional subset of HRRR or GFS from NOAA's NOMADS filter service and returns a wind profile
 * per point, interpolated to the requested time. Public-domain data, no key.
 */
import { inCoverage } from '../src/data/coverage.ts';
import { boxOf, HOUR, MAX_DAYS, MAX_POINTS, type WindPoint, type WindsError, type WindsResponse } from '../src/data/windTypes.ts';
import { blend, extractColumn } from './column.ts';
import { readGrib2, type Field } from './grib2.ts';

export interface Deps {
  fetch: typeof fetch;
  now: () => number;
  /** Stores NOAA subsets. Keys include the model run, so an entry can never hide a newer run. */
  cache: { get(key: string): Promise<ArrayBuffer | undefined>; put(key: string, body: ArrayBuffer): Promise<void> };
}

interface Model {
  name: 'HRRR' | 'GFS';
  /** Model runs to try, newest first. */
  runs(now: number): number[];
  /** Forecast hours either side of a lead time, or null when the run doesn't reach it. */
  hours(run: number, time: number): [number, number] | null;
  attempts: number;
  url(run: number, hour: number, box: string): string;
}

const NOMADS = 'https://nomads.ncep.noaa.gov/cgi-bin';
const TIMEOUT_MS = 12_000;
const SURFACE = ['surface', '2_m_above_ground', '10_m_above_ground', '80_m_above_ground'];
const CONUS = { south: 24, north: 49.6, west: -125.2, east: -66.5 };

const two = (n: number) => String(n).padStart(2, '0');
const day = (t: number) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
};
const hourOf = (t: number) => new Date(t).getUTCHours();

function query(dir: string, file: string, levels: string[], box: string, pad: number, lonOffset: number): string {
  const [la, lo] = box.split(',').map((n) => Number(n) / 2) as [number, number];
  const q = new URLSearchParams({ dir, file });
  for (const v of ['UGRD', 'VGRD', 'HGT', 'TMP']) q.set(`var_${v}`, 'on');
  for (const l of levels) q.set(`lev_${l}`, 'on');
  q.set('subregion', '');
  q.set('toplat', String(la + 0.5 + pad));
  q.set('bottomlat', String(la - pad));
  q.set('leftlon', String(lo - pad + lonOffset));
  q.set('rightlon', String(lo + 0.5 + pad + lonOffset));
  return q.toString();
}

const mb = (list: number[]) => list.map((p) => `${p}_mb`);

export const HRRR: Model = {
  name: 'HRRR',
  // Hourly runs, usable about an hour after they start. Only the 00, 06, 12 and 18Z runs go past 18 hours.
  runs: (now) => Array.from({ length: 13 }, (_, i) => Math.floor((now - 50 * 60_000) / HOUR) * HOUR - i * HOUR),
  hours(run, time) {
    const lead = (time - run) / HOUR;
    const last = hourOf(run) % 6 === 0 ? 48 : 18;
    return lead < 0 || Math.ceil(lead) > last ? null : [Math.floor(lead), Math.ceil(lead)];
  },
  attempts: 3,
  url: (run, hour, box) =>
    `${NOMADS}/filter_hrrr_2d.pl?${query(`/hrrr.${day(run)}/conus`, `hrrr.t${two(hourOf(run))}z.wrfsfcf${two(hour)}.grib2`, [...SURFACE, ...mb([1000, 925, 850, 700, 500, 300])], box, 0.06, 0)}`,
};

export const GFS: Model = {
  name: 'GFS',
  // Six-hourly runs, usable about four hours after they start.
  runs: (now) => Array.from({ length: 3 }, (_, i) => Math.floor((now - 3.5 * HOUR) / (6 * HOUR)) * 6 * HOUR - i * 6 * HOUR),
  hours(run, time) {
    const lead = (time - run) / HOUR;
    if (lead < 0 || lead > 384) return null;
    // Hourly steps to 120 hours, then every three.
    return lead <= 120 ? [Math.floor(lead), Math.ceil(lead)] : [Math.floor(lead / 3) * 3, Math.ceil(lead / 3) * 3];
  },
  attempts: 3,
  url: (run, hour, box) =>
    `${NOMADS}/filter_gfs_0p25.pl?${query(`/gfs.${day(run)}/${two(hourOf(run))}/atmos`, `gfs.t${two(hourOf(run))}z.pgrb2.0p25.f${String(hour).padStart(3, '0')}`, [...SURFACE, ...mb([1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300])], box, 0.25, 360)}`,
};

async function fetchFields(model: Model, run: number, hour: number, box: string, deps: Deps): Promise<Field[]> {
  const key = `${model.name}/${new Date(run).toISOString()}/${hour}/${box}`;
  let body = await deps.cache.get(key);
  const cached = body !== undefined;
  if (!body) {
    const response = await deps.fetch(model.url(run, hour, box), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`NOAA answered ${response.status}`);
    body = await response.arrayBuffer();
  }
  // Missing files can come back as a web page with status 200, so this must parse before it is kept.
  const fields = readGrib2(body);
  if (fields.some((f) => f.run !== run || f.valid !== run + hour * HOUR)) throw new Error('NOAA sent a different forecast time');
  if (!cached) await deps.cache.put(key, body);
  return fields;
}

type Point = { lat: number; lon: number };

async function fromModel(model: Model, time: number, box: string, points: Point[], deps: Deps): Promise<Omit<WindsResponse, 'fallback'> | null> {
  const usable = model.runs(deps.now()).flatMap((run) => {
    const hours = model.hours(run, time);
    return hours ? [{ run, hours }] : [];
  });
  for (const { run, hours } of usable.slice(0, model.attempts)) {
    try {
      const [first, second] = hours;
      const [a, b] = await Promise.all([fetchFields(model, run, first, box, deps), first === second ? null : fetchFields(model, run, second, box, deps)]);
      const fraction = first === second ? 0 : (time - (run + first * HOUR)) / ((second - first) * HOUR);
      const result = points.map(({ lat, lon }): WindPoint => {
        const start = extractColumn(a, lat, lon);
        const end = b ? extractColumn(b, lat, lon) : start;
        if (!start || !end) throw new Error('Outside the forecast grid');
        return { lat, lon, ...blend(start, end, fraction) };
      });
      return { model: model.name, run: new Date(run).toISOString(), valid: new Date(time).toISOString(), points: result };
    } catch (error) {
      console.warn(`${model.name} run ${new Date(run).toISOString()} not usable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return null;
}

const json = (body: WindsResponse | WindsError, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export async function handleWinds(request: Request, deps: Deps): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
  const params = new URL(request.url).searchParams;
  const rawTime = params.get('time') ?? '';
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(rawTime) ? Date.parse(rawTime) : NaN;
  const rawPoints = (params.get('at') ?? '').split(';');
  const points = rawPoints.slice(0, MAX_POINTS + 1).map((p): Point => {
    const match = /^(-?\d{1,2}(?:\.\d{1,6})?),(-?\d{1,3}(?:\.\d{1,6})?)$/.exec(p);
    return match ? { lat: Number(match[1]), lon: Number(match[2]) } : { lat: NaN, lon: NaN };
  });
  if (!Number.isFinite(time) || points.length > MAX_POINTS || points.some((p) => !inCoverage(p.lat, p.lon))) return json({ error: 'Bad time or location.' }, 400);
  const box = boxOf(points[0]!.lat, points[0]!.lon);
  if (points.some((p) => boxOf(p.lat, p.lon) !== box)) return json({ error: 'Points must share a box.' }, 400);

  const now = deps.now();
  if (time < now - HOUR) return json({ error: 'That time has passed.' }, 400);
  if (time > now + MAX_DAYS * 24 * HOUR) return json({ error: `Forecast winds are offered up to ${MAX_DAYS} days ahead.` }, 400);

  const inHrrrArea = points.every((p) => p.lat >= CONUS.south && p.lat <= CONUS.north && p.lon >= CONUS.west && p.lon <= CONUS.east);
  const hrrrReaches = inHrrrArea && HRRR.runs(now).some((run) => HRRR.hours(run, time));
  const hrrr = hrrrReaches ? await fromModel(HRRR, time, box, points, deps) : null;
  if (hrrr) return json({ ...hrrr, fallback: false });
  const gfs = await fromModel(GFS, time, box, points, deps);
  if (gfs) return json({ ...gfs, fallback: hrrrReaches });
  return json({ error: 'NOAA’s forecast service isn’t answering.' }, 502);
}
