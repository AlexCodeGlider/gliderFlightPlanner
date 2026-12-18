# Engine-Out Glide Planner

Shows how high you need to be to glide to the landing sites you choose, as rings on a map, adjusted for forecast
winds. For airplane and glider pilots planning on the ground.

**Terrain and obstacles are not checked. Not for in-flight use.** Read the [limits](#limits) before relying on a ring.

![Rings around three airports on a VFR sectional](docs/desktop.jpg)

<img src="docs/phone.jpg" alt="The planner on a phone" width="260">

## What it does

- Tap the map to add, drag, name or remove landing sites. Ground elevation fills in from USGS and can be changed.
- Pick a date and time. Winds for each site come from NOAA's HRRR or GFS model and show their source, run and valid time.
- Draws one ring per altitude, joined across sites, with areas that can't reach any site left out.
- Presets for common airplanes, each citing a handbook page and its conditions, or your own figures.
- VFR sectional, satellite and topographic maps. Plans are saved in the browser, with no account.

US only.

## Limits

- Terrain and obstacles are ignored. A ring can pass straight through a mountain.
- Sinking air is only covered by the margin you set.
- The wind over a site is used for the whole glide, and is blended between forecast levels that can be 5,000 ft apart.
- Rings are true altitude, and indicated airspeed is treated as calibrated airspeed.
- If elevation or winds can't be loaded, rings are removed. Missing values are never replaced with zero or calm.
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
| `src/glide/` | The glide engine: atmosphere, wind layers, range and ring merging. No page, map or network code |
| `src/data/` | Aircraft presets, elevation lookup, forecast winds client |
| `src/ui/`, `src/main.ts` | Map, panels and wiring |
| `server/`, `functions/api/winds.ts` | Cloudflare function that fetches a small NOAA subset, decodes GRIB2 and returns winds by altitude |
| `tests/` | Hand-calculated glide cases, random-input safety checks, and winds decoded from saved NOAA files |

| Data | Source |
|---|---|
| Winds and temperature | NOAA HRRR and GFS, through NOMADS |
| Ground elevation | USGS Elevation Point Query Service |
| Sectional chart | FAA VFR Sectional tiles |
| Satellite and topographic maps | USGS The National Map |

No keys or secrets are needed.

## Hosting

Made for Cloudflare Pages: build command `npm run build`, output directory `dist`. `functions/` is picked up
automatically and `public/_headers` sets the security headers.

## Terrain-aware rings

Not built. It would need elevation tiles for the area, a terrain check along each of the 72 bearings against the
glide path plus a clearance you choose, and rings redrawn where terrain needs more height. The engine already steps
along each bearing. The hard parts are narrow ridges between bearings and testing against known terrain.

## License

MIT. See [LICENSE.md](LICENSE.md).
