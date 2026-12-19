import { DEFAULTS, LIMITS, PRESETS, type Category } from '../data/aircraft.ts';
import { siteLabel, TERRAIN_FAILED, type Plan } from '../planner.ts';
import { RANGES, RING_MAX_FT, RING_MIN_FT, RING_STEPS, WIND_ERRORS, type AppState, type SiteState } from '../state.ts';
import { ft, h, numberField, selectField, type Field } from './dom.ts';

export interface PanelActions {
  changed(): void;
  remove(id: string): void;
  retryElevation(id: string): void;
  retryTerrain(): void;
  show(id: string): void;
  fit(): void;
}

export interface Panel {
  el: HTMLElement;
  sync(plan: Plan): void;
}

const heading = (text: string) => h('h2', {}, text);

export function aircraftPanel(state: AppState, act: PanelActions): Panel {
  const craft = () => state.aircraft;
  const editable = () => craft()?.id === 'custom' || craft()?.id.startsWith('my-') === true;

  /** Moves margin and reaction height to the new category's defaults, unless the pilot has changed them. */
  function adoptDefaults(from: Category, to: Category): void {
    if (from === to) return;
    if (state.marginPct === DEFAULTS[from].marginPct) state.marginPct = DEFAULTS[to].marginPct;
    if (state.reactionFt === DEFAULTS[from].reactionFt) state.reactionFt = DEFAULTS[to].reactionFt;
  }

  const groups: [string, () => { id: string; name: string }[]][] = [
    ['My aircraft', () => state.myAircraft],
    ['Airplanes', () => PRESETS.filter((a) => a.category === 'airplane')],
    ['Gliders', () => PRESETS.filter((a) => a.category === 'glider')],
  ];
  const select = h('select', {
    attrs: { id: 'aircraft' },
    on: {
      change: () => {
        const before = craft()?.category ?? 'airplane';
        const preset = [...PRESETS, ...state.myAircraft].find((a) => a.id === select.value);
        if (preset) state.aircraft = { ...preset };
        else if (select.value === 'custom') state.aircraft = { id: 'custom', name: '', category: before, glideRatio: null, bestGlideKt: null };
        else state.aircraft = null;
        adoptDefaults(before, craft()?.category ?? before);
        act.changed();
      },
    },
  });

  const category = selectField<Category>({
    label: 'Type',
    options: () => [
      { value: 'airplane', label: 'Airplane' },
      { value: 'glider', label: 'Glider' },
    ],
    get: () => craft()?.category ?? 'airplane',
    set: (value) => {
      const a = craft();
      if (!a) return;
      adoptDefaults(a.category, value);
      a.category = value;
      const within = (v: number | null, [min, max]: [number, number]) => (v !== null && v >= min && v <= max ? v : null);
      a.glideRatio = within(a.glideRatio, LIMITS[value].glideRatio);
      a.bestGlideKt = within(a.bestGlideKt, LIMITS[value].bestGlideKt);
      act.changed();
    },
  });
  const name = h('input', {
    attrs: { id: 'aircraft-name', type: 'text', maxlength: 60, placeholder: 'e.g. N12345', autocomplete: 'off' },
    on: {
      input: () => {
        if (craft()) craft()!.name = name.value;
        storeMine();
        act.changed();
      },
    },
  });
  const limits = () => LIMITS[craft()?.category ?? 'airplane'];
  const ratio = numberField({
    label: 'Book glide ratio',
    unit: ': 1',
    step: 0.1,
    range: () => limits().glideRatio,
    get: () => craft()?.glideRatio ?? null,
    set: (v) => {
      if (craft()) craft()!.glideRatio = v;
      storeMine();
      act.changed();
    },
    readOnly: () => !editable(),
  });
  const speed = numberField({
    label: 'Best glide speed',
    unit: 'KIAS',
    range: () => limits().bestGlideKt,
    get: () => craft()?.bestGlideKt ?? null,
    set: (v) => {
      if (craft()) craft()!.bestGlideKt = v;
      storeMine();
      act.changed();
    },
    readOnly: () => !editable(),
  });

  /** Keeps a saved aircraft in step with the fields while it is being edited. */
  function storeMine(): void {
    const a = craft();
    const mine = state.myAircraft.find((m) => m.id === a?.id);
    if (mine && a && a.glideRatio !== null && a.bestGlideKt !== null && a.name.trim())
      Object.assign(mine, { name: a.name, category: a.category, glideRatio: a.glideRatio, bestGlideKt: a.bestGlideKt });
  }

  const saveButton = h('button', {
    class: 'button',
    attrs: { type: 'button' },
    on: {
      click: () => {
        const a = craft();
        if (!a || a.glideRatio === null || a.bestGlideKt === null || !a.name.trim()) return;
        const id = `my-${Date.now().toString(36)}`;
        state.myAircraft.push({ id, name: a.name.trim(), category: a.category, glideRatio: a.glideRatio, bestGlideKt: a.bestGlideKt });
        a.id = id;
        act.changed();
      },
    },
  }, 'Save to my aircraft');
  const deleteButton = h('button', {
    class: 'button quiet',
    attrs: { type: 'button' },
    on: {
      click: () => {
        state.myAircraft = state.myAircraft.filter((m) => m.id !== craft()?.id);
        if (craft()) craft()!.id = 'custom';
        act.changed();
      },
    },
  }, 'Remove from my aircraft');

  const custom = h('div', { class: 'stack' }, category.el, h('div', { class: 'field' }, h('label', { attrs: { for: 'aircraft-name' } }, 'Name'), h('div', { class: 'input' }, name)));
  const source = h('div', { class: 'source' });
  const numbers = h('div', { class: 'pair' }, ratio.el, speed.el);
  const buttons = h('div', { class: 'buttons' }, saveButton, deleteButton);

  return {
    el: h('section', { attrs: { id: 'panel-aircraft' } }, heading('Aircraft'),
      h('div', { class: 'field' }, h('label', { attrs: { for: 'aircraft' } }, 'Aircraft'), h('div', { class: 'input' }, select)),
      custom, numbers, source, buttons),
    sync() {
      const a = craft();
      const key = JSON.stringify(state.myAircraft.map((m) => [m.id, m.name]));
      if (select.dataset.key !== key) {
        select.dataset.key = key;
        select.replaceChildren(
          h('option', { attrs: { value: '' } }, 'Choose…'),
          h('option', { attrs: { value: 'custom' } }, 'Enter my own figures'),
          ...groups.flatMap(([label, items]) => (items().length ? [h('optgroup', { attrs: { label } }, ...items().map((x) => h('option', { attrs: { value: x.id } }, x.name)))] : [])),
        );
      }
      select.value = a?.id ?? '';
      custom.hidden = !editable();
      numbers.hidden = !a;
      category.sync();
      if (a) {
        ratio.sync();
        speed.sync();
      }
      if (document.activeElement !== name) name.value = a?.name ?? '';
      saveButton.hidden = a?.id !== 'custom';
      saveButton.disabled = !a?.name.trim() || a.glideRatio === null || a.bestGlideKt === null;
      deleteButton.hidden = !a?.id.startsWith('my-');

      const preset = PRESETS.find((p) => p.id === a?.id);
      source.hidden = !a;
      if (preset?.source) {
        const s = preset.source;
        source.className = 'source';
        source.replaceChildren(
          h('p', {}, h('strong', {}, 'Conditions: '), s.conditions, '.'),
          h('p', {}, h('strong', {}, 'Source: '), s.url ? h('a', { attrs: { href: s.url, target: '_blank', rel: 'noopener' } }, s.document) : s.document, `, ${s.page}. ${s.note ?? ''}`),
          h('p', {}, 'Check these against the handbook for your own airplane.'),
        );
      } else if (preset) {
        source.className = 'source warn';
        source.replaceChildren(h('p', {}, h('strong', {}, 'Unverified figures. '), 'These were not checked against a flight manual. Use your own manual’s numbers.'));
      } else if (a) {
        source.className = 'source';
        source.replaceChildren(h('p', {}, 'Use the handbook’s glide figures for your weight, with flaps and gear as the handbook’s glide procedure says.'));
      }
    },
  };
}

export function sitesPanel(state: AppState, act: PanelActions): Panel {
  const cards = new Map<string, { el: HTMLElement; sync(plan: Plan): void }>();
  const listEl = h('ul', { class: 'sites' });
  const empty = h('p', { class: 'empty' }, 'Tap the map where you could land. Add as many places as you like, then drag a marker to fine-tune it.');
  const fit = h('button', { class: 'button quiet', attrs: { type: 'button' }, on: { click: () => act.fit() } }, 'Show all rings');

  function card(site: SiteState) {
    const name = h('input', {
      class: 'site-name',
      attrs: { type: 'text', maxlength: 60, 'aria-label': 'Site name', autocomplete: 'off' },
      on: {
        input: () => {
          site.name = name.value;
          act.changed();
        },
      },
    });
    name.placeholder = siteLabel({ id: site.id, name: '' });
    const elevation = numberField({
      label: 'Field elevation',
      unit: 'ft MSL',
      range: () => RANGES.elevationFt,
      get: () => site.elevationFt,
      set: (v) => {
        site.elevationFt = v;
        site.elevationFrom = 'pilot';
        act.changed();
      },
      hint: () => {
        if (site.elevationFrom === 'usgs') return 'USGS ground elevation';
        return site.usgsFt === null ? 'Your figure' : `Your figure. USGS says ${ft(site.usgsFt)}.`;
      },
    });
    const status = h('p', { class: 'status' });
    const retry = h('button', { class: 'link', attrs: { type: 'button' }, on: { click: () => act.retryElevation(site.id) } }, 'Look up again');
    const useUsgs = h('button', {
      class: 'link',
      attrs: { type: 'button' },
      on: {
        click: () => {
          site.elevationFt = site.usgsFt;
          site.elevationFrom = 'usgs';
          act.changed();
        },
      },
    }, 'Use USGS figure');
    const retryTerrain = h('button', { class: 'link', attrs: { type: 'button' }, on: { click: () => act.retryTerrain() } }, 'Load terrain again');
    const position = h('p', { class: 'position' });
    const notes = h('div', { class: 'notes', attrs: { role: 'status' } });
    const el = h('li', { class: 'site', attrs: { 'data-site': site.id } },
      h('div', { class: 'site-head' }, name,
        h('button', { class: 'icon', attrs: { type: 'button', 'aria-label': 'Show on map', title: 'Show on map' }, on: { click: () => act.show(site.id) } }, '◎'),
        h('button', { class: 'icon', attrs: { type: 'button', 'aria-label': 'Remove site', title: 'Remove' }, on: { click: () => act.remove(site.id) } }, '×')),
      elevation.el, status, h('div', { class: 'links' }, retry, useUsgs), position, notes, h('div', { class: 'links' }, retryTerrain));
    return {
      el,
      sync(plan: Plan) {
        if (document.activeElement !== name) name.value = site.name;
        elevation.sync();
        elevation.el.classList.toggle('waiting', site.elevationFrom === 'loading');
        status.textContent = site.elevationFrom === 'loading' ? 'Looking up elevation…' : site.elevationFrom === 'failed' ? 'USGS has no elevation here, or didn’t answer. Enter it yourself.' : '';
        status.hidden = status.textContent === '';
        retry.hidden = site.elevationFrom !== 'failed';
        useUsgs.hidden = site.elevationFrom !== 'pilot' || site.usgsFt === null || site.usgsFt === site.elevationFt;
        const arrive = site.elevationFt !== null && state.arrivalAglFt !== null ? ` · arrive at ${ft(site.elevationFt + state.arrivalAglFt)} MSL` : '';
        position.textContent = `${Math.abs(site.lat).toFixed(4)}°${site.lat < 0 ? 'S' : 'N'} ${Math.abs(site.lon).toFixed(4)}°${site.lon < 0 ? 'W' : 'E'}${arrive}`;
        retryTerrain.hidden = !plan.notes.get(site.id)?.includes(TERRAIN_FAILED);
        notes.replaceChildren(...(site.elevationFt === null ? [] : (plan.notes.get(site.id) ?? [])).map((n) => h('p', {}, n)));
      },
    };
  }

  return {
    el: h('section', { attrs: { id: 'panel-sites' } }, heading('Landing sites'), empty, listEl, fit),
    sync(plan) {
      const ids = new Set(state.sites.map((s) => s.id));
      for (const [id, c] of cards) {
        if (!ids.has(id)) {
          c.el.remove();
          cards.delete(id);
        }
      }
      for (const site of state.sites) {
        if (!cards.has(site.id)) {
          const c = card(site);
          cards.set(site.id, c);
          listEl.append(c.el);
        }
        cards.get(site.id)!.sync(plan);
      }
      empty.hidden = state.sites.length > 0;
      fit.hidden = state.sites.length === 0;
    },
  };
}

export function safetyPanel(state: AppState, act: PanelActions): Panel {
  const result = h('p', { class: 'result', attrs: { role: 'status' } });
  const category = () => state.aircraft?.category ?? 'airplane';
  const fields: Field[] = [
    numberField({
      label: 'Reduce book glide ratio by',
      unit: '%',
      range: () => RANGES.marginPct,
      get: () => state.marginPct,
      set: (v) => {
        state.marginPct = v;
        act.changed();
      },
      hint: () => {
        const usual = DEFAULTS[category()].marginPct;
        return (state.marginPct ?? 0) < usual
          ? `Less than the suggested ${usual}%. Little is left for sinking air, an imperfect speed or a tired airframe.`
          : usual < 20 && (state.marginPct ?? 0) < 20
            ? 'A small allowance for an imperfect speed and an airframe that isn’t new. Raise it for sinking air, such as near mountains.'
            : 'Covers sinking air, an imperfect speed and an airframe that isn’t new.';
      },
    }),
    numberField({
      label: 'Arrive above the field at',
      unit: 'ft AGL',
      step: 100,
      range: () => RANGES.arrivalAglFt,
      get: () => state.arrivalAglFt,
      set: (v) => {
        state.arrivalAglFt = v;
        act.changed();
      },
      hint: () => '1,000 ft is a typical pattern height. Add more for time to get into position.',
    }),
    numberField({
      label: 'Height lost before gliding',
      unit: 'ft',
      step: 100,
      range: () => RANGES.reactionFt,
      get: () => state.reactionFt,
      set: (v) => {
        state.reactionFt = v;
        act.changed();
      },
      hint: () => 'Reacting, slowing to best glide and turning towards the field.',
    }),
    numberField({
      label: 'Clear the ground by',
      unit: 'ft',
      step: 100,
      range: () => RANGES.clearanceFt,
      get: () => state.clearanceFt,
      set: (v) => {
        state.clearanceFt = v;
        act.changed();
      },
      hint: () => 'Least height above the ground all the way to the field. It also has to cover trees, towers and wires, which aren’t checked, and up to about 350 ft of a sharp peak that the terrain data can miss.',
    }),
    selectField<'auto' | number>({
      label: 'Allow for wind being wrong by',
      options: () => [{ value: 'auto' as const, label: 'Automatic' }, ...WIND_ERRORS.map((value) => ({ value, label: `${value} kt` }))],
      get: () => state.windError,
      set: (v) => {
        state.windError = v;
        act.changed();
      },
      hint: () => windErrorHint(state),
    }),
  ];
  return {
    el: h('section', { attrs: { id: 'panel-safety' } }, heading('Safety margins'), result, ...fields.map((f) => f.el)),
    sync() {
      fields.forEach((f) => f.sync());
      const a = state.aircraft;
      const known = a && a.glideRatio !== null && state.marginPct !== null;
      result.hidden = !known;
      if (known) {
        const planned = a.glideRatio! * (1 - state.marginPct! / 100);
        result.textContent = `Planning on ${planned.toFixed(1)}:1, not the book’s ${a.glideRatio}:1. In still air that is ${((planned * 1000) / 6076.12).toFixed(1)} NM per 1,000 ft.`;
      }
    },
  };
}

function windErrorHint(state: AppState): string {
  return state.windError === 'auto' ? '5 kt for HRRR or winds you enter, 10 kt for GFS, 15 kt for GFS more than 3 days out. Always applied in the worst direction.' : 'Always applied in the worst direction.';
}

export function ringsPanel(state: AppState, act: PanelActions): Panel {
  const altitudes = () => Array.from({ length: (RING_MAX_FT - RING_MIN_FT) / 500 + 1 }, (_, i) => RING_MIN_FT + i * 500).map((value) => ({ value, label: ft(value) }));
  const fields = [
    selectField<number>({
      label: 'Lowest',
      options: altitudes,
      get: () => state.ringFromFt,
      set: (v) => {
        state.ringFromFt = v;
        state.ringToFt = Math.max(v, state.ringToFt);
        act.changed();
      },
    }),
    selectField<number>({
      label: 'Highest',
      options: altitudes,
      get: () => state.ringToFt,
      set: (v) => {
        state.ringToFt = v;
        state.ringFromFt = Math.min(v, state.ringFromFt);
        act.changed();
      },
    }),
    selectField<number>({
      label: 'Every',
      options: () => RING_STEPS.map((value) => ({ value, label: ft(value) })),
      get: () => state.ringEveryFt,
      set: (v) => {
        state.ringEveryFt = v;
        act.changed();
      },
    }),
  ];
  return {
    el: h('section', { attrs: { id: 'panel-rings' } }, heading('Rings'),
      h('div', { class: 'triple' }, ...fields.map((f) => f.el)),
      h('p', { class: 'hint' }, 'Inside a ring you can glide to at least one site from that altitude (MSL), by this estimate. Notches in a ring are where high ground is in the way. Dashed, shaded areas inside a ring are out of reach.')),
    sync: () => fields.forEach((f) => f.sync()),
  };
}
