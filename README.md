<div align="center">
  <h1>@cyanheads/satellite-imagery-mcp-server</h1>
  <p><b>Get Sentinel and Landsat satellite images of any place on land by name and date, compare before and after an event, and measure burned area, water, and vegetation via MCP. STDIO or Streamable HTTP.</b>
  <div>7 read-only tools · 1 optional local save tool</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/satellite-imagery-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/satellite-imagery-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/satellite-imagery-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/satellite-imagery-mcp-server/releases/latest/download/satellite-imagery-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22satellite-imagery-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fsatellite-imagery-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://satellite-imagery.caseyjhand.com/mcp](https://satellite-imagery.caseyjhand.com/mcp)

</div>

---

## Overview

Sentinel and Landsat satellite images of any place on land, by name and date, back to 1982. See a town before and after a flood, measure what a wildfire burned, or track a lake or forest year by year. No account or API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `imagery_get_image` | A picture of a place: the latest clear pass, or the one nearest a date |
| `imagery_compare_dates` | Matching pictures from before and after an event, with an optional map and measurement of what changed |
| `imagery_measure_area` | Vegetation, open water, snow or Landsat surface temperature by pass, month or year |
| `imagery_get_land_cover` | Square kilometers of trees, crops, built area, water, and four more classes, 2017 to 2025 |
| `imagery_find_scenes` | Every image of a place in a period, how clear each one is there, and the original files for GIS software |
| `imagery_find_disasters` | Floods, fires, earthquakes, and storms with free images sharp enough to show single houses |
| `imagery_list_reference` | Sources, views, formulas, thresholds, licenses, and limits |
| `imagery_save_picture` | Save one returned picture or map to a configured folder (local stdio only) |

### Image sources

| `source` | Images | Dates | Pixel size | License |
|:---|:---|:---|:---|:---|
| `sentinel-2` | Satellite, worldwide every few days | June 2015 on | 10 m | Copernicus Sentinel data terms |
| `landsat` | Satellite, worldwide every 8 to 16 days | August 1982 on | 30 m | Public domain |
| `sentinel-1` | Radar satellite, every 6 to 12 days in most places | October 2014 on | 10 m | CC BY 4.0 |
| `naip` | Aerial photographs of the United States, every 2 to 3 years | 2010 on | 0.3 to 1 m | Public domain |
| `vantor` | Satellite, released after disasters | October 2021 on | 0.3 to 0.8 m | **CC BY-NC 4.0** |
| `maxar` | Satellite, released after disasters | June 2010 to November 2025 (searched OpenAerialMap copy) | 0.3 to 0.8 m | **CC BY-NC 4.0** |
| `planet` | Satellite, released after disasters | October 2023 on | 0.5 to 4 m | **CC BY-NC 4.0** |
| `noaa` | Emergency response aerial photographs | Events since 2005, images from 2021 | 0.075 to 0.3 m | [NOAA open data](https://registry.opendata.aws/noaa-eri/) |
| `openaerialmap` | Community drone, aerial, and satellite uploads | Varies | 0.01 to 4 m | Set by the uploader |

- At 10 to 30 m you can make out fields, coastlines, and city blocks. Single houses need one of the sharper sources, which cover only some places
- Nothing is live: satellites pass every few days, and images appear after processing. Cloud hides the ground from every source but `sentinel-1`
- Worldwide means land and coast, not the poles
- CC BY-NC images may not be used commercially. Any image with a non-commercial license, uploads included, carries `non_commercial: true`

## Capability reference

Tools that work on a place take one area, up to 110 km a side, in one of four forms:

- `place`: a name, such as `"Lake Mead"`. The area is the box around the place, not its boundary; a place over 110 km a side becomes a 40 km square at its center
- `bbox`: `[west, south, east, north]` in decimal degrees
- `latitude` and `longitude`: a 5 km square around the point
- `geometry`: a GeoJSON Polygon or MultiPolygon. Measurements stay inside it, and pictures show the box around it

`size_km` sets the side of the square around a `place` or a point. In `imagery_find_disasters` the area is optional and can be any size.

### `imagery_get_image` <sub>tool</sub>

- `date` is `latest` (default), a day, a month, or a year. `search_days` sets how far to look (default 30, up to 400), and `max_area_cloud` how much cloud to accept (default 20%)
- `view` is `natural` (default for optical images), `infrared`, `shortwave`, `radar` for seeing through cloud, or `temperature` for a Landsat surface temperature map in °C
- `source` defaults to `auto`, which picks Sentinel-2 from July 2015 and Landsat before then. Radar selects Sentinel-1 and temperature selects Landsat. Use `scene_id` for an exact pass
- Returns a north-up JPEG or a PNG temperature map, 1024 px on its longest side by default (raise `size_px` for up to 2048). `status` is `usable`, `best_available` when every pass checked was too cloudy or partial, `cloud_unknown` or `none`. Check `complete` and `notice` before concluding no image exists
- For each finer source, `sharper` prefers the nearest pass covering at least 90% by outline. Otherwise it lists the pass with the greatest estimated cover, omitting estimates that round to zero. Use `covers_bbox` to see the part reached

---

### `imagery_compare_dates` <sub>tool</sub>

- `event_date` (a day or a month) picks the last usable pass before the event and the first after it, up to `search_days` away (default 45, up to 400). Or name `before` and `after`: a day, month, year, range, or `scene_id`
- `change` is `none` (default), `burned_area`, `vegetation`, `open_water`, or `new_water_radar`. A change adds a map, square kilometers per class, and `compared_percent`, the share of the area that could be judged
- `size_px` sets the longest side of both photographs (default 1024, up to 2048) and the change map (64 to 1024 px), without changing the measured figures
- `new_water_radar` finds flood water under cloud, but not among buildings, under dense trees, or on slopes over 5 degrees
- The first pass after a long fire or flood began can show only part of it. Set `after` to a day once it was over
- For natural pictures without a change measurement, `auto` looks for releases from Vantor, Maxar, Planet or NOAA on both sides. Check the license on each picture. For pictures you can use commercially, set `source` to `sentinel-2` or `landsat`. `view: "temperature"` uses one Celsius scale for the pair
- House-level pictures of the October 2024 flood in Spain: `{ "place": "Paiporta, Spain", "size_km": 1, "event_date": "2024-10-29" }`
- What the January 2025 Palisades fire burned: `{ "bbox": [-118.70, 34.02, -118.47, 34.13], "before": "2025-01-02", "after": "2025-01-12", "change": "burned_area" }`

---

### `imagery_measure_area` <sub>tool</sub>

- From `start` to `end` (default today), measure `vegetation` (NDVI), `open_water` or `snow` (km²), or `surface_temperature` (°C)
- `every` gives one row per `pass`, `month` (default), or `year`. `season`, such as `7-8`, keeps a yearly series to the same months
- One call covers 6 periods, or up to 12 with `max_points`. `next_start` continues the series, and `first_to_last` is the change within one call
- Each row is one real pass with its `scene_id` and `clear_percent`, at least 80 unless you set `min_clear_percent`. Periods without one are in `gaps` with a `reason`
- `open_water` adds `water_record`, where water was from 1984 to 2020 according to JRC Global Surface Water
- `surface_temperature` reports `mean_c`, `median_c`, `p10_c` and `p90_c` for clear, valid pixels. Landsat measures the surface at overpass time. Air temperature can differ. Thermal pixels resolve 60–120 m on a 30 m grid, and large vegetation changes since 2000–2008 can bias estimates
- `tier: "T2"` marks Landsat passes that may be offset. Check alignment before interpreting narrow strips of change along edges
- Lake Mead each early summer: `{ "bbox": [-114.86, 35.98, -114.05, 36.55], "measure": "open_water", "every": "year", "season": "6-7", "start": "2021", "end": "2026" }`

---

### `imagery_get_land_cover` <sub>tool</sub>

- `years` takes any from 2017 to 2025, by default the first and the last. `include_map` adds one color-coded map per year, sized by `size_px` (64 to 1024 px, default 1024; measured figures do not change)
- Gives square kilometers and percent of water, trees, flooded vegetation, crops, built area, bare ground, snow and ice, and rangeland, with `change` from the first year to the last
- All years use [Impact Observatory’s annual files](https://api.impactobservatory.com/stac-aws/collections/io-10m-annual-lulc) (CC BY 4.0). Earlier measurements can differ slightly from the Planetary Computer copy. Small changes can also reflect classification noise

---

### `imagery_find_scenes` <sub>tool</sub>

- Takes `start` and `end`, `near_date`, or up to 50 `scene_ids`. Without dates it lists the last 60 days of Sentinel-2, Landsat and any requested Sentinel-1 passes, and every date of the other sources
- `sources` is all but `sentinel-1` by default. Filter with `max_area_cloud`, order by `newest` (default) or `clearest` with `sort`, and page with `limit` (default 10, up to 50) and `cursor`
- Each row is one pass with its cloud and cover over your area, license, and credit line. `latest_by_source` has the newest pass of every source
- For a gap in the archive, follow the suggested `near_date` without `start`, `end` or `max_area_cloud`. For Landsat temperatures, request `assets: ["lwir", "lwir11", "qa", "qa_pixel"]` and choose a pass with a thermal band
- `include_files` adds the URL, resolution, and size of each original file; `assets` filters those files to up to 50 named assets (case-insensitive, turning files on even without `include_files`, and changeable across `cursor` pages). Where a file has `open_with`, open that URL first for a short-lived download link

---

### `imagery_find_disasters` <sub>tool</sub>

- Filter by area, `query`, `since`, `until`, or `publisher` (`vantor`, `maxar`, `planet`, `noaa`), all optional. Page with `limit` (default 10, up to 100) and `cursor`
- Every word of `query` must match the event's name, date, or description. Publishers rarely name towns, so search for a town with `place`
- `images_searchable` tells how much of the release the image tools can search (`all`, `some`, `none` or `unknown`). For `all` or `some`, try a 1–2 km box inside `areas` with `imagery_find_scenes` and set `sources` to the publisher. A flight box can contain gaps. Use `catalog_url` for the original catalog
- NOAA flights from 2021 support image lookup. Earlier events have catalog links only. Narrow the box if a flight needs more than 64 tiles
- `other_releases` lists releases from other publishers with overlapping areas and dates. Check the event names before assuming they cover the same disaster. `publishers_missing` names catalogs that could not be read in full

---

### `imagery_list_reference` <sub>tool</sub>

- `topic` is `sources`, `views`, `measures`, `change_methods`, `land_cover_classes`, `licenses`, or `limits`
- Returns the tables the other tools compute from: bands, formulas, thresholds, credit lines, caps, and accepted spellings

---

### `imagery_save_picture` <sub>tool · local stdio only</sub>

Set `IMAGERY_SAVE_DIR` to an existing writable folder before starting the server. Pass the `picture_id` of one `image` from `imagery_get_image`, `imagery_compare_dates` or `imagery_get_land_cover`. The server keeps the last 16 image blocks in memory. Repeat the original call if the ID has expired or the server restarted.

Each save creates a new file with the exact JPEG or PNG bytes. The result includes the path, legend, license and credits. The server chooses the filename and adds a suffix if it is taken. HTTP connections never expose this tool.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Imagery-specific:

- Cloud is counted over your area wherever the source publishes a cloud layer, since a scene that is mostly clear can still hide one town
- Before and after pictures share one grid and one fixed brightness range, so unchanged ground looks unchanged
- Sentinel, Landsat and NAIP data come from [Microsoft Planetary Computer](https://planetarycomputer.microsoft.com/), a preview service. When it does not answer, Sentinel-2 is read from [Earth Search](https://earth-search.aws.element84.com/v1); the others have no second copy
- Vantor, Maxar, Planet and community images come from [OpenAerialMap](https://openaerialmap.org/). The server reads each tile separately and merges the pixels. [NOAA](https://registry.opendata.aws/noaa-eri/) serves its own flight tiles
- Place names are looked up in OpenStreetMap's public [Nominatim](https://nominatim.openstreetmap.org/) service, one a second for all callers together ([usage policy](https://operations.osmfoundation.org/policies/nominatim/)). Reuse the returned `bbox` for more calls on a place, or set `IMAGERY_GEOCODER_URL` to another geocoder
- Three calls work on pictures or measurements at once. Up to 20 more wait, for 10 seconds at most, then fail with `server_busy`

Agent-friendly output:

- Provenance: pictures carry `credit`, `license`, `non_commercial`, and `source_urls`; measurements carry a `method` with formula, threshold, scene IDs, and caveat. Show the credit line with whatever you pass on
- Pictures arrive as image blocks, and `block` in each image record says which is which. The server never says what a picture shows; that reading is the client's
- Partial results say so: `complete: false` with a `notice` naming what is missing and the next call to make
- Typed failures with a recovery hint, such as `ambiguous_place` with its candidates, `area_too_large`, `unknown_scene`, and `source_unavailable`

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http satellite-imagery-mcp-server https://satellite-imagery.caseyjhand.com/mcp
```

Or run it locally. Add it to Claude Code:

```sh
claude mcp add satellite-imagery-mcp-server -- npx -y @cyanheads/satellite-imagery-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "satellite-imagery-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/satellite-imagery-mcp-server"]
    }
  }
}
```

It runs without any configuration. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `IMAGERY_GEOCODER_URL` | Base URL of a Nominatim-compatible geocoder. Give the final address: redirects are not followed. | `https://nominatim.openstreetmap.org` |
| `IMAGERY_CLAMP_LIMITS` | `true` lowers a `limit`, `max_points`, `size_px`, or `search_days` above its cap and says so. `false` rejects the call. | `true` |
| `IMAGERY_SAVE_DIR` | Existing folder for `imagery_save_picture` over stdio. Use an absolute path to avoid depending on the working directory. | unset (off) |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/satellite-imagery-mcp-server.git
  cd satellite-imagery-mcp-server && bun install
  cp .env.example .env   # optional: every setting has a default
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/satellite-imagery-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/satellite-imagery-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/satellite-imagery-mcp-server:latest"]`. To build locally, `docker build -t satellite-imagery-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point. Registers the tools, published skill, and services. |
| `skills/` | Published operational skill (`satellite-imagery-guide`) for agents calling the `imagery_*` tools. |
| `src/config` | The three `IMAGERY_*` settings, validated with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and the steps behind them. |
| `src/services` | Catalog search, pixel reads, raster math, place lookup, disaster events, land cover, the water record, and the reference tables. |
| `tests/` | Tests, mirroring the `src/` structure. |
| `docs/design.md` | How the tools and methods work, and why. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — a handler catches only to turn a failure into a declared reason
- Use `ctx.log` for logging
- Register new tools in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. Images keep the licenses of their sources, listed under [Image sources](#image-sources).
