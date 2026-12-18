/** Rough boxes around the US states and Puerto Rico. Only used to reject clicks that are clearly elsewhere. */
const BOXES = [
  { south: 24, north: 49.6, west: -125.2, east: -66.5 },
  { south: 51, north: 71.8, west: -180, east: -129.5 },
  { south: 18.5, north: 22.6, west: -160.8, east: -154.4 },
  { south: 17.5, north: 18.7, west: -68.1, east: -64.4 },
];

export function inCoverage(lat: number, lon: number): boolean {
  return BOXES.some((b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east);
}
