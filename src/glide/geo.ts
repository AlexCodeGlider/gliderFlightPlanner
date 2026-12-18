const DEG = Math.PI / 180;
export const EARTH_RADIUS_NM = 3440.065;

/** Point at a true bearing and distance, on a sphere. Returns [lon, lat]. */
export function destination(lon: number, lat: number, bearingTrue: number, distanceNm: number): [number, number] {
  const d = distanceNm / EARTH_RADIUS_NM;
  const b = bearingTrue * DEG;
  const lat1 = lat * DEG;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const dLon = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [lon + dLon / DEG, lat2 / DEG];
}

export function distanceNm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}
