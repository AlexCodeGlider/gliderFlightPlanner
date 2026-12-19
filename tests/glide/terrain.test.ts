import { describe, expect, it } from 'vitest';
import { trueAirspeed } from '../../src/glide/atmosphere.ts';
import { destination, distanceNm } from '../../src/glide/geo.ts';
import { BEARINGS, farthestNm, layerRangeNm, siteRings, type GlideSettings } from '../../src/glide/glide.ts';
import { addRows, CELL_NM, checkComplete, emptyProfile, type HeightGrid, type TerrainProfile } from '../../src/glide/terrain.ts';
import { outline } from '../../src/glide/rings.ts';
import { windAt, type WindLevel } from '../../src/glide/wind.ts';

const DEG = Math.PI / 180;
const CALM: WindLevel[] = [{ altFt: 0, dirTrue: 0, speedKt: 0 }];
const PLAIN: GlideSettings = { glideRatio: 9, bestGlideKt: 68, margin: 0, windErrorKt: 0, arrivalAglFt: 0, reactionFt: 0, clearanceFt: 1000 };
const SITE = { lat: 34, lon: -118, elevationFt: 0 };

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Same ground in every direction, given by distance. */
function rings(height: (nm: number) => number, radiusNm = 20): TerrainProfile {
  const p = emptyProfile(radiusNm);
  for (let b = 0; b < BEARINGS; b++) for (let k = 0; k < p.cells; k++) p.heightsFt[b * p.cells + k] = height((k + 0.5) * CELL_NM);
  return p;
}

function grid(site: { lat: number; lon: number }, radiusNm: number, size: number, height: (lon: number, lat: number) => number): HeightGrid {
  const dLat = ((radiusNm + 0.3) * 1.002) / 60;
  const dLon = dLat / Math.cos((Math.abs(site.lat) + dLat) * DEG);
  const g: HeightGrid = { west: site.lon - dLon, north: site.lat + dLat, lonStep: (2 * dLon) / size, latStep: (2 * dLat) / size, width: size, height: size, heightsFt: new Int16Array(size * size) };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) g.heightsFt[y * size + x] = height(g.west + (x + 0.5) * g.lonStep, g.north - (y + 0.5) * g.latStep);
  return g;
}

function build(site: { lat: number; lon: number }, radiusNm: number, g: HeightGrid): TerrainProfile {
  const p = emptyProfile(radiusNm);
  addRows(p, g, site, 0, g.height);
  checkComplete(p);
  return p;
}

const range = (t: TerrainProfile | null, alt: number, s = PLAIN, wind = CALM, bearing = 0) => {
  const r = siteRings(SITE, wind, s, [alt], t)[0]!;
  return r.kind === 'ring' ? r.rangesNm[bearing]! : r.kind;
};

describe('a ridge worked out by hand: 9:1, calm, 1,000 ft clearance', () => {
  // A 3,000 ft ridge from 2.0 to 2.1 NM. Over flat ground at 0 ft, 2.0 NM needs
  // 1,000 ft + 2.0 x 6076 / 9 = 2,350 ft.
  const ridge = rings((nm) => (nm > 2 && nm < 2.1 ? 3000 : 0));
  it('stops at the near side until there is height to clear it', () => {
    expect(range(ridge, 2340)).toBeLessThan(2);
    expect(range(ridge, 2400)).toBeCloseTo(2, 6);
    expect(range(ridge, 3990)).toBeCloseTo(2, 6);
  });
  it('carries the extra height to everything beyond it', () => {
    // Crossing at 4,000 ft, then 1,000 ft x 9 / 6076.1 = 1.481 NM further.
    expect(range(ridge, 5000)).toBeCloseTo(3.481, 3);
    expect(range(null, 5000)).toBeCloseTo(7.406, 3);
  });
  it('makes no difference in front of the ridge', () => {
    // 1,200 ft: 1.777 NM, over ground at 0 ft, which needs 1,000 ft from the start: 200 ft x 9 / 6076.1
    expect(range(ridge, 1200)).toBeCloseTo(0.296, 3);
    const s = { ...PLAIN, arrivalAglFt: 1000 };
    expect(range(ridge, 2200, s)).toBeCloseTo(range(null, 2200, s) as number, 9);
  });
  it('a ridge below the glide path changes nothing', () => {
    const s = { ...PLAIN, arrivalAglFt: 1500 };
    // At 2 NM the glide is at 1,500 + 1,350 = 2,850 ft: 1,850 ft of ground is clear by 1,000 ft, 1,860 isn't.
    const low = rings((nm) => (nm > 2 && nm < 2.04 ? 1850 : 0));
    const high = rings((nm) => (nm > 2 && nm < 2.04 ? 1860 : 0));
    expect(range(low, 6000, s)).toBeCloseTo(range(null, 6000, s) as number, 9);
    expect(range(high, 6000, s)).toBeLessThan(range(null, 6000, s) as number);
  });
});

describe('limits', () => {
  it('never draws past the ground it knows', () => expect(range(rings(() => 0, 5), 9000)).toBeCloseTo(5, 6));
  it('says when ground at the site is too high, and not that the wind is', () => {
    expect(range(rings(() => 5000), 5900)).toBe('ground-too-high');
    expect(range(rings(() => 5000), 7000)).toBeGreaterThan(0);
  });
  it('still says when wind is the reason', () => expect(range(rings(() => 0), 5000, PLAIN, [{ altFt: 0, dirTrue: 270, speedKt: 90 }])).toBe('wind-too-strong'));
  it('a profile with a gap is refused', () => expect(() => checkComplete(emptyProfile(5))).toThrow('gaps'));
  it('knows how far any ring could reach', () => {
    const wind: WindLevel[] = [{ altFt: 0, dirTrue: 250, speedKt: 15 }, { altFt: 9000, dirTrue: 300, speedKt: 40 }];
    const r = siteRings(SITE, wind, PLAIN, [9000])[0]!;
    const most = r.kind === 'ring' ? Math.max(...r.rangesNm) : 0;
    expect(farthestNm(SITE, wind, PLAIN, 9000)).toBeGreaterThanOrEqual(most);
    expect(farthestNm(SITE, wind, PLAIN, 9000)).toBeLessThan(most * 1.1);
    expect(farthestNm(SITE, wind, { ...PLAIN, arrivalAglFt: 9500 }, 9000)).toBe(0);
  });
});

describe('finding the highest ground', () => {
  it('a single high pixel anywhere is seen by the directions on both sides of it', () => {
    const rnd = random(3);
    for (let n = 0; n < 40; n++) {
      const site = { lat: 20 + rnd() * 48, lon: -100 };
      const bearing = rnd() * 360;
      const nm = 0.3 + rnd() * 9;
      const [lon, lat] = destination(site.lon, site.lat, bearing, nm);
      const g = grid(site, 10, 240, () => 100);
      const col = Math.floor((lon - g.west) / g.lonStep);
      const row = Math.floor((g.north - lat) / g.latStep);
      g.heightsFt[row * g.width + col] = 9000;
      const p = build(site, 10, g);
      const cell = Math.floor(nm / CELL_NM);
      for (const b of [Math.floor(bearing), Math.ceil(bearing) % 360]) expect(p.heightsFt[b * p.cells + cell], `${bearing} ${nm}`).toBe(9000);
      // And it isn't smeared all over: the opposite direction is untouched.
      expect(p.heightsFt[((Math.round(bearing) + 180) % 360) * p.cells + cell]).toBe(100);
    }
  });
});

describe('flying it: points inside a ring, over rough ground, in wind', () => {
  it('every sampled glide clears the ground and arrives with the planned height', () => {
    let flown = 0;
    let shaped = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const rnd = random(seed);
      const between = (a: number, b: number) => a + rnd() * (b - a);
      const site = { lat: between(20, 65), lon: between(-150, -70), elevationFt: between(0, 3000) };
      const hills = Array.from({ length: 25 }, () => ({ at: destination(site.lon, site.lat, rnd() * 360, between(0.6, 12)), top: between(500, 7000), wide: between(0.08, 1.2) }));
      const ground = (lon: number, lat: number) => {
        let h = Math.max(0, site.elevationFt - 100);
        for (const hill of hills) {
          if (Math.abs(lat - hill.at[1]) * 60 > hill.wide * 3) continue;
          const d = distanceNm(lon, lat, hill.at[0], hill.at[1]);
          if (d < hill.wide * 3) h = Math.max(h, site.elevationFt + hill.top * Math.exp(-((d / hill.wide) ** 2)));
        }
        return Math.ceil(h);
      };
      const g = grid(site, 15, 420, ground);
      const terrain = build(site, 15, g);
      const wind: WindLevel[] = [0, 4000, 9000, 15000].map((altFt) => ({ altFt, dirTrue: between(0, 360), speedKt: between(0, 12 + altFt / 500) }));
      const s: GlideSettings = { glideRatio: between(7, 14), bestGlideKt: between(60, 100), margin: between(0.1, 0.4), windErrorKt: between(0, 6), arrivalAglFt: between(1000, 2000), reactionFt: 0, clearanceFt: between(500, 1500) };
      const tops = [5000, 8000, 12000];
      const open = siteRings(site, wind, s, tops);
      siteRings(site, wind, s, tops, terrain).forEach((ring, i) => {
        if (ring.kind !== 'ring') return;
        const free = open[i]!;
        if (free.kind !== 'ring') throw new Error('terrain must not add a ring');
        ring.rangesNm.forEach((r, b) => expect(r).toBeLessThanOrEqual(free.rangesNm[b]! + 1e-9));
        if (ring.rangesNm.some((r, b) => r < free.rangesNm[b]! - 0.5)) shaped++;
        for (let n = 0; n < 40; n++) {
          // Any direction, also between the calculated ones. 0.999 stays inside the straight edge between points.
          const b = rnd() * BEARINGS;
          const i0 = Math.floor(b);
          const f = b - i0;
          const [r0, r1] = [ring.rangesNm[i0]!, ring.rangesNm[(i0 + 1) % BEARINGS]!];
          const edge = r0 === 0 || r1 === 0 ? 0 : 1 / ((1 - f) / r0 + f / r1);
          let r = edge * (n % 2 ? 0.999 : rnd());
          if (r < 0.05) continue;
          const bearing = (b * 360) / BEARINGS;
          const track = (bearing + 180) * DEG;
          for (let alt = ring.altitudeFt; r > 0; alt -= 20) {
            const [lon, lat] = destination(site.lon, site.lat, bearing, r);
            const px = g.heightsFt[Math.floor((g.north - lat) / g.latStep) * g.width + Math.floor((lon - g.west) / g.lonStep)]!;
            // 25 ft: the flight uses finer steps than the engine's 250 ft layers.
            if (alt < px + s.clearanceFt - 25 || alt < site.elevationFt + s.arrivalAglFt - 25) throw new Error(`seed ${seed}, ring ${ring.altitudeFt}, bearing ${bearing.toFixed(1)}: at ${r.toFixed(2)} NM the glide is at ${alt} ft over ${px} ft`);
            const air = windAt(wind, alt - 10);
            const tail = air.eastKt * Math.sin(track) + air.northKt * Math.cos(track);
            const cross = air.eastKt * Math.cos(track) - air.northKt * Math.sin(track);
            r -= layerRangeNm(20, s.glideRatio * (1 - s.margin), trueAirspeed(s.bestGlideKt, alt - 10, air.tempC), -tail, cross, s.windErrorKt);
          }
          flown++;
        }
      });
    }
    expect(flown).toBeGreaterThan(1500);
    expect(shaped).toBeGreaterThan(30); // The hills really were in the way
  }, 30_000);

  it('isn’t needlessly small: just past the edge, clearance or range runs out', () => {
    const rnd = random(11);
    const t = rings(() => 0);
    for (let b = 0; b < BEARINGS; b++) for (let k = 20; k < t.cells; k++) if (rnd() < 0.05) t.heightsFt[b * t.cells + k] = rnd() * 6000;
    const ring = siteRings(SITE, CALM, PLAIN, [6500], t)[0]!;
    if (ring.kind !== 'ring') throw new Error(ring.kind);
    ring.rangesNm.forEach((r, b) => {
      // Straight down the glide from slightly further out, in still air.
      let alt = 6500;
      let ok = true;
      for (let d = r + 0.02; d > 0; d -= 0.01) {
        if (alt < t.heightsFt[b * t.cells + Math.floor(d / CELL_NM)]! + 1000 || alt < 1000) ok = false;
        alt -= (0.01 * 6076.115) / 9;
      }
      expect(ok, `bearing ${b}`).toBe(false);
    });
  });

  it('more clearance or higher ground never enlarges a ring', () => {
    const rnd = random(5);
    const t = rings(() => 0);
    for (let i = 0; i < t.heightsFt.length; i++) if (rnd() < 0.02) t.heightsFt[i] = rnd() * 7000;
    const higher = { cells: t.cells, heightsFt: t.heightsFt.map((h) => h + 300) };
    const wind: WindLevel[] = [{ altFt: 0, dirTrue: 200, speedKt: 10 }, { altFt: 9000, dirTrue: 290, speedKt: 35 }];
    const go = (p: TerrainProfile, clearanceFt: number) => siteRings(SITE, wind, { ...PLAIN, clearanceFt }, [3000, 6000, 9000], p);
    const before = go(t, 1000);
    for (const after of [go(t, 1500), go(higher, 1000)])
      after.forEach((ring, i) => {
        const was = before[i]!;
        if (ring.kind === 'ring' && was.kind === 'ring') ring.rangesNm.forEach((r, b) => expect(r).toBeLessThanOrEqual(was.rangesNm[b]! + 1e-9));
        else expect(ring.kind === 'ring').toBe(false);
      });
  });
});

describe('thinning the outline', () => {
  it('keeps every point of a straight-sided notch and few of a circle', () => {
    expect(outline(new Array(BEARINGS).fill(8))).toHaveLength(72);
    const notch = new Array<number>(BEARINGS).fill(8);
    for (let b = 40; b < 50; b++) notch[b] = 3;
    const kept = outline(notch);
    for (const b of [39, 40, 49, 50]) expect(kept).toContain(b);
  });
  it('never goes outside the full ring, and stays close to it', () => {
    const rnd = random(21);
    const step = (2 * Math.PI) / BEARINGS;
    for (let n = 0; n < 200; n++) {
      let level = 5 + rnd() * 10;
      const full = Array.from({ length: BEARINGS }, (_, b) => {
        if (rnd() < 0.05) level = rnd() < 0.1 ? 0 : 1 + rnd() * 14;
        return level * (1 + 0.2 * Math.sin(b * step));
      });
      const kept = outline(full);
      kept.forEach((from, k) => {
        const to = kept[k + 1] ?? BEARINGS;
        const [a, b] = [full[from]!, full[to % BEARINGS]!];
        for (let i = from + 1; i < to; i++) {
          const edge = (a * b * Math.sin((to - from) * step)) / (a * Math.sin((i - from) * step) + b * Math.sin((to - i) * step));
          expect(edge).toBeLessThanOrEqual(full[i]! + 1e-9);
          expect(edge).toBeGreaterThan(full[i]! * 0.99 - 0.011);
        }
      });
    }
  });
});
