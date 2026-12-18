import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GFS, handleWinds, HRRR } from '../../server/winds.ts';
import { boxOf, type WindsError, type WindsResponse } from '../../src/data/windTypes.ts';

const file = (name: string) => {
  const b = readFileSync(`tests/fixtures/${name}.grib2`);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const T = (s: string) => Date.parse(s);
/** When the saved HRRR run (16Z) is the newest one. */
const NOW = T('2026-12-18T17:00:00Z');
const VALID = '2026-12-18T22:00:00Z';

type Reply = (url: string) => Response;
const html = () => new Response('<html>Error</html>', { status: 404 });
const saved: Reply = (url) => {
  if (url.includes('hrrr.t16z.wrfsfcf06')) return new Response(file('hrrr-boston'));
  if (url.includes('gfs.t12z.pgrb2.0p25.f010')) return new Response(file('gfs-boston'));
  return html();
};

function setup(reply: Reply, now = NOW) {
  const urls: string[] = [];
  const store = new Map<string, ArrayBuffer>();
  const deps = {
    fetch: (async (url: string) => {
      urls.push(url);
      return reply(url);
    }) as unknown as typeof fetch,
    now: () => now,
    cache: { get: async (k: string) => store.get(k), put: async (k: string, v: ArrayBuffer) => void store.set(k, v) },
  };
  const get = async (time = VALID, at = '42.25,-71.25') => {
    const r = await handleWinds(new Request(`https://x.test/api/winds?time=${time}&at=${at}`), deps);
    return { status: r.status, headers: r.headers, body: (await r.json()) as WindsResponse & WindsError };
  };
  return { get, urls, store };
}

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe('winds endpoint', () => {
  it('returns HRRR profiles with run and valid times', async () => {
    const { get } = setup(saved);
    const { status, body, headers } = await get(VALID, '42.25,-71.25;42.4,-71.1');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(body).toMatchObject({ model: 'HRRR', run: '2026-12-18T16:00:00.000Z', valid: '2026-12-18T22:00:00.000Z', fallback: false });
    expect(body.points.map((p) => p.lat)).toEqual([42.25, 42.4]);
    expect(body.points[0]!.levels.length).toBeGreaterThan(5);
  });

  it('asks NOAA once for sites in the same box and reuses it', async () => {
    const { get, urls } = setup(saved);
    await get();
    await get(VALID, '42.1,-71.4');
    expect(urls).toHaveLength(1);
  });

  it('falls back to GFS when HRRR is missing, and says so', async () => {
    const { get } = setup((url) => (url.includes('hrrr') ? html() : saved(url)));
    const { body } = await get();
    expect(body).toMatchObject({ model: 'GFS', run: '2026-12-18T12:00:00.000Z', fallback: true });
  });

  it('gives an error, not calm winds, when NOAA is down', async () => {
    for (const reply of [html, () => new Response('busy', { status: 503 }), () => new Response('<html>sorry</html>'), () => { throw new TypeError('offline'); }]) {
      const { status, body } = await setup(reply as Reply).get();
      expect(status).toBe(502);
      expect(body.error).toMatch(/NOAA/);
      expect(body.points).toBeUndefined();
    }
  });

  it('refuses a file for the wrong time, and does not keep it', async () => {
    // Answer every request with the 16Z +6 h file, one hour later, when 17Z would be the newest run.
    const { get, store } = setup(() => new Response(file('hrrr-boston')), T('2026-12-18T18:00:00Z'));
    const { body } = await get();
    expect(body.run).toBe('2026-12-18T16:00:00.000Z');
    expect([...store.keys()].every((k) => k.includes('16:00'))).toBe(true);
  });

  it('a newer run is not hidden by a cached older one', async () => {
    const older = setup(saved);
    await older.get();
    const later = setup(saved, T('2026-12-18T18:00:00Z'));
    for (const [k, v] of older.store) later.store.set(k, v);
    await later.get();
    expect(later.urls[0]).toContain('hrrr.t17z');
  });

  it.each([
    ['no time', '', '42.25,-71.25'],
    ['time without zone', '2026-12-18T22:00:00', '42.25,-71.25'],
    ['bad point', VALID, 'abc'],
    ['outside the US', VALID, '47.0,8.0'],
    ['points in different boxes', VALID, '42.25,-71.25;34.2,-118.4'],
    ['too many points', VALID, Array(51).fill('42.25,-71.25').join(';')],
    ['extra characters', VALID, '42.25,-71.25%26dir=/etc'],
    ['past', '2026-12-18T15:00:00Z', '42.25,-71.25'],
    ['more than 7 days ahead', '2026-12-26T22:00:00Z', '42.25,-71.25'],
  ])('rejects %s without calling NOAA', async (_, time, at) => {
    const { get, urls } = setup(saved);
    expect((await get(time, at)).status).toBe(400);
    expect(urls).toHaveLength(0);
  });

  it('uses GFS straight away for Alaska and beyond HRRR’s reach', async () => {
    const alaska = setup(html);
    await alaska.get(VALID, '61.2,-149.9');
    expect(alaska.urls.every((u) => u.includes('gfs'))).toBe(true);
    const later = setup(html);
    await later.get('2026-12-22T22:00:00Z');
    expect(later.urls.every((u) => u.includes('gfs'))).toBe(true);
  });
});

describe('choosing forecast hours', () => {
  it('HRRR reaches 48 hours only from the 00, 06, 12 and 18Z runs', () => {
    const t = (h: number) => T('2026-12-18T12:00:00Z') + h * 3_600_000;
    expect(HRRR.hours(t(0), t(48))).toEqual([48, 48]);
    expect(HRRR.hours(t(1), t(19))).toEqual([18, 18]);
    expect(HRRR.hours(t(1), t(20))).toBeNull();
    expect(HRRR.hours(t(1), t(0))).toBeNull();
  });
  it('brackets times between forecast hours', () => {
    const run = T('2026-12-18T12:00:00Z');
    expect(HRRR.hours(run, run + 2.5 * 3_600_000)).toEqual([2, 3]);
    expect(GFS.hours(run, run + 121 * 3_600_000)).toEqual([120, 123]);
    expect(GFS.hours(run, run + 123 * 3_600_000)).toEqual([123, 123]);
  });
  it('asks for a box with a little overlap', () => {
    const url = new URL(HRRR.url(NOW - 3_600_000, 6, boxOf(42.25, -71.25)));
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({ dir: '/hrrr.20261218/conus', file: 'hrrr.t16z.wrfsfcf06.grib2', toplat: '42.56', bottomlat: '41.94', leftlon: '-71.56', rightlon: '-70.94' });
  });
});
