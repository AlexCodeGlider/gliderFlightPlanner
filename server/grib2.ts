/**
 * Minimal GRIB2 reader for the small regional subsets NOAA's filter service returns: lat/lon and Lambert
 * grids with simple packing. Anything else throws rather than risk returning wrong winds.
 * Layouts: WMO Manual on Codes, FM 92 GRIB edition 2.
 */
const DEG = Math.PI / 180;

export interface Grid {
  nx: number;
  ny: number;
  /** Nearest grid index to a point, or null when the point is outside the grid. */
  indexOf(lat: number, lon: number): number | null;
  /** Turns the file's u/v at a longitude into true east/north components. */
  toTrue(u: number, v: number, lon: number): [east: number, north: number];
}

export interface Field {
  parameter: 'temperature' | 'u' | 'v' | 'height' | 'other';
  level: { type: 'surface' | 'isobaric' | 'above-ground' | 'other'; value: number };
  /** Unix ms. */
  run: number;
  valid: number;
  grid: Grid;
  values: Float64Array;
}

export function readGrib2(buffer: ArrayBuffer): Field[] {
  const view = new DataView(buffer);
  const fields: Field[] = [];
  let at = 0;
  while (at + 16 <= view.byteLength) {
    if (view.getUint32(at) !== 0x47524942) throw new Error('Not a GRIB file');
    if (view.getUint8(at + 7) !== 2) throw new Error('Not GRIB edition 2');
    const length = Number(view.getBigUint64(at + 8));
    if (length < 20 || at + length > view.byteLength) throw new Error('Truncated GRIB message');
    readMessage(view, at, length, fields);
    at += length;
  }
  if (fields.length === 0) throw new Error('Empty GRIB file');
  return fields;
}

function readMessage(view: DataView, start: number, length: number, out: Field[]): void {
  const discipline = view.getUint8(start + 6);
  const end = start + length - 4;
  if (view.getUint32(end) !== 0x37373737) throw new Error('GRIB message has no end marker');
  let at = start + 16;
  let run = NaN;
  let grid: Grid | undefined;
  let product: Pick<Field, 'parameter' | 'level' | 'valid'> | undefined;
  let packing: { count: number; reference: number; binary: number; decimal: number; bits: number } | undefined;
  let bitmapAt: number | null = null;

  while (at < end) {
    const size = view.getUint32(at);
    if (size < 5 || at + size > end) throw new Error('Bad GRIB section length');
    switch (view.getUint8(at + 4)) {
      case 1:
        run = Date.UTC(view.getUint16(at + 12), view.getUint8(at + 14) - 1, view.getUint8(at + 15), view.getUint8(at + 16), view.getUint8(at + 17));
        break;
      case 3:
        grid = readGrid(view, at);
        break;
      case 4:
        product = readProduct(view, at, discipline, run);
        break;
      case 5:
        if (view.getUint16(at + 9) !== 0) throw new Error(`Unsupported GRIB packing ${view.getUint16(at + 9)}`);
        packing = { count: view.getUint32(at + 5), reference: view.getFloat32(at + 11), binary: signed16(view, at + 15), decimal: signed16(view, at + 17), bits: view.getUint8(at + 19) };
        break;
      case 6: {
        const indicator = view.getUint8(at + 5);
        if (indicator !== 0 && indicator !== 255) throw new Error('Unsupported GRIB bitmap');
        bitmapAt = indicator === 0 ? at + 6 : null;
        break;
      }
      case 7: {
        if (!grid || !product || !packing) throw new Error('GRIB sections out of order');
        const values = unpack(view, at + 5, size - 5, packing, grid.nx * grid.ny, bitmapAt);
        out.push({ ...product, run, grid, values });
        break;
      }
    }
    at += size;
  }
}

/** GRIB stores negative integers as sign and magnitude, not two's complement. */
function signed16(view: DataView, at: number): number {
  const raw = view.getUint16(at);
  return raw & 0x8000 ? -(raw & 0x7fff) : raw;
}
function signed32(view: DataView, at: number): number {
  const raw = view.getUint32(at);
  return raw >= 0x80000000 ? -(raw - 0x80000000) : raw;
}

function readProduct(view: DataView, at: number, discipline: number, run: number): Pick<Field, 'parameter' | 'level' | 'valid'> {
  if (view.getUint16(at + 7) !== 0) throw new Error('Unsupported GRIB product');
  if (view.getUint8(at + 17) !== 1) throw new Error('Unsupported GRIB time unit');
  const key = `${discipline}.${view.getUint8(at + 9)}.${view.getUint8(at + 10)}`;
  const parameter = ({ '0.0.0': 'temperature', '0.2.2': 'u', '0.2.3': 'v', '0.3.5': 'height' } as const)[key] ?? 'other';
  const scale = view.getUint8(at + 23);
  const factor = scale & 0x80 ? -(scale & 0x7f) : scale;
  const raw = view.getUint32(at + 24);
  const type = ({ 1: 'surface', 100: 'isobaric', 103: 'above-ground' } as const)[view.getUint8(at + 22)] ?? 'other';
  return { parameter, level: { type, value: type === 'surface' ? 0 : raw / 10 ** factor }, valid: run + view.getUint32(at + 18) * 3_600_000 };
}

function readGrid(view: DataView, at: number): Grid {
  const template = view.getUint16(at + 12);
  const nx = view.getUint32(at + 30);
  const ny = view.getUint32(at + 34);
  const index = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= ny ? null : j * nx + i);

  if (template === 0) {
    const scan = view.getUint8(at + 71);
    if (scan & 0b10110000) throw new Error('Unsupported GRIB scan order');
    const la1 = signed32(view, at + 46) / 1e6;
    const lo1 = signed32(view, at + 50) / 1e6;
    const di = view.getUint32(at + 63) / 1e6;
    const dj = (view.getUint32(at + 67) / 1e6) * (scan & 0x40 ? 1 : -1);
    const gridRelative = (view.getUint8(at + 54) & 0x08) !== 0;
    return {
      nx,
      ny,
      indexOf: (lat, lon) => index(Math.round(((((lon - lo1) % 360) + 540) % 360 - 180) / di), Math.round((lat - la1) / dj)),
      toTrue(u, v) {
        if (gridRelative) throw new Error('Unexpected grid-relative winds');
        return [u, v];
      },
    };
  }

  if (template === 30) {
    const scan = view.getUint8(at + 64);
    if (scan & 0b10110000) throw new Error('Unsupported GRIB scan order');
    if (view.getUint8(at + 63) !== 0) throw new Error('Unsupported GRIB projection centre');
    const la1 = signed32(view, at + 38) / 1e6;
    const lo1 = signed32(view, at + 42) / 1e6;
    const lov = signed32(view, at + 51) / 1e6;
    const dx = view.getUint32(at + 55) / 1e3;
    const dy = (view.getUint32(at + 59) / 1e3) * (scan & 0x40 ? 1 : -1);
    const latin1 = signed32(view, at + 65) / 1e6;
    const latin2 = signed32(view, at + 69) / 1e6;
    if (latin1 !== latin2) throw new Error('Unsupported Lambert grid');
    const gridRelative = (view.getUint8(at + 46) & 0x08) !== 0;

    const radius = 6_371_229;
    const n = Math.sin(latin1 * DEG);
    const f = (Math.cos(latin1 * DEG) * Math.tan(Math.PI / 4 + (latin1 * DEG) / 2) ** n) / n;
    /** Angle between grid north and true north at a longitude, radians. */
    const convergence = (lon: number) => n * ((((lon - lov) % 360) + 540) % 360 - 180) * DEG;
    const project = (lat: number, lon: number): [number, number] => {
      const rho = (radius * f) / Math.tan(Math.PI / 4 + (lat * DEG) / 2) ** n;
      return [rho * Math.sin(convergence(lon)), -rho * Math.cos(convergence(lon))];
    };
    const [x0, y0] = project(la1, lo1);
    return {
      nx,
      ny,
      indexOf(lat, lon) {
        const [x, y] = project(lat, lon);
        return index(Math.round((x - x0) / dx), Math.round((y - y0) / dy));
      },
      toTrue(u, v, lon) {
        if (!gridRelative) return [u, v];
        const a = convergence(lon);
        return [u * Math.cos(a) + v * Math.sin(a), v * Math.cos(a) - u * Math.sin(a)];
      },
    };
  }
  throw new Error(`Unsupported GRIB grid ${template}`);
}

function unpack(
  view: DataView,
  at: number,
  size: number,
  p: { count: number; reference: number; binary: number; decimal: number; bits: number },
  points: number,
  bitmapAt: number | null,
): Float64Array {
  if (p.bits > 32 || p.count * p.bits > size * 8) throw new Error('GRIB data too short');
  if (bitmapAt === null && p.count !== points) throw new Error('GRIB point count mismatch');
  const values = new Float64Array(points).fill(NaN);
  const scale = 2 ** p.binary;
  const divide = 10 ** p.decimal;
  let bit = 0;
  for (let i = 0; i < points; i++) {
    if (bitmapAt !== null && !((view.getUint8(bitmapAt + (i >> 3)) >> (7 - (i & 7))) & 1)) continue;
    let raw = 0;
    for (let b = 0; b < p.bits; b++, bit++) raw = raw * 2 + ((view.getUint8(at + (bit >> 3)) >> (7 - (bit & 7))) & 1);
    values[i] = (p.reference + raw * scale) / divide;
  }
  return values;
}
