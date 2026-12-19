import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { groundFt, readTiff } from '../../src/data/elevationGrid.ts';
import { loadTerrain, MAX_TERRAIN_NM, RANGES_NM, terrainBox, TerrainStore } from '../../src/data/terrain.ts';
import { distanceNm } from '../../src/glide/geo.ts';

const file = readFileSync(new URL('../fixtures/usgs-malibu.tif', import.meta.url));
const sample = () => file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
const VNY = { lat: 34.2098, lon: -118.49 };
const RANGE = RANGES_NM[0]!;

/** A file like the service sends, covering the box in the request. `shift` moves it, in pixels. */
function tiff(url: string, metres: (x: number, y: number) => number, shift = 0): ArrayBuffer {
  const q = new URL(url).searchParams;
  const [west, , east, north] = q.get('bbox')!.split(',').map(Number) as [number, number, number, number];
  const [w, h] = q.get('size')!.split(',').map(Number) as [number, number];
  const step = (east - west) / w;
  const tags: [number, number, number[]][] = [
    [256, 4, [w]], [257, 4, [h]], [258, 3, [16]], [259, 3, [1]], [277, 3, [1]], [322, 4, [w]], [323, 4, [h]], [324, 4, [1000]], [325, 4, [w * h * 2]], [339, 3, [2]],
    [33550, 12, [step, step, 0]], [33922, 12, [0, 0, 0, west + shift * step, north, 0]],
  ];
  const v = new DataView(new ArrayBuffer(1000 + w * h * 2));
  v.setUint16(0, 0x4949);
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true);
  v.setUint16(8, tags.length, true);
  let extra = 500;
  tags.forEach(([tag, type, values], i) => {
    const at = 10 + i * 12;
    v.setUint16(at, tag, true);
    v.setUint16(at + 2, type, true);
    v.setUint32(at + 4, values.length, true);
    if (type === 3) v.setUint16(at + 8, values[0]!, true);
    else if (type === 4) v.setUint32(at + 8, values[0]!, true);
    else {
      v.setUint32(at + 8, extra, true);
      for (const value of values) v.setFloat64(extra, value, true), (extra += 8);
    }
  });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v.setInt16(1000 + (y * w + x) * 2, metres(x, y), true);
  return v.buffer;
}
const server = (reply: (url: string) => ArrayBuffer | number) => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    const r = reply(url);
    return typeof r === 'number' ? new Response('error', { status: r }) : new Response(r);
  }) as unknown as typeof fetch;
  return { urls, fetcher };
};
const now = async () => {};

describe('a real USGS file: the Malibu coast, part open sea', () => {
  const image = readTiff(sample());
  const at = (heights: Int16Array, lon: number, lat: number) => heights[Math.floor((image.north - lat) / image.latStep) * image.width + Math.floor((lon - image.west) / image.lonStep)]!;
  it('knows its own position', () => {
    expect([image.width, image.height]).toEqual([300, 300]);
    expect(image.west).toBeCloseTo(-118.9, 6);
    expect(image.north).toBeCloseTo(34.05, 6);
    expect(image.lonStep).toBeCloseTo(0.001, 9);
  });
  it('puts hills and sea where another USGS service says they are', () => {
    const ft = groundFt(image);
    // From the USGS point query service, which uses finer data. These slopes are steep and the sample is coarse,
    // so the figure must fall within the spread of the pixel and its neighbours.
    for (const [lon, lat, feet] of [[-118.75, 34.04, 423], [-118.65, 34.045, 325], [-118.8, 34.02, 149]] as const) {
      const near = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => at(ft, lon + i * image.lonStep, lat + j * image.latStep)));
      expect(feet, `${lon}`).toBeGreaterThan(Math.min(...near) - 10);
      expect(feet, `${lon}`).toBeLessThan(Math.max(...near) + 10);
    }
    expect(at(ft, -118.7, 33.9)).toBeLessThan(10);
  });
  it('treats the part left out as sea level only because it is all sea around it', () => {
    expect(image.missing.includes(1)).toBe(true);
    expect(() => groundFt(image)).not.toThrow();
    const edge = image.missing.indexOf(1) - 1;
    const metres = image.metres.slice();
    metres[edge] = 400;
    expect(() => groundFt({ ...image, metres })).toThrow('gap over land');
  });
  it('refuses a damaged file', () => {
    expect(() => readTiff(sample().slice(0, 60_000))).toThrow();
    expect(() => readTiff(new TextEncoder().encode('<html>Service unavailable</html>').buffer as ArrayBuffer)).toThrow('Not a TIFF');
    expect(() => readTiff(new ArrayBuffer(0))).toThrow();
  });
});

describe('heights', () => {
  const g = (metres: number[], missing = metres.map(() => 0)) => groundFt({ width: 2, metres: Int16Array.from(metres), missing: Uint8Array.from(missing) });
  it('rounds up and never goes below sea level', () => expect([...g([100, 0, -86, -300])]).toEqual([332, 4, 0, 0]));
  it('refuses impossible values and areas with nothing at all', () => {
    expect(() => g([100, 20_000, 0, 0])).toThrow('impossible');
    expect(() => g([100, -32_768, 0, 0])).toThrow('impossible');
    expect(() => g([0, 0, 0, 0], [1, 1, 1, 1])).toThrow('No terrain');
  });
});

describe('the area requested', () => {
  it('holds the whole circle everywhere in the US, with pixels square in degrees', () => {
    for (const lat of [18, 34, 49, 61, 71])
      for (const range of RANGES_NM) {
        const b = terrainBox({ lat, lon: -110 }, range);
        expect((b.east - b.west) / b.width).toBeCloseTo((b.north - b.south) / b.height, 12);
        for (const [lon, at] of [[b.west, b.south], [b.west, b.north], [b.west, lat], [b.east, b.north]] as const) expect(distanceNm(-110, lat, lon, at)).toBeGreaterThan(range.radiusNm);
        expect(b.width * b.height).toBeLessThan(8e6);
      }
  });
  it('refuses to reach past the date line', () => expect(() => terrainBox({ lat: 52, lon: 179.9 }, RANGE)).toThrow('date line'));
});

describe('loading', () => {
  it('puts ground in the right direction', async () => {
    // High ground in the west half only
    const { fetcher } = server((url) => tiff(url, (x) => (x < Number(new URL(url).searchParams.get('size')!.split(',')[0]) / 2 ? 900 : 100)));
    const p = await loadTerrain(VNY, RANGE, fetcher, now);
    expect(p.heightsFt[270 * p.cells + 60]).toBe(Math.ceil(901 / 0.3048));
    expect(p.heightsFt[90 * p.cells + 60]).toBe(Math.ceil(101 / 0.3048));
  });
  it('adds the allowance for coarse grids', async () => {
    const { fetcher } = server((url) => tiff(url, () => 100));
    const p = await loadTerrain(VNY, RANGES_NM.at(-1)!, fetcher, now);
    expect(p.heightsFt[0]).toBe(Math.ceil(101 / 0.3048) + 200);
  });
  it('refuses an image of somewhere slightly different', async () => {
    const { fetcher } = server((url) => tiff(url, () => 100, 3));
    await expect(loadTerrain(VNY, RANGE, fetcher, now)).rejects.toThrow('not the area');
  });

  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  };
  it('tries three times, then fails and stays failed until asked to retry', async () => {
    const s = server(() => 502);
    let changes = 0;
    const store = new TerrainStore(() => changes++, s.fetcher, now);
    expect(store.get(VNY, 4).state).toBe('loading');
    store.load([{ place: VNY, nm: 4 }]);
    await settle(() => changes > 0);
    expect(store.get(VNY, 4).state).toBe('failed');
    store.load([{ place: VNY, nm: 4 }]);
    expect(s.urls).toHaveLength(3);
    store.load([{ place: VNY, nm: 4 }], true);
    await settle(() => changes > 1);
    expect(s.urls).toHaveLength(6);
  });
  it('gets over one bad answer, and reuses a wider area', async () => {
    let n = 0;
    const s = server((url) => (n++ === 0 ? 502 : tiff(url, () => 100)));
    let changes = 0;
    const store = new TerrainStore(() => changes++, s.fetcher, now);
    store.load([{ place: VNY, nm: 7 }]);
    store.load([{ place: VNY, nm: 7 }]);
    await settle(() => changes > 0);
    expect(s.urls).toHaveLength(2);
    for (const nm of [2, 7, 8]) expect(store.get(VNY, nm).state).toBe('ready');
    expect(store.get(VNY, 9).state).toBe('loading');
    expect(store.get({ ...VNY, lat: 34.3 }, 2).state).toBe('loading');
  });
  it('drops queued places nobody wants any more, and can be asked for them again', async () => {
    const s = server((url) => tiff(url, () => 100));
    let changes = 0;
    const store = new TerrainStore(() => changes++, s.fetcher, now);
    const places = Array.from({ length: 6 }, (_, i) => ({ place: { lat: 34 + i / 10, lon: -118 }, nm: 4 }));
    store.load(places);
    store.load(places.slice(0, 4));
    await settle(() => changes >= 4);
    expect(s.urls).toHaveLength(4);
    store.load(places);
    await settle(() => changes >= 6);
    expect(places.every((p) => store.get(p.place, 4).state === 'ready')).toBe(true);
  });
  it('covers requests beyond the limit with the widest area', () => {
    expect(MAX_TERRAIN_NM).toBe(40);
    expect(new TerrainStore(() => {}, server(() => 502).fetcher, now).get(VNY, 90).state).toBe('loading');
  });
});
