import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blend, extractColumn } from '../../server/column.ts';
import { readGrib2 } from '../../server/grib2.ts';
import { fromMotion } from '../../src/glide/wind.ts';

/** Real NOAA files: HRRR 2026-12-18 16Z +6 h and GFS 2026-12-18 12Z +10 h, both valid 22Z. */
const file = (name: string) => {
  const b = readFileSync(`tests/fixtures/${name}.grib2`);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const at = (name: string, lat: number, lon: number, pressurePa: number) => {
  const s = extractColumn(readGrib2(file(name)), lat, lon)!.samples.get(String(pressurePa))!;
  return { ...fromMotion(s.east * 1.943844, s.north * 1.943844), heightM: s.heightM };
};
const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('reading NOAA files', () => {
  // Reference: HRRR values for the same hour from an independent service (Open-Meteo), noted 2026-12-18.
  // It may have used a different model run, hence the tolerances. Skipping the grid rotation would put
  // Seattle and Boston out by about 15° in opposite directions.
  it.each([
    ['seattle', 47.25, -122.25, 50000, 267, 88.3],
    ['seattle', 47.25, -122.25, 85000, 249, 28.2],
    ['boston', 42.25, -71.25, 50000, 252, 71.3],
    ['boston', 42.25, -71.25, 70000, 255, 25.1],
    ['denver', 39.75, -105.25, 50000, 329, 43.2],
  ])('HRRR %s matches an independent source at %d Pa', (place, lat, lon, p, dir, kt) => {
    const w = at(`hrrr-${place}`, lat, lon, p);
    expect(turn(w.dirTrue, dir)).toBeLessThan(5);
    expect(Math.abs(w.speedKt - kt)).toBeLessThan(5);
  });

  it('HRRR and GFS agree on strong upper winds and heights', () => {
    for (const [place, lat, lon] of [['seattle', 47.25, -122.25], ['boston', 42.25, -71.25]] as const) {
      const h = at(`hrrr-${place}`, lat, lon, 50000);
      const g = at(`gfs-${place}`, lat, lon, 50000);
      expect(turn(h.dirTrue, g.dirTrue)).toBeLessThan(10);
      expect(Math.abs(h.speedKt - g.speedKt)).toBeLessThan(8);
      expect(Math.abs(h.heightM - g.heightM)).toBeLessThan(40);
    }
  });

  it('works out heights that HRRR leaves out, close to the ones GFS gives', () => {
    for (const p of [92500, 30000]) {
      const h = at('hrrr-boston', 42.25, -71.25, p).heightM;
      const g = at('gfs-boston', 42.25, -71.25, p).heightM;
      expect(Math.abs(h - g), `${p} Pa`).toBeLessThan(120);
    }
  });

  it('drops levels that are underground', () => {
    const c = extractColumn(readGrib2(file('hrrr-denver')), 39.75, -105.25)!;
    const { levels, modelGroundFt } = blend(c, c, 0);
    expect(modelGroundFt).toBeGreaterThan(5000);
    expect(Math.abs(levels[0]!.altFt - modelGroundFt - 33)).toBeLessThanOrEqual(1); // the 10 m wind
    expect(levels.every((l) => l.altFt > modelGroundFt)).toBe(true);
    expect(levels.map((l) => l.altFt)).toEqual([...levels.map((l) => l.altFt)].sort((a, b) => a - b));
  });

  it('returns nothing for a place outside the file', () => {
    expect(extractColumn(readGrib2(file('hrrr-boston')), 34, -118)).toBeNull();
  });

  it('blends between two hours', () => {
    const c = extractColumn(readGrib2(file('hrrr-boston')), 42.25, -71.25)!;
    const calm = { ...c, samples: new Map([...c.samples].map(([k, s]) => [k, { ...s, east: 0, north: 0 }])) };
    const full = blend(c, c, 0).levels.at(-1)!;
    const half = blend(c, calm, 0.5).levels.at(-1)!;
    expect(half.speedKt).toBeCloseTo(full.speedKt / 2, 0);
    expect(turn(half.dirTrue, full.dirTrue)).toBeLessThan(0.5);
  });

  it('rejects damaged or foreign files instead of guessing', () => {
    const good = file('hrrr-boston');
    expect(() => readGrib2(new ArrayBuffer(0))).toThrow();
    expect(() => readGrib2(new TextEncoder().encode('<!DOCTYPE html><html>Not found</html>').buffer as ArrayBuffer)).toThrow('Not a GRIB');
    expect(() => readGrib2(good.slice(0, good.byteLength - 50))).toThrow();
    // Change the packing type of the first message: section 5 starts after sections 0, 1, 3 and 4.
    const odd = good.slice(0);
    const view = new DataView(odd);
    let i = 16;
    while (view.getUint8(i + 4) !== 5) i += view.getUint32(i);
    view.setUint16(i + 9, 3);
    expect(() => readGrib2(odd)).toThrow('Unsupported GRIB packing');
  });
});
