/** Turns the USGS elevation service's TIFF into ground heights, refusing anything it can't vouch for. */
const FT_PER_M = 1 / 0.3048;
/** Highest ground the service covers is about 6,190 m; the lowest US ground is -86 m, and some sea floor is deeper. */
const MAX_M = 6300;
const MIN_M = -500;
const SEA_EDGE_M = 10;

const ImageWidth = 256;
const ImageLength = 257;
const BitsPerSample = 258;
const Compression = 259;
const SamplesPerPixel = 277;
const TileWidth = 322;
const TileLength = 323;
const TileOffsets = 324;
const TileByteCounts = 325;
const SampleFormat = 339;
const ModelPixelScale = 33550;
const ModelTiepoint = 33922;

export interface ElevationImage {
  width: number;
  height: number;
  metres: Int16Array;
  /** 1 where the service sent nothing. */
  missing: Uint8Array;
  /** Where the file itself says it is, in degrees. The service may move or widen the box it was asked for. */
  west: number;
  north: number;
  lonStep: number;
  latStep: number;
}

/** Reads an uncompressed, tiled, 16-bit signed GeoTIFF in longitude and latitude. */
export function readTiff(file: ArrayBuffer): ElevationImage {
  const view = new DataView(file);
  const order = file.byteLength > 8 ? view.getUint16(0) : 0;
  const little = order === 0x4949;
  if ((!little && order !== 0x4d4d) || view.getUint16(2, little) !== 42) throw new Error('Not a TIFF');
  const tags = new Map<number, number[]>();
  const start = view.getUint32(4, little);
  const entries = view.getUint16(start, little);
  for (let i = 0; i < entries; i++) {
    const at = start + 2 + i * 12;
    const type = view.getUint16(at + 2, little);
    const count = view.getUint32(at + 4, little);
    const size = { 3: 2, 4: 4, 12: 8 }[type];
    if (!size) continue; // Text and other tags that don't matter here
    const from = count * size <= 4 ? at + 8 : view.getUint32(at + 8, little);
    if (from + count * size > file.byteLength) throw new Error('TIFF is cut short');
    tags.set(view.getUint16(at, little), Array.from({ length: count }, (_, k) => {
      const value = from + k * size;
      return type === 3 ? view.getUint16(value, little) : type === 4 ? view.getUint32(value, little) : view.getFloat64(value, little);
    }));
  }
  const one = (tag: number, fallback?: number): number => {
    const value = tags.get(tag)?.[0] ?? fallback;
    if (value === undefined) throw new Error(`TIFF tag ${tag} is missing`);
    return value;
  };
  if (one(BitsPerSample) !== 16 || one(SampleFormat) !== 2 || one(Compression, 1) !== 1 || one(SamplesPerPixel, 1) !== 1) throw new Error('Unexpected TIFF format');

  const width = one(ImageWidth);
  const height = one(ImageLength);
  const tileWidth = one(TileWidth);
  const tileHeight = one(TileLength);
  const offsets = tags.get(TileOffsets) ?? [];
  const sizes = tags.get(TileByteCounts) ?? [];
  const across = Math.ceil(width / tileWidth);
  if (!(width > 0 && height > 0 && width * height <= 16e6) || offsets.length !== across * Math.ceil(height / tileHeight) || sizes.length !== offsets.length) throw new Error('Unexpected TIFF layout');

  const scale = tags.get(ModelPixelScale) ?? [];
  const tie = tags.get(ModelTiepoint) ?? [];
  const [lonStep = 0, latStep = 0] = scale;
  const [column, row, , west, north] = tie;
  if (!(lonStep > 0 && latStep > 0) || column !== 0 || row !== 0 || west === undefined || north === undefined || Math.abs(west) > 180 || Math.abs(north) > 90) throw new Error('TIFF has no usable position');

  const metres = new Int16Array(width * height);
  const missing = new Uint8Array(width * height);
  offsets.forEach((offset, k) => {
    const left = (k % across) * tileWidth;
    const top = Math.floor(k / across) * tileHeight;
    const absent = offset === 0 || sizes[k] === 0;
    if (!absent && (sizes[k]! < tileWidth * tileHeight * 2 || offset + sizes[k]! > file.byteLength)) throw new Error('TIFF is cut short');
    for (let y = 0; y < tileHeight && top + y < height; y++)
      for (let x = 0; x < tileWidth && left + x < width; x++) {
        const to = (top + y) * width + left + x;
        if (absent) missing[to] = 1;
        else metres[to] = view.getInt16(offset + (y * tileWidth + x) * 2, little);
      }
  });
  return { width, height, metres, missing, west, north, lonStep, latStep };
}

/**
 * Ground heights in feet MSL, rounded up.
 *
 * The service leaves out areas of open sea. They count as sea level only if everything around the gap is at
 * sea level too; a gap next to higher ground could hide a mountain, so that throws. Ground or sea floor below
 * sea level counts as 0, which can only make rings smaller.
 */
export function groundFt({ width, metres, missing }: Pick<ElevationImage, 'width' | 'metres' | 'missing'>): Int16Array {
  const out = new Int16Array(metres.length);
  const size = metres.length;
  let gaps = 0;
  for (let i = 0; i < size; i++) {
    if (missing[i]) {
      gaps++;
      const x = i % width;
      const beside = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
      for (const j of beside) if (j >= 0 && j < size && !missing[j] && metres[j]! > SEA_EDGE_M) throw new Error('Terrain data has a gap over land');
      continue;
    }
    const m = metres[i]!;
    if (m < MIN_M || m > MAX_M) throw new Error('Terrain data has impossible values');
    // The service rounds to whole metres, so allow for one more.
    out[i] = Math.max(0, Math.ceil((m + 1) * FT_PER_M));
  }
  if (gaps === size) throw new Error('No terrain data here');
  return out;
}
