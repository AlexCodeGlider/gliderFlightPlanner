# Engine-Out Glide Planner

Shows how high you need to be to glide to the landing sites you choose, as rings on a map, adjusted for forecast
winds. For airplane and glider pilots planning on the ground.

**Obstacles are not checked. Not for in-flight use.** Read the [limits](#limits) before relying on a ring.

![Rings around three airports on a VFR sectional](docs/desktop.jpg)

<img src="docs/phone.jpg" alt="The planner on a phone" width="260">

## What it does

- Tap the map to add, drag, name or remove landing sites. Ground elevation fills in from USGS and can be changed.
- Pick a date and time. Winds for each site come from NOAA's HRRR or GFS model and show their source, run and valid time.
- Stops each ring where a straight glide to the site would pass too close to the ground.
- Draws one ring per altitude, joined across sites, with areas that can't reach any site left out.
- Presets for common airplanes, each citing a handbook page and its conditions, or your own figures.
- VFR sectional, satellite and topographic maps. Plans are saved in the browser, with no account.

US only.

## Limits

- Towers, wires, trees and buildings are not checked.
- Terrain is sampled every 45 to 120 m and can miss up to about 350 ft of a sharp peak. The clearance has to cover that.
- Only the straight line to a site is checked, not ways around high ground, and only out to 40 NM.
- Sinking air is only covered by the margin you set.
- The wind over a site is used for the whole glide, and is blended between forecast levels that can be 5,000 ft apart.
- Rings are true altitude, and indicated airspeed is treated as calibrated airspeed.
- If elevation, terrain or winds can't be loaded, rings are removed. Missing values are never replaced with zero or calm.
- Glider presets have no sources and are marked unverified.

The [guide](guide.html) explains the calculation and the default margins.

## Run it

Needs Node 22.12 or newer.

```
npm ci
npm run dev     # local app, including the winds endpoint
npm test        # unit tests
npm run build   # type check and production build in dist/
```

## How it's built

A static TypeScript app. All glide math runs in the browser, so changing a setting doesn't touch the network.

| Path | What's there |
|---|---|
| `src/glide/` | The glide engine: atmosphere, wind layers, range, terrain and ring merging. No page, map or network code |
| `src/data/` | Aircraft presets, elevation lookup, terrain loading, forecast winds client |
| `src/ui/`, `src/main.ts` | Map, panels and wiring |
| `server/`, `functions/api/winds.ts` | Cloudflare function that fetches a small NOAA subset, decodes GRIB2 and returns winds by altitude |
| `tests/` | Hand-calculated glide cases, random-input safety checks, simulated glides over rough ground, a saved USGS terrain file, and winds decoded from saved NOAA files |

| Data | Source |
|---|---|
| Winds and temperature | NOAA HRRR and GFS, through NOMADS |
| Field elevation | USGS Elevation Point Query Service |
| Terrain | USGS 3D Elevation Program image service |
| Sectional chart | FAA VFR Sectional tiles |
| Satellite and topographic maps | USGS The National Map |

No keys or secrets are needed.

## Hosting

Made for Cloudflare Pages: build command `npm run build`, output directory `dist`. `functions/` is picked up
automatically and `public/_headers` sets the security headers.

## How terrain works

For each site the browser requests one grid of ground heights from USGS and reduces it to the highest ground in each of
360 directions, in 0.05 NM steps (`src/glide/terrain.ts`). The strips overlap, so a ridge can't hide between two
directions. The engine steps outward and upward together: where the ground plus the clearance is higher than the glide,
distance stops growing until the altitude catches up. A site whose terrain didn't load gets no rings.

## License

MIT. See [LICENSE.md](LICENSE.md).
