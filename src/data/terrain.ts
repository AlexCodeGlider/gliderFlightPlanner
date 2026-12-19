/** Loads the ground around each site from USGS (3DEP) and keeps it as a profile of the highest ground in every direction. */
import { EARTH_RADIUS_NM } from '../glide/geo.ts';
import { addRows, checkComplete, CORRIDOR_NM, emptyProfile, type HeightGrid, type TerrainProfile } from '../glide/terrain.ts';
import { groundFt, readTiff } from './elevationGrid.ts';

const SERVICE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const TIMEOUT_MS = 40_000;
const AT_ONCE = 3;
/** Wait before each try, ms. The service fails about 1 request in 40 for no lasting reason. */
const TRIES_AFTER_MS = [0, 1000, 3000];
const DEG = Math.PI / 180;

/**
 * How far out to load, and the grid spacing used. Coarser grids shave more off sharp peaks. Over ten steep US
 * areas the most hidden was 259 ft at 45 m, 345 ft at 60 m and 515 ft at 120 m, against a 10 m grid. The
 * clearance has to absorb that, so the coarsest grids get a height allowance to keep them level with the rest.
 */
export const RANGES_NM = [5, 8, 11, 15, 20, 30, 40].map((radiusNm) => {
  const metres = Math.max(45, radiusNm * 3);
  return { radiusNm, metres, allowanceFt: metres > 60 ? 200 : 0 };
});
export const MAX_TERRAIN_NM = RANGES_NM.at(-1)!.radiusNm;

type Place = { lat: number; lon: number };
export type TerrainResult = { state: 'loading' } | { state: 'ready'; profile: TerrainProfile } | { state: 'failed' };
type Range = (typeof RANGES_NM)[number];

const rangeFor = (nm: number): Range => RANGES_NM.find((r) => r.radiusNm >= nm) ?? RANGES_NM.at(-1)!;

/** The box to request: big enough to hold the whole circle, including where meridians crowd together. */
export function terrainBox(place: Place, range: Range) {
  const spacing = range.metres / 1852;
  const reach = (range.radiusNm + CORRIDOR_NM + 3 * spacing) / EARTH_RADIUS_NM;
  const dLat = reach / DEG;
  const dLon = Math.asin(Math.sin(reach) / Math.cos(place.lat * DEG)) / DEG;
  const west = place.lon - dLon;
  const north = place.lat + dLat;
  // The service has no data past the date line, and the gap would look like open sea.
  if (!Number.isFinite(dLon) || west < -180 || place.lon + dLon > 180) throw new Error('Too close to the date line');
  // Pixels must be square in degrees, or the service widens the box. East-west they end up finer than asked.
  const step = spacing / EARTH_RADIUS_NM / DEG;
  const width = Math.ceil((2 * dLon) / step);
  const height = Math.ceil((2 * dLat) / step);
  return { west, north, east: west + width * step, south: north - height * step, width, height };
}

/** One site's profile. Throws if any part of the area is missing or unbelievable. */
export async function loadTerrain(place: Place, range: Range, fetcher: typeof fetch, pause: (ms: number) => Promise<void>): Promise<TerrainProfile> {
  const { west, east, south, north, width, height } = terrainBox(place, range);
  const query = new URLSearchParams({
    bbox: [west, south, east, north].map((v) => v.toFixed(7)).join(),
    bboxSR: '4326',
    imageSR: '4326',
    size: `${width},${height}`,
    format: 'tiff',
    pixelType: 'S16',
    interpolation: 'RSP_BilinearInterpolation',
    f: 'image',
  });
  const response = await fetcher(`${SERVICE}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Terrain service answered ${response.status}`);
  const image = readTiff(await response.arrayBuffer());
  const pixel = (north - south) / height;
  const moved = Math.max(Math.abs(image.west - west), Math.abs(image.north - north), width * Math.abs(image.lonStep - pixel), height * Math.abs(image.latStep - pixel));
  if (image.width !== width || image.height !== height || moved > pixel / 2) throw new Error('Terrain image is not the area asked for');
  await pause(0);
  const heightsFt = groundFt(image);
  if (range.allowanceFt) for (let i = 0; i < heightsFt.length; i++) if (heightsFt[i]! > 0) heightsFt[i]! += range.allowanceFt;
  const grid: HeightGrid = { west: image.west, north: image.north, lonStep: image.lonStep, latStep: image.latStep, width, height, heightsFt };
  const profile = emptyProfile(range.radiusNm);
  let since = performance.now();
  for (let row = 0; row < height; row += 8) {
    addRows(profile, grid, place, row, Math.min(height, row + 8));
    if (performance.now() - since > 12) {
      await pause(0);
      since = performance.now();
    }
  }
  checkComplete(profile);
  return profile;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class TerrainStore {
  /** Per place: results by radius. */
  private readonly entries = new Map<string, Map<number, TerrainResult>>();
  private queue: { place: Place; range: Range }[] = [];
  private running = 0;
  private readonly onChange: () => void;
  private readonly fetcher: typeof fetch;
  private readonly pause: (ms: number) => Promise<void>;

  constructor(onChange: () => void, fetcher: typeof fetch = (...a) => fetch(...a), pause: (ms: number) => Promise<void> = sleep) {
    this.onChange = onChange;
    this.fetcher = fetcher;
    this.pause = pause;
  }

  private at(place: Place): Map<number, TerrainResult> {
    const key = `${place.lat.toFixed(5)},${place.lon.toFixed(5)}`;
    let found = this.entries.get(key);
    if (!found) this.entries.set(key, (found = new Map()));
    return found;
  }

  /** Ground out to at least this far, or to MAX_TERRAIN_NM. A wider area already loaded will do. */
  get(place: Place, nm: number): TerrainResult {
    const needed = rangeFor(nm).radiusNm;
    const known = this.at(place);
    for (const { radiusNm } of RANGES_NM) {
      const result = known.get(radiusNm);
      if (radiusNm >= needed && result?.state === 'ready') return result;
    }
    return known.get(needed) ?? { state: 'loading' };
  }

  /** Requests whatever is missing, and forgets queued requests nobody wants any more. Failures wait for `retry`. */
  load(wanted: readonly { place: Place; nm: number }[], retry = false): void {
    for (const { place, range } of this.queue) this.at(place).delete(range.radiusNm);
    this.queue = [];
    for (const { place, nm } of wanted) {
      const range = rangeFor(nm);
      const known = this.at(place);
      const result = this.get(place, nm);
      if (result.state === 'ready' || (result.state === 'failed' && !retry) || known.get(range.radiusNm)?.state === 'loading') continue;
      known.set(range.radiusNm, { state: 'loading' });
      this.queue.push({ place: { lat: place.lat, lon: place.lon }, range });
    }
    while (this.running < AT_ONCE && this.queue.length) void this.next();
  }

  private async next(): Promise<void> {
    this.running++;
    for (let job = this.queue.shift(); job; job = this.queue.shift()) {
      let result: TerrainResult = { state: 'failed' };
      for (const wait of TRIES_AFTER_MS) {
        try {
          if (wait) await this.pause(wait);
          result = { state: 'ready', profile: await loadTerrain(job.place, job.range, this.fetcher, this.pause) };
          break;
        } catch {
          // Network error, timeout or data that can't be trusted: try again, then say so.
        }
      }
      this.at(job.place).set(job.range.radiusNm, result);
      this.onChange();
    }
    this.running--;
  }
}
