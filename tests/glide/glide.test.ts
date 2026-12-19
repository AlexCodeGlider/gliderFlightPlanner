import { describe, expect, it } from 'vitest';
import { densityRatio, trueAirspeed } from '../../src/glide/atmosphere.ts';
import { BEARINGS, layerRangeNm, siteRings, type GlideSettings } from '../../src/glide/glide.ts';
import { windAt, type WindLevel } from '../../src/glide/wind.ts';

const LD = 9;
const V = 68;
const r5000 = (head: number, cross: number, err = 0) => layerRangeNm(5000, LD, V, head, cross, err);

describe('one layer, hand calculated: 9:1, 68 kt TAS, 5,000 ft to lose', () => {
  // Still air: 5000 x 9 / 6076.1 = 7.406 NM
  it('calm', () => expect(r5000(0, 0)).toBeCloseTo(7.406, 3));
  // 7.406 x (68 - 30) / 68
  it('30 kt headwind', () => expect(r5000(30, 0)).toBeCloseTo(4.139, 3));
  // 7.406 x (68 + 30) / 68
  it('30 kt tailwind', () => expect(r5000(-30, 0)).toBeCloseTo(10.673, 3));
  // sqrt(68² - 30²) = 61.02 kt; 7.406 x 61.02 / 68
  it('30 kt pure crosswind costs range', () => expect(r5000(0, 30)).toBeCloseTo(6.646, 3));
  it('crosswind side makes no difference', () => expect(r5000(0, -30)).toBe(r5000(0, 30)));
  // 45° off the nose: head = cross = 21.21; sqrt(68² - 21.21²) = 64.607; 7.406 x 43.394 / 68
  it('30 kt wind 45° off the nose', () => expect(r5000(21.2132, 21.2132)).toBeCloseTo(4.726, 3));
  it('headwind above glide speed loses ground', () => expect(r5000(75, 0)).toBeLessThan(0));
  it('crosswind at or above glide speed cannot hold the track', () => {
    expect(r5000(0, 68)).toBe(-Infinity);
    expect(r5000(0, 90)).toBe(-Infinity);
  });
  // About 7.406 x (68 - 5) / 68 (a hair less, because the error could also add crab)
  it('5 kt wind error comes off groundspeed in calm air', () => expect(r5000(0, 0, 5)).toBeCloseTo(6.861, 2));

  it('wind error is at least as bad as any actual wind error of that size', () => {
    for (const [h, x] of [[0, 0], [20, 30], [-40, 20], [10, -55]] as const) {
      const planned = r5000(h, x, 6);
      for (let a = 0; a < 360; a += 5) {
        const actual = r5000(h + 6 * Math.cos((a * Math.PI) / 180), x + 6 * Math.sin((a * Math.PI) / 180));
        expect(planned).toBeLessThanOrEqual(actual + 1e-9);
      }
    }
  });
});

describe('true airspeed', () => {
  it('equals calibrated airspeed at sea level on a standard day', () => expect(trueAirspeed(68, 0)).toBeCloseTo(68, 6));
  // Published ISA density ratio at 10,000 ft is 0.7385; 68 / sqrt(0.7385) = 79.13
  it('matches the standard atmosphere at 10,000 ft', () => {
    expect(densityRatio(10000)).toBeCloseTo(0.7385, 3);
    expect(trueAirspeed(68, 10000)).toBeCloseTo(79.1, 1);
  });
  it('is higher on a hot day', () => expect(trueAirspeed(68, 5000, 35)).toBeGreaterThan(trueAirspeed(68, 5000)));
});

const base: GlideSettings = { glideRatio: LD, bestGlideKt: V, margin: 0, windErrorKt: 0, arrivalAglFt: 0, reactionFt: 0, clearanceFt: 0 };
const site = { lat: 34.2, lon: -118.5, elevationFt: 0 };
const wind = (dirTrue: number, speedKt: number): WindLevel[] => [{ altFt: 0, dirTrue, speedKt }];
/** Range when the airplane sits on this bearing from the field. */
const from = (bearing: number, w: WindLevel[], s = base, alt = 5000, elevationFt = 0) => {
  const r = siteRings({ ...site, elevationFt }, w, s, [alt])[0]!;
  if (r.kind !== 'ring') throw new Error(r.kind);
  return r.rangesNm[(bearing * BEARINGS) / 360]!;
};

describe('rings around a site', () => {
  it('calm air gives a circle of height x glide ratio', () => {
    for (const b of [0, 45, 90, 180, 355]) expect(from(b, wind(0, 0))).toBeCloseTo(7.406, 3);
  });

  it('wind from the west helps from the west and hurts from the east', () => {
    const w = wind(270, 30);
    expect(from(270, w)).toBeGreaterThan(7.406);
    expect(from(90, w)).toBeLessThan(7.406);
    expect(from(0, w)).toBeLessThan(7.406); // pure crosswind
    expect(from(0, w)).toBeCloseTo(from(180, w), 9);
  });

  it('matches a hand calculation in a thin layer near sea level, where TAS = CAS', () => {
    // 200 ft: still air 200 x 9 / 6076.1 = 0.29624 NM, x 38/68 headwind, x 98/68 tailwind (TAS 0.15% above CAS)
    expect(from(90, wind(270, 30), base, 200)).toBeCloseTo(0.1656, 3);
    expect(from(270, wind(270, 30), base, 200)).toBeCloseTo(0.4269, 3);
  });

  it('uses each layer’s own wind', () => {
    // Calm below 2,500 ft, 30 kt from the west above (sharp change). Eastern side is headwind above only.
    const layered: WindLevel[] = [
      { altFt: 2500, dirTrue: 270, speedKt: 0 },
      { altFt: 2500.001, dirTrue: 270, speedKt: 30 },
    ];
    const r = from(90, layered);
    // Lower half: 3.703 NM. Upper half at mean TAS 68 / sqrt(density ratio at 3,750 ft = 0.8949) = 71.88: 3.703 x (71.88 - 30) / 71.88 = 2.158
    expect(r).toBeCloseTo(3.703 + 2.158, 2);
    expect(r).toBeGreaterThan(from(90, wind(270, 30)));
    expect(r).toBeLessThan(from(90, wind(0, 0)));
  });

  it('counts height above the arrival height only', () => {
    // 5,000 - 800 field - 1,500 arrival - 500 reaction = 2,200 ft x 9 x 0.67 / 6076.1 = 2.183 NM
    const s = { ...base, margin: 0.33, arrivalAglFt: 1500, reactionFt: 500 };
    expect(from(0, wind(0, 0), s, 5000, 800)).toBeCloseTo(2.183, 3);
  });

  it('gives no ring at or below the arrival height', () => {
    const s = { ...base, arrivalAglFt: 1500, reactionFt: 500 };
    const r = siteRings({ ...site, elevationFt: 800 }, wind(0, 0), s, [2000, 2800, 2801]);
    expect(r.map((x) => x.kind)).toEqual(['too-low', 'too-low', 'ring']);
  });

  it('gives no ring, never a negative or mirrored one, when wind beats glide speed', () => {
    expect(siteRings(site, wind(270, 90), base, [3000, 9000]).map((x) => x.kind)).toEqual(['wind-too-strong', 'wind-too-strong']);
  });

  it('a strong-wind layer aloft blocks rings above it and leaves the ones below', () => {
    const w: WindLevel[] = [
      { altFt: 6000, dirTrue: 270, speedKt: 20 },
      { altFt: 6500, dirTrue: 270, speedKt: 110 },
    ];
    expect(siteRings(site, w, base, [4000, 6000, 9000]).map((x) => x.kind)).toEqual(['ring', 'ring', 'wind-too-strong']);
  });

  it('returns results in the order asked, whatever the order', () => {
    const r = siteRings(site, wind(270, 20), base, [9000, 3000, 6000]);
    expect(r.map((x) => x.altitudeFt)).toEqual([9000, 3000, 6000]);
    const sorted = siteRings(site, wind(270, 20), base, [3000, 6000, 9000]);
    expect(r[0]).toEqual(sorted[2]);
  });

  it('refuses to run without wind data or with bad settings', () => {
    expect(() => siteRings(site, [], base, [5000])).toThrow('No wind data');
    expect(() => siteRings(site, wind(0, 0), { ...base, margin: 1 }, [5000])).toThrow(RangeError);
    expect(() => siteRings(site, wind(0, 0), { ...base, glideRatio: NaN }, [5000])).toThrow(RangeError);
    expect(() => siteRings({ ...site, elevationFt: NaN }, wind(0, 0), base, [5000])).toThrow(RangeError);
  });
});

describe('wind interpolation', () => {
  it('interpolates across north without going the long way round', () => {
    const m = windAt([{ altFt: 0, dirTrue: 350, speedKt: 20 }, { altFt: 1000, dirTrue: 10, speedKt: 20 }], 500);
    expect(m.eastKt).toBeCloseTo(0, 9);
    expect(m.northKt).toBeLessThan(-19);
  });
  it('holds the end levels outside the data and accepts unsorted levels', () => {
    const levels = [{ altFt: 9000, dirTrue: 270, speedKt: 40 }, { altFt: 1000, dirTrue: 270, speedKt: 10 }];
    expect(windAt(levels, 0).eastKt).toBeCloseTo(10, 9);
    expect(windAt(levels, 12000).eastKt).toBeCloseTo(40, 9);
  });
});
