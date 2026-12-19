import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles.css';
import { inCoverage } from './data/coverage.ts';
import { lookUpElevation } from './data/elevation.ts';
import { TerrainStore } from './data/terrain.ts';
import { timeProblem, WindStore } from './data/winds.ts';
import { makePlan, type Plan } from './planner.ts';
import { clearSaved, load, MAX_SITES, save, type SiteState } from './state.ts';
import { h } from './ui/dom.ts';
import { createMap } from './ui/map.ts';
import { aircraftPanel, ringsPanel, safetyPanel, sitesPanel, type PanelActions } from './ui/panels.ts';
import { localText, nextFullHour } from './ui/time.ts';
import { siteWind, windPanel, type WindActions } from './ui/windPanel.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const state = load();
let plan: Plan = { blockers: [], notes: new Map(), rings: null };
let forgetting = false;
let message = '';
let messageTimer = 0;
let frame = 0;
const winds = new WindStore(() => changed());
const terrain = new TerrainStore(() => changed());
let terrainWanted: { place: SiteState; nm: number }[] = [];

// ---------- Landing sites ----------

async function findElevation(site: SiteState): Promise<void> {
  const { lat, lon } = site;
  site.elevationFt = null;
  site.usgsFt = null;
  site.elevationFrom = 'loading';
  changed();
  const found = await lookUpElevation(lat, lon);
  // Ignore the answer if the site was moved, or the pilot typed a figure, while we waited.
  if (site.lat !== lat || site.lon !== lon) return;
  site.usgsFt = found;
  if (site.elevationFrom === 'loading') {
    site.elevationFt = found;
    site.elevationFrom = found === null ? 'failed' : 'usgs';
  }
  changed();
}

function addSite(lat: number, lon: number): void {
  if (!inCoverage(lat, lon)) return say('That’s outside the area covered. This planner works in the US only.');
  if (state.sites.length >= MAX_SITES) return say(`You can have up to ${MAX_SITES} sites.`);
  const id = `s${Math.max(0, ...state.sites.map((s) => Number(s.id.slice(1)))) + 1}`;
  const site: SiteState = { id, name: '', lat, lon, elevationFt: null, elevationFrom: 'loading', usgsFt: null };
  state.sites.push(site);
  void findElevation(site);
}

const dragging = new Set<string>();
const site = (id: string) => state.sites.find((s) => s.id === id);

// ---------- Map ----------

const map = createMap($('map'), state.view, state.baseLayer, {
  add: addSite,
  zoomedInstead: () => say('Zoomed in so you can place it accurately. Tap again to add a site.'),
  moving(id) {
    const s = site(id);
    if (!s) return;
    dragging.add(id);
    s.elevationFt = null;
    s.elevationFrom = 'loading';
    changed();
  },
  moved(id, lat, lon) {
    dragging.delete(id);
    const s = site(id);
    if (!s) return;
    if (inCoverage(lat, lon)) [s.lat, s.lon] = [lat, lon];
    else say('That’s outside the area covered, so the site went back to where it was.');
    void findElevation(s);
  },
  select(id) {
    openTab('sites');
    document.querySelector(`[data-site="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  },
  view(lat, lon, zoom) {
    state.view = { lat, lon, zoom };
    persist();
  },
  layer(layer) {
    state.baseLayer = layer;
    persist();
  },
});

// ---------- Panels ----------

const actions: PanelActions & WindActions = {
  changed,
  remove(id) {
    state.sites = state.sites.filter((s) => s.id !== id);
    changed();
  },
  retryElevation(id) {
    const s = site(id);
    if (s) void findElevation(s);
  },
  show(id) {
    const s = site(id);
    if (!s) return;
    closeSheet();
    map.goTo(s);
  },
  fit() {
    closeSheet();
    map.fit(plan.rings, state.sites);
  },
  forecastFor: (s) => (state.plannedTime === null ? { state: 'loading' } : winds.get(s, state.plannedTime)),
  retryTerrain() {
    terrain.load(terrainWanted, true);
    changed();
  },
  retryWinds() {
    loadWinds(true);
    changed();
  },
};

const tabs = [
  { id: 'aircraft', label: 'Aircraft', panel: aircraftPanel(state, actions) },
  { id: 'sites', label: 'Sites', panel: sitesPanel(state, actions) },
  { id: 'winds', label: 'Winds', panel: windPanel(state, actions) },
  { id: 'safety', label: 'Margins', panel: safetyPanel(state, actions) },
  { id: 'rings', label: 'Rings', panel: ringsPanel(state, actions) },
];

const sheet = $('sheet');
const tabButtons = new Map(
  tabs.map((t) => [
    t.id,
    h('button', {
      attrs: { type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-controls': `panel-${t.id}` },
      on: { click: () => (sheet.classList.contains('open') && sheet.dataset.tab === t.id ? closeSheet() : openTab(t.id)) },
    }, t.label),
  ]),
);
$('tabs').append(...tabButtons.values());
$('panels').append(...tabs.map((t) => t.panel.el), footer());

function openTab(id: string): void {
  sheet.dataset.tab = id;
  sheet.classList.add('open');
  for (const [key, button] of tabButtons) button.setAttribute('aria-selected', String(key === id));
  for (const t of tabs) t.panel.el.classList.toggle('current', t.id === id);
}

/** Only matters on phones, where the panels cover part of the map. */
function closeSheet(): void {
  sheet.classList.remove('open');
  for (const button of tabButtons.values()) button.setAttribute('aria-selected', 'false');
}

function footer(): HTMLElement {
  const link = (href: string, text: string) => h('a', { attrs: href.startsWith('http') ? { href, target: '_blank', rel: 'noopener' } : { href } }, text);
  const forget = h('button', {
    class: 'link',
    attrs: { type: 'button' },
    on: {
      click: () => {
        if (!confirm('Delete your saved sites, aircraft and settings from this browser?')) return;
        forgetting = true;
        clearSaved();
        location.reload();
      },
    },
  }, 'Delete my saved data');
  return h('footer', {},
    h('p', {}, link('/guide.html', 'Guide'), link('/faq.html', 'FAQ'), link('/disclaimer.html', 'Disclaimer'), link('/terms.html', 'Terms'), link('/privacy.html', 'Privacy')),
    h('p', {}, link('https://flywithalejandro.com/#contact', 'Contact'), link('https://github.com/AlexCodeGlider/gliderFlightPlanner', 'Source code'), link('https://www.buymeacoffee.com/alexcodeglider', 'Buy me a coffee')),
    h('p', {}, forget));
}

// ---------- Update cycle ----------

function persist(): void {
  if (!forgetting) save(state);
}

/** Call after any change. Rings are recalculated once per animation frame at most. */
function changed(): void {
  persist();
  if (!frame) frame = requestAnimationFrame(update);
}

let loadTimer = 0;

/** Waits briefly, so typing a time or dragging a marker doesn't send a request for every step. */
function scheduleLoads(): void {
  clearTimeout(loadTimer);
  loadTimer = window.setTimeout(() => {
    loadWinds(false);
    terrain.load(terrainWanted);
  }, 400);
}

function loadWinds(retry: boolean): void {
  if (state.windMode !== 'forecast' || state.plannedTime === null || timeProblem(state.plannedTime, Date.now())) return;
  // Sites being dragged have no settled position yet.
  winds.load(state.sites.filter((s) => !dragging.has(s.id)), state.plannedTime, retry);
}

function update(): void {
  frame = 0;
  scheduleLoads();
  terrainWanted = [];
  plan = makePlan(
    state,
    (s) => siteWind(state, actions.forecastFor(s), Date.now()),
    (s, nm) => {
      terrainWanted.push({ place: s, nm });
      return terrain.get(s, nm);
    },
  );
  map.drawRings(plan.rings);
  map.drawSites(state.sites, new Set(plan.notes.keys()));
  tabs.forEach((t) => t.panel.sync(plan));
  showStatus();
}

function say(text: string): void {
  message = text;
  showStatus();
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => {
    message = '';
    showStatus();
  }, 6000);
}

function showStatus(): void {
  const el = $('status');
  const troubled = plan.notes.size;
  const lines: Node[] = [];
  if (message) lines.push(h('p', { class: 'message' }, message));
  if (plan.blockers.length) lines.push(h('p', {}, h('strong', {}, 'No rings yet')), h('ul', {}, ...plan.blockers.map((b) => h('li', {}, b))));
  else if (troubled && [...plan.notes.values()].flat().every((n) => n.endsWith('…'))) lines.push(h('p', {}, [...plan.notes.values()][0]![0]!));
  else if (troubled) lines.push(h('p', {}, `${troubled === 1 ? '1 site needs' : `${troubled} sites need`} attention. See Sites.`));
  el.replaceChildren(...lines);
  el.hidden = lines.length === 0;
}

// ---------- First visit ----------

const ACCEPTED = 'engine-out-glide-planner-accepted';
/** Raise this when the warnings change, so everyone reads them again. */
const ACCEPTED_VERSION = '2';

function welcome(): void {
  try {
    if (localStorage.getItem(ACCEPTED) === ACCEPTED_VERSION) return;
  } catch {
    // Storage blocked: ask every time.
  }
  const dialog = $<HTMLDialogElement>('welcome');
  const agree = $<HTMLInputElement>('agree');
  const start = $<HTMLButtonElement>('start');
  agree.addEventListener('change', () => (start.disabled = !agree.checked));
  dialog.addEventListener('cancel', (e) => e.preventDefault());
  dialog.addEventListener('close', () => {
    if (!agree.checked) return dialog.showModal();
    try {
      localStorage.setItem(ACCEPTED, ACCEPTED_VERSION);
    } catch {
      // Asked again next time
    }
  });
  dialog.showModal();
}

openTab(state.aircraft ? 'sites' : 'aircraft');
if (matchMedia('(max-width: 900px)').matches && state.aircraft) closeSheet();
new ResizeObserver(() => map.resized()).observe($('map'));
if (state.plannedTime === null || timeProblem(state.plannedTime, Date.now())) {
  const had = state.plannedTime !== null;
  state.plannedTime = nextFullHour(Date.now());
  if (had) say(`Your saved time had passed. It’s now set to ${localText(state.plannedTime)}.`);
}
// Notices when the planned time passes or the winds get old while the page stays open.
setInterval(changed, 60_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) changed();
});
update();
for (const s of state.sites) if (s.elevationFrom === 'loading') void findElevation(s);
welcome();
