<div align="center">
  <h1>@cyanheads/satellite-imagery-mcp-server</h1>
  <p><b>Get satellite images of any place on land by name and date, compare before and after an event, and measure vegetation, water, snow, burned area, and land cover via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/satellite-imagery-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/satellite-imagery-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/satellite-imagery-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/satellite-imagery-mcp-server/releases/latest/download/satellite-imagery-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22satellite-imagery-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fsatellite-imagery-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Satellite and aerial images from public archives, addressed by place name and date. Get one picture or a before and after pair, measure how much burned, flooded, or turned green, track vegetation, water, or snow back to 1982, and find disaster images that show single houses. No account or API key is needed for any source. Runs as a stdio process or a local Streamable HTTP server.

### Tools

| Tool | Description |
|:---|:---|
| `imagery_get_image` | One picture of a place: the latest usable pass, or the one nearest a date |
| `imagery_compare_dates` | Before and after pictures on one grid, optionally with a change map and square kilometers |
| `imagery_measure_area` | Vegetation, open water, or snow over an area through time |
| `imagery_get_land_cover` | Square kilometers per land cover class and year, 2017 to 2023 |
| `imagery_find_scenes` | The images that exist for a place and period, with cloud over the area and the original files |
| `imagery_find_disasters` | Disasters with free images that show single houses |
| `imagery_list_reference` | Sources, views, formulas, thresholds, licenses, and limits |

## Capability reference

Every tool that takes an area accepts exactly one of `place` (a name), `bbox` (`[west, south, east, north]`), `latitude` with `longitude`, or `geometry` (a GeoJSON Polygon or MultiPolygon), up to 110 km a side. `size_km` sets the side of a square around a `place` or a point. `imagery_find_disasters` takes the area as an optional filter of any size.

### `imagery_get_image` <sub>tool</sub>

- `date` is `latest` (default), a day, a month, or a year; also `source`, `view` (`natural`, `infrared`, `shortwave`, `radar`), `scene_id`, `max_area_cloud` (default 20%), `search_days` (default 30, up to 400), and `size_px` (64 to 2048, default 1024)
- One JPEG, north up, with `status` (`usable`, `best_available`, `cloud_unknown`, `none`), the passes skipped, and the sharper images that exist for the place
- What does Austin look like now? `{ "place": "Austin, Texas" }`

---

### `imagery_compare_dates` <sub>tool</sub>

- `event_date` picks the last usable pass before the event and the first after it; `before` and `after` name a side as a day, month, year, range, or `scene_id`. `search_days` defaults to 45
- `change` is `none` (default), `burned_area`, `vegetation`, `open_water`, or `new_water_radar`, and adds a change map, square kilometers per class, and the share of the area the method could judge. With `none`, disaster images are used where they cover both sides
- The flood in Paiporta, Spain: `{ "place": "Paiporta, Spain", "event_date": "2024-10-29" }`
- How much burned in the Palisades fire? `{ "bbox": [-118.70, 34.02, -118.47, 34.13], "before": "2025-01-02", "after": "2025-01-12", "change": "burned_area" }`
- Water under cloud south of Valencia: `{ "bbox": [-0.46, 39.36, -0.30, 39.46], "before": "2024-10-20", "after": "2024-11-01", "change": "new_water_radar" }`

---

### `imagery_measure_area` <sub>tool</sub>

- `measure` is `vegetation` (NDVI), `open_water`, or `snow`, with `start`, optional `end`, `every` (`pass`, `month`, `year`), `season`, `min_clear_percent` (default 80), and `max_points` (default 6, up to 12); `next_start` continues the series
- Each row is one real pass with its date and clear share; periods without one are listed in `gaps` with a reason. `open_water` also carries the 1984 to 2020 surface water record
- How full is Lake Mead each early summer? `{ "bbox": [-114.86, 35.98, -114.05, 36.55], "measure": "open_water", "every": "year", "season": "6-7", "start": "2021", "end": "2026" }`
- Late summer snow on Mount Rainier: `{ "latitude": 46.853, "longitude": -121.76, "size_km": 15, "measure": "snow", "every": "year", "season": "9", "start": "2022", "end": "2026" }`

---

### `imagery_get_land_cover` <sub>tool</sub>

- `years` from 2017 to 2023 (default the first and last), and `include_map` for one color-coded map per year
- Water, trees, flooded vegetation, crops, built area, bare ground, snow and ice, and rangeland in square kilometers and percent, with the change from the first year to the last
- How much of Valencia is built up? `{ "place": "Valencia, Spain" }`

---

### `imagery_find_scenes` <sub>tool</sub>

- `start`, `end`, or `near_date`; `sources` (default all but `sentinel-1`), `max_area_cloud`, `sort` (`newest`, `clearest`), `limit` (default 10, up to 50) with `cursor`, or up to 50 `scene_ids`
- One row per pass with cloud and cover over the area, license, and credit line; `include_files` adds each file's URL, resolution, and size for GIS software
- Which Sentinel-2 passes saw Paiporta around the flood? `{ "place": "Paiporta, Spain", "start": "2024-10-20", "end": "2024-11-10", "sources": ["sentinel-2"] }`

---

### `imagery_find_disasters` <sub>tool</sub>

- Filter by area, `query` words, `since`, `until`, or `publisher` (`vantor`, `maxar`, `planet`), all optional; `limit` (default 10, up to 100) with `cursor`
- Each event lists the boxes photographed, ready to pass as `bbox` to the other tools, its license and credit, and `other_releases` of the same event
- Are there house-level images of the fire near Le Porge? `{ "place": "Le Porge, France" }`

---

### `imagery_list_reference` <sub>tool</sub>

- `topic` is `sources`, `views`, `measures`, `change_methods`, `land_cover_classes`, `licenses`, or `limits`
- Printed from the same tables the other tools compute from
- Which sources are there? `{ "topic": "sources" }`

## Image sources

| `source` | What it is | Years | Ground size of a pixel | How often and where | License |
|:---|:---|:---|:---|:---|:---|
| `sentinel-2` | Optical satellite | June 2015 on | 10 m | Every few days, land and coast worldwide | Copernicus Sentinel data terms |
| `landsat` | Optical satellite, Landsat 4 to 9 | August 1982 on | 30 m | Every 8 to 16 days, land and coast worldwide | Public domain |
| `sentinel-1` | Radar satellite | October 2014 on | 10 m | Every 6 to 12 days in most places | CC BY 4.0 |
| `naip` | Aerial photographs | 2010 on | 0.3 to 1 m | Every 2 to 3 years, United States | Public domain |
| `vantor` | Disaster releases | October 2021 on | 0.3 to 0.8 m | Events the publisher chose | **CC BY-NC 4.0** |
| `maxar` | Disaster releases | June 2010 to November 2025 | 0.3 to 0.8 m | Events the publisher chose | **CC BY-NC 4.0** |
| `planet` | Disaster releases | October 2023 on | 0.5 to 4 m | Events the publisher chose | **CC BY-NC 4.0** |
| `openaerialmap` | Community drone, aerial, and satellite uploads | Varies | 0.01 to 4 m | Where someone uploaded | Set per image by the uploader |

- CC BY-NC images may not be used commercially. They are marked `non_commercial: true`
- Every image and every measured figure carries its license and a credit line. Show the credit line with whatever you pass on
- Land cover is the annual map by Impact Observatory and Esri (CC BY 4.0). The long water record is JRC Global Surface Water (free with acknowledgement), and slopes come from Copernicus DEM GLO-30 (free with its notice)
- Sentinel, Landsat, NAIP, land cover, water record, and elevation data are read from [Microsoft Planetary Computer](https://planetarycomputer.microsoft.com/); disaster and community images from [OpenAerialMap](https://openaerialmap.org/)'s API and the publishers' catalogs. When Planetary Computer does not answer, Sentinel-2 is read from [Earth Search](https://earth-search.aws.element84.com/v1)

## Limits

- No images of the last hours. Satellites pass every few days, and a pass appears after processing
- No single cars or people at 10 m, and no single houses at 10 or 30 m. Those show only in the aerial, disaster, and community sources, where they cover the place
- Cloud hides the ground from optical satellites. Radar (`view: "radar"`, `change: "new_water_radar"`) sees flood water under cloud, but not among buildings or dense trees, and not on slopes over 5%
- Land and coast only, not the poles. Nothing before August 1982. Days are UTC
- Areas are up to 110 km a side. A named place larger than that is cut to a 40 km square around its center, and the result says so
- Land cover covers 2017 to 2023; the surface water record ends in December 2020
- Planetary Computer is a preview service that Microsoft may change. Only Sentinel-2 has a second source here
- The server returns pictures and figures. It does not say what a picture shows

## Place names

Place names are looked up with the public [Nominatim](https://nominatim.openstreetmap.org/) service of OpenStreetMap by default, under its [usage policy](https://operations.osmfoundation.org/policies/nominatim/). It allows one request a second for the whole server, however many callers there are, so lookups are queued and cached; reuse the returned `bbox` for further calls on the same place. To use another Nominatim-compatible geocoder, set `IMAGERY_GEOCODER_URL` to its base URL.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Imagery-specific:

- Cloud and cover are measured over the requested area, not taken from the whole scene, where the source publishes a cloud layer
- Pictures of a pair share one grid and one fixed stretch, so unchanged ground looks unchanged
- A `scene_id` names one satellite pass and can be passed from one tool to the next
- Pixel math and JPEG encoding run in the server, with no GDAL, native add-on, or scene download

Agent-friendly output:

- Provenance: `credit`, `license`, `non_commercial`, `served_by`, and `source_urls` on images; `method` with formula, threshold, scene IDs, and caveat on measurements
- Partial results say so: `complete: false` with a `notice` naming what is missing and the next call to make
- Typed failures with a recovery hint, such as `ambiguous_place` with its candidates, `area_too_large`, `unknown_scene`, and `source_unavailable`

## Getting started

Add it to Claude Code:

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

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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
| `src/index.ts` | `createApp()` entry point. Registers the tools and starts the services. |
| `src/config` | The two `IMAGERY_*` settings, validated with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and the steps behind them. |
| `src/services` | Catalog search, pixel reads, raster math, place lookup, and the reference tables. |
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

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. Images and data keep the licenses of their sources, listed above.
