import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { RingSet } from '../glide/rings.ts';
import { siteLabel } from '../planner.ts';
import type { BaseLayer, SiteState } from '../state.ts';
import { ft, h } from './dom.ts';

const USGS = 'https://basemap.nationalmap.gov/arcgis/rest/services';
const FAA = 'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer';
const USGS_CREDIT = 'USGS The National Map';

/** Below this zoom a tap is off by miles, so it zooms in instead of placing a site. */
const MIN_PLACING_ZOOM = 10;

const LAYER_NAMES: Record<BaseLayer, string> = { sectional: 'VFR sectional', topo: 'Topographic', satellite: 'Satellite' };
const RAMP = ['#ffd84d', '#ffab2e', '#ff7a3d', '#f4518c', '#c77dff', '#7cc4ff'];

/** Color at a point from 0 (lowest ring) to 1 (highest), blended so no two rings look the same. */
function rampColor(at: number): string {
  const place = at * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(place));
  const channel = (color: string, c: number) => parseInt(color.slice(1 + c * 2, 3 + c * 2), 16);
  const mixed = [0, 1, 2].map((c) => Math.round(channel(RAMP[i]!, c) + (place - i) * (channel(RAMP[i + 1]!, c) - channel(RAMP[i]!, c))));
  return `rgb(${mixed.join()})`;
}

export interface MapCallbacks {
  add(lat: number, lon: number): void;
  moving(id: string): void;
  moved(id: string, lat: number, lon: number): void;
  select(id: string): void;
  zoomedInstead(): void;
  view(lat: number, lon: number, zoom: number): void;
  layer(layer: BaseLayer): void;
}

export function createMap(el: HTMLElement, start: { lat: number; lon: number; zoom: number }, layer: BaseLayer, on: MapCallbacks) {
  const map = L.map(el, { preferCanvas: true, zoomControl: false, minZoom: 3, maxZoom: 16, worldCopyJump: true }).setView([start.lat, start.lon], start.zoom);
  L.control.zoom({ position: 'topright' }).addTo(map);
  addNauticalScale(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

  const usgs = (service: string, options: L.TileLayerOptions = {}) =>
    L.tileLayer(`${USGS}/${service}/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 16, maxZoom: 16, attribution: USGS_CREDIT, ...options });
  const sectional = L.tileLayer(`${FAA}/tile/{z}/{y}/{x}`, { minZoom: 8, maxNativeZoom: 12, maxZoom: 16, attribution: 'FAA' });
  const layers: Record<BaseLayer, L.Layer> = {
    sectional: L.layerGroup([usgs('USGSTopo', { maxZoom: 7 }), sectional]),
    topo: usgs('USGSTopo'),
    satellite: usgs('USGSImageryOnly'),
  };
  layers[layer].addTo(map);
  L.control
    .layers(Object.fromEntries(Object.entries(layers).map(([k, v]) => [LAYER_NAMES[k as BaseLayer], v])), undefined, { position: 'topright' })
    .addTo(map);
  map.on('baselayerchange', (e) => {
    const found = Object.entries(layers).find(([, v]) => v === e.layer);
    if (found) on.layer(found[0] as BaseLayer);
  });

  map.on('click', (e: L.LeafletMouseEvent) => {
    if (map.getZoom() < MIN_PLACING_ZOOM) {
      map.setView(e.latlng, MIN_PLACING_ZOOM + 1);
      on.zoomedInstead();
    } else {
      const p = e.latlng.wrap();
      on.add(p.lat, p.lng);
    }
  });
  map.on('moveend', () => {
    const c = map.getCenter().wrap();
    on.view(c.lat, c.lng, map.getZoom());
  });

  const ringLayer = L.layerGroup().addTo(map);
  const labelLayer = L.layerGroup().addTo(map);
  let labels: { text: string; color: string; at: L.LatLng; side: 'above' | 'below' }[] = [];
  map.on('zoomend', placeLabels);
  const markers = new Map<string, { marker: L.Marker; label: HTMLElement }>();

  function drawRings(rings: RingSet | null): void {
    ringLayer.clearLayers();
    labels = [];
    if (!rings) return placeLabels();
    const count = rings.merged.length;
    // Highest first, so the lower, smaller rings end up on top.
    for (let i = count - 1; i >= 0; i--) {
      const { altitudeFt, area } = rings.merged[i]!;
      const color = rampColor(count > 1 ? i / (count - 1) : 0);
      for (const polygon of area) {
        polygon.forEach((ring, k) => {
          const isHole = k > 0;
          const points = ring.map(([lon, lat]) => L.latLng(lat, lon));
          const dash = isHole ? '4 7' : undefined;
          L.polygon(points, { color: '#060d18', weight: 6, opacity: 0.6, fill: isHole, fillColor: '#060d18', fillOpacity: 0.25, interactive: false }).addTo(ringLayer);
          L.polygon(points, { color, weight: 3, opacity: 1, fill: false, dashArray: dash, interactive: false }).addTo(ringLayer);
          label(isHole ? `No reach at ${ft(altitudeFt)}` : ft(altitudeFt), points, color, isHole);
        });
      }
    }
    placeLabels();
  }

  function label(text: string, points: L.LatLng[], color: string, northOnly: boolean): void {
    let north = points[0]!;
    let south = points[0]!;
    for (const p of points) {
      if (p.lat > north.lat) north = p;
      if (p.lat < south.lat) south = p;
    }
    labels.push({ text, color, at: north, side: 'above' });
    if (!northOnly) labels.push({ text, color, at: south, side: 'below' });
  }

  /** Outer rings were added first and win; a label that would cover another is left out until you zoom in. */
  function placeLabels(): void {
    labelLayer.clearLayers();
    const taken: L.Point[] = [];
    for (const { text, color, at, side } of labels) {
      const p = map.project(at, map.getZoom()).add([0, side === 'above' ? -11 : 11]);
      if (taken.some((q) => Math.abs(q.x - p.x) < 76 && Math.abs(q.y - p.y) < 21)) continue;
      taken.push(p);
      // Just outside the ring, so they clear the marker when a ring is tiny.
      const tag = h('span', { class: side }, text);
      tag.style.color = color;
      L.marker(at, { icon: L.divIcon({ className: 'ring-label', html: tag, iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(labelLayer);
    }
  }

  function drawSites(sites: readonly SiteState[], troubled: ReadonlySet<string>): void {
    const ids = new Set(sites.map((s) => s.id));
    for (const [id, { marker }] of markers) {
      if (!ids.has(id)) {
        marker.remove();
        markers.delete(id);
      }
    }
    for (const site of sites) {
      let entry = markers.get(site.id);
      if (!entry) {
        const name = h('span', { class: 'pin-name' });
        const icon = h('span', { class: 'pin' }, h('span', { class: 'pin-dot' }), name);
        const marker = L.marker([site.lat, site.lon], {
          icon: L.divIcon({ className: 'pin-wrap', html: icon, iconSize: [28, 28], iconAnchor: [14, 14] }),
          draggable: true,
          autoPan: true,
          zIndexOffset: 1000,
        });
        marker.on('dragstart', () => on.moving(site.id));
        marker.on('dragend', () => {
          const p = marker.getLatLng().wrap();
          on.moved(site.id, p.lat, p.lng);
        });
        marker.on('click', () => on.select(site.id));
        marker.addTo(map);
        entry = { marker, label: name };
        markers.set(site.id, entry);
      }
      const text = siteLabel(site);
      if (entry.label.textContent !== text) entry.label.textContent = text;
      const root = entry.marker.getElement();
      root?.classList.toggle('trouble', troubled.has(site.id));
      root?.setAttribute('aria-label', `${text}. Drag to move.`);
      const at = entry.marker.getLatLng();
      if (at.lat !== site.lat || at.lng !== site.lon) entry.marker.setLatLng([site.lat, site.lon]);
    }
  }

  function fit(rings: RingSet | null, sites: readonly SiteState[]): void {
    const bounds = L.latLngBounds(sites.map((s) => [s.lat, s.lon] as [number, number]));
    for (const { area } of rings?.merged ?? []) for (const p of area) for (const [lon, lat] of p[0]!) bounds.extend([lat, lon]);
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 12 });
  }

  void showChartDate(map);
  return {
    drawRings,
    drawSites,
    fit,
    goTo: (site: SiteState) => map.setView([site.lat, site.lon], Math.max(map.getZoom(), 12)),
    resized: () => map.invalidateSize(),
  };
}

/** Leaflet's own scale bar is in statute miles. */
function addNauticalScale(map: L.Map): void {
  const bar = h('div', { class: 'nm-scale' });
  const control = new L.Control({ position: 'bottomright' });
  control.onAdd = () => bar;
  control.addTo(map);
  const update = () => {
    const y = map.getSize().y / 2;
    const nm = map.distance(map.containerPointToLatLng([0, y]), map.containerPointToLatLng([100, y])) / 1852;
    const unit = 10 ** Math.floor(Math.log10(nm));
    const size = [5, 2, 1].map((n) => n * unit).find((n) => n <= nm)!;
    bar.style.width = `${(100 * size) / nm}px`;
    bar.textContent = `${size < 1 ? size.toFixed(1) : size} NM`;
  };
  map.on('moveend resize', update);
  update();
}

/** Shows how old the FAA says its chart tiles are. The charts are on a 56-day cycle. */
async function showChartDate(map: L.Map): Promise<void> {
  let text = 'Sectional date unknown';
  try {
    const response = await fetch(`${FAA}?f=json`, { signal: AbortSignal.timeout(10_000) });
    const meta = (await response.json()) as { documentInfo?: Record<string, string> };
    const subject = Object.entries(meta.documentInfo ?? {}).find(([k]) => k.toLowerCase() === 'subject')?.[1] ?? '';
    const match = /(\d{2})-(\d{2})-(\d{4})/.exec(subject);
    if (match) {
      const days = (Date.now() - Date.UTC(+match[3]!, +match[1]! - 1, +match[2]!)) / 86_400_000;
      text = `Sectional dated ${match[3]}-${match[1]}-${match[2]}${days > 56 ? ', may be out of date' : ''}`;
    }
  } catch {
    // Keep the "unknown" wording.
  }
  map.attributionControl.addAttribution(text);
}
