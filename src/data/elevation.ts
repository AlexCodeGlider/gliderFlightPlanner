/** Ground elevation from the USGS Elevation Point Query Service (3DEP). US coverage only. */
const URL_BASE = 'https://epqs.nationalmap.gov/v1/json';
const TIMEOUT_MS = 12_000;

/**
 * The service answers HTTP 200 with a plain sentence when it has no data, and has used large negative
 * numbers as "no data" markers. Anything that isn't a believable US elevation counts as a failure.
 */
export function parseElevation(body: string): number | null {
  let value: unknown;
  try {
    value = (JSON.parse(body) as { value?: unknown } | null)?.value;
  } catch {
    return null;
  }
  if (typeof value === 'string' && value.trim() !== '') value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -300 || value > 20_400) return null;
  return Math.round(value);
}

/** Returns feet MSL, or null when the elevation could not be established. Never guesses. */
export async function lookUpElevation(lat: number, lon: number, fetcher: typeof fetch = fetch): Promise<number | null> {
  const url = `${URL_BASE}?x=${lon.toFixed(6)}&y=${lat.toFixed(6)}&units=Feet&wkid=4326&includeDate=false`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) return parseElevation(await response.text());
    } catch {
      // Network error or timeout: try once more.
    }
  }
  return null;
}
