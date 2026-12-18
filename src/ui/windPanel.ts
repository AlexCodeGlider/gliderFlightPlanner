import { forecastErrorKt, timeProblem, type ForecastResult } from '../data/winds.ts';
import { siteLabel, type SiteWind } from '../planner.ts';
import { RANGES, type AppState, type ManualWind, type SiteState } from '../state.ts';
import { h, numberField, selectField, type Field } from './dom.ts';
import type { Panel, PanelActions } from './panels.ts';
import { fromInput, localText, toInput, zoneName, zuluText } from './time.ts';

export const MANUAL_ERROR_KT = 5;

export function manualWind(state: AppState): SiteWind {
  if (state.manualWind.length === 0) return { problem: 'Enter the wind. For calm, add a row with 0 kt.' };
  const levels = state.manualWind.flatMap((w) =>
    w.altFt === null || w.dirTrue === null || w.speedKt === null ? [] : [{ altFt: w.altFt, dirTrue: w.dirTrue, speedKt: w.speedKt }],
  );
  if (levels.length !== state.manualWind.length) return { problem: 'Complete every wind row.' };
  if (new Set(levels.map((l) => l.altFt)).size !== levels.length) return { problem: 'Two wind rows have the same altitude.' };
  return { levels: levels.sort((a, b) => a.altFt - b.altFt), defaultErrorKt: MANUAL_ERROR_KT };
}

export function manualWindTable(state: AppState, act: PanelActions): { el: HTMLElement; sync(): void } {
  const rows = new Map<ManualWind, { el: HTMLElement; fields: Field[] }>();
  const body = h('div', { class: 'wind-rows' });
  const add = h('button', {
    class: 'button quiet',
    attrs: { type: 'button' },
    on: {
      click: () => {
        const top = Math.max(-3000, ...state.manualWind.map((w) => w.altFt ?? 0));
        state.manualWind.push({ altFt: Math.min(30_000, top + 3000), dirTrue: null, speedKt: null });
        act.changed();
      },
    },
  }, 'Add wind level');

  function row(wind: ManualWind) {
    const field = (key: keyof ManualWind, label: string, unit: string, range: readonly [number, number], step: number) =>
      numberField({
        label, unit, step, compact: true,
        range: () => range,
        get: () => wind[key],
        set: (v) => {
          wind[key] = v;
          act.changed();
        },
      });
    const fields = [
      field('altFt', 'Altitude', 'ft MSL', RANGES.windAltFt, 500),
      field('dirTrue', 'From', '°T', RANGES.windDir, 10),
      field('speedKt', 'Speed', 'kt', RANGES.windSpeed, 1),
    ];
    const remove = h('button', {
      class: 'icon',
      attrs: { type: 'button', 'aria-label': 'Remove wind level', title: 'Remove' },
      on: {
        click: () => {
          state.manualWind = state.manualWind.filter((w) => w !== wind);
          act.changed();
        },
      },
    }, '×');
    return { el: h('div', { class: 'wind-row' }, ...fields.map((f) => f.el), remove), fields };
  }

  return {
    el: h('div', { class: 'stack' }, body, add,
      h('p', { class: 'hint' }, 'Directions are true, as in forecasts. A runway or ATIS wind is magnetic. Wind is blended between rows, and the top and bottom rows carry on beyond the table. Used for every site.')),
    sync() {
      for (const [wind, r] of rows) {
        if (!state.manualWind.includes(wind)) {
          r.el.remove();
          rows.delete(wind);
        }
      }
      for (const wind of state.manualWind) {
        if (!rows.has(wind)) {
          const r = row(wind);
          rows.set(wind, r);
          body.append(r.el);
        }
        rows.get(wind)!.fields.forEach((f) => f.sync());
      }
      add.disabled = state.manualWind.length >= 12;
    },
  };
}

export interface WindActions extends PanelActions {
  forecastFor(site: SiteState): ForecastResult;
  retryWinds(): void;
}

/** Wind for one site from whichever source the pilot chose, or the reason there isn't any. */
export function siteWind(state: AppState, forecast: ForecastResult, now: number): SiteWind {
  if (state.windMode === 'manual') return manualWind(state);
  const problem = state.plannedTime === null ? 'Pick a date and time.' : timeProblem(state.plannedTime, now);
  if (problem) return { problem };
  if (forecast.state === 'loading') return { problem: 'Loading forecast winds…', busy: true };
  if (forecast.state === 'failed') return { problem: forecast.problem };
  return { levels: forecast.forecast.point.levels, defaultErrorKt: forecastErrorKt(forecast.forecast) };
}

export function windPanel(state: AppState, act: WindActions): Panel {
  const table = manualWindTable(state, act);
  let zulu = false;
  let shownSite = '';

  const mode = selectField<'forecast' | 'manual'>({
    label: 'Use',
    options: () => [
      { value: 'forecast', label: 'Forecast winds (NOAA)' },
      { value: 'manual', label: 'Winds I enter' },
    ],
    get: () => state.windMode,
    set: (v) => {
      state.windMode = v;
      act.changed();
    },
  });

  const when = h('input', {
    attrs: { id: 'when', type: 'datetime-local', 'aria-describedby': 'when-text' },
    on: {
      input: () => {
        state.plannedTime = fromInput(when.value, zulu);
        act.changed();
      },
    },
  });
  const zone = h('select', {
    attrs: { id: 'zone', 'aria-label': 'Time zone for the date and time' },
    on: {
      change: () => {
        zulu = zone.value === 'zulu';
        if (state.plannedTime !== null) when.value = toInput(state.plannedTime, zulu);
        act.changed();
      },
    },
  }, h('option', { attrs: { value: 'local' } }, 'Local'), h('option', { attrs: { value: 'zulu' } }, 'Zulu'));
  const whenText = h('p', { class: 'when-text', attrs: { id: 'when-text' } });

  const problem = h('p', { class: 'problem', attrs: { role: 'status' } });
  const retry = h('button', { class: 'button quiet', attrs: { type: 'button' }, on: { click: () => act.retryWinds() } }, 'Try again');
  const sitePick = h('select', {
    attrs: { id: 'wind-site' },
    on: {
      change: () => {
        shownSite = sitePick.value;
        showForecast();
      },
    },
  });
  const sitePickField = h('div', { class: 'field' }, h('label', { attrs: { for: 'wind-site' } }, 'Winds over'), h('div', { class: 'input' }, sitePick));
  const details = h('div', { class: 'forecast' });
  const forecast = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', { attrs: { for: 'when' } }, 'When you’ll be flying'), h('div', { class: 'input when' }, when, zone), whenText),
    problem, retry, sitePickField, details);

  function showForecast(): void {
    const sites = state.sites;
    if (!sites.some((s) => s.id === shownSite)) shownSite = sites[0]?.id ?? '';
    const key = sites.map((s) => `${s.id}|${siteLabel(s)}`).join('\n');
    if (sitePick.dataset.key !== key) {
      sitePick.dataset.key = key;
      sitePick.replaceChildren(...sites.map((s) => h('option', { attrs: { value: s.id } }, siteLabel(s))));
    }
    sitePick.value = shownSite;
    sitePickField.hidden = sites.length < 2;

    const site = sites.find((s) => s.id === shownSite);
    const blocked = state.plannedTime === null ? 'Pick a date and time.' : timeProblem(state.plannedTime, Date.now());
    const results = sites.map((s) => act.forecastFor(s));
    const failed = results.find((r) => r.state === 'failed');
    const text = blocked ?? (failed?.state === 'failed' ? failed.problem : results.some((r) => r.state === 'loading') ? 'Loading forecast winds…' : sites.length === 0 ? 'Winds load when you add a landing site.' : '');
    problem.textContent = text;
    problem.hidden = text === '';
    problem.classList.toggle('bad', blocked !== null || failed !== undefined);
    retry.hidden = blocked !== null || !failed;

    const result = site && !blocked ? act.forecastFor(site) : undefined;
    if (result?.state !== 'ready') {
      details.replaceChildren();
      return;
    }
    const f = result.forecast;
    const top = f.point.levels.findIndex((l) => l.altFt > state.ringToFt);
    const rows = f.point.levels.slice(0, top === -1 ? undefined : top + 1).reverse();
    details.replaceChildren(
      ...(f.fallback ? [h('p', { class: 'problem bad' }, 'NOAA’s detailed model (HRRR) wasn’t available, so this uses the coarser GFS.')] : []),
      h('table', {},
        h('caption', {}, `${f.model === 'HRRR' ? 'HRRR, 3 km grid' : 'GFS, about 15 NM grid'}. Run ${zuluText(Date.parse(f.run))}, valid ${zuluText(Date.parse(f.valid))}.`),
        h('thead', {}, h('tr', {}, ...['ft MSL', 'From °T', 'kt', '°C'].map((t) => h('th', { attrs: { scope: 'col' } }, t)))),
        h('tbody', {}, ...rows.map((l) => h('tr', {},
          h('td', {}, (Math.round(l.altFt / 100) * 100).toLocaleString('en-US')),
          h('td', {}, String(Math.round(l.dirTrue) % 360 || 360).padStart(3, '0')),
          h('td', {}, String(Math.round(l.speedKt))),
          h('td', {}, l.tempC === undefined ? '–' : String(Math.round(l.tempC))))))),
      h('p', { class: 'hint' }, 'Source: NOAA. Directions are true. Winds are blended between these altitudes, so a narrow band of strong wind in between can be missed.'),
    );
  }

  return {
    el: h('section', { attrs: { id: 'panel-winds' } }, h('h2', {}, 'Time and winds'), mode.el, forecast, table.el),
    sync() {
      mode.sync();
      const manual = state.windMode === 'manual';
      forecast.hidden = manual;
      table.el.hidden = !manual;
      if (manual) {
        table.sync();
        return;
      }
      if (document.activeElement !== when && state.plannedTime !== null) when.value = toInput(state.plannedTime, zulu);
      const shown = state.plannedTime;
      zone.options[0]!.textContent = `Local (${zoneName(shown ?? Date.now())})`;
      whenText.textContent = shown === null ? 'Enter a date and time.' : `${localText(shown)} = ${zuluText(shown)}`;
      showForecast();
    },
  };
}
