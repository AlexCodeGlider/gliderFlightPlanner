/** Turns app state plus winds into rings, or into plain reasons why there are none. */
import { CELL_NM } from './glide/terrain.ts';
import { computeRings, type RingSet, type SiteInput } from './glide/rings.ts';
import { farthestNm, type GlideSettings } from './glide/glide.ts';
import type { WindLevel } from './glide/wind.ts';
import { MAX_TERRAIN_NM, type TerrainResult } from './data/terrain.ts';
import { ringAltitudes, type AppState, type SiteState } from './state.ts';

export type SiteWind = { levels: WindLevel[]; defaultErrorKt: number } | { problem: string; busy?: boolean };

/** Ground out to at least `nm` from the site. Being asked is also the cue to start loading it. */
export type TerrainFor = (site: SiteState, nm: number) => TerrainResult;

export const TERRAIN_FAILED = 'Terrain didn’t load, so this site has no rings.';

export interface Plan {
  /** Why nothing is drawn at all. */
  blockers: string[];
  /** Per site: why it has no rings, or which rings are missing. */
  notes: Map<string, string[]>;
  rings: RingSet | null;
}

export const siteLabel = (site: Pick<SiteState, 'name' | 'id'>): string => site.name.trim() || `Site ${site.id.slice(1)}`;

const feet = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`;

export function makePlan(state: AppState, windFor: (site: SiteState) => SiteWind, terrainFor: TerrainFor): Plan {
  const { aircraft, marginPct, arrivalAglFt, reactionFt, clearanceFt } = state;
  const blockers: string[] = [];
  const notes = new Map<string, string[]>();
  if (!aircraft) blockers.push('Choose an aircraft.');
  else if (aircraft.glideRatio === null || aircraft.bestGlideKt === null) blockers.push('Enter the aircraft’s glide ratio and best glide speed.');
  if (state.sites.length === 0) blockers.push('Tap the map to add a landing site.');
  if (marginPct === null || arrivalAglFt === null || reactionFt === null || clearanceFt === null) blockers.push('Fix the highlighted safety setting.');
  if (blockers.length > 0 || !aircraft?.glideRatio || !aircraft.bestGlideKt || marginPct === null || arrivalAglFt === null || reactionFt === null || clearanceFt === null)
    return { blockers, notes, rings: null };

  const settings: GlideSettings = {
    glideRatio: aircraft.glideRatio,
    bestGlideKt: aircraft.bestGlideKt,
    margin: marginPct / 100,
    windErrorKt: 0,
    arrivalAglFt,
    reactionFt,
    clearanceFt,
  };
  const altitudes = ringAltitudes(state);
  const highest = altitudes.at(-1)!;

  const inputs: SiteInput[] = [];
  for (const site of state.sites) {
    const wind = windFor(site);
    const here = site.elevationFt === null ? null : { lat: site.lat, lon: site.lon, elevationFt: site.elevationFt };
    if ('problem' in wind) {
      // Start on the terrain while the winds load, going by still air for how much is needed.
      if (here && wind.busy) terrainFor(site, farthestNm(here, [{ altFt: 0, dirTrue: 0, speedKt: 0 }], settings, highest));
      notes.set(site.id, [wind.problem]);
      continue;
    }
    if (!here) {
      notes.set(site.id, [site.elevationFrom === 'loading' ? 'Looking up elevation…' : 'No rings until you enter the field elevation.']);
      continue;
    }
    const windErrorKt = state.windError === 'auto' ? wind.defaultErrorKt : state.windError;
    const reach = farthestNm(here, wind.levels, settings, highest);
    const terrain = terrainFor(site, reach);
    if (terrain.state !== 'ready') {
      notes.set(site.id, [terrain.state === 'loading' ? 'Loading terrain…' : TERRAIN_FAILED]);
      continue;
    }
    inputs.push({ id: site.id, ...here, wind: wind.levels, windErrorKt, terrain: terrain.profile });
  }
  if (inputs.length === 0) {
    const reasons = new Set([...notes.values()].flat());
    if (reasons.size === 1) return { blockers: [...reasons], notes, rings: null };
    return { blockers: ['No site is ready yet. See the notes on each site.'], notes, rings: null };
  }

  const rings = computeRings(inputs, settings, altitudes);
  for (const input of inputs) {
    const list = rings.bySite.get(input.id)!;
    const tooStrong = list.find((r) => r.kind === 'wind-too-strong');
    const drawn = list.some((r) => r.kind === 'ring');
    const highGround = list.find((r) => r.kind === 'ground-too-high');
    const edge = input.terrain!.cells * CELL_NM - 0.01;
    const cut = list.some((r) => r.kind === 'ring' && r.rangesNm.some((nm) => nm >= edge));
    const site: string[] = [];
    if (tooStrong) site.push(`No ring at ${feet(tooStrong.altitudeFt)} or some altitudes above: the wind is too strong for your glide speed to count on reaching this site from every side.`);
    else if (!drawn && highGround) site.push(`No rings: ground close to this site is too high to clear by ${feet(clearanceFt)} at these altitudes. Raise the highest ring.`);
    else if (!drawn) site.push(`All rings are below this site’s minimum of ${feet(input.elevationFt + arrivalAglFt + reactionFt)} MSL. Raise the highest ring.`);
    if (cut) site.push(`Rings stop ${MAX_TERRAIN_NM} NM out, because terrain is only checked that far.`);
    if (site.length) notes.set(input.id, site);
  }
  return { blockers, notes, rings };
}
