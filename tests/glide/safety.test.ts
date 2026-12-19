/** Properties that must hold for ANY input. A failure here means a ring could be optimistic. */
import { describe, expect, it } from 'vitest';
import { trueAirspeed } from '../../src/glide/atmosphere.ts';
import { destination, distanceNm } from '../../src/glide/geo.ts';
import { BEARINGS, FT_PER_NM, siteRings, type GlideSettings } from '../../src/glide/glide.ts';
import { computeRings } from '../../src/glide/rings.ts';
import { windAt, type WindLevel } from '../../src/glide/wind.ts';

/** Small seeded generator so a failure can be reproduced. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scenario(seed: number) {
  const rnd = random(seed);
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const wind: WindLevel[] = [0, 3000, 6000, 10000, 18000].map((altFt) => ({
    altFt,
    dirTrue: between(0, 360),
    speedKt: between(0, 25 + altFt / 250),
    tempC: between(-5, 30) - altFt * 0.002,
  }));
  const settings: GlideSettings = {
    glideRatio: between(6, 40),
    bestGlideKt: between(45, 120),
    margin: between(0, 0.5),
    windErrorKt: between(0, 10),
    arrivalAglFt: between(500, 2500),
    reactionFt: between(0, 800),
    clearanceFt: 0,
  };
  return { wind, settings, site: { lat: between(25, 65), lon: between(-160, -70), elevationFt: between(0, 6000) }, rnd };
}

const ALTS = [4000, 7000, 10000, 14000, 18000];
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

describe('safety properties over 300 random scenarios', () => {
  it('a ring never extends past the theoretical best-possible glide area', () => {
    // Ignoring how it is flown, the points that can reach the site are within (total air distance) of the
    // point found by drifting upwind from the site for the whole descent. Any real track stays inside that.
    let checked = 0;
    for (const seed of SEEDS) {
      const { wind, settings, site } = scenario(seed);
      for (const ring of siteRings(site, wind, settings, ALTS)) {
        if (ring.kind !== 'ring') continue;
        const bottom = site.elevationFt + settings.arrivalAglFt;
        const top = ring.altitudeFt - settings.reactionFt;
        const ratio = settings.glideRatio * (1 - settings.margin);
        let air = 0;
        let east = 0;
        let north = 0;
        const n = 2000;
        const dh = (top - bottom) / n;
        for (let i = 0; i < n; i++) {
          const alt = bottom + (i + 0.5) * dh;
          const m = windAt(wind, alt);
          const distance = (dh * ratio) / FT_PER_NM;
          const hours = distance / trueAirspeed(settings.bestGlideKt, alt, m.tempC);
          air += distance;
          east += m.eastKt * hours;
          north += m.northKt * hours;
        }
        const furthest = Math.max(
          ...ring.rangesNm.map((r, i) => {
            const b = (i * 2 * Math.PI) / BEARINGS;
            return Math.hypot(r * Math.sin(b) + east, r * Math.cos(b) + north);
          }),
        );
        expect(furthest, `seed ${seed}`).toBeLessThanOrEqual(air * 1.001);
        // The site itself must be inside too, otherwise a filled ring would be wrong near the site.
        expect(Math.hypot(east, north)).toBeLessThanOrEqual(air * 1.001);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it('more margin, wind error, arrival height, reaction height or field elevation never enlarges a ring', () => {
    for (const seed of SEEDS) {
      const { wind, settings, site } = scenario(seed);
      const before = siteRings(site, wind, settings, ALTS);
      const worse: [typeof site, GlideSettings][] = [
        [site, { ...settings, margin: settings.margin + 0.1 }],
        [site, { ...settings, windErrorKt: settings.windErrorKt + 5 }],
      ];
      // Starting or ending higher also changes which winds are flown through, so only compare these in calm air.
      for (const [s, g] of worse) compare(before, siteRings(s, wind, g, ALTS), seed);
      const calm: WindLevel[] = [{ altFt: 0, dirTrue: 0, speedKt: 0 }];
      const calmBefore = siteRings(site, calm, settings, ALTS);
      compare(calmBefore, siteRings(site, calm, { ...settings, arrivalAglFt: settings.arrivalAglFt + 500 }, ALTS), seed);
      compare(calmBefore, siteRings(site, calm, { ...settings, reactionFt: settings.reactionFt + 500 }, ALTS), seed);
      compare(calmBefore, siteRings({ ...site, elevationFt: site.elevationFt + 500 }, calm, settings, ALTS), seed);
    }
  });

  function compare(a: ReturnType<typeof siteRings>, b: ReturnType<typeof siteRings>, seed: number) {
    b.forEach((ring, i) => {
      if (ring.kind !== 'ring') return;
      const ref = a[i]!;
      if (ref.kind !== 'ring') throw new Error(`seed ${seed}: a ring appeared after making things worse`);
      const growth = Math.max(...ring.rangesNm.map((r, k) => r - ref.rangesNm[k]!));
      expect(growth, `seed ${seed}`).toBeLessThanOrEqual(1e-9);
    });
  }

  it('every range is finite and positive', () => {
    for (const seed of SEEDS) {
      const { wind, settings, site } = scenario(seed);
      for (const ring of siteRings(site, wind, settings, ALTS))
        if (ring.kind === 'ring') expect(ring.rangesNm.every((r) => Number.isFinite(r) && r > 0), `seed ${seed}`).toBe(true);
    }
  });
});

const CALM: WindLevel[] = [{ altFt: 0, dirTrue: 0, speedKt: 0 }];
const PLAIN: GlideSettings = { glideRatio: 9, bestGlideKt: 68, margin: 0, windErrorKt: 0, arrivalAglFt: 0, reactionFt: 0, clearanceFt: 0 };

describe('merging rings from several sites', () => {
  const R = 7.406;
  it('keeps the hole when fields surround an area none of them can be reached from', () => {
    const sites = [0, 60, 120, 180, 240, 300].map((b) => {
      const [lon, lat] = destination(-118, 34.5, b, R * 1.25);
      return { id: String(b), lon, lat, elevationFt: 0, wind: CALM, terrain: null };
    });
    const { merged } = computeRings(sites, PLAIN, [5000]);
    expect(merged[0]!.area).toHaveLength(1);
    expect(merged[0]!.area[0]).toHaveLength(2); // outline + hole
  });

  it('every vertex of the merged outline is within range of some site', () => {
    const rnd = random(7);
    const sites = Array.from({ length: 12 }, (_, i) => ({ id: String(i), lat: 34 + rnd(), lon: -118 + rnd(), elevationFt: 0, wind: CALM, terrain: null }));
    const { merged } = computeRings(sites, PLAIN, [3000, 5000, 9000]);
    for (const { altitudeFt, area } of merged) {
      const reach = (altitudeFt * 9) / FT_PER_NM;
      for (const polygon of area)
        for (const ring of polygon)
          for (const [lon, lat] of ring)
            expect(Math.min(...sites.map((s) => distanceNm(s.lon, s.lat, lon, lat)))).toBeLessThanOrEqual(reach + 1e-6);
    }
  });

  it('identical and no sites are handled', () => {
    const s = { lat: 34, lon: -118, elevationFt: 0, wind: CALM, terrain: null };
    expect(computeRings([{ id: 'a', ...s }, { id: 'b', ...s }], PLAIN, [5000]).merged[0]!.area).toHaveLength(1);
    expect(computeRings([], PLAIN, [5000]).merged[0]!.area).toEqual([]);
  });
});
