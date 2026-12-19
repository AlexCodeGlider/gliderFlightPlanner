/**
 * Glide range to a landing site through layered wind.
 *
 * Model: the airplane is already at best glide speed and flies a straight GROUND TRACK to the site,
 * crabbing as needed. The descent is cut into thin layers. In each layer:
 *
 *   air distance = height x glide ratio (after the safety margin)
 *   TAS          = best glide speed corrected for density
 *   groundspeed  = sqrt(TAS² - crosswind²) - headwind - allowance for wind error
 *   ground range = air distance x groundspeed / TAS
 *
 * With a terrain profile, the ring also stops wherever the glide would pass too close to the ground.
 *
 * NOT modelled: obstacles, vertical air motion, airspace, horizontal change of wind, routes around terrain.
 */
import { trueAirspeed } from './atmosphere.ts';
import { BEARINGS, climbOut, type TerrainProfile } from './terrain.ts';
import { windAt, type WindLevel } from './wind.ts';

const DEG = Math.PI / 180;
export const FT_PER_NM = 6076.115;
export const LAYER_FT = 250;
export { BEARINGS };

export interface GlideSettings {
  /** Book (still-air) glide ratio, e.g. 9 for 9:1. */
  glideRatio: number;
  /** Best glide speed, knots calibrated. */
  bestGlideKt: number;
  /** Fraction taken off the book glide ratio, 0 to <1. */
  margin: number;
  /** Assumed error of the wind, knots, always applied in the worst direction. */
  windErrorKt: number;
  /** Height above the site at which to arrive, ft. */
  arrivalAglFt: number;
  /** Height spent reacting and turning towards the site before the glide starts, ft. */
  reactionFt: number;
  /** Least height above the ground along the whole glide, ft. Only used with a terrain profile. */
  clearanceFt: number;
}

export interface Site {
  lat: number;
  lon: number;
  elevationFt: number;
}

export type SiteRing =
  /** Distance in NM from the site for each bearing (index x 360 / BEARINGS degrees true). */
  | { kind: 'ring'; altitudeFt: number; rangesNm: number[] }
  /** This altitude is at or below the arrival height plus the reaction allowance. */
  | { kind: 'too-low'; altitudeFt: number }
  /** Wind is too strong somewhere in the descent to count on reaching the site from all sides. */
  | { kind: 'wind-too-strong'; altitudeFt: number }
  /** Ground at the site's edge leaves no room to clear it from any side at this altitude. */
  | { kind: 'ground-too-high'; altitudeFt: number };

export function validateSettings(s: GlideSettings): void {
  const ok =
    s.glideRatio > 0 &&
    s.bestGlideKt > 0 &&
    s.margin >= 0 &&
    s.margin < 1 &&
    s.windErrorKt >= 0 &&
    s.arrivalAglFt >= 0 &&
    s.reactionFt >= 0 &&
    s.clearanceFt >= 0 &&
    Object.values(s).every(Number.isFinite);
  if (!ok) throw new RangeError('Invalid glide settings');
}

/** Ground distance gained in one layer, NM. Negative when blown backwards, -Infinity when the track can't be held. */
export function layerRangeNm(
  heightFt: number,
  glideRatio: number,
  tasKt: number,
  headwindKt: number,
  crosswindKt: number,
  windErrorKt: number,
): number {
  const alongAir = Math.sqrt(tasKt * tasKt - crosswindKt * crosswindKt);
  if (!(alongAir > 0)) return -Infinity;
  // A wind error of e knots costs most when it adds both headwind and crab: e / cos(crab angle).
  // Taking the crab angle with the error already added makes this a true upper bound on the loss.
  const crossWorst = Math.abs(crosswindKt) + windErrorKt;
  const alongWorst = Math.sqrt(tasKt * tasKt - crossWorst * crossWorst);
  if (!(alongWorst > 0)) return -Infinity;
  const groundspeed = alongAir - headwindKt - (windErrorKt * tasKt) / alongWorst;
  return ((heightFt * glideRatio) / FT_PER_NM) * (groundspeed / tasKt);
}

/**
 * Rings for one site, one result per requested altitude (ft MSL), in the order given.
 *
 * A ring is only returned when the site can be reached from EVERY bearing at that altitude. Once wind
 * beats glide speed for long enough, the reachable area no longer surrounds the site, and filling in
 * a partial ring would mark places near the site as reachable when they aren't.
 */
export function siteRings(
  site: Site,
  wind: readonly WindLevel[],
  settings: GlideSettings,
  altitudesFt: readonly number[],
  terrain: TerrainProfile | null = null,
): SiteRing[] {
  validateSettings(settings);
  if (!Number.isFinite(site.elevationFt)) throw new RangeError('Site elevation is required');

  const ratio = settings.glideRatio * (1 - settings.margin);
  const base = site.elevationFt + settings.arrivalAglFt;
  const order = altitudesFt.map((_, i) => i).sort((a, b) => altitudesFt[a]! - altitudesFt[b]!);
  const results = new Array<SiteRing>(altitudesFt.length);
  const open = new Array<number>(BEARINGS).fill(0); // Range with no terrain in the way
  const total = new Array<number>(BEARINGS).fill(0);
  let height = base;

  for (const i of order) {
    const altitudeFt = altitudesFt[i]!;
    const glideStart = altitudeFt - settings.reactionFt;
    if (glideStart <= base) {
      results[i] = { kind: 'too-low', altitudeFt };
      continue;
    }
    const steps = Math.ceil((glideStart - height) / LAYER_FT);
    const step = steps > 0 ? (glideStart - height) / steps : 0;
    for (let n = 0; n < steps; n++) {
      const mid = height + (n + 0.5) * step;
      const air = windAt(wind, mid);
      const tas = trueAirspeed(settings.bestGlideKt, mid, air.tempC);
      for (let b = 0; b < BEARINGS; b++) {
        // Inbound track is the reverse of the bearing from the site.
        const track = (b * (360 / BEARINGS) + 180) * DEG;
        const sin = Math.sin(track);
        const cos = Math.cos(track);
        const tailwind = air.eastKt * sin + air.northKt * cos;
        const crosswind = air.eastKt * cos - air.northKt * sin;
        const gained = layerRangeNm(step, ratio, tas, -tailwind, crosswind, settings.windErrorKt);
        open[b]! += gained;
        const bottom = height + n * step;
        total[b] = terrain ? climbOut(terrain, b, settings.clearanceFt, total[b]!, bottom, bottom + step, gained / step) : open[b]!;
      }
    }
    height = Math.max(height, glideStart);
    if (!open.every((r) => r > 0) || !total.every((r) => r >= 0)) results[i] = { kind: 'wind-too-strong', altitudeFt };
    else if (total.every((r) => r === 0)) results[i] = { kind: 'ground-too-high', altitudeFt };
    else results[i] = { kind: 'ring', altitudeFt, rangesNm: [...total] };
  }
  return results;
}

/** Farthest any ring at or below this altitude can reach with no terrain in the way: a tailwind all the way down. */
export function farthestNm(site: Site, wind: readonly WindLevel[], settings: GlideSettings, altitudeFt: number): number {
  validateSettings(settings);
  const ratio = settings.glideRatio * (1 - settings.margin);
  const base = site.elevationFt + settings.arrivalAglFt;
  const height = altitudeFt - settings.reactionFt - base;
  if (!(height > 0)) return 0;
  const steps = Math.ceil(height / LAYER_FT);
  const step = height / steps;
  let total = 0;
  for (let n = 0; n < steps; n++) {
    const mid = base + (n + 0.5) * step;
    const air = windAt(wind, mid);
    const tas = trueAirspeed(settings.bestGlideKt, mid, air.tempC);
    total += Math.max(0, layerRangeNm(step, ratio, tas, -Math.hypot(air.eastKt, air.northKt), 0, 0));
  }
  return total;
}
