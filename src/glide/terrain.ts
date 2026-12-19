/**
 * Highest ground in every direction around a landing site.
 *
 * The area around the site is cut into BEARINGS directions and cells of CELL_NM along each. A cell holds the
 * highest ground in a strip that reaches to the NEXT direction on both sides, and at least CORRIDOR_NM each
 * way. So the strips overlap, nothing can hide between two directions, and the straight line drawn between
 * two neighbouring ring points is covered by both.
 */
import { EARTH_RADIUS_NM } from './geo.ts';

export const BEARINGS = 360;
export const CELL_NM = 0.05;
export const CORRIDOR_NM = 0.1;

export interface TerrainProfile {
  /** Cells along each direction. Beyond them the ground is unknown and no ring may pass. */
  cells: number;
  /** Ground height, ft MSL, at [bearing index x cells + cell]. */
  heightsFt: Int16Array;
}

/** A north-up grid of ground heights with evenly spaced longitudes and latitudes. */
export interface HeightGrid {
  west: number;
  north: number;
  lonStep: number;
  latStep: number;
  width: number;
  height: number;
  /** Row by row from the north-west corner, ft MSL. */
  heightsFt: Int16Array;
}

const DEG = Math.PI / 180;
const UNSET = -32768;

/** Adds a block of grid rows to a profile. Split so a phone can stay responsive between blocks. */
export function addRows(profile: TerrainProfile, grid: HeightGrid, site: { lat: number; lon: number }, fromRow: number, toRow: number): void {
  const { cells, heightsFt } = profile;
  const step = 360 / BEARINGS;
  const sin1 = Math.sin(site.lat * DEG);
  const cos1 = Math.cos(site.lat * DEG);
  // Half a pixel's diagonal: the height is taken to apply to the whole pixel.
  const reach = 0.5 * EARTH_RADIUS_NM * DEG * Math.hypot(grid.latStep, grid.lonStep * Math.cos((Math.abs(site.lat) - 1) * DEG));
  const lateral = CORRIDOR_NM + reach;
  const limit = cells * CELL_NM + reach;
  for (let row = fromRow; row < toRow; row++) {
    const lat2 = (grid.north - (row + 0.5) * grid.latStep) * DEG;
    const sin2 = Math.sin(lat2);
    const cos2 = Math.cos(lat2);
    for (let col = 0; col < grid.width; col++) {
      const dLon = (grid.west + (col + 0.5) * grid.lonStep - site.lon) * DEG;
      const cosLon = Math.cos(dLon);
      const east = Math.sin(dLon) * cos2;
      const north = cos1 * sin2 - sin1 * cos2 * cosLon;
      const d = Math.atan2(Math.sqrt(east * east + north * north), sin1 * sin2 + cos1 * cos2 * cosLon) * EARTH_RADIUS_NM;
      if (d > limit) continue;
      const ground = grid.heightsFt[row * grid.width + col]!;
      const near = Math.max(0, Math.floor((d - reach) / CELL_NM));
      const far = Math.min(cells - 1, Math.floor((d + reach) / CELL_NM));
      let first = 0;
      let last = BEARINGS - 1;
      if (d > lateral) {
        const bearing = Math.atan2(east, north) / DEG;
        const half = Math.asin(lateral / d) / DEG + step;
        if (half < 180) {
          first = Math.ceil((bearing - half) / step);
          last = Math.floor((bearing + half) / step);
        }
      }
      for (let b = first; b <= last; b++) {
        const base = (((b % BEARINGS) + BEARINGS) % BEARINGS) * cells;
        for (let k = near; k <= far; k++) if (heightsFt[base + k]! < ground) heightsFt[base + k] = ground;
      }
    }
  }
}

export function emptyProfile(radiusNm: number): TerrainProfile {
  const cells = Math.round(radiusNm / CELL_NM);
  return { cells, heightsFt: new Int16Array(BEARINGS * cells).fill(UNSET) };
}

/** Throws if any cell never got a height, so a gap can't pass for low ground. */
export function checkComplete(profile: TerrainProfile): void {
  if (profile.heightsFt.includes(UNSET)) throw new Error('Terrain data has gaps');
}

/**
 * Carries a climb away from the site through one layer, from `fromFt` to `toFt`, and returns the new distance.
 *
 * Going outwards, the lowest usable altitude rises with the glide. Where ground needs more, it waits at that
 * distance until it is high enough. Every point inside the result can glide in from `toFt` without passing
 * closer to the ground than `clearanceFt`.
 */
export function climbOut(
  terrain: TerrainProfile,
  bearing: number,
  clearanceFt: number,
  startNm: number,
  fromFt: number,
  toFt: number,
  nmPerFt: number,
): number {
  // Blown backwards in this layer: same loss as without terrain.
  if (!(nmPerFt > 0)) return startNm + nmPerFt * (toFt - fromFt);
  const base = bearing * terrain.cells;
  let r = startNm;
  let altitude = fromFt;
  for (;;) {
    let edge = 0;
    if (r >= 0) {
      const cell = Math.floor(r / CELL_NM + 1e-9);
      const needed = cell < terrain.cells ? terrain.heightsFt[base + cell]! + clearanceFt : Infinity;
      if (needed >= toFt) return r;
      if (needed > altitude) altitude = needed;
      edge = (cell + 1) * CELL_NM;
    }
    const top = altitude + (edge - r) / nmPerFt;
    if (top >= toFt) return r + (toFt - altitude) * nmPerFt;
    altitude = top;
    r = edge;
  }
}
