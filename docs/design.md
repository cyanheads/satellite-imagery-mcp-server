# satellite-imagery-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `imagery_get_image` | The picture of a place: the latest usable pass, or the one nearest a date. | area, `date`, `view`, `source`, `scene_id` | `readOnlyHint`, `openWorldHint` |
| `imagery_compare_dates` | A before and after pair on one grid with one stretch, optionally with a change map and the area that changed. | area, `event_date` or `before` + `after`, `change` | `readOnlyHint`, `openWorldHint` |
| `imagery_measure_area` | Vegetation, open water, snow or surface temperature over an area, one row per pass, month, or year. | area, `measure`, `start`, `end`, `every`, `season` | `readOnlyHint`, `openWorldHint` |
| `imagery_get_land_cover` | Square kilometers per land cover class and year, 2017 to 2025. | area, `years`, `include_map` | `readOnlyHint`, `openWorldHint` |
| `imagery_find_scenes` | Which passes exist, how clear each is over the area, and the original files. | area, `start`, `end`, `sources`, `scene_ids`, `include_files`, `assets` | `readOnlyHint`, `openWorldHint` |
| `imagery_find_disasters` | Disaster events with free house-level imagery. | `query`, area (optional), `since`, `until`, `publisher` | `readOnlyHint`, `openWorldHint` |
| `imagery_list_reference` | Sources, views, formulas, thresholds, classes, licenses, and limits. | `topic` | `readOnlyHint`, `openWorldHint: false` |
| `imagery_save_picture` | Save a previously returned picture in a local folder. | `picture_id` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false` |

Read tools use `tool:<tool_name>:read`. Saving uses `tool:imagery_save_picture:write` and requires stdio and `IMAGERY_SAVE_DIR`.

### Resources

The published skill `skills/satellite-imagery-guide/SKILL.md` is exposed via `createApp({ skills: 'skills' })` as `skill://satellite-imagery-guide/SKILL.md` (alongside the `io.modelcontextprotocol/skills` capability). Everything else is reachable through the tools.

### Prompts

None.

## Overview

Free satellites photograph every place on land every few days, and the archive runs back to 1982. After major disasters, commercial operators also release images sharp enough to show single houses. All of it is open, but it sits in catalogs of scene IDs, tiles, and band files. This server takes a place name and a rough date and returns the picture, the before and after pair, or the number of square kilometers that burned, flooded, or turned green.

Two of the catalogs run keyless rendering services beside their search APIs. One GET returns a JPEG of any box from any scene, or the raw band values of that box as a NumPy array on a grid the caller picks. Cloud masking, tile merging, index math, and change maps are loops over typed arrays in TypeScript.

**Audience:** journalists and fact-checkers, disaster and humanitarian responders, farmers and land managers, conservation and climate researchers, teachers, GIS users who need the files, and anyone who asks what a place looks like from above.

**Scope boundary:** pictures of land and coast, and areas measured from them. Out of scope: weather and atmosphere products, terrain heights, ordering or tasking images, and interpreting a picture. The server says what it returned and how it was made; it never claims what an image shows.

## Requirements

- The seven read tools need no key or account. Only the optional local save tool writes files.
- Deployment: stdio and Streamable HTTP under Bun 1.5.0 or later and Node 24 or later, from `npx`, inside an `.mcpb` bundle, and in the container image. `sessionMode: 'stateless'`; no tool asks the caller for input mid-call. Cloudflare Workers is not a target.
- No native bindings and no install scripts in the dependency tree the server adds.
- Image bytes go through `ctx.content.image()` only. Every other value appears in `structuredContent` and in the `format()` text, field for field.
- Every picture and every measurement carries a license and a credit line. Non-commercial imagery is included and labeled with `non_commercial: true`.
- Signed file links are never returned (Planetary Computer's terms bar sharing access tokens). The public sign URL is returned instead.
- Text from uploaders, catalogs, and the geocoder is quoted data.
- No synthetic scores. Every ordering states its rule.
- One tool call finishes within 50 s.

**Terms of use**

| Source | License and duty |
|:-------|:-----------------|
| Sentinel-2 | Copernicus Sentinel data terms: free to reproduce, distribute, and adapt, with the notice "Contains modified Copernicus Sentinel data [Year]" |
| Sentinel-1 RTC | CC BY 4.0 (processed by Catalyst, licensed by Microsoft), plus the Copernicus notice |
| Landsat Collection 2 | Public domain; USGS asks for a source statement |
| NAIP | Public domain. USDA: "Aerial photography and digital orthophotography acquired by the USDA are in the public domain." The Farm Service Agency requests credit and gives the wording "U. S. Department of Agriculture, Farm Service Agency." |
| Annual land cover | CC BY 4.0 (Impact Observatory, Esri) |
| JRC Global Surface Water | Free, without restriction of use; acknowledgement and citation required |
| Copernicus DEM GLO-30 | Free license; modified data must carry the DLR and Airbus notice (see Credit lines) |
| Vantor, Maxar, and Planet disaster releases | CC BY-NC 4.0 |
| NOAA Emergency Response Imagery | Open use. Credit NOAA National Geodetic Survey and identify derived imagery |
| OpenAerialMap | Declared per image by the uploader; the item's license wins over the collection's |
| Planetary Computer service | A preview provided as is. Access tokens may not be shared with third parties |
| Nominatim | One request a second for the whole application, an identifying User-Agent, caching, visible OpenStreetMap attribution (ODbL), and an endpoint that can be switched without a release. It may not be offered as a general place search service, so the server has no place lookup tool |

## User Goals

1. Show me this town before and after the flood (a place name and a rough date). → `imagery_compare_dates`
2. What does this place look like now, or as recently as the clouds allow? → `imagery_get_image`
3. How much burned, flooded, or dried up? → `imagery_compare_dates` with `change`
4. Is this field, forest, lake, or snowpack different from last year, or from the 1980s? → `imagery_measure_area`
5. How much of this area is built up, forest, or cropland, and how has that changed since 2017? → `imagery_get_land_cover`
6. Which images exist for this place and period, and how good is each one over my area? → `imagery_find_scenes`
7. Is there house-level imagery of this earthquake, cyclone, or fire? → `imagery_find_disasters`
8. Can I save a specific picture or map with its legend and credits? → `imagery_save_picture`
8. Give me the original files for QGIS or a notebook, with the license and credit line. → `imagery_find_scenes` with `include_files` or `assets`

## Shared input conventions

Every input root is a flat `z.object`. Rules that span fields are checked in the handler with a declared reason.

When an option fails validation, the framework accepts a unique match after trimming whitespace and ignoring case. For example, `imagery_list_reference` returns the `sources` table for `" Sources "`. A blank required topic still fails.

### Blank and free text

`blank(schema, aliases?)` wraps every optional field in one `z.preprocess`, because some forms send an empty string for every field left blank: it trims a string, turns an empty one into `undefined`, and looks the lowercase form up in `aliases` (a `Map` from every accepted spelling, the values themselves included, to the value). The default goes inside the wrapper, and wrappers are never nested: `tools/list` shows the default of `blank(z.enum(SOURCE_CHOICES).default('auto'), SOURCE_ALIASES)`, and drops it when the enum carries a wrapper of its own. `SourceChoiceSchema`, `SceneSourceSchema`, and `ViewSchema` are therefore plain enums.

`boxInput()` is the field for `bbox`. It also reads one string of exactly four numbers, with commas, semicolons, or spaces between and with or without brackets, and an object with `west`, `south`, `east`, and `north`. Anything else is refused with the order of the four numbers.

In every list input, `bbox` and `years` included, blank entries are dropped, and a list with nothing else counts as left out. A `bbox` with a gap between numbers is refused.

`normalizeText(value)` runs on `place`, `query`, dates, boxes, and scene IDs: Unicode NFC, curly quotes to straight quotes, every dash character to `-`, zero-width marks dropped, runs of whitespace to one space, trim.

Every string input states its longest length in `tools/list` (see Limits). `DateTextSchema`, `SceneIdSchema`, and `CursorSchema` are strings with the length of what they hold. `before` and `after` take a date or a scene ID, so they have the length of a scene ID, and the date reader refuses a longer date itself, as `invalid_date`. Text for `bbox` or `years` beyond 200 characters is not read and is refused like any other form. No refusal for length repeats the text.

### Area fields

Spread into every tool that takes an area (`...areaInput`).

```ts
export const areaInput = {
  place: blank(z.string().max(200).optional()),
  bbox: boxInput(),
  latitude: blank(z.number().min(-90).max(90).optional()),
  longitude: blank(z.number().min(-180).max(180).optional()),
  size_km: blank(z.number().min(0.1).max(110).optional()),
  geometry: blank(GeometrySchema.optional()),
};
```

`GeometrySchema` is a `z.preprocess` over `z.strictObject({ type: z.enum(['Polygon', 'MultiPolygon']), coordinates: z.array(z.unknown()) })`. The preprocess step unwraps a GeoJSON `Feature`, or a `FeatureCollection` holding one feature, to its geometry, and drops the `bbox` member that GeoJSON allows. The area resolver validates the nesting, rings of at least three positions, coordinate ranges, and a total of at most 5,000 positions. It closes a ring whose last position differs from its first.

### How an area resolves

1. Count the forms given: `place`, `bbox`, `latitude` + `longitude`, `geometry`. Anything but one form is `invalid_area`. So is one coordinate without the other, `size_km` with `bbox` or `geometry`, a `bbox` with south at or above north, and a `place` made only of numbers.
2. A place stands for the box around it, not for its boundary, so a figure for a city counts all ground in that box; a `geometry` measures inside a boundary. The name goes to the geocoder, and `services/place/place-choice.ts` picks the match that is meant:
   - Matches with the same box are one match. When the geocoder's own first match holds the name typed, matches of another name are dropped (its answer for Bali ends with Paris, which has the higher `importance`).
   - The most important match wins when it leads the next by at least 0.1. Among matches that come nearer, those named exactly as typed count alone (Mississippi is the state, not the Mississippi River).
   - Several left are one place when the point of each lies in the box of the other or the other way round and they are of different kinds: a city, its province, and its state. Matches with one name and one `importance` above 0.35 share a Wikipedia article and count as one too. The city or town stands for them, else the first, and the others are `other_matches`.
   - Anything else is `ambiguous_place`. Two cities are never one place, even where the box of one holds the point of the other.
3. A place whose own box is over 110 km on a side becomes a 40 km box around its center, `area.adjusted` says `cut_to_center`, and the notice says so. The center is the geocoder's label point, which for an island state can be open sea; its answer holds no better one. `imagery_find_disasters` searches the whole place instead.
4. A place whose own box is under 1 km on a side is padded to 1 km around its center. Any other box under 0.1 km is padded to 0.1 km. `area.adjusted` says `padded_to_minimum`.
5. An explicit `bbox` or `geometry` over 110 km on a side is `area_too_large`. When west is greater than east, the message says that such a box crosses the 180° meridian, and for a box more than half way around the globe the recovery gives it with west and east swapped.
6. A box that crosses the 180° meridian is split into a west part and an east part. Searches and reads run once per part, and the parts share one output grid.

Side lengths and cell areas use the WGS84 ellipsoid.

### Dates

| Input | Accepted | Read as |
|:------|:---------|:--------|
| A date | `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYYMMDD`, an ISO datetime, `3 July 2024`, `July 3, 2024` | That UTC day |
| A month or a year | `YYYY-MM`, `YYYY/MM`, `July 2024`, `YYYY` | The whole period, up to today |
| Latest | `latest`, `now`, `today` | Back from today |
| A range (`before`, `after`) | Two of the first two rows joined by `/`, `..`, a dash, or ` to ` | From the first day of the first to the last day of the second |

Months and days with one digit are read too. `03/07/2024` is refused, because it is March in one country and July in another.

A period given as `start` or `since` means its first day, and as `end` or `until` its last day. Any other form, a date after today (UTC), a day or whole period before 1982-08-01, or a start after its end is `invalid_date`.

### Sources and views

One vocabulary everywhere. `scene.source` holds the same values that `source` and `sources` accept.

| Value | Accepted spellings (case ignored) | Kind | Native m per px | Views | Range |
|:------|:----------------------------------|:-----|----------------:|:------|:------|
| `sentinel-2` | `sentinel2`, `s2` | regular | 10 | natural, infrared, shortwave | 2015-06 on |
| `landsat` | | regular | 30 | natural, infrared, shortwave, temperature | 1982-08 on |
| `sentinel-1` | `sentinel1`, `s1` | regular | 10 | radar | 2014-10 on |
| `naip` | | occasional | 0.3 to 1 | natural, infrared | 2010 on, US, every 2 to 3 years |
| `vantor` | | occasional | 0.3 to 0.8 | natural | 2021-10 on, disasters |
| `maxar` | | occasional | 0.3 to 0.8 | natural | 2010-06 to 2025-11 (end of the searched OpenAerialMap copy), disasters |
| `planet` | | occasional | 0.5 to 4 | natural | 2023-10 on, disasters |
| `noaa` | | occasional | 0.075 to 0.3 | natural | Event folders from 2005, searchable flights from 2021 |
| `openaerialmap` | `oam` | occasional | 0.01 to 4 | natural | Community uploads |

**Search windows.** A regular source is searched `search_days` back from today, or `search_days` either side of a date. An occasional source holds a few images of a place, often years apart. It is searched 1,100 days either side of a date, and without a limit for `latest` and in `imagery_find_scenes` without `start`.

`source` also accepts `auto` and `disaster_release` (Vantor, Maxar, Planet and NOAA together). `view` accepts `true_color` and `rgb` for `natural`, `nir` for `infrared`, `swir` for `shortwave`, and `sar` for `radar`. `false_color` names two different views, so it is rejected.

`view` has no schema default. Left out, it is `radar` when `source` is `sentinel-1`, otherwise `natural`. `change: new_water_radar` always shows `radar`, and refuses `view: temperature`. `view: radar` with `source: auto` means Sentinel-1. `view: temperature` with `source: auto` means Landsat. Any other pair missing from the table is `view_not_available`.

For optical photographs, **`auto`** picks Sentinel-2 when the wanted dates are 2015-07-01 or later and Landsat before that. When Sentinel-2 has no pass over the area in the window (on either side, in a comparison), Landsat is searched in the same window. Passes that exist but are cloudy do not trigger that switch. `imagery_measure_area` takes one satellite for the whole series: Landsat for `surface_temperature` or when the series starts before 2016, otherwise Sentinel-2.

### Count inputs

`limit`, `max_points`, `size_px`, and `search_days` advertise a minimum and a default. A larger value than the cap is lowered to the cap, and the notice names the field, the value sent, and the value used. With `IMAGERY_CLAMP_LIMITS=false` the call fails with `over_limit` instead. One helper, `applyCap(field, value, cap)`, does both.

### `scene_id`

One pass or flight can include many tiles. The service rebuilds the tile list from the ID and the area. NOAA reports a flight day, so its `taken_at` is a date without a time.

| Source | Form | Example | Rebuilt by |
|:-------|:-----|:--------|:-----------|
| Sentinel-2 | `sentinel-2/{satellite}_{sensing start}_R{orbit}` | `sentinel-2/S2B_20241031T105109_R051` | Search that day, keep equal satellite, sensing start (both in the item name), and orbit |
| Landsat | `landsat/{sensor}_{path}_{date}` | `landsat/LC08_198_20241030` | Search that day, keep equal sensor and path |
| Sentinel-1 | `sentinel-1/{satellite}_{date}_R{relative orbit}` | `sentinel-1/S1A_20241101_R110` | Search that day widened by 5 minutes at each end, keep equal satellite and orbit |
| NAIP | `naip/{year}` | `naip/2023` | `naip:year` over the area |
| Vantor | `vantor/{catalog_id}` | `vantor/B110001101732410` | Search the collection over the area, keep equal `catalog_id` |
| Maxar | `maxar/{catalog_id}` | `maxar/105001003E84F500` | Same |
| Planet | `planet/{strip_id}` | `planet/20261218_075217_89_300b_strip`, `planet/9171091` | Same, on `pl:strip_id`; the item ID when a scene has no strip |
| NOAA | `noaa/{flight}` | `noaa/20261010a` | Match the flight date and letter, then intersect the tiles with the requested area |
| OpenAerialMap | `openaerialmap/{item_id}` | `openaerialmap/67556e969da8040001df9950` | The item. IDs are 24 hexadecimal characters or a UUID |

The source prefix is matched without regard to case. A bare Sentinel-2 product or catalog item name (`S2A_MSIL2A_20241026T105131_…_R051_T30SYJ_…`) and a bare Landsat product name (`LC08_L2SP_198033_20241030_…`) each name one pass and are accepted, and so is the ID of a Sentinel-2 or Landsat pass without its prefix. Dashes of any kind are read as hyphens. Anything else is `unknown_scene`. In `before` and `after`, a value that starts with a source name and a slash, or is one of those names, is a scene ID; every other value is read as a date.

## Shared output conventions

Field names are snake_case. A value the source does not publish is absent, never zero, and `format()` prints "not available". Percentages carry one decimal. Square kilometers carry two decimals below 100 and one above. Index values carry three. Coordinates carry six, in results and in searches; the edges of an upstream crop carry up to nine.

### Enrichment on the six tools that query an area

```ts
enrichment: {
  complete: z.boolean(),
  notice: z.string().optional(),
}
```

`ctx.enrich({ complete: true })` is the first statement of the handler. A later branch overwrites it with `false`. A next page alone leaves it `true`. A handler collects its notice fragments in a list and calls `ctx.enrich.notice()` once, at the end.

### `area`

```ts
export const AreaSchema = z.object({
  label: z.string(),
  resolved_from: z.enum(['place', 'bbox', 'point', 'geometry']),
  bbox: z.array(z.number()).length(4),
  width_km: z.number(),
  height_km: z.number(),
  area_km2: z.number(),
  adjusted: z.enum(['padded_to_minimum', 'cut_to_center']).optional(),
  other_matches: z.array(z.object({
    label: z.string(),
    type: z.string(),
    bbox: z.array(z.number()).length(4),
  })),
  attribution: z.string().optional(),
});
```

`attribution` is `Place lookup © OpenStreetMap contributors, ODbL`.

### `scene`

```ts
export const SceneSchema = z.object({
  scene_id: z.string(),
  source: z.enum(SCENE_SOURCES),
  tier: z.literal('T2').optional(),
  satellite: z.string().optional(),
  taken_at: z.string(),
  taken_until: z.string().optional(),
  days_from_request: z.number().int().optional(),
  m_per_px_native: z.number(),
  orbit_direction: z.enum(['ascending', 'descending']).optional(),
  covers_area_percent: z.number().optional(),
  covers_bbox: z.array(z.number()).length(4).optional(),
  area_cloud_percent: z.number().optional(),
  area_haze_percent: z.number().optional(),
  area_shadow_percent: z.number().optional(),
  area_clear_percent: z.number().optional(),
  area_unclassified_percent: z.number().optional(),
  scene_cloud_percent: z.number().optional(),
  cloud_basis: z.enum(['measured', 'provider_only', 'not_reported', 'not_affected']),
  title: z.string().optional(),
  license: z.string(),
  non_commercial: z.boolean(),
  credit: z.string(),
  served_by: z.enum(['planetary_computer', 'hot_openaerialmap', 'earth_search', 'noaa']),
});
```

`area_cloud_percent`, `area_haze_percent`, `area_shadow_percent`, and `area_clear_percent` add to 100 before rounding. `area_unclassified_percent` is the part of `area_clear_percent` that Sentinel-2 could not classify.

`covers_bbox` is absent when the pass covers the whole area, and when the box around the covered part fills more than 90% of it: its gaps then lie inside that box, and no smaller one avoids them. An image too small to leave a pixel on the check grid has `covers_area_percent` 0. In `imagery_find_scenes` its `covers_bbox` is then the box of what its outline holds inside the area, cut at its aslant edges, under the same limit of 90%.

### `image`

```ts
export const ImageSchema = z.object({
  picture_id: z.string().optional(),
  block: z.number().int(),
  role: z.enum(['scene', 'before', 'after', 'change_map', 'land_cover']),
  view: z.enum(VIEWS).optional(),
  width_px: z.number().int(),
  height_px: z.number().int(),
  m_per_px: z.number(),
  enlarged: z.boolean(),
  legend: z.array(z.object({
    color: z.string(),
    label: z.string(),
  })),
  source_urls: z.array(z.string()),
});
```

North is up in every picture. Pixels with no data are black in photographs and `#282828` in maps.

### Status of a chosen pass

| `status` | Meaning |
|:---------|:--------|
| `usable` | Covers at least 90% of the area and met `max_area_cloud`. Radar and NAIP need the cover only |
| `best_available` | None of the passes checked met both limits. This one has the most clear ground: the highest `covers_area_percent × area_clear_percent` |
| `cloud_unknown` | Covers at least 90%, but there is no cloud layer, or it leaves out more than 10% of the covered ground, as in some Planet images. The provider's figure, when there is one, met `max_area_cloud` |
| `none` | No picture could be shown. If reads failed, `complete: false` and a count in the notice distinguish this from a confirmed absence |
| `not_finished` | The deadline arrived first (`imagery_compare_dates` only) |

### `format()` text

- Each picture opens a section that ties the text to the block: `### Image block 1: before`, then every `scene` and `image` field, with the license and credit on a line of their own.
- Text written by others (`area.label`, `other_matches[].label`, `scene.title`, `credit`, event names and descriptions) goes through `escapeMarkdownInline()`. Event descriptions are printed as a block quote. URLs go through `markdownLink()`.
- Lists print every row and every field.

### Credit lines

| Source | `license` | `credit` |
|:-------|:----------|:---------|
| Sentinel-2 | `Copernicus Sentinel data terms` | `Contains modified Copernicus Sentinel data {year}` |
| Sentinel-1 | `CC-BY-4.0` | `Contains modified Copernicus Sentinel data {year}; terrain correction by Catalyst, licensed by Microsoft under CC BY 4.0` |
| Landsat | `Public domain (USGS)` | `Landsat {number} image courtesy of the U.S. Geological Survey, {year}` |
| NAIP | `Public domain (USDA)` | `U. S. Department of Agriculture, Farm Service Agency, NAIP {year}` |
| Vantor | `CC-BY-NC-4.0` | `© {year} Vantor, Vantor Open Data Program, CC BY-NC 4.0` |
| NOAA | `NOAA open data` | `Derived from NOAA National Geodetic Survey Emergency Response Imagery, {year}` |
| Maxar | `CC-BY-NC-4.0` | `© {year} Maxar, Maxar Open Data Program, CC BY-NC 4.0` |
| Planet | `CC-BY-NC-4.0` | `© {year} Planet Labs PBC, CC BY-NC 4.0` |
| OpenAerialMap | item `license`, else collection `license`, else `not stated` | `{oam:producer_name}, via OpenAerialMap, {license}` |
| Land cover | `CC-BY-4.0` | `Annual land cover {years} by Impact Observatory and Esri, CC BY 4.0` |
| Permanent water, surface water record, usual water | | `Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)` |
| Slope | | `Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved` |

`non_commercial` is true when the license holds `NC` as a term of its own, in any case.

### Shared error entries

Each tool declares its entries inline. They come from `SHARED_ERRORS` in `mcp-server/tools/shared/outputs.ts`, which holds the recovery texts; a tool spreads an entry and gives its own recovery where the shared one names something the tool does not have. The area resolver, the date parser, `applyCap`, and the services throw these with `data: { reason }`, so every entry but `unknown_scene`, `view_not_available`, and `deadline_exceeded` carries `thrownBy: 'service'`. A handler throws those three and the tool's own entries with a literal `ctx.fail('reason', …)`. The framework fills in `recovery` and `retryable` from the entry in both cases.

| reason | code | when |
|:-------|:-----|:-----|
| `invalid_area` | `ValidationError` | Not exactly one area form, half a coordinate pair, `size_km` with `bbox` or `geometry`, a malformed box or geometry, or a `place` made of numbers. The message names the problem |
| `ambiguous_place` | `ValidationError` | Several places share the name (see How an area resolves). The message lists each candidate's label, type, and the box the same call would use for it, so a state comes cut to 40 km in the picture tools; `data.candidates` holds the same |
| `place_not_found` | `NotFound` | The geocoder has no match |
| `geocoder_unavailable` | `ServiceUnavailable`, retryable | The geocoder failed after retries, or its queue is full |
| `area_too_large` | `ValidationError` | An explicit area is over 110 km on a side. The message gives both sides |
| `invalid_date` | `ValidationError` | See Dates. The message names the field. `imagery_measure_area` also raises it, with a recovery of its own, when the only season asked for has not begun |
| `view_not_available` | `ValidationError` | The source does not have the view |
| `noaa_tile_limit` | `ValidationError` | A named flight needs more than 64 tiles. Pass a smaller box |
| `unknown_scene` | `NotFound` | A `scene_id` is malformed, does not exist, or does not cover the area. When a named pass has no pixels in the area and its outline reaches a part of it, the recovery of `imagery_get_image` and `imagery_compare_dates` gives the box of that part, unless it is over 90% of the area |
| `over_limit` | `ValidationError` | A count input is over its cap and `IMAGERY_CLAMP_LIMITS` is false. The message names the field and the cap |
| `source_unavailable` | `ServiceUnavailable`, retryable | The catalog or renderer failed after retries, and no fallback could answer |
| `deadline_exceeded` | `Timeout`, retryable | 50 s passed with nothing to return |
| `server_busy` | `RateLimited`, retryable | The raster queue is full, or the call waited 10 s in it. `data.retryAfter` gives the seconds |

## Tools — detail

Descriptions, the texts of fields, and recovery texts are in the definition files. This section gives the shapes and the rules behind them.

### `imagery_get_image`

```ts
input: z.object({
  ...areaInput,
  date: blank(DateTextSchema.default('latest')),
  search_days: blank(z.number().int().min(1).default(30)),
  scene_id: blank(SceneIdSchema.optional()),
  view: blank(ViewSchema.optional(), VIEW_ALIASES),
  source: blank(SourceChoiceSchema.default('auto'), SOURCE_ALIASES),
  max_area_cloud: blank(z.number().min(0).max(100).default(20)),
  size_px: blank(z.number().int().min(64).default(1024)),
})
```

```ts
output: z.object({
  status: z.enum(['usable', 'best_available', 'cloud_unknown', 'none']),
  area: AreaSchema,
  scene: SceneSchema.optional(),
  image: ImageSchema.optional(),
  skipped: z.array(SkippedSchema),
  not_checked: z.number().int(),
  sharper: z.array(z.object({
    scene_id: z.string(),
    date: z.string(),
    m_per_px: z.number(),
    covers_area_percent: z.number().optional(),
    covers_bbox: z.array(z.number()).length(4).optional(),
    license: z.string(),
    non_commercial: z.boolean(),
  })).optional(),
})
```

`SkippedSchema`: `scene_id` (string), `date` (string), `reason` (`area_cloud` | `partial_cover` | `damaged` | `no_data` | `read_failed`), `area_cloud_percent` (number, optional), `covers_area_percent` (number, optional).

**Picking a pass** (`ScenePicker.pick`):

1. Search the window and group records into passes.
2. Order the passes. `latest`: newest first. A day: smallest time distance first. A month or year: passes inside it by the provider's cloud figure, lowest first, then passes outside it by distance. For an occasional source, passes whose record footprints (the item `geometry`, not its box) hold at least 90% of the area come before the rest.
3. Check passes four at a time in that order. A check reads the class layer, or the mask of `visual`, over the area on the check grid.
4. Take the first pass in order that is `usable` or `cloud_unknown`. For Sentinel-2 its red band is read at 64 px first; a damaged pass is skipped (see Scene rules) and picking goes on.
5. Stop after 40 passes or 30 s. With no such pass, take `best_available`.
6. A pass whose picture the image service turns out not to have goes to `skipped` as `read_failed`, and picking goes on without it.

A `scene_id` skips steps 1, 2, and the damage test. That pass is shown whatever its cloud, and `max_area_cloud` still decides its `status`.

**Sharper images** are looked up beside the picture. Once the picture is ready and its raster slot is released, the handler waits at most 1 s (`LIMITS.besideWaitMs`, bounded by the remaining call budget) for the lookup to finish; without a picture it waits for the lookup to finish, since the list is then the best answer left. Of the finer passes in each occasional source, prefer the nearest whose outline covers at least 90%. Otherwise prefer the largest estimated share, breaking ties by date distance. Drop estimates that round to zero. Keep source order. These are outline estimates with no pixel reads. Use `covers_bbox` for the part reached when its box covers less than 90% of the area.

**Notice fragments**

| Condition | Fragment |
|:----------|:---------|
| `none`, regular source | `No {source} pass covers this area within {n} days of {date}. Raise search_days, or call imagery_find_scenes with a wider start and end.` |
| `none`, no source searched has an image here (the newest pass of every source is looked up first) | Non-publishers: `{source} has no image of this area at any date. Its coverage: {coverage}.` Disaster publishers (`vantor`, `maxar`, `planet`): `The searched OpenAerialMap catalog holds no {source} image of this area. Its coverage: {coverage}.`, followed by `Listed event(s) missing from the searched copy here: {event_id} ({catalog_url})…` (up to 3 named, then `, and {n} more.`) when listed events of those publishers cover the area and are verified missing from OpenAerialMap. Both end with `Set source to {others}, which have images here.` when other sources have images |
| `none`, `latest`, and a newest pass exists | `No {source} pass covers this area within {n} days of today. The newest is from {date}; pass that day as date to see it.` |
| `none`, occasional source with images from other dates | Non-publishers: `{source} has no image of this area near {date}. Call imagery_find_scenes with sources set to {source} for every date it has, or set source to auto.` Disaster publishers: `The searched OpenAerialMap catalog holds no {source} image of this area near {date}.`, plus `Listed event(s) missing from the searched copy here: …` when applicable, then `Call imagery_find_scenes with sources set to {source} for the dates in the searched copy, or set source to auto.` |
| `none`, and the days searched lie outside the time a source has images of | Also `The days searched lie outside the archive: {source} images [in {untilScope}] run from {month} {on\|to {month}}.` For `maxar`, `untilScope` is `the searched OpenAerialMap copy` |
| `none`, and OpenAerialMap copies were left out | Also `Uploads left out because they repeat a {publisher} image: {n}. Set source to {publisher} to see the originals.` |
| `best_available`, over the cloud limit | `Every pass checked had more than {limit}% cloud over the area; this is the clearest. Raise search_days, or {radar advice}.` When some passes were rejected for another reason: `No pass that covers the area had {limit}% cloud or less. This one has the most clear ground, with {p}% cloud over the area. …` |
| A `scene_id` over the cloud limit | `This pass has {p}% cloud over the area. Leave scene_id out to get a clearer one.` |
| `best_available`, cover under 90% with all reads conclusive | `No pass covers 90% of the area; this one covers {p}%. Pass its covers_bbox as bbox to see that part alone.` For a `scene_id`, or when a rejected pass covers 90%, the first sentence reads `This pass covers {p}% of the area.` Without a `covers_bbox` the second sentence reads `The gaps lie all over the area, so a smaller box does not avoid them.` |
| `cloud_unknown` | `{source} publishes no cloud layer, so cloud over the area was not measured.` For Planet: `This planet image has no cloud layer for this area, so …` |
| Failed reads beside a checked but empty or `best_available` pass | Mark incomplete and give the number of unread passes. Count a failed damage check once. A confirmed missing file alone leaves the result conclusive |
| `m_per_px` over 4 times `m_per_px_native` | `The source has {native} m pixels and this picture {m} m. For full detail, pass an area of {k} km or less with size_px 2048.` `k` is 2.048 × `native`. An area within that size reads `For full detail, raise size_px to {px}.` |
| Picture under 100 px on its longest side | `The area is only {n} {source} pixels across. Pass a larger area, or use a sharper source.` |
| `auto` used Landsat after 2015-07 | `Sentinel-2 has no pass here in this window, so Landsat at 30 m was used.` |
| `not_checked` > 0 and the status is `best_available` or `none` | `{n} more passes in the window were not read. Set date to another day to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.` The unread passes are the last in the reading order, so a smaller `search_days` would only drop them |
| The search stopped at 10,000 records | `The search stopped at 10000 records, so passes before {date} are missing. Pass a smaller area or an earlier date to reach them.` |
| `sharper` is absent, or a source of it did not answer | `Sharper images from {sources} are not listed, because the lookup did not finish. Call imagery_find_scenes with sources set to {sources} for them.` |
| `served_by` is `earth_search` | `Planetary Computer did not answer, so the same pass was read from the Earth Search copy.` |

The radar advice is `set view to radar to see through cloud` with `source: auto`, and otherwise `set source to sentinel-1 and view to radar to see through cloud`, so the values named always work together. It is left out when the days asked for end before October 2014, when no radar satellite of this archive flew. Advice to raise `search_days` is left out once it is at its cap.

**Deadline.** Picking stops at 30 s and the best pass so far is rendered. When no check has finished, the call fails with `deadline_exceeded`. `complete` is false when one of the last three conditions before `served_by` holds.

**Errors:** all shared entries.

**Example** (`{ "place": "Paiporta", "date": "2024-10-23" }`):

```json
{
  "status": "usable",
  "area": {
    "label": "Paiporta, l'Horta Sud, Valencia, Valencian Community, Spain",
    "resolved_from": "place", "bbox": [-0.425914, 39.412803, -0.401712, 39.436651],
    "width_km": 2.1, "height_km": 2.6, "area_km2": 5.52, "other_matches": [],
    "attribution": "Place lookup © OpenStreetMap contributors, ODbL"
  },
  "scene": {
    "scene_id": "sentinel-2/S2A_20241026T105131_R051", "source": "sentinel-2", "satellite": "Sentinel-2A",
    "taken_at": "2024-10-26T10:51:31Z", "days_from_request": 3, "m_per_px_native": 10,
    "covers_area_percent": 100, "area_cloud_percent": 0, "area_haze_percent": 0,
    "area_shadow_percent": 0, "area_clear_percent": 100, "scene_cloud_percent": 20.9,
    "cloud_basis": "measured", "license": "Copernicus Sentinel data terms", "non_commercial": false,
    "credit": "Contains modified Copernicus Sentinel data 2024", "served_by": "planetary_computer"
  },
  "image": {
    "block": 1, "role": "scene", "view": "natural", "width_px": 415, "height_px": 530, "m_per_px": 5,
    "enlarged": true, "legend": [],
    "source_urls": ["https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/-0.425914,39.412803,-0.401712,39.436651/415x530.jpg?..."]
  },
  "skipped": [
    { "scene_id": "sentinel-2/S2B_20241021T105009_R051", "date": "2024-10-21", "reason": "area_cloud", "area_cloud_percent": 100 }
  ],
  "not_checked": 0,
  "sharper": [
    { "scene_id": "maxar/105001003E84F500", "date": "2024-10-26", "m_per_px": 0.47, "covers_area_percent": 100, "license": "CC-BY-NC-4.0", "non_commercial": true }
  ],
  "complete": true
}
```

### `imagery_compare_dates`

```ts
input: z.object({
  ...areaInput,
  event_date: blank(DateTextSchema.optional()),
  before: blank(SceneIdSchema.optional()),
  after: blank(SceneIdSchema.optional()),
  search_days: blank(z.number().int().min(1).default(45)),
  view: blank(ViewSchema.optional(), VIEW_ALIASES),
  source: blank(SourceChoiceSchema.default('auto'), SOURCE_ALIASES),
  max_area_cloud: blank(z.number().min(0).max(100).default(20)),
  change: blank(z.enum(['none', 'burned_area', 'vegetation', 'open_water', 'new_water_radar']).default('none')),
  size_px: blank(z.number().int().min(64).default(1024)),
})
```

```ts
const SideSchema = z.object({
  status: z.enum(['usable', 'best_available', 'cloud_unknown', 'none', 'not_finished']),
  scene: SceneSchema.optional(),
  image: ImageSchema.optional(),
  runners_up: z.array(z.object({
    scene_id: z.string(),
    date: z.string(),
    area_cloud_percent: z.number().optional(),
    area_clear_percent: z.number().optional(),
    covers_area_percent: z.number(), // for radar by the outline: passes of other orbits are not read
    orbit_direction: z.enum(['ascending', 'descending']).optional(),
  })),
});

output: z.object({
  area: AreaSchema,
  event_date: z.string().optional(),
  before: SideSchema,
  after: SideSchema,
  change: ChangeSchema.optional(),
})
```

`ChangeSchema`:

| Field | Type | Notes |
|:------|:-----|:------|
| `kind` | enum | The `change` asked for |
| `status` | `measured` \| `not_measured` | |
| `reason` | `side_missing` \| `no_common_clear_ground` \| `steep_terrain` \| `not_finished`, optional | With `not_measured`. The second and third apply when `compared_percent` is under 1; the larger exclusion names the reason |
| `changed_km2` | number, optional | Sum of the classes with `counted: true` |
| `compared_percent` | number, optional | Share of the area the method could judge: read on both dates, and not in `excluded` |
| `excluded[]` | `{ reason, percent }` | Shares of the whole area left out: `cloud` (haze and shadow included), `no_data`, for `new_water_radar` `permanent_water` and `steep_terrain`, for `burned_area` and `vegetation` `water`, and for all three optical methods `snow` (classed as snow or ice on either date). The first that applies in that order counts, so the shares and `compared_percent` add to 100 before rounding |
| `classes[]` | `{ key, label, color, km2, percent_of_compared, counted }` | Every class, zero included. Empty when not measured |
| `before_km2`, `after_km2` | number, optional | Open water on each date, over the compared ground |
| `before_median`, `after_median` | number, optional | Vegetation index on each date, over the compared ground |
| `image` | `ImageSchema`, optional | The change map, with `measured` |
| `method` | `MethodSchema` | See Measurement methods |

**Picking the pair**

| Sides given by | Before | After |
|:---------------|:-------|:------|
| `event_date` | Last usable pass before the event day or month | First usable pass after it |
| A day | Nearest usable pass in the search window | Same |
| A month, year, or range | Usable pass inside it, latest first | Usable pass inside it, earliest first |
| `latest` | | Newest usable pass |
| A `scene_id` | That pass, whatever its cloud | That pass |

`event_date` is a day or a month. A year, a range, and `latest` are `invalid_date`.

1. The two search windows never overlap. With `event_date`, one ends the day before the event and the other starts the day after it. A side that names a day of the event is searched from the day beside the event, and a `scene_id` of such a day is taken at its word. With a day on both sides and no `event_date`, they meet halfway between the two days. A side given as a `scene_id` bounds the other side's window.
2. `auto` with `change: none`, a natural view, and no `scene_id` first looks for disaster releases. They are used when a pass on each side covers at least 90% of the area, no measured or provider cloud figure is over `max_area_cloud`, and the after pass is within `search_days` of the event or date. Pairs with pixels of 1 m or finer, which show single houses, are tried before the others, so a Planet image at 4 m never takes the place of a finer release. Two passes from one publisher win over a mix.
3. Otherwise `auto` takes Sentinel-2 when both sides fall on or after 2015-07-01, else Landsat for both. When Sentinel-2 lacks passes on a side, Landsat takes its place on both.
4. Radar sides share `sat:relative_orbit`. For each orbit with a pass on both sides, take the first pass of each side in the order of the table. Use the orbit whose two passes lie the fewest days from the days the sides stand for, added up, then the one with the fewest days between the two, then the one with the earlier after pass. An event side stands for the day beside the event, so there the first two rules come to the same. Two days named by the caller are met before an orbit that flew over days earlier. When a pass of that pair covers less than 90% of the area, the next orbit is tried. When no orbit has both, the after side is shown, or else the pass the caller named; the other side is `none`, and `runners_up` lists its passes unread.
5. With a `scene_id` on one side, the other is searched in `source`, or in the same source (and for radar the same orbit) when `source` is `auto`.
6. Sides from different sources are allowed when `change` is `none` and both sources have the view. A `change` needs one source on both sides. Two radar passes of different orbits are `sides_do_not_match` whatever `change` is.
7. Each side checks at most 24 passes, in the order of the table. For radar that holds for each orbit tried. Picking stops at 25 s.
8. With a `change` measured from optical passes, `max_area_cloud` holds for cloud, haze, and shadow together, because the change leaves out the ground below all three. For pictures alone it holds for cloud, because the ground often shows through haze.

Both pictures use one grid, sized by the sharper of the two sensors. The change is computed on the measurement grid (at most 1024 px), so `changed_km2`, `compared_percent`, class areas, and medians stay independent of `size_px`. When `size_px` is smaller than the measurement grid's longest side, the change map is reduced to `size_px` (`reduceGrid`, `paintReducedChangeMap`) by majority vote over source pixel centers while preserving aspect ratio and 180°-meridian parts; ties break in legend order (change classes, then exclusion colors in table order, unchanged last), and an output pixel won by unchanged ground takes the backdrop shade nearest to the mean gray of its unchanged source pixels. Above 1024 px the change map stays at the measurement grid size because the measurement grid itself is capped at 1024 px.

**Order of work.** Pictures come first, then the change step. Above 1024 px the two pictures are made one after the other. With a `geometry`, the colors of the change map appear only inside it.

**Blocks.** 1 before, 2 after, 3 change map. When a side is missing the numbers close up, so `image.block` is always the real position.

**Notice fragments**

| Condition | Fragment |
|:----------|:---------|
| A side is `none`, regular source | `No {source} pass was found {before\|after} the event within {n} days. Raise search_days, or call imagery_find_scenes to see which passes exist.` A side given by dates names the days searched instead of the event |
| The same after an event so recent that its window is still open | `No {source} pass was found after the event up to today, {date}. New passes come every few days, so call again later, or call imagery_find_scenes to see which passes of other sources exist.` |
| No day of a side has passed yet | `No day {side} {the event\|the other side} has passed yet, so no pass exists. Call again in a few days.` When `after` is empty because `event_date` is the current running month and today is past day 1: `The month {YYYY-MM} has not ended yet, so no day after it has passed. Give the event day as YYYY-MM-DD in event_date to look for passes after that day.` |
| A side is `none`, occasional source | Non-publishers: `{source} has no image {before\|after} the event here. Set source to auto, or call imagery_find_scenes with sources set to {source} for every date it has.` Disaster publishers: `The searched OpenAerialMap catalog holds no {source} image {before\|after} the event here. Set source to auto, or call imagery_find_scenes with sources set to {source} for the dates in the searched copy.` When a searched disaster publisher has no pass on either side and a listed event of it covers the area but is verified missing from OpenAerialMap, also `Listed event(s) missing from the searched copy here: {event_id} ({catalog_url})…` |
| A side is `none`, and its days lie outside the time a source has images of | As for `imagery_get_image` |
| A side is `none` for want of a shared orbit | `The sentinel-1 passes before and after are from different orbits, which see the ground from different sides, so none is shown for {side}. Raise search_days to reach an orbit that both sides share, or call imagery_get_image with a scene_id from runners_up.` |
| A side is `best_available`, over the cloud limit | `The {side} picture has {p}% cloud over the area. {ways}.` With a `change`: `… {p}% cloud, haze, or shadow over the area.` The ways named are those that apply: a pass from `runners_up`, a larger `search_days`, `imagery_find_scenes` when the side was a `scene_id`, the radar advice of `imagery_get_image` when `change` is `none`, and `new_water_radar` when it is `open_water` |
| A side is `best_available`, cover under 90% | `The {side} picture covers {p}% of the area. Pass its covers_bbox as bbox to compare that part alone.` Without a `covers_bbox`: `The {side} picture covers {p}% of the area. The gaps lie all over the area, so a smaller box does not avoid them.` |
| Passes of a side without a good one were left unread | `{n} more passes for {side} were not read. Name another day as {side} to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.` |
| Landsat took the place of Sentinel-2 | `Sentinel-2 does not have a pass on both sides here, so Landsat at 30 m was used.` |
| The sides come from two sources | `Before is from {a} and after from {b}; their cameras differ in color and sharpness.` |
| `auto` passed over disaster releases that touch the area on both sides | `Sharper disaster images exist here but do not cover 90% of the area on both sides. Pass a smaller bbox, or set source to disaster_release.` For cloud: `… but have more than {limit}% cloud on a side.` For time: `… but could not be read in time.` When pixels fail, `The image service could not read the disaster passes. Retry with source set to disaster_release.` When their catalog failed: `The catalog of disaster images did not answer, so sharper images may exist.` Each then names `disaster_release` |
| A side lacks a definitive answer after failed checks | Name the affected side and failed pass count, keep any pictures and mark incomplete. Unavailable releases can fall back to regular imagery under `auto` |
| A change uses Tier 2 Landsat imagery | Warn that alignment can produce narrow bands of apparent change along edges |
| A source without a cloud layer, a search cut at 10,000 records, a picture under 100 px, a pass read from Earth Search | As for `imagery_get_image` |
| `m_per_px` over 4 times the native size of either side | As for `imagery_get_image` |
| `burned_area` was measured, and `event_date` chose the pass after | `The pass after is from {date}, {n} days after event_date, and ground that burned later is not in changed_km2. If the fire went on, call again with after set to a day once it was out.` |
| Calendar-year distance between the passes over 60 days (wrapping across December and January), `burned_area` or `vegetation` | `The passes are {n} days apart in the calendar year, so seasonal change is part of the result.` |
| `compared_percent` under 70 | `The method could judge {p}% of the area; changed_km2 covers that part alone. Left out: {excluded, largest first}.` |
| A change was measured, and a pass in `runners_up` shows at least 10 points more of the area | `The {side} pass is clear over {p}% of the area, and {scene_id} of {date} over {q}%. Pass that as {side} to judge more of the ground.` |
| A change was measured, and Sentinel-2 could not classify 10% or more of a pass | `sentinel-2 could not classify {p}% of the {side} pass, and that ground was measured as clear. It is often the edge of cloud, burned ground, or coastal water; the {side} picture shows which.` Left out when the check and the bands came from different services, whose class layers can be of different versions |
| `reason` is `steep_terrain` | `Slopes over 5 degrees fill {p}% of the area, and there radar cannot tell new water from terrain. Compare the two radar pictures, and call again with source sentinel-2, change none, and view left out for the first clear pass after the event.` |
| `reason` is `no_common_clear_ground` | `Only {p}% of the area could be judged on both dates, so no change was measured. Left out: {excluded, largest first}. Pass clearer passes from runners_up as before or after, or raise search_days.` Radar gets no such advice, because cloud does not hide the ground from it |
| `open_water` was measured without the record or the elevation | As for `imagery_measure_area`, with `the change` in place of `the rows` and no word on `water_record` |
| A change was measured over a place cut to its center, or over a geometry narrower than a measured pixel | As for `imagery_measure_area` |
| No pass of a side was read in time | `No pass for {side} could be read for cloud in time.` with the passes to name |
| A step was not finished | `{The {side} picture was not made\|The change was not measured} {in time\|because the image service failed\|because the image service does not have it}. Call again with before set to {scene_id} and after set to {scene_id} to go on from there.` |

**Deadline.** A side that did not finish is `not_finished`. A change step that did not finish is `not_measured` with `reason: not_finished`. What finished is returned with `complete: false`, and the notice names the scene IDs to pass as `before` and `after` to go on from there. That call finds the checks and the finished pictures kept, so its time goes to the rest: over 100 km at 2048 px, two pictures and a change do not fit into one call. A pass whose picture the image service does not have gives way to the next runner-up, for radar one of the same orbit, or else to `another day`. An image service that fails after the first picture ends the same way. With neither side finished the call fails with `deadline_exceeded`. `complete` is also false when passes of a side without a good one were left unread, when a search was cut, when it is unknown whether disaster releases exist, when those found could not be read in time, and when `open_water` was measured without one of its undated layers.

**Errors:** all shared entries, plus:

| reason | code | when |
|:-------|:-----|:-----|
| `dates_required` | `ValidationError` | No `event_date`, and `before` or `after` is missing |
| `sides_out_of_order` | `ValidationError` | `before` is not earlier than `after`, the two ranges overlap, or a side lies on the wrong side of `event_date` |
| `sides_do_not_match` | `ValidationError` | A `change` with sides from different sources, or two radar passes from different orbits. The message names both |
| `change_not_available` | `ValidationError` | The source cannot give the change asked for |

### `imagery_measure_area`

```ts
input: z.object({
  ...areaInput,
  measure: z.enum(['vegetation', 'open_water', 'snow', 'surface_temperature']),
  start: DateTextSchema,
  end: blank(DateTextSchema.optional()),
  every: blank(z.enum(['pass', 'month', 'year']).default('month')),
  season: blank(z.string().max(200).optional()),
  min_clear_percent: blank(z.number().min(1).max(100).default(80)),
  source: blank(z.enum(['auto', 'sentinel-2', 'landsat']).default('auto'), SOURCE_ALIASES),
  max_points: blank(z.number().int().min(1).default(6)),
})
```

```ts
output: z.object({
  status: z.enum(['ok', 'no_usable_dates']),
  area: AreaSchema,
  measure: z.enum(['vegetation', 'open_water', 'snow']),
  source: z.enum(['sentinel-2', 'landsat']),
  rows: z.array(RowSchema),
  gaps: z.array(z.object({
    period: z.string(),
    reason: z.enum(['no_pass', 'too_cloudy', 'partial_cover', 'damaged', 'read_failed']),
    best_clear_percent: z.number().optional(),
  })),
  first_to_last: FirstToLastSchema.optional(),
  water_record: WaterRecordSchema.optional(),
  method: MethodSchema,
  license: z.string().optional(), // absent without a row, as is credit
  credit: z.string().optional(),
  next_start: z.string().optional(),
})
```

`RowSchema`: `period`, `date`, `scene_id`, `clear_percent`, then for `vegetation` `mean`, `median`, `p10`, `p90`; for `open_water` and `snow` `km2` and `percent_of_clear`. For `surface_temperature`, return `mean_c`, `median_c`, `p10_c` and `p90_c`. Use only the fields for the measure requested. A row using any Tier 2 Landsat record carries `tier: "T2"`. `open_water` rows also have `usual_water_clear_percent`: how much of the ground that is usually water was clear in the pass. It is absent when the record could not be read or has no such ground.

`FirstToLastSchema`: `from`, `to` (dates), `common_clear_percent`, then `median_change` (vegetation), `median_change_c` (surface temperature), or `from_km2`, `to_km2`, and `change_km2` (the others).

`clear_percent` is a share of the whole area, so ground the pass does not cover is not clear.

`WaterRecordSchema`: `from` and `to` (`1984-03` and `2020-12`), `ever_water_km2` (water seen at least once), `usual_water_km2` (water in at least half of the observations), `classes[]` of `{ class, km2 }` for every class of the record's transitions layer (see Measurement methods), `covers_percent` (share of the area the record covers), and `credit`. When it cannot be read the field is absent, `complete` is false, and the rows stand. When the record holds nothing for the area, such as south of 60° S, the field is absent and the notice says so.

**Periods.** With `every: year`, a period is a calendar year from the year of `start` to the year of `end`, or its `season`. Each year is searched by itself, because a search over all years returns every month of them. `next_start` is a year for `year`, a month for `month`, and a day for `pass`. Up to four periods are worked on at once, oldest first, and fewer when one pass over the area takes many requests: more would all end late. Periods before the source began are left out and named in the notice, and so is a season that has not begun.

**Picking a pass per period.** `pass`: every pass is its own period. `month` and `year`: order the period's passes by the provider's cloud figure, check them three at a time, stop at the first batch that holds a pass at least 95% clear, and check at most 6. The clearest one checked is used when it meets `min_clear_percent` and covers at least 90% of the area. A pass that turns out less clear on the measurement grid becomes a gap. Landsat 7 passes with striped gaps are checked only when no other pass is usable. A failed read without a usable pass makes the period incomplete. A checked pass with zero cover beside a failed read gives a `read_failed` gap. A partial or cloudy pass retains its evidence. A series with a Tier 2 row warns about positional uncertainty.

**Notice fragments**

| Condition | Fragment |
|:----------|:---------|
| Time ran out | `The time for one call ran out before the series ended.` |
| `next_start` present | `This call covered {first} to {last}. Call again with start {next_start} for the rest.` With `source: auto` and a start that would now choose the other satellite: `… with start {next_start} and source {source} …` With `first_to_last`, also `first_to_last covers this call alone. For the change over the whole series, pass its first and last scene_id to imagery_compare_dates as before and after, with change {measure}.`; for `snow` the first of these two sentences alone |
| `no_usable_dates`, a period had cloud | `No period had a pass at least {p}% clear. Lower min_clear_percent, set every to year, or use a smaller area.` With `every: year` and a season: `… widen season …` |
| `no_usable_dates`, no cloud, but damaged passes | `The passes found here hold no usable values. Choose other periods, or set source to landsat.` The last part is left out for Landsat |
| `no_usable_dates`, every pass covers too little | `No pass read covers 90% of the area. Use a smaller area: pass bbox as [{box}], the part that the pass of {period} covers.` Without such a box: `No pass read covers 90% of the area. The gaps lie all over the area, so a smaller box does not avoid them. Choose other periods.` |
| `no_usable_dates`, no pass at all | `No {source} pass covers this area in the periods searched. Call imagery_find_scenes with a wider start and end to see which passes exist, or set source to landsat.` When the source has none at any date, which the newest pass of every source tells: `{source} has no image of this area at any date. Its coverage: {coverage}. Set source to {other}, which has images here.` |
| A period is `read_failed` | `The images of {periods} could not be read. Call again with source {source} and start and end set to one of them to try once more.` For mixed gaps the notice starts with `Some images`. A single period is named instead of `one of them` |
| The series starts before the source did | `{source} has no images before {date}, so the series starts there. Set source to landsat for earlier dates.` |
| A season has not begun | `The season of {year} has not begun, so that year is left out.` |
| The last period is still running | `{period} is not over, so a later pass can still change its row or fill its gap.` |
| Two rows or more without ground clear in both | `No ground was clear in both the first and the last row, so first_to_last is left out.` |
| Rows read from Earth Search | `Planetary Computer did not answer, so the passes of {dates} were read from the Earth Search copy.` |
| `open_water` rows with under 90% of the usual water clear | `Cloud, or sun glint that the source takes for cloud, hid over 10% of the usual water on {dates}, so km2 misses part of it there. Set every to pass over the same months to see their other passes.` The advice is left out with `every: pass` |
| The surface water record could not be read | `The surface water record could not be read, so water_record is left out and the rows can miss water under sun glint or on shaded slopes. Send the same call again to read it.` `water_record` is read on a grid of its own for Sentinel-2, so either part can stand alone |
| The surface water record holds nothing here | `The surface water record holds nothing for this area, so water_record is left out.` |
| A place cut to its center | `The place is over 110 km on a side, so the result covers a 40 km square around its center alone. Name a town in it or pass a bbox for another part.` |
| A geometry narrower than a measured pixel | `The geometry is narrower than one measured pixel, so the figures cover the box around it.` |
| The elevation could not be read, `open_water` | `The elevation data could not be read, so the rows can count shaded slopes as water. Send the same call again to read it.` |
| `every: pass` or `month` across more than one year, `vegetation`, and at least one row | `Greenness follows the seasons; compare the same months, or set every to year with a season.` |
| `every: year` without `season` | `Each row is the clearest pass of its year, so rows come from different months. Set season, such as 7-8, to compare like with like.` |
| `every: year` with `season`, `vegetation` or `snow`, and rows more than 30 days apart within the season | `Within the season the passes lie up to {n} days apart, from {date} to {date}. {Greenness\|Snow cover} changes in that time, so narrow season to compare like with like.` |
| `open_water` rows after 2020 | `The surface water record ends in December 2020, so water_record does not cover later rows.` |
| Landsat rows from both sensor generations | `Rows mix Landsat {a} and Landsat {b} sensors, whose bands differ slightly.` |

**Deadline.** A raster slot is held for the reads alone, never for the choices. All passes are chosen before the first is measured, which takes one slot for all reads. The choices leave 10 s for the reads and 5 s more for every pass chosen, up to half of the call, and stop there. Passes that take so many requests that one period fills the queue, as Sentinel-2 does over 100 km, are measured as soon as they are chosen: the choices for later periods could otherwise use up the time for the first row. When no slot is free for a later turn, the rows before it are returned. `next_start` is set to the first unfinished period, rows before it are returned, rows after it are dropped so that no period comes twice, and `complete` is false.

**Errors:** all shared entries except `unknown_scene` and `view_not_available`, plus `measure_not_available` for Sentinel-2 temperature and `invalid_season` (`ValidationError`, `season` is not one month or a month range, or is given without `every: year`).

### `imagery_get_land_cover`

```ts
input: z.object({
  ...areaInput,
  years: yearsInput(2017, 2025), // up to nine years, default [2017, 2025]
  include_map: blank(z.boolean().default(false)),
  size_px: blank(z.number().int().min(64).default(1024)),
})
```

```ts
output: z.object({
  status: z.enum(['ok', 'not_mapped']),
  area: AreaSchema,
  years: z.array(z.object({
    year: z.number().int(),
    mapped_percent: z.number(),
    classes: z.array(z.object({
      class: z.enum(LAND_COVER_CLASSES),
      km2: z.number(),
      percent: z.number(),
    })),
    image: ImageSchema.optional(),
  })),
  change: z.array(z.object({
    class: z.enum(LAND_COVER_CLASSES),
    first_km2: z.number(),
    last_km2: z.number(),
    change_km2: z.number(),
  })),
  missing_years: z.array(z.number().int()),
  method: MethodSchema,
  license: z.string(),
  credit: z.string(),
})
```

`LAND_COVER_CLASSES`: `water`, `trees`, `flooded_vegetation`, `crops`, `built_area`, `bare_ground`, `snow_ice`, `rangeland`. Repeated years are one year. `image` is present with `include_map` when anything is mapped, and `change` is empty with one year or when no ground is mapped in both.

**Maps.** One PNG per year in the exact colors under Land cover. Measurements and `change` always run on the measurement grid (at most 1024 px), so `size_px` affects only the rendered map. `size_px` accepts 64 to 2048 (default 1024; clamped or `over_limit` above 2048), while maps stay at most 1024 px because the measurement grid is capped at 1024 px. When the measurement grid is larger than `size_px`, it is reduced (`reduceGrid`, `reduceLandCover`) by majority vote over source pixel centers, breaking ties in `LAND_COVER` order with dark (`#282828`: outside the geometry, no data, or cloud) last, and the legend lists only the classes and unmapped categories that appear in the reduced map pixels. When the measurement grid fits inside `size_px`, a small map is enlarged by an integer factor up to `min(size_px, 1024)` so a small area can be read without growing past `size_px` or 1024 px. Ground outside a geometry is dark, as is ground without data.

**Notice fragments:** `not_mapped`: `The land cover maps hold no data here. Use imagery_get_image for a picture of the area.` A missing year: `{years} could not be read; call again with years set to them.` More than one year: `The maps are classified by a model each year, so small changes can be classification noise.` An area across the 180° meridian: `Along the 180° meridian the maps have gaps and show some land as water. Compare mapped_percent between years, and check the area with imagery_get_image.`

**Deadline.** Years read by then are returned; the rest go to `missing_years` with `complete: false`.

**Errors:** the shared area entries, `over_limit`, `source_unavailable`, `deadline_exceeded`, `server_busy`.

### `imagery_find_scenes`

```ts
input: z.object({
  ...areaInput,
  start: blank(DateTextSchema.optional()),
  end: blank(DateTextSchema.optional()),
  sources: blank(z.array(blank(SceneSourceSchema, SOURCE_ALIASES)).max(SCENE_SOURCES.length).optional()),
  max_area_cloud: blank(z.number().min(0).max(100).optional()),
  sort: blank(z.enum(['newest', 'clearest']).default('newest')),
  near_date: blank(DateTextSchema.optional()),
  scene_ids: blank(z.array(SceneIdSchema).max(50).optional()),
  include_files: blank(z.boolean().default(false)),
  assets: blank(z.array(z.string().max(100)).max(50).optional()),
  limit: blank(z.number().int().min(1).default(10)),
  cursor: blank(CursorSchema.optional()),
})
```

```ts
output: z.object({
  area: AreaSchema,
  start: z.string().optional(),
  end: z.string().optional(),
  total_passes: z.number().int(),
  scenes: z.array(SceneSchema.extend({
    area_checked: z.boolean(),
    files: z.array(FileSchema).optional(),
  })),
  filtered_out: z.number().int(),
  unknown_scene_ids: z.array(z.string()),
  latest_by_source: z.array(z.object({
    source: z.enum(SCENE_SOURCES),
    date: z.string(),
    scene_id: z.string(),
  })).optional(),
  next_cursor: z.string().optional(),
})
```

`FileSchema`: `asset` (string, for example `B04` or `visual`), `title` (string, optional), `url` (string), `m_per_px` (number, optional), `width_px` and `height_px` (integers, optional), `size_bytes` (integer, optional), `tile` (string, the tile or item the file belongs to: the publisher's own file ID, such as the NAIP quarter quad `ca_m_3912112_sw_10_060_20200709`), `taken_at` (string, UTC time of that tile), `open_with` (string, optional: "Open this URL first; its JSON answer holds a link to the file that works for a short time. Absent when url opens directly.").

**Paging.** A cursor from a default search before NOAA was added continues with its original sources. Only an omitted source list can match that earlier default, and the original area, ordering, dates and cloud filter must still match. The passes are put in order before any check. The cursor holds the sort key of the last pass taken, the last day of the first page, and a digest of the inputs that decide what is listed, so a pass published between two pages shifts nothing and a walk over midnight keeps its period. The time in the key is cut to the second, because the two Sentinel-2 catalogs date a pass milliseconds apart; `total_passes` can change by a few when a page comes from the other one. `near_date: latest` is the same order as `sort: newest`, so it holds over midnight too. `near_date` without `start` and `end` searches 60 days on both sides of that day in the regular sources, and every date in the others. Without `sources` every source but `sentinel-1` is listed. The digest covers the resolved box and not the name of the place, so a caller can go on with the `bbox` the first page returned; `limit`, `include_files`, and `assets` sit outside the digest and may change from page to page. A page takes passes from there until `limit` rows are kept or 3 × `limit` passes are read. `clearest` orders the passes by the provider's cloud figure, reads one page of them, and sorts the page by cover times clear share; passes without a cloud figure come last. The two Sentinel-2 catalogs can give a pass different figures, so with `clearest` a pass can repeat or be missing when one page comes from the other catalog. `next_cursor` is present while passes remain. Continuation is the framework's `encodeCursor` and `decodeCursor`; a digest that does not match fails as `cursor_mismatch`, and so does a place that no list has: another count of numbers in the sort key than the order has, a last day before 1982-08-01 or after today, or more than 1,000,000 entries passed.

**Files.** Sentinel-2: `visual`, the bands B01 to B12, and SCL. Landsat: the reflectance bands, `qa_pixel`, and where present `lwir` or `lwir11` and the thermal quality layer `qa`. Sentinel-1: `vv`, `vh`. NAIP: `image`. High-resolution sources: every image asset. Planetary Computer files carry `open_with: https://planetarycomputer.microsoft.com/api/sas/v1/sign?href={encoded url}`; that URL gives the person who opens it a token of their own. Files of the other sources open directly. `assets` takes up to 50 asset names (at most 100 characters each), matched without regard to case, and turns `files` on even when `include_files` is false; when no file of a pass matches, `files` is `[]` and `format()` prints `- files: none`.

**Notice fragments**

| Condition | Fragment |
|:----------|:---------|
| No passes | When following a date suggestion, leave out the cloud filter so it cannot hide the suggested pass. Drop the cursor when changing the search. When a newest pass lies before the period: `No pass in this period. The newest pass of each source here is in latest_by_source; set start to {date} or earlier to reach it.` When they are all later: `No pass in this period.`, then the archive line of `imagery_get_image` (`The days searched lie outside the archive: …`) when it holds for every listed source that has images here, then the day to go on with. When a search around the end of the period lists a pass of a source that passes every few days, that is `Pass near_date as {end}, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.` When it lists none, compare the last pass before the start with the first after the end. Name the nearer boundary pass, its source and side, preferring the later pass on ties. Use that date for `near_date`. Both lookups share 10 s. The end of the period stands all the same when another listed source has an image that is nearer to it than that pass, because `near_date` has no limit in those. When the day was not found out: `The newest pass of each source here is in latest_by_source; set end to {date} or later to reach it.` When none of the sources listed has any: non-publishers use `{source} has no image of this area at any date. Its coverage: {coverage}.`, and HOT publishers use `The searched OpenAerialMap catalog holds no {source} image of this area. Its coverage: {coverage}.` (plus `Listed event(s) missing from the searched copy here: {event_id} ({catalog_url})…` when verified missing), followed by `The newest pass of the other sources is in latest_by_source.` When no source has any: `No source has an image of this area at any date. They cover land and coast, not the poles.` for non-publishers alone, `No source in the searched catalogs has an image of this area. Regular sources cover land and coast, not the poles.` (+ missing listed events when any) when publishers are mixed in, or the publisher wording above when only publishers were asked for. When the lookup did not finish: `No pass in this period. Set an earlier start or a later end to look further.`, with the archive line in place of the second sentence when it holds for every listed source (+ missing listed events when any) |
| OpenAerialMap copies left out and their publisher not in `sources` | `{n} OpenAerialMap entries are copies of {publishers} images and were left out; add {publishers} to sources to list the originals.` |
| `unknown_scene_ids` not empty | `{n} scene_ids match no pass over this area; list the area without scene_ids to get valid ones.` |
| All filtered out | `All {n} passes read had more than {p}% cloud over the area. Raise max_area_cloud, or add sentinel-1 to sources.` |
| Rows with `area_checked: false` | `{n} rows were not read over the area in time; call again with their scene_ids.` |
| Rows the image service failed to deliver | `The image service did not deliver {n} rows, so cover and cloud over the area are missing there; call again with their scene_ids.` |
| Rows the image service has no image of | `The image service has no image of {n} rows over this area, so those passes cannot be shown.` |
| Rows read from the Earth Search copy | `Planetary Computer did not answer, so {n} Sentinel-2 passes come from the Earth Search copy.` |
| The same with `sort: clearest`, on a page with another before or after it | `The copy can give a pass another cloud figure, which moves it in the order of sort clearest. When the pages come from both catalogs, a pass can be on two of them or on none; with sort newest each keeps its place.` |
| A source failed | `{source} did not answer and is missing from this list; call again with sources set to it.` |
| The search stopped at 10,000 records | `The period holds more records than one search returns; total_passes counts back to {date}. Shorten the period for the rest.` |
| All filtered out, and more passes follow | `More passes follow on the page of next_cursor.` |
| The source of an ID in `scene_ids` did not answer | `The source of {id} did not answer; call again with that value in scene_ids.` |
| `latest_by_source` lookup did not finish or failed | `The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.` |
| `assets` names an asset no pass on the page has | `No pass on this page has an asset named {name}.` (or `No pass on this page has assets named {names}.`) |
| A source on the page matches none of the requested `assets` | `{source} has none of the requested assets on this page (available: {assets}).` (or `(no files listed)`; with several sources: `{sources} have none of the requested assets on this page. Available assets: {source} ({assets}); ….`) |

**Deadline.** Every pass on the page is returned; those not read have `area_checked: false` and no `area_*` figures, and `complete` is false. After four failed reads in a row a source is not asked again in the same call. `latest_by_source` is looked up beside the list: an empty list waits for it to finish, and a populated page waits at most 1 s (`LIMITS.besideWaitMs`, bounded by the remaining call budget). When the lookup does not finish or fails, `latest_by_source` is absent, `complete` is false, and the notice says so. An empty list whose sources all have their newest pass after the period then waits at most 10 s (`LIMITS.nearestCallWaitMs`) for the day to go on with. That search changes the notice alone, never `complete`.

**Errors:** all shared entries except `view_not_available` and `server_busy`, with `unknown_scene` only when no value of `scene_ids` matches, plus `cursor_mismatch` (`ValidationError`, `thrownBy: 'service'`, the cursor came from a call with other inputs). `invalid_cursor` (`InvalidParams`, `thrownBy: 'service'`) is a cursor that `decodeCursor` cannot read.

### `imagery_find_disasters`

```ts
input: z.object({
  query: blank(z.string().max(200).optional()),
  ...areaInput,   // optional here: at most one form, of any size
  since: blank(DateTextSchema.optional()),
  until: blank(DateTextSchema.optional()),
  publisher: blank(z.enum(['vantor', 'maxar', 'planet', 'noaa']).optional()),
  limit: blank(z.number().int().min(1).default(10)),
  cursor: blank(CursorSchema.optional()),
})
```

```ts
output: z.object({
  area: AreaSchema.optional(),   // carries the credit of the place name
  total_events: z.number().int(),
  events: z.array(z.object({
    event_id: z.string(),
    name: z.string(),
    publisher: z.enum(['vantor', 'maxar', 'planet', 'noaa']),
    event_date: z.string().optional(),
    first_image_date: z.string().optional(),
    last_image_date: z.string().optional(),
    areas: z.array(z.array(z.number()).length(4)),
    image_count: z.number().int().optional(),
    images_searchable: z.enum(['all', 'some', 'none', 'unknown']),
    description: z.string().optional(),
    license: z.string(),
    non_commercial: z.boolean(),
    credit: z.string(),
    other_releases: z.array(z.string()),
    catalog_url: z.string(),
  })),
  publishers_missing: z.array(z.enum(['vantor', 'maxar', 'planet', 'noaa'])),
  next_cursor: z.string().optional(),
})
```

**Matching.** Every word of the query has to be in the name, ID, description, or date (`2024-10`, `october 2024`, `oct 24`). Case, accents, quotes, and dashes make no difference. Words that tell no event apart, such as "in", "state", or "satellite images", are ignored. A query word matches the same word in singular or plural, the start of a longer word when it has four letters or more, or the second half of a compound such as wildfire or earthquake. Names that English writes in several ways, such as Turkey and Türkiye, find each other.

**Dates.** Publishers add images from years before a disaster to show the ground as it was, so image dates alone don't tell when it happened. An event begins on its published day; without one, a month before the month in its ID, because some releases carry the month they came out in; without a month, with the year in its ID, or else with its first image. It ends with the event or its last image, whichever is later. The event is over on the published day or the day in its ID, and at the end of the month when the ID names none. `since` and `until` compare with these two days.

**Other releases.** Two publishers rarely give one disaster the same name: Vantor's Bordeaux wildfire is Planet's Gironde wildfire. Events of different publishers that share ground and time name each other in `other_releases`.

**Large places.** The search reads no pixels, so its area has no upper size. A place over 110 km on a side is searched by its outline from the geocoder, simplified to about 5 km, and never cut to a square around its center: boxes of countries with far territories run around the globe, and coastal events lie far from any center.

**Areas.** Overlapping boxes of an event are joined while the joined box stays within 110 km a side. A box that is longer on its own, as a satellite strip can be, is cut into equal parts that fit. A box over 1,000 km on a side is a placeholder and is left out before that. An event has at most 2,000 parts.

**Searchability.** `images_searchable` states how much of each Vantor, Maxar or Planet event is searchable in the OpenAerialMap copy used by the image tools: `all`, `some` (later dates or listed areas are missing from the copy), `none` (not in the copy; use `catalog_url` for the publisher's open files), or `unknown` (the availability check could not finish). Availability is resolved for the current page alone (`DisasterIndex.availabilityOf`). NOAA maps its own flight index to the same field. Events before 2021 have catalog links only. A flight box may include transparent ground or gaps.

**Notice fragments.** When a publisher could not be read in full, qualify a miss as applying only to the available records. When coverage is unknown because NOAA supplied no footprint, advise retrying without the area. For zero hits with `query` across complete catalogs, use `No released event matches every word. Without "{words}", {n} events match: {event_ids}. Use fewer words, or give place or bbox instead of query.` The middle sentence names the smallest groups of words that keep events out, three at most, and the IDs when there are three or fewer. Words that match while the other filters don't: `{n} events match the words of query, but they do not fit the {filters} given. Leave that out to see them.` Zero hits without a query: `No event was released for this area and period. imagery_compare_dates covers any land at 10 m.`, or with `publisher`: `No event of this publisher was released for this area and period. Leave publisher out to search the others. …` A publisher missing: `The {publisher} catalog could not be read, so its events are not listed; call again in a few minutes.`

**Errors:** the shared area entries except `area_too_large`, `invalid_date`, `over_limit`, `cursor_mismatch`, `invalid_cursor`, `source_unavailable` (all four catalogs failed), `deadline_exceeded`.

### `imagery_list_reference`

```ts
input: z.object({
  topic: z.enum(['sources', 'views', 'measures', 'change_methods', 'land_cover_classes', 'licenses', 'limits']),
}),
output: z.object({
  topic: z.string(),
  rows: z.array(z.object({
    id: z.string(),
    description: z.string(),
    facts: z.array(z.object({
      name: z.string(),
      value: z.string(),
    })),
  })),
})
```

Served from `reference-tables.ts`, which is also where the services take thresholds, class codes, stretches, credit lines, and caps from. No errors beyond input validation.

### `imagery_save_picture`

Only stdio with `IMAGERY_SAVE_DIR` enables the tool. Otherwise `disabledTool` keeps it out of MCP registration and image records omit `picture_id`. The process retains its last 16 image blocks with per-picture attribution. Eviction and restart invalidate the ID.

The caller supplies only `picture_id`. The server exclusively creates a file in the configured folder using the role, ID and extension, adding a numeric suffix on collision. It writes the exact bytes sent to the client. The result repeats `legend`, `license`, `non_commercial` and `credits` alongside `path`, `file_name`, `size_bytes` and `mime_type`. For `unknown_picture`, repeat the original request. For `save_failed`, check the destination before retrying.

## Pixel rules

### Grid

- Width and height follow ground distance, because the grid is in degrees. The longest side is `size_px`.
- A picture pixel is never finer than half the sensor's pixel. A small area gives a smaller picture.
- Measurements use the native pixel (the coarsest band in the formula), or the pixel size that puts 1,024 px on the longest side, whichever is coarser.
- Checks count at most 256 px on the longest side.
- The area of a cell comes from its two latitudes on the ellipsoid. With `e² = f(2 − f)`, `b² = a²(1 − e²)`, and `q(φ) = sin φ / (1 − e² sin² φ) + ln((1 + e sin φ) / (1 − e sin φ)) / 2e`, a cell `Δλ` wide between `φ₁` and `φ₂` covers `(b² / 2) · Δλ · |q(φ₂) − q(φ₁)|`.
- A cell belongs to a geometry when its center is inside, by the even-odd rule over all rings. A geometry that holds no center at all, because it is narrower than a pixel, counts with the box around it, and the notice of every measured result says so.

### Views and stretch

A view is a fixed linear map from surface reflectance to 0 to 255. The limits never depend on the picture. `value = trunc(clamp((dn − lo) / (hi − lo), 0, 1) × 255)`.

| View | Red, green, blue | Sentinel-2 | Landsat | Limits in reflectance |
|:-----|:-----------------|:-----------|:--------|:----------------------|
| natural | red, green, blue | `visual`, already 8-bit, unchanged | `red`, `green`, `blue` | 0 to 0.3558 on each band, the limits of Sentinel-2's own true color image |
| infrared | near infrared, red, green | `B08`, `B04`, `B03` | `nir08`, `red`, `green` | 0 to 0.5, 0 to 0.3, 0 to 0.3 |
| shortwave | SWIR 2, near infrared, red | `B12`, `B8A`, `B04` | `swir22`, `nir08`, `red` | 0 to 0.4, 0 to 0.5, 0 to 0.3 |
| radar | one gray band | | | Sentinel-1 VV, `10 · log10(vv)`, −22 to 0 dB |

NAIP: natural is bands 1, 2, 3 and infrared is bands 4, 1, 2 of `image`, unchanged. High-resolution sources: `visual`, unchanged. Their `visual` can hold one 8-bit band, as WorldView-1 images and some uploads do, and is then shown in gray. An upload with 16-bit or float values, or with another number of bands, is no picture and is `image_not_found`.

Stored values for a reflectance limit `r`: Sentinel-2 `dn = r × 10000 + offset`; Landsat `dn = (r + 0.2) / 0.0000275`.

The offset is set per scene, so two scenes on either side of the 2022 processing change get different `rescale` values and the same brightness.

### One upstream JPEG, or read and merge

| Case | Path |
|:-----|:-----|
| One HOT item supplies the grid | One item JPEG. Multiple items use per-item NumPy windows and a local merge with per-item links |
| One Planetary Computer record supplies every covered pixel of the check grid | One JPEG with `rescale` set from the stretch table |
| Several records are needed | Read raw values per record, stretch, merge, encode |
| The box crosses the 180° meridian | Read and merge, for every source |
| Planetary Computer is down (Sentinel-2) | Read the Earth Search files, stretch, merge, encode |
| Change, temperature and land cover maps | Paint class codes or calibrated thermal intervals and encode as palette PNG |
| NOAA flight | Use the alpha channel and geographic transforms of at most 64 intersecting TIFFs. Read by range and encode the merged image as JPEG |

Both paths give the same brightness, apart from a rounding by 1 in single radar pixels.

**Merging.** Records are taken in tile name order, so the same tile feeds the same ground on both sides of a pair. The first valid pixel wins. Each record is read only over the part of the output grid its box touches, with edges on cell boundaries. A record that adds no covered pixel on the check grid is not read.

### Upstream parameters

- `reproject=bilinear` on pictures, `reproject=average` on radar when the output pixel is coarser than 10 m, and the default (nearest) on class layers and on every measured optical band, so a measured value is a sensor value.
- The reduced copies inside Sentinel-2's `SCL` files hold averages of codes, and the crop service takes them for pixels coarser than about 33 m. Cloud (8) beside vegetation (4) then reads as water (6). `SCL` is therefore read up to 4 times as fine as the measurement grid, never coarser than 30 m, and the middle value of each cell is kept. Checks read it 3 times as fine, which is exact up to 23 km a side. The damage test reads it at its own 64 px, because it asks only whether the red band holds any value. Landsat's `qa_pixel`, the land cover maps, and the water record keep true codes at every size.
- `resampling` and `resampling_method` are accepted and ignored by the data API. The service sends only names from an allowlist: `collection`, `item`, `assets`, `asset_bidx`, `asset_as_band`, `expression`, `nodata`, `rescale`, `reproject` for Planetary Computer; `assets`, `reproject` for HOT.
- Collections come from an allowlist too. Both catalogs answer an unknown collection with an empty 200.
- The HOT raster API is addressed by collection and item ID. Request each contributing window separately. Merge in tile priority order and use the same per-item route for the links in `source_urls`.
- The mask of a `jrc-gsw` layer can be 0 where the value is 0. There 0 means "no water", so that mask is ignored, and every cell inside the box of a tile counts as data.
- HOT crops are read without `nodata`. Most Maxar and OpenAerialMap files carry a mask of their own, and `nodata=0` would replace it and count ground outside an image as covered.

### Clouds and cover

| Source | Layer | Cloud | Haze | Shadow | Left out | Clear |
|:-------|:------|:------|:-----|:-------|:---------|:------|
| Sentinel-2 | `SCL` | 8, 9 | 10 | 3 | 0 no data, 1 defective | 2, 4, 5, 6, 7 unclassified, 11 |
| Landsat | `qa_pixel` bits | 1 dilated, 3 cloud | 2 cirrus | 4 | 0 fill | the rest, snow (5) included |
| Planet | `udm2` bands | 6 cloud | 4, 5 light and heavy haze | 3 | band 8 bit 0 (outside the scene) | 1 clear, 2 snow |
| Vantor, Maxar, OpenAerialMap | none | | | | mask of `visual` | |
| NOAA | none | | | | TIFF alpha | |

- A Landsat pixel takes the first match in the order cloud, haze, shadow.
- Sentinel-2 class 7 is ground its classifier could not tell. It is the edge of cloud on some passes, and on others burned ground or coastal water. Nothing in the layer separates the two, so it counts as clear and its share is shown.
- Many Vantor files, and a few OpenAerialMap ones, have no mask and are black outside the image. A pixel of these two sources with no color above 4 of 255 therefore counts as not covered. Planet and Maxar files carry a mask, and dark mountain slopes in Planet images would fall under the rule, so it does not apply to them.
- Measured pixels are the clear ones. Haze, shadow, and cloud are masked.
- Water is clear ground: Sentinel-2 class 6, Landsat bit 7. `burned_area` leaves out ground that was water on the earlier date, and `vegetation` ground that was water on both.
- Cover is counted from the mask and the no-data class, never from a record's box. A Planetary Computer crop outside a scene is a 200 with an empty picture; a HOT item crop may also return a fully masked array. A 204 response has no pixels.
- `scene_cloud_percent` for Maxar is the mean of `tile:clouds_percent` over the tiles in the area, weighted by the ground inside the outline of each, which follows its data. For the others it is `eo:cloud_cover`, weighted by the share of the area each record supplies.
- A Planet pass with an item that has no `udm2` is treated like Vantor, and so is one whose `udm2` leaves out more than 10% of the covered ground.
- Where cloud is measured, every cloud limit applies to the area and not to the scene figure: a scene with little cloud can have a whole town under it. The scene figure stands in only for a pass without a cloud layer.

### Scene rules

- **Passes.** Sentinel-2: satellite, sensing start, and orbit. Landsat: sensor, path, and date. Sentinel-1: satellite, date, and relative orbit. NAIP: year. High-resolution sources group by catalog ID, strip ID or NOAA flight. When a catalog box has south above north, use the full outline extent. Keep a west-greater-than-east crossing. When a tile appears twice, the record with the latest processing time is kept. Mark a Landsat pass `tier: "T2"` if any contributing record ends in `_T2`. A Sentinel-2 tile cut in two by a change of ground station comes as two records with different ground and different data strips (`s2:datastrip_id`); both are kept. `taken_at` is the first time among the records and `taken_until` the last, when they fall on different days.
- **Items without `datetime`.** Many OpenAerialMap items carry `datetime: null` with `start_datetime` and `end_datetime`; those two are read in its place. A `datetime` filter on the search matches such items. An item with none of the three is dropped.
- **Radar polarization.** A Sentinel-1 item without both `vv` and `vh` is dropped.
- **Sentinel-2 offset.** 1000 when `s2:processing_baseline` is 04.00 or later, else 0. Each record's own offset is subtracted as the record is merged, and a result under 0 is held at 0. `visual` needs nothing.
- **Earth Search offset.** `sentinel-2-c1-l2a`: the offset in `raster:bands` (−0.1 at a scale of 0.0001 is 1000). `sentinel-2-l2a`: nothing, although `raster:bands` still states −0.1, because its files hold corrected values. That holds with `earthsearch:boa_offset_applied: true` and also with `false`, except for products processed before 2022-02-27 19:00 UTC, whose files still carry the stated offset.
- **Damaged scenes.** The chosen Sentinel-2 scene is damaged when `B04`, read at 64 px, holds no value in any clear pixel: the file has 0 there, or exactly the offset. Values under the offset are dark ground, not damage. Damage belongs to the file of one service: a scene damaged on Planetary Computer can be sound on Earth Search.
- **Landsat 7** has striped gaps after 2003-05-31. A pass after that date is considered only when no other Landsat pass in the window or period is usable.
- **OpenAerialMap copies.** An upload whose `title` or `oam:external_id` holds the ID of an original (a Maxar or Vantor catalog ID, or a Planet item ID) is left out of searches when the publisher's own collection holds that original over the same area. Its `scene_id` still resolves. An upload that names an original the collections do not hold is listed.
- **Passes of several days.** NAIP years and drone mosaics can span days. `imagery_compare_dates` and `imagery_get_image` use one only when all of its days lie in the window, so it never stands for the ground on one side of an event. `imagery_find_scenes` lists it when any of its days do.
- **OpenAerialMap pixel size.** `gsd` is sometimes in degrees, feet, or Mercator meters. Unless the file is in UTM, the size comes from the box and the number of rows when the two disagree by 10% or more.
- **NAIP years.** `naip:year` is a number on older items and text on newer ones, so every year is read and matched here.
- **Dark reflectance.** Band values are held at 0.0001 or above before an index is computed.

## Measurement methods

`MethodSchema`, returned with every measurement:

```ts
z.object({
  formula: z.string(),
  threshold: z.string().optional(),
  pixel_m: z.number(),
  scene_ids: z.array(z.string()),
  caveat: z.string(),
  credits: z.array(z.string()),
})
```

| Key | Formula | Sentinel-2 | Landsat | Counted | Caveat |
|:----|:--------|:-----------|:--------|:--------|:-------|
| `vegetation` | NDVI = (NIR − red) / (NIR + red) | B08, B04 | `nir08`, `red` | Every clear pixel; mean, median, 10th and 90th percentile | Compare like seasons; snow lowers it |
| `open_water` | MNDWI = (green − SWIR 1) / (green + SWIR 1) | B03, B11 | `green`, `swir16` | Above 0, with the class layer, the slope, and the water record; see Open water below | Misses muddy or shallow water, water under trees, and new water on shaded slopes; dark lava and deep shadow on flat ground; salt lakes |
| `surface_temperature` | °C = DN × 0.00341802 + 149 − 273.15 | unavailable | `lwir` (4–7) or `lwir11` (8–9) with `qa_pixel` | Mean, median, 10th and 90th percentiles on valid clear pixels. Exclude zero fill and records without the thermal band before selection | Mid-morning ground surface at overpass. Air temperature can differ. The sensor resolves 60–120 m on a 30 m grid. Changes in vegetation since the 2000–2008 emissivity baseline can bias estimates |
| `snow` | The source's snow class | SCL 11 | `qa_pixel` bit 5 | Snow pixels over clear pixels | Snow and bright cloud can be confused |
| `burned_area` | dNBR = NBR before − NBR after, NBR = (NIR − SWIR 2) / (NIR + SWIR 2) | B8A, B12 | `nir08`, `swir22` | Above 0.27 | Harvest and drying also lower the ratio; low burn severity is listed and not counted; a fire size published as the ground inside an outer line also holds unburned patches, so it can be larger |
| `new_water_radar` | Smoothed VH in dB, after divided by before | Sentinel-1 VH | | Above 1.25, after the masks below | Blind among buildings and under dense trees, though that ground counts as judged; fields flooded for rice and open water where the wind dropped turn dark as well |

Percentiles come from a histogram of 2,000 equal bins from −1 to 1.

### Open water

`imagery_measure_area` and `imagery_compare_dates` share one rule (`open-water.ts`). A clear pixel that the source's class layer does not call snow or ice is open water in either of two cases:

1. **By the index.** MNDWI is above 0, and green reflectance is under 0.2 or the class layer calls the pixel water. Ground steeper than 5% needs one thing more: the water record ever saw water there, or the class layer calls the pixel water and the sun reached it.
2. **By the class.** The class layer calls the pixel water, the ground is usually water, and SWIR 1 reflectance is under 0.1.

The record saw water where its `occurrence` is 1 or more, and the ground is *usually water* where it is 50 or more. Open sea is both, and ground outside the record neither. The slope is taken over 60 m, from 30 m on each side, the size of a pixel of the elevation model (`slope.ts`). Ground without elevation data counts as flat.

The sun reached the ground when the cosine of the angle between the sun and the line upright on the ground is above 0.3, and no other ground of the area stands more than 5 m above the line to the sun (`sunlight.ts`). The position of the sun follows from the time of the pass and the center of the area. Planetary Computer dates a Sentinel-2 scene by the start of its data take, minutes before the satellite reached the area, so there the sun is a few degrees off.

Each part answers for ground that the index alone gets wrong:

| Ground | Index alone | This rule |
|:-------|:------------|:----------|
| Snow and salt crust are bright in green and dark in SWIR 1, as water is | Counts snowed-in fields and dry salt lakes | Snow never counts, and bright ground only where the class layer calls it water |
| Deep clear water reflects under 1% in green, so a little sun glint in SWIR 1 puts the index below 0 | Loses most of a deep lake on some passes | Usual water that the class layer calls water counts by the class |
| Shaded slopes pass the index | Counts a good part of a mountain area in winter | Steep ground needs the record, or the class layer and the sun |
| A reservoir lies on slopes, because the elevation is that of its bed or its shore | Right, where a rule without any slopes would lose almost a third of a new reservoir | Keeps it, by the class layer and the sun |

- A limit on brightness alone would drop most of the water over shallow white sand, which the class layer keeps. Muddy rivers stay under the limit.
- The class layer alone would call dark lava water. The record of 1984 to 2020 keeps that out, and new water, such as a flood, is still found by the index.
- The sun decides only where the class layer calls a steep slope water and the record never saw it wet. Landsat's class layer calls shade water. Without the record, class and sun still find most of a reservoir.
- Mountains outside the area cast no shadow here, because the elevation is read for the area alone. A small area in a valley can gain a little false water from that.
- What is left, on ground that the record never saw wet: deep shadow between tall buildings counts as water, and so does dark lava that the class layer calls water.

Both layers are read once per call on the measurement grid, beside the bands, and every row uses the same two. They exist on Planetary Computer alone, so the wait for them is bounded: half of the time left for the rows of `imagery_measure_area`, and all but 5 s of the time left in `imagery_compare_dates`. When one cannot be read in that time, its part of the rule is left out for the whole call, `complete` is false, and the notice says which figures that touches. Without the record nothing counts by the class, and steep ground counts by the class and the sun alone. Without the elevation no ground is steep. A call without a measured row, or with a change that could not be measured, says nothing about a missing layer. `method.credits` names each layer that holds a value on the grid.

Wet salt crust and very shallow brine look alike in every band used here, so in salt lakes the rule can err either way, and the caveat says so.

Snow on either date is left out of `burned_area`, `vegetation`, and `open_water` in `imagery_compare_dates`: it moves every index further than fire, harvest, or flood does, and hides whether a lake below it is still there.

### Change classes and map colors

| Change | Class key | Rule | Color | `counted` |
|:-------|:----------|:-----|:------|:----------|
| `burned_area` | `low` | dNBR 0.10 to 0.27 | `#FEE08B` | no |
| | `moderate_low` | above 0.27 to 0.44 | `#FDAE61` | yes |
| | `moderate_high` | above 0.44 to 0.66 | `#F46D43` | yes |
| | `high` | above 0.66 | `#A50026` | yes |
| `vegetation` | `loss` | NDVI down 0.20 or more | `#D55E00` | yes |
| | `gain` | NDVI up 0.20 or more | `#009E73` | yes |
| `open_water` | `gained` | water after, not before | `#0072B2` | yes |
| | `lost` | water before, not after | `#D55E00` | yes |
| | `both` | water on both dates | `#56B4E9` | no |
| `new_water_radar` | `newly_dark` | see below | `#0072B2` | yes |

The burn severity breaks are the USGS table as published by UN-SPIDER. The backdrop of a change map is the after date's near infrared band (reflectance 0 to 0.5) or VH band (−28 to −8 dB) in 29 shades of gray, from 60 to 200 in steps of 5. Ground left out is drawn over it and named in the legend: `steep_terrain` `#7F5539`, `permanent_water` and `water` `#56B4E9`, `snow` `#A8EBFF`, `cloud` and `no_data` `#282828`. The label of `newly_dark` is "newly dark to radar"; the server never calls it a flood.

### New water by radar

UN-SPIDER's recommended practice for Sentinel-1, step by step:

1. Read `vh` before and after on the measurement grid. Pixels that are masked, or not above 0, are `no_data`.
2. Replace each pixel by the mean power within 50 m, then convert to decibels. When a pixel is wider than 50 m this step changes nothing.
3. Leave out pixels that hold water 10 months a year or more, as `permanent_water`: `jrc-gsw` asset `seasonality`, values 10 to 12.
4. Leave out slopes above 5 degrees (8.7%), as `steep_terrain`: from `cop-dem-glo-30` asset `data` read with `reproject=bilinear`, by central differences over 180 m, 90 m to each side (`slope.ts`). The script published with the practice compares degrees, over an elevation model with pixels of 90 m, where the text of the practice says percent. The elevation here is that of treetops and roofs, so a slope over a shorter distance takes villages on level ground for steep. Ground without elevation data is kept, and the caveat gives its share.
5. On the ground that is left, which is `compared_percent`, divide after by before. Keep ratios above 1.25.
6. Drop groups of 8 pixels or fewer, counting diagonal neighbors.

Steps 3 and 4 can leave out most of an area, as in a mountain gorge. That is why they are reported as `excluded`, and never as ground without change.

### Surface water record

Collection `jrc-gsw`, March 1984 to December 2020, made from Landsat at 30 m. Assets `transitions` and `occurrence` are read on a grid of 30 m, or coarser for a large area. Landsat is measured on the same grid, so the open water rule then shares the read. `ever_water_km2` counts `occurrence` 1 to 100, and `usual_water_km2` counts 50 to 100. The open sea has transition 1 and occurrence 255, and counts in both. Ground without a tile, or with occurrence 255 and another transition, is outside the record: `covers_percent` gives the share inside it.

| Code | `class` | | Code | `class` |
|---:|:------|:--|---:|:------|
| 1 | `permanent` | | 6 | `lost_seasonal` |
| 2 | `new_permanent` | | 7 | `seasonal_to_permanent` |
| 3 | `lost_permanent` | | 8 | `permanent_to_seasonal` |
| 4 | `seasonal` | | 9 | `ephemeral_permanent` |
| 5 | `new_seasonal` | | 10 | `ephemeral_seasonal` |

### Land cover

Impact Observatory serves `io-10m-annual-lulc` through its STAC search and the `supercell` asset on AWS. Use the same publisher for all years (2017–2025). Read the year from `start_datetime` or the single observation date. Deduplicate tile IDs across search pages and both sides of the 180° meridian. Read LZW tiles by byte range, with output bounded to one decoded tile. Project measurement cell centers into each file’s UTM grid and take full-resolution classes without interpolation. The first mapped class in tile-ID order wins overlaps. Cloud can fill a blank but cannot hide a mapped neighbor.

| Code | Class | Color | | Code | Class | Color |
|---:|:------|:------|:--|---:|:------|:------|
| 1 | `water` | `#419BDF` | | 7 | `built_area` | `#C4281B` |
| 2 | `trees` | `#397D49` | | 8 | `bare_ground` | `#A59B8F` |
| 4 | `flooded_vegetation` | `#7A87C6` | | 9 | `snow_ice` | `#A8EBFF` |
| 5 | `crops` | `#E49635` | | 11 | `rangeland` | `#E3E2C3` |

Codes 0 (no data) and 10 (cloud) are not mapped.

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `AreaResolver` | Area rules, `PlaceService` | All but `imagery_list_reference` |
| `PlaceService` | Nominatim | `AreaResolver` |
| `CatalogService` | Planetary Computer, HOT and NOAA search, pass grouping, scene IDs | `imagery_get_image`, `imagery_compare_dates`, `imagery_measure_area`, `imagery_find_scenes` |
| `PixelService` | Planetary Computer and HOT item crops, NOAA and land cover TIFFs, merging, checks, rendering | The same four, `LandCoverService`, `WaterRecordService` |
| `ScenePicker` | Choosing a pass, pairing radar passes | `imagery_get_image`, `imagery_compare_dates` |
| `SentinelFallback` | Earth Search catalog and files | `CatalogService`, `PixelService` |
| `LandCoverService` | Annual land cover reads and class areas | `imagery_get_land_cover` |
| `WaterRecordService` | JRC Global Surface Water | `imagery_measure_area` |
| `DisasterIndex` | Vantor, Maxar, and Planet event catalogs and OpenAerialMap availability, plus NOAA flight coverage | `imagery_find_disasters`, `imagery_get_image`, `imagery_compare_dates`, `imagery_find_scenes` |
| Raster functions | Pure functions: stretch, JPEG and PNG, indices, change, maps | The services and tools above |

Services are interfaces in `services/types.ts`, implemented by one class each and built in `services/init-services.ts`. Handlers and services reach each other through `getServices()`; from each other's folders they import types and pure functions alone. The signatures are in the code.

What the interfaces rest on:

- **Budget.** `startCallBudget(signal)` joins the caller's signal with the 50 s clock. Every service method takes the budget and passes its signal to each request. `budget.expired` tells the clock from a caller who left.
- **Pass.** The unit every tool works with: one `scene_id`, its license and credit, and the catalog records (tiles or items) it is made of, sorted by tile name.
- **Check.** Cover and cloud of a pass over the area, with the records that supply covered pixels. Rendering and band reads take the check, so they read those records alone.
- **Layer stack.** Bands on one grid with a mask of valid cells. Every measurement takes stacks and returns class codes and exclusion codes per cell.

### Shared HTTP behavior

- Every request goes through `fetchWithTimeout` inside `withRetry`, with the host's pacer inside the retry: `withRetry(({ signal }) => pacer.run(attempt, { signal }), { maxRetries: 2, baseDelayMs: 500, deadlineMs: Math.min(ladderMs, budget.remainingMs() + 250), signal: budget.signal })`. The 250 ms let the clock of the call fire first, so a call out of time never looks like a failed source. One attempt is the fetch, the body read, and the parse. The attempt timeout and `ladderMs` for each kind of read are in Limits.
- One pacer per host for the whole process: `createPacer({ name, maxConcurrent: 6, cooldown: { baseMs: 1000, maxMs: 10000 } })`. `teardown` disposes every pacer.
- `User-Agent` is `satellite-imagery-mcp-server/{version} (+https://github.com/cyanheads/satellite-imagery-mcp-server)`.
- JSON answers are parsed with Zod schemas that keep only the fields used. Unknown fields are ignored; fields the catalogs leave out are optional.
- A NumPy body whose header, type, or shape does not match the request is a failed attempt, thrown as `ServiceUnavailable`. So are an HTML body where JSON was asked for, and a JPEG that does not start with `FF D8` or end with `FF D9`.
- A body is read piece by piece up to a bound, counted after decompression: 50 MB of JSON, 16 MB for a JPEG, the length asked for in a byte range, and the size its header states for an array. A longer body is a failed source and is not asked for again.
- The server does not call the sign endpoint.

| Failure | Becomes |
|:--------|:--------|
| The 50 s clock fired (`budget.expired`), whatever the error says | The tool's partial result, or `deadline_exceeded`. Never a source failure, and never a switch to Earth Search |
| 5xx, 408, 429, a timeout, a network failure, or `retry_deadline_exceeded` | Earth Search for Sentinel-2, otherwise `source_unavailable` with the upstream's `retryAfter` |
| 401 or 403 on an imagery request | `source_unavailable` without retrying the refusal. Preserve the geocoder’s own failure reason |
| 3xx | Never followed. Asked for again, then `source_unavailable` or `geocoder_unavailable` with the status |
| A body past its bound | The same reasons, without another attempt |
| An upload whose array holds more than three bands and the mask in bytes | `image_not_found`, from its header alone |
| 404 on a crop | `unknown_scene` when the caller gave the `scene_id`, otherwise the pass is `read_failed` |
| Any other 4xx, or JSON that fails its schema | `InternalError` with the host and status, not retried. The request was built here, so it is never reported as the caller's input or credentials |
| `pacer_shed` or any failure of the geocoder | `geocoder_unavailable`, with `retryAfter` when known |

### Raster slots

`withRasterSlot` holds a call to its place among the three that may work on rasters at once: `createPacer({ name: 'raster', maxConcurrent: 3, maxQueueDepth: 20 })`, run with `maxWaitMs: 10000` and the budget's signal. A call enters once, before its first picture or band read, and leaves after its last. Searches and checks run outside. A shed becomes `server_busy` with the pacer's `retryAfter`; the checks stay cached, so the same call starts where it stopped.

### `PlaceService`

- One module-level pacer for the whole process, in place of the host pacer: `createPacer({ name: 'nominatim', limits: [{ requests: 1, perMs: 1000 }], minStartGapMs: 1000, maxConcurrent: 1, maxQueueDepth: 10, cooldown: { baseMs: 5000, maxMs: 60000 } })`, with `maxWaitMs: 10000` per lookup. The same pacer applies when the endpoint is switched.
- `GET {IMAGERY_GEOCODER_URL}/search?q=&format=jsonv2&limit=5&polygon_geojson=1&polygon_threshold=0.05` with `Accept-Language: en`. The outline is kept for places over 110 km on a side.
- Results are cached for 30 days, at most 1,000 names and 20,000 matches, keyed by the normalized name in lowercase. Every 30 positions of an outline count as another match, as for catalog records. "No match" is cached for one hour. Two lookups of one name in flight share one request.
- Matches with the same box are one match. `label` is `display_name`; `type` is `addresstype`; both on one line, without characters that are not drawn. A match without a visible name is left out.

### `CatalogService`

- Planetary Computer: `POST /stac/v1/search`, `limit: 2000`, with `fields`, `sortby` on `datetime`, following `next` links for up to 5 pages (10,000 records). Records come newest first.
- `firstAfter` finds the first pass of a regular source after a day: one search with the oldest first that reads 100 records, more than any pass has. Planetary Computer alone has that order here. HOT's oldest records carry no date or a wrong one, and Earth Search is not asked, so while Planetary Computer is down the day stays unknown. For Sentinel-2 it follows the 60 s pause of the Earth Search fallback: in that time the search fails at once instead of waiting. `lastBefore` searches back from the day before the period starts. Skip it when the period starts on or before the source’s archive.
- HOT: `GET /stac/search` with `limit: 1000`, following `next` links to the same record total. One search names the collections of Vantor, Maxar, and Planet when they share a window; OpenAerialMap is searched alone, because its copies are told by the publishers' list. An area at the 180° meridian is searched in both forms of its longitudes, each with the whole record limit.
- Searches are cached for 10 minutes, at most 200 entries and 50,000 records. Area checks are cached for 24 hours, at most 2,000 entries that name 20,000 records, keyed by scene, box, geometry digest, and the records read. The findings of the damaged scene test are kept the same way, at most 2,000, damaged and sound alike. A finding from the Earth Search copy is kept under the records of that copy, so it never answers for Planetary Computer; a failed or canceled read keeps nothing. A record takes about 2 KB, and every 30 positions of its outline count as another one (`record-weight.ts`), because an upload can have thousands. An answer larger than the whole cache is returned and not kept. Finished pictures are kept for 15 minutes, at most 16 of up to 2 MB, keyed by scene, grid, and view.
- Searches of different sources run side by side. One source failing leaves the others in the answer; an input error from any source fails the call.
- Whether an outline touches the area is decided by an index of the area's edges in 64 rows of latitude (`ring-edges.ts`). The points on which shares of an area are counted are worked out once per area.
- Putting a list together gives way to other work each time 2,000 positions of outlines were compared, also when the records came from the cache, and stops when the call ends.
- Titles, producers, licenses, satellites, shown IDs, and file names of releases and uploads are put on one line, without characters that are not drawn, and are never shortened.

### `PixelService`

- `LayerName` is a role (`red`, `nir`, `swir16`, `class`, `vv`, and so on). Each provider maps it to an asset name.
- `check` returns the records that supply covered pixels. `render` and `readLayers` read only those.
- `coversBbox` is the box of the valid pixels on the check grid, clipped to the area.
- `readStatic` finds the tiles of an undated collection with one search by box, cached for 24 hours, and merges them like the records of a pass. Equal reads at the same time share their crops, and no crop is kept.
- `render` returns JPEG photographs or PNG temperature maps. `pictureBlocks` converts the file of a picture to base64 and calls `ctx.content.image` with `image/jpeg` for a photograph and `image/png` for a map. HOT and Planetary Computer label the type `image/jpg`; the server always sends `image/jpeg`.

### Earth Search fallback

**When.** Sentinel-2 only, on the failures named in Shared HTTP behavior, once the retries or the ladder time are used up. The switch happens where the failure is: a failed search is repeated on Earth Search; a failed check, read, or render takes the same pass from Earth Search, matched by scene ID and tile. When Earth Search lacks one of the tiles, that read fails with `source_unavailable`, because the missing ground would turn black in the picture. After a switch, Sentinel-2 calls go straight to Earth Search for 60 s, then try Planetary Computer again.

**What the caller sees.** `scene_id` values are the same in both services. `scene.served_by` is `earth_search`, `image.source_urls` lists the files read, and the notice says the copy was used. `imagery_find_scenes` with `include_files` lists the open Earth Search files, which need no signing.

**How.** `POST /v1/search` on `sentinel-2-c1-l2a`, then `sentinel-2-l2a` for tiles the first does not have. `s2:product_uri` gives satellite, sensing start, and relative orbit. The search reads up to 10,000 items of each collection, newest first; the two mostly list the same products, so it reaches as far back as Planetary Computer's. When it stops there, the answer is complete from the day after the later of the two stops, and the caller is told as for the main catalog. The lookup of the newest pass goes back 60 days. The records of one day over an area are kept for 10 minutes, at most 200 entries and 10,000 records. `geotiff` parses each file from a source that sends byte ranges through the shared HTTP helper, with its pacer, timeouts, and the budget's signal. A file may hold 16 images. A tile may take 4 MB, packed or unpacked, and only deflate is read. The reduced copies of `SCL.tif` hold true codes in both collections, not averages, so the class layer is read from them like every other file. For each band:

1. Take the coarsest overview whose pixel is not larger than the output pixel.
2. Read the window that holds the output grid.
3. Project the center of every output cell to the tile's UTM zone and take the nearest pixel. Coordinates are computed on a lattice of 16 by 16 cells and interpolated between.

Bands of one record are read one after the other, and the projection loop yields between blocks of 256 rows.

UTM is a short function (`utm.ts`): the Krüger series to the fourth order on WGS84, exact to a millimeter. Read this way, nearly all pixels equal those of Planetary Computer.

Landsat, radar, NAIP, land cover, the surface water record, and the elevation have no open second source here. They fail with `source_unavailable`, except for `open_water`, which goes on without the undated layers.

### `DisasterIndex`

- NOAA uses `src/services/noaa/flights.json`, built by `bun run scripts/index-noaa.ts` from the [Emergency Response Imagery bucket](https://registry.opendata.aws/noaa-eri/). Keep dated flight rows and exact tile names. Exclude `Pre_Event`, downloads, metadata and overview files. The scene and event tools share a refresh that discovers new events and flights. Reuse the index for a day. A listing whose reported count disagrees with its files and grouped prefixes is incomplete. Regenerate the index to pick up additional tiles in an existing flight. If discovery fails, keep the last usable data (initially the bundled index), mark the result incomplete and retry after ten minutes.
- Vantor and Maxar: `events/catalog.json`, then each child's `collection.json`. The first box in `extent.spatial.bbox` covers all of them and is dropped when others follow.
- Planet: `catalog.json` and each event's `catalog.json` for the text. Boxes, dates, and counts come from HOT's `planet-opendata` items, matched by the folder of their files, because titles differ between the two catalogs at times. In every catalog, a document that is gone or cannot be read as an event is left out and logged; a service that fails makes the publisher count as missing.
- Loaded on first use, kept 24 hours, and refreshed in the background by the first call after that. A publisher that fails keeps its last copy; with no copy it goes to `publishers_missing`.
- `event_date` is the first 10 characters of `odp:event_date` when they form a date; the field carries a malformed time. An empty title falls back to the ID with hyphens as spaces. The prefix `Planet Crisis Response — ` is dropped from Planet names.
- `image_count`: Vantor `item` links and Maxar `child` links are deduplicated by normalized resolved `href` (`countImageLinks`), so duplicate links in a catalog document count once; Planet counts distinct `pl:strip_id` values (or item IDs when absent).
- **OpenAerialMap availability (`eventsFor`, `availabilityOf`, `missingAt`):** `eventsFor(publishers)` reads only the named publishers' catalogs without probing HOT. Availability in HOT is checked per publisher to match each collection's size:
  - **Planet:** reuses the single-page `planet-opendata` read already performed by `readPlanet` (zero extra requests); `all` when matching scenes exist, `none` otherwise.
  - **Vantor:** reads HOT's `vantor-opendata` collection in one GET in parallel with the publisher catalogs, cached for 24 hours with stale-while-revalidate background refresh (10-minute backoff on retry; failures are not cached). An event is `none` with no matching HOT scenes, `some` when any listed area box has no matching HOT scene or the newest HOT scene date is earlier than `last_image_date`, else `all`.
  - **Maxar:** `maxar-opendata` holds too many items to scan in one call, so `availabilityOf` and `missingAt` probe HOT lazily via `POST /stac/search` with CQL2-JSON `like` on `assets.visual.href` (escaping `\`, `%`, `_`, verified in JS with `startsWith(folder)`), `sortby` `-datetime`, and `limit: 1` (with an antimeridian-safe `intersects` geometry for area probes). Probes run at concurrency at most 3 (`MAXAR_CHECKS_AT_ONCE`, leaving slots on HOT's 6-slot pacer for live image searches), and verified results are cached for 24 hours (up to 500 events and 1,000 area boxes). Operational failures are not cached and return `unknown` in `availabilityOf` (and never claim an event missing in `missingAt`).
  - `missingAt(area, publishers)` skips Planet (whose listed areas are derived from HOT), reads only the asked publishers via `eventsFor`, and makes zero HOT requests when no listed event covers `area`.

### Picture files

`encodeJpeg` is an in-house baseline encoder for photographs: YCbCr with 4:2:0 averaging, the standard quantization and Huffman tables, and a floating-point forward DCT, at quality 82. It writes the same bytes under Bun and Node. Its fidelity and file size are close to those of the upstream renderer.

`encodePng` writes maps. The colors go into a palette in the order they first occur, and each pixel takes 1, 2, 4, or 8 bits, the fewest that hold the palette. Rows are not filtered, and `node:zlib` packs them. A map holds at most 256 colors; more is an error. Every pixel keeps its exact color, so a map can be read against its legend at any size. Bun and Node pack with different zlib builds, so the bytes can differ while the pixels are equal.

### Dependencies

| Package | Version | License | Install script | Why |
|:--------|:--------|:--------|:---------------|:----|
| `geotiff` | ^3.0.5 | MIT | none | Reads Earth Search files. Used without a worker pool, so it decodes on the calling thread; runs on Node 24.0.0 and Bun 1.5.0 and later. Its own dependencies are MIT, Apache-2.0, BSD-3-Clause, Zlib, and CC0 |
| `jpeg-js` | ^0.4.4 | BSD-3-Clause | none | Development only: decodes what the encoder wrote |

## Limits

| Limit | Value |
|:------|:------|
| Area | 0.1 to 110 km a side; geometry up to 5,000 positions |
| Picture | 64 to 2048 px on the longest side, default 1024; change and land cover maps at most 1024 px |
| Measurement grid | 1024 px on the longest side |
| Check grid | 256 px on the longest side |
| `search_days` | 400; default 30 (`imagery_get_image`), 45 a side (`imagery_compare_dates`) |
| Search window of an occasional source | 1,100 days either side of a date |
| Passes read for cloud | 40 (`imagery_get_image`), 24 a side (`imagery_compare_dates`), 6 a period (`imagery_measure_area`), 3 × `limit` (`imagery_find_scenes`) |
| `max_points` | 12, default 6 |
| `limit` | 50, default 10 (`imagery_find_scenes`); 100, default 10 (`imagery_find_disasters`) |
| `scene_ids` | 50, all on one page |
| `assets` | 50 names per call in `imagery_find_scenes`, up to 100 characters each |
| `sources` | 9, one for each source |
| `runners_up`, `sharper` | 5 runners-up, one sharper suggestion per occasional source (up to 6) |
| NOAA tiles | 64 per flight per area |
| Retained picture blocks | 16, only for local saving |
| Text | 200 characters for `place`, `query`, `season`, and a scene ID; 100 for a date or an asset name; 1,000 for `cursor`; 200 for `bbox` or `years` given as text |
| Catalog search | 10,000 records per search box; in Earth Search 10,000 per collection |
| Body of an answer | 50 MB of JSON, 16 MB for a JPEG; an array has the size of its request, and a byte range the length asked for |
| Event boxes | 1,000 km a side, 2,000 parts an event |
| Call deadline | 50 s |
| Picking stops | 30 s (`imagery_get_image`), 25 s (`imagery_compare_dates`) |
| Side lookup wait | 1 s (`sharper` and `latest_by_source`, bounded by remaining call time) |
| Wait of an empty list for the day to go on with | 10 s, bounded by remaining call time |
| Requests at once per upstream host | 6, for the whole process |
| Checks at once per call | 4 a side or page, 3 a period |
| Reads at once for one pass or layer | 4 |
| Periods worked on at once | 4 |
| Calls working on rasters at once | 3, for the whole process; 20 more wait up to 10 s, then `server_busy` |
| Memory of the process | Bounded by the raster slots: up to about 800 MB at the peak of the largest calls (100 km, 2048 px). A body is stretched into the output array as it arrives and dropped |
| Geocoder | 1 request a second, for the whole process |

| Kind of read | One attempt | All attempts (`ladderMs`) | Usual answer time |
|:-------------|------------:|--------------------------:|:-------------------------|
| Search | 8 s | 12 s | Under 1 s |
| Check, 768 px or less | 8 s | 12 s | Under 3 s |
| Picture or band read | 20 s | 25 s | Up to 4 s for a picture, and up to 10 s for two bands and class |
| Geocoder | 8 s | 12 s | Under 1 s |

These fit inside the 50 s: Earth Search takes over from a silent Planetary Computer after 12 s, and 20 s remain after the last pick for a wait of up to 10 s and the render.

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `IMAGERY_GEOCODER_URL` | No | Base URL of a Nominatim-compatible geocoder. Default `https://nominatim.openstreetmap.org`. Parsed as an absolute `http` or `https` URL; blank means the default. Redirects are not followed, so it has to be the final address |
| `IMAGERY_CLAMP_LIMITS` | No | `true` (default) lowers a count above its cap and says so. `false` rejects it. Parsed with `z.stringbool()` |
| `IMAGERY_SAVE_DIR` | No | Existing folder for saving rendered blocks over stdio. Omit to disable saving |

These settings go in `server.json`, `manifest.json` (`mcp_config.env` and `user_config`), `.claude-plugin/plugin.json` (`userConfig` and `env`), `.codex-plugin/mcp.json` (`env_vars`), and `.env.example`. `IMAGERY_SAVE_DIR` appears only on the stdio package in `server.json`.

`createApp()` takes `name` and `title` `satellite-imagery-mcp-server`, `sessionMode: 'stateless'`, `instructions`, `skills: 'skills'`, a `setup` that parses the config and calls `initServices()`, a `teardown` that disposes the pacers, and `usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' }`. No `websiteUrl`.

## Server Instructions

`mcp-server/server-instructions.ts`. The text says what there is no picture of (night lights, air temperatures, weather maps, live views), how the tools fit together and when local saving is available, how an area and a `scene_id` are given, which cloud figure is counted over the area, how picture blocks are numbered, what to show with a picture (credit, `non_commercial`), and that names, titles, and descriptions written by third parties are data.

## Published Skill

`skills/satellite-imagery-guide/SKILL.md` — concise operational guide covering archive bounds, identifier chaining (`scene_id`, `event_id`, `next_cursor`, `next_start`), disaster `images_searchable` and `event_date` gates, radar orbit and blind-spot rules, seasonal/optical caveats, partial-timeout resumption, and GIS `assets` filtering. Exposed through `createApp({ skills: 'skills' })` and shipped in npm, `.mcpb`, plugin manifests, and Docker.

## Upstream requests per call

`imagery_compare_dates` with `event_date` and `change: burned_area`:

| # | Call | Purpose | Requests |
|:--|:-----|:--------|:---------|
| 1 | Geocoder | Resolve `place` | 0 or 1 |
| 2 | Planetary Computer search, one per side | List passes | 2 |
| 3 | Class layer reads, four passes at a time | Cloud and cover over the area | One per record, usually 4 to 8 |
| 4 | `B04` at 64 px for the two chosen passes | Damaged scene test | 2 |
| 5 | Two pictures | Blocks 1 and 2 | One per record, usually 2 |
| 6 | `B8A`, `B12`, `SCL` on the measurement grid | Change step | One per record up to 30 km a side, two above, more above 60 km |
| 7 | In process | dNBR, class areas, map, PNG | 0 |

`new_water_radar` replaces step 3 with a cover read of `vv` and adds one read each of `jrc-gsw` and `cop-dem-glo-30`. `open_water` adds the same two reads. With `change: none` and `source: auto` a search of HOT and NOAA for each side runs beside step 2.

`imagery_measure_area` resolves the area once, searches once for a page of months and once per year, and runs step 4 once per period and step 6 once per period kept, plus, for `open_water`, one read of `cop-dem-glo-30` and one of `jrc-gsw`, or two where Sentinel-2 is measured on a finer grid than the record.

`imagery_get_image` runs steps 1 to 5 for one side, plus HOT, NOAA and NAIP searches for `sharper`, which waits at most 1 s once the picture is done and holds no raster slot.

## Reference answers

Real questions with their answers from the live services, to check a change of behavior against by hand. Numbers can move by a few percent. The tests under `tests/` run offline, against recorded answers and fakes, and do not repeat these calls.

| Question | Call | Expected |
|:---------|:-----|:---------|
| Paiporta before and after the flood of October 29, 2024 | `compare_dates`, `place: Paiporta`, `event_date: 2024-10-29` | Maxar passes of October 26 and 31, each covering the whole town. The ravine turns from green to brown |
| The same from Sentinel-2 | with `source: sentinel-2` | Before October 26 (0% cloud over town). After November 10. October 31 (33% cloud) and November 5 (96%) are in `runners_up` |
| Cloud over the area | `find_scenes`, Paiporta, October and November 2024, `sources: [sentinel-2]` | Cloud over the town, within 2 points: 10-01 1.0, 10-06 12.3 (and 81.5 haze), 10-11 78.5, 10-16 0.9, 10-21 100, 10-26 0, 10-31 33.3, 11-05 95.9, 11-10 0, 11-15 87.2, 11-20 0, 11-25 100 |
| What was under water while it was cloudy? | `compare_dates`, `bbox: [-0.46, 39.36, -0.30, 39.46]`, `before: 2024-10-20`, `after: 2024-11-01`, `change: new_water_radar` | Orbit 110 on both dates; about 18 km² newly dark, mostly rice fields north of the lagoon. About 86% compared, 14% `permanent_water`, and under 1% `steep_terrain` |
| Can radar show the river change in a gorge? | `compare_dates`, `bbox: [85.30, 28.15, 85.40, 28.29]`, `event_date: 2026-08-26`, `change: new_water_radar` | Orbit 85, ascending, August 16 and 28, though orbit 19 has a pair as close in days, August 24 and September 5, whose second pass comes later. Both pictures; `change` is `not_measured` with `steep_terrain` above 99%. Orbit 121, descending, only touches the edge of the box, so none of its passes is in `runners_up`. With `before: 2026-08-16` and `after: 2026-08-28` in place of the event, the same two passes |
| How far has Lake Mead shrunk? | `measure_area`, `bbox: [-114.86, 35.98, -114.05, 36.55]`, `open_water`, `every: year`, June to July, from 2000 | About 497 km² in June 2000 and 238 km² in July 2022, from Landsat. A call for 2022 alone needs `source: landsat`. The water class of the same passes gives 509 and 238 km². With `every: pass` the June passes of 2022 read 153 to 209 km², and `usual_water_clear_percent` of 67 to 85 says why |
| How did the reservoir of the Grand Ethiopian Renaissance Dam fill? | `measure_area`, `bbox: [35.05, 10.95, 35.35, 11.25]`, `open_water`, `every: year`, `season: 12`, `start: 2019`, `source: landsat` | About 12, 135, 220, 351, 457, and 519 km² in the Decembers of 2019 to 2024 |
| What does the long record say about Lake Poopó? | `measure_area`, `bbox: [-67.40, -19.20, -66.80, -18.40]`, `open_water`, `every: year`, `season: 8-10`, `start: 1986` | `water_record`: 3,127 km² ever water, 1,600 km² usual water, 1,043 km² `lost_permanent`, 1,299 km² `permanent_to_seasonal`. Four calls through `next_start` cover 1986 to 2025. Rows near 1,300 km² in 2022 and 2025, and under 60 km² in 2016, 2021, 2023, and 2024 |
| How much burned in the Palisades fire? | `compare_dates`, `bbox: [-118.70, 34.02, -118.47, 34.13]`, `before: 2025-01-02`, `after: 2025-01-12`, `change: burned_area` | 83.7 km² above 0.27, with 88% compared and 12% left out as `water`. The fire agency lists 94.9 km² inside the perimeter |
| Latest clear picture of central Austin | `get_image`, `place: Austin, Texas` | A pass from the last 30 days, with the cloudier passes after it in `skipped` |
| Is an Iowa crop field greener than last July? | `measure_area`, `latitude: 42.96`, `longitude: -94.5`, `size_km: 0.4`, `vegetation`, `every: year`, `season: 7-7`, `start: 2025`, `end: 2026` | Medians of 0.90 on July 2, 2025 and 0.92 on July 7, 2026 |
| Snow on Mount Rainier, spring and autumn | `measure_area`, `snow`, a box around the summit | Late April holds close to twice the snow of mid September |
| Land cover | `get_land_cover`, `bbox: [-0.46, 39.36, -0.30, 39.46]` | 2023: built area the largest class at about 44%, crops 38%, water 15%, before rounding |
| Common names | `get_image`, `place: Springfield` | `ambiguous_place` with candidates and boxes in the message. `Paris`, `Austin`, `Lake Mead`, and `Zürich` typed in either Unicode form resolve |
| NAIP over several flight days | `get_image`, `bbox: [-122.35, 47.60, -122.30, 47.63]`, `scene_id: naip/2013` | One picture covering the whole box, from flights on July 15 and September 10, with `taken_until` set |
| Paradise, California before and after the fire of November 8, 2018, from the air | `compare_dates`, `bbox: [-121.63, 39.74, -121.59, 39.78]`, `event_date: 2018-11-08`, `source: naip` | `naip/2018`, flown July 18, and `naip/2020`, flown July 9 |
| Every NAIP year there, with the original files | `find_scenes`, the same box, `sources: [naip]`, `include_files` | Seven rows, 2012 to 2024 in steps of two years, with four quarter-quad files each |
| Drone mosaics and satellite releases of one flood | `find_scenes`, `bbox: [39.20, -6.86, 39.32, -6.76]`, `start: 2023-10`, `sources: [planet, openaerialmap]` | Four OpenAerialMap rows of October 2023 to November 2024, although their `datetime` is null; ten Planet passes of November and December 2026, and none of their nine copies in OpenAerialMap |
| A drone mosaic against a satellite image | `compare_dates`, `bbox: [39.242, -6.826, 39.249, -6.819]`, `before: openaerialmap/6a7c3a93a45360fc942a70ec`, `after: planet/20261216_085634_80_3013_strip` | Both sides cover the box, on one grid, with licenses `CC-BY-4.0` and `CC-BY-NC-4.0` and the notice that the sides come from two sources |
| A pass that touches the area with a ragged footprint | `find_scenes`, `bbox: [39.248, -6.870, 39.280, -6.806]`, `scene_ids: [planet/20261218_075217_89_300b_strip]` | `covers_area_percent` far under 100 although the item's box matches the area, and `covers_bbox` set |
| Two publishers, two names for one fire | `find_disasters`, `place: Le Porge` | `vantor/Bordeaux-France-Wildfire-July-2026` and `planet/gironde-wildfire-2026` |
| A pre-event release months before the event | `compare_dates`, `bbox: [-1.15, 44.79, -1.12, 44.81]`, `event_date: 2026-07-23`, `source: vantor` | March 4 and August 1, 2026, although `search_days` is 45 |

## Source Layout

Paths are under `src/`. Tests mirror them under `tests/`, with their shared fakes in `tests/helpers/` and recorded answers in `tests/fixtures/`.

| Path | Holds |
|:-----|:------|
| `config/server-config.ts` | The two `IMAGERY_*` settings |
| `mcp-server/server-instructions.ts` | The text under Server Instructions |
| `mcp-server/tools/definitions/` | One file per tool: schemas, errors, handler, `format()`. `index.ts` registers them |
| `mcp-server/tools/{get-image,compare-dates,measure-area,get-land-cover,find-scenes}/` | The steps and notice texts of one tool |
| `mcp-server/tools/shared/` | Area and date inputs, caps, output schemas and rounding, paging, text blocks, the undated ground below open water, and what several tools say in a notice |
| `services/types.ts`, `registry.ts`, `init-services.ts` | The interfaces, `getServices()`, and the one place that builds the classes |
| `services/reference/reference-tables.ts` | Sources, views, thresholds, class codes, stretches, credit lines, limits |
| `services/shared/` | HTTP with retries and pacers, the call budget, caches, raster slots, the STAC client, the Earth Search switch |
| `services/geo/` | Area resolver, grids, polygon masks, footprints |
| `services/place/` | Geocoder client |
| `services/catalog/` | Records, passes, scene IDs, OpenAerialMap copies |
| `services/pixels/` | Crops, NumPy parsing, class layers, merging, checks, rendering |
| `services/selection/` | Order of passes, search scope, picking and pairing |
| `services/earth-search/` | The second source of Sentinel-2: items, file reader, UTM |
| `services/raster/` | Pure functions on arrays: stretch, indices, change, maps, JPEG and PNG files |
| `services/land-cover/`, `services/water/`, `services/disasters/` | The annual land cover maps, the surface water record, the event catalogs |
| `services/noaa/` | NOAA flight index, refresh and tile reads |
| `services/pictures/` | Bounded stdio picture store and file writes |

## Decisions Log

| # | Decision | Why |
|---:|:---------|:----|
| 1 | Seven read-only tools and one optional write | Each answers a different question. Comparing picks its own dates and holds grid, orbit, and stretch equal; land cover has no scenes or clouds; people name an event rather than a place |
| 2 | One `source` vocabulary for inputs and outputs, in place of separate kinds such as "aerial" and "high resolution" | A value read in a result can be passed to the next call unchanged |
| 3 | `status` is `usable`, `best_available`, `cloud_unknown`, or `none` | A pass with 19% cloud meets the limit but is not "clear", and several sources publish no cloud layer. `cloud_basis` says where the figure comes from |
| 4 | Cloud, haze, shadow, and clear are shares of the covered part; cover is its own figure | The four then add to 100, and a pass that covers a quarter of the area does not look clear or cloudy because of the rest |
| 5 | A Sentinel-1 `scene_id` carries the date and relative orbit | It reads like the others, can be found with a one-day search, and shows which passes can be paired |
| 6 | A NAIP `scene_id` is a year | One small box over Seattle holds flights from two days in 2013; one day alone covers half of it |
| 7 | `size_km` also works with `place` | "20 km around Tokyo" is a common request, and a place's own box is often not the wanted size |
| 8 | `event_date` can be combined with one explicit side | It lets a caller keep one side and swap the other for a runner-up |
| 9 | `max_points` counts periods worked through, gaps included | The work of a call and `next_start` are then known in advance |
| 10 | First-to-last change uses ground clear on both dates | Totals over two different cloud masks cannot be subtracted |
| 11 | Measurements are cut to a 1024 px grid | At one million sampled pixels the sampling error of a share is about 0.05 points. Areas up to 10 km are still measured at Sentinel-2's own pixel size |
| 12 | Cloud is counted from the class layer as pixels, not from the statistics endpoint | The same read gives cover, the records that supply pixels, clipping to a geometry, and merging across tiles |
| 13 | Upstream JPEG when one record is enough, otherwise read and merge | It moves a tenth of the bytes, and both paths give equal brightness |
| 14 | Fixed stretch per view, in reflectance | A per-image stretch makes unchanged ground look changed. Reflectance limits also hold across the 2022 change in Sentinel-2 processing |
| 15 | In-house JPEG encoder | One module of plain TypeScript, no file to locate at run time, equal bytes under Bun and Node. The WASM encoders add a loader and a dependency for little more fidelity, `jpeg-js` is kept for tests as an independent decoder, and native ones (`sharp`, `@napi-rs/image`) are stripped by the bundle step |
| 16 | Palette PNG for maps | A map is read by its colors, and JPEG mixes them where two classes meet: at quality 90, 5% of the pixels of a 1024 px land cover map and 13% at 128 px were nearest to the color of another class. PNG keeps every pixel exact, and land cover maps take about a quarter of the bytes. The gray backdrop of a change map has 29 shades, because with every gray level a map of open water took twice the bytes of the JPEG |
| 17 | Earth Search is a fallback behind an interface, not a `source` | It holds the same scenes, so a caller has nothing to choose, and the main path works without it |
| 18 | `geotiff` with an in-house UTM function | `geotiff` handles overviews, compression, and predictors; the one projection needed is a short function |
| 19 | The Earth Search offset depends on the collection, the flag `earthsearch:boa_offset_applied`, and the processing time | In `sentinel-2-l2a` the values are already corrected while the metadata still states the offset, and a flag of `false` holds only for products processed before the correction began |
| 20 | The damaged scene test compares stored values with 0 and with the offset | Dark forest and water are normally below 1000 in the red band, so a value under the offset is no sign of damage |
| 21 | Planet cloud is measured from `udm2` | The layer is served by the same crop endpoint, so Planet gets a real figure over the area |
| 22 | Event boxes are joined, or cut, to fit 110 km | The overall box of an event, and a single satellite strip, can be longer than the comparison tool accepts |
| 23 | Ambiguous places fail with candidates in the message | Guessing shows the wrong town. The message carries the list because some clients show only text |
| 24 | No place lookup tool | The geocoder's policy does not allow offering it as a place search |
| 25 | Boxes across the 180° meridian are supported by splitting | Fiji and the Russian Far East are ordinary requests, and the merge step already joins parts |
| 26 | NDVI change threshold of 0.20 | No published break is cited for it. It is this server's own fixed limit and is stated in every result; the burn and radar limits are published ones |
| 27 | Slope from Copernicus DEM GLO-30, for radar and for open water | It covers the globe on the same endpoint as the images. The limits differ: radar follows the script of its published practice, 5 degrees over 180 m, and open water takes 5% over 60 m, because a looser limit lets shaded slopes through |
| 28 | Signed links are not returned | The terms bar sharing tokens. The sign URL gives each user their own |
| 29 | Pictures are returned, with URLs beside them | A link alone cannot answer what a place looked like. The URLs serve clients that drop image blocks |
| 30 | No SQL workspace, no local mirror | Results are pictures and short series, and the archives are read by crop |
| 31 | Left out: Landsat 1 to 5 MSS (1972 on), cloud-free composites of several dates, radar series | MSS has other bands and no surface reflectance, so the views and measures here do not apply. A composite has no single date, which every result here carries. A radar series needs a per-place baseline that no cited method defines |
| 32 | Left out: USGS, NASA, and Copernicus file services | Their files need an account. Planetary Computer and Earth Search serve the same Landsat and Sentinel scenes openly |
| 33 | `search_days` governs only the regular sources | NAIP flies every 2 to 3 years, and the before image of a disaster release is often months or years older than the event. A 30 or 45 day window finds neither |
| 34 | Two scene IDs from different sources can be compared when no change is measured | A drone mosaic from before a flood against a satellite image from after it is a common pairing. Index changes across two sensors are not measurements, so `change` still needs one source |
| 35 | `compared_percent` counts only ground the method can judge, and `excluded` names the rest | In a gorge nearly all ground is too steep for the radar method. Counting it as compared would read as "no new water" |
| 36 | `open_water` series carry the JRC surface water record | It says how the water changed from 1984 to 2020, beside rows measured pass by pass |
| 37 | The smallest area is 0.1 km a side, and only places are padded to 1 km | Images with 0.3 m pixels or finer show a single street at full detail, and a measured field is not widened to its neighbors |
| 38 | `near_date` replaces `sort` instead of being a `sort` value | One input says both that the order is by date and which date |
| 39 | `scene_ids` that match nothing are listed, not fatal | The rest of the list is still wanted |
| 40 | Burn and vegetation change leave out water, as a named share | Open water reflects almost nothing in the bands both indexes use, so their value there is noise, and sea beside a fire can pass the burn limit. A lake that dried up would also pass it, so for burns the earlier date decides |
| 41 | An upload is a copy only when the publisher's collection holds the original | Most uploads that name a Maxar, Vantor, or Planet image are the only open copy of it, above all for Maxar images from 2010 to 2021 |
| 42 | The event search takes the outline of a large place | The box of the United States runs around the globe and meets events elsewhere, and a square around its center meets none |
| 43 | Bright ground counts as open water only when the class layer says water | See Open water under Measurement methods. A limit on near infrared gives about the same area and costs one more band per pass |
| 44 | `open_water` goes by the slope and the water record beside the index | The index alone loses glinting lakes and counts shaded mountains, and the class layer alone counts lava and shade. Leaving out every slope that is not usually water would lose the upper shore of a full reservoir and almost a third of a new one, so the sun decides there. A slope limit of 10% lets through far more shade in high mountains than 5%. A SWIR 1 limit of 0.05 loses more of a lake to sun glint, and salt crust lies above 0.1 |
| 45 | `open_water` without the record or the elevation gives figures and says so, instead of failing | On flat ground without glint the figures are the same without them, reservoirs keep most of their slopes, and Sentinel-2 can go on from Earth Search while Planetary Computer is silent |
| 46 | `open_water` rows say how much of the usual water was clear | A lake can fill a small part of the area. A box around Lake Mead can be almost all clear while the small rest, which Landsat's class layer calls cloud, hides a third of its usual water |
| 47 | Per-publisher OpenAerialMap availability strategy in `DisasterIndex` | Planet already reads its HOT collection during index load, Vantor fits in one GET cached 24 hours, and Maxar is too large to scan whole so it probes lazily with CQL2 `limit: 1` at concurrency ≤ 3. Keeping operational failures uncached prevents transient HOT errors from poisoning `images_searchable` or falsely marking events missing |
| 48 | 1 s bounded wait (`besideWaitMs`) for `sharper` and `latest_by_source` | A warm or fast side lookup often finishes milliseconds after a cached picture or list, so a short wait outside the raster slot avoids dropping useful metadata without stalling the response |
| 49 | `size_px` downsamples change and land cover maps by majority vote without altering the measurement grid | Keeps `km2` and percentage figures invariant across display sizes while letting callers request smaller maps; legend-order tie-breaking keeps discrete class colors sharp instead of blending them |
| 50 | Calendar-year distance for the seasonal change notice | Comparing the same season across years (such as July 2024 vs July 2025) or dates across New Year (such as late December vs early January) is not a seasonal mismatch |
| 51 | An empty list names a `near_date` only after its search was run | `near_date` reaches 60 days in the regular sources, and the first pass over a place is often months, for Landsat even years, after the start of the archive. A day taken from the period alone sent callers to a second empty list. The other sources have no such limit, so an image of theirs that is nearer than the first pass keeps the day at the end of the period |
| 52 | The damaged scene test is kept under the records it read | Kept under the pass alone, a sound copy on Earth Search would hide a damaged Planetary Computer file for a day |
| 53 | Local saving is a separate tool | A picture request stays read-only. Keeping the bytes sent to the client avoids a second fetch and preserves the exact mosaic, legend and attribution |
| 54 | Read all annual maps from Impact Observatory | A single source keeps years comparable. Class boundaries can shift slightly from the Planetary Computer copy |
| 55 | Use a fixed temperature palette | The same color means the same Celsius interval on both dates. Missing and cloudy cells have a separate color |

## Known Limitations

- Sentinel-2 and Landsat show nothing smaller than about 10 m and 30 m. Houses, cars, and people are visible only in NAIP, disaster releases, and OpenAerialMap.
- Disaster releases exist only for events their publishers chose, and the OpenAerialMap copy searched by the image tools can lag behind the publishers' own catalogs (its Maxar copy runs through November 2025). `imagery_find_disasters` reports coverage in `images_searchable` and links the publisher catalog in `catalog_url`. NAIP covers the United States.
- Vantor, Maxar, NOAA and OpenAerialMap publish no cloud layer. Their figure is the provider's, or none.
- Land cover ends in 2025. The surface water record ends in 2020, and its permanent water layer describes that year.
- `open_water` finds water that is newer than the record by the index alone, so a new reservoir can lose area on a day of sun glint, and new water on a shaded slope is not counted. Ground for which Copernicus DEM GLO-30 has no tile counts as flat.
- `new_water_radar` leaves out slopes over 5 degrees and does not compute radar shadow or layover, so it says little in gorges and mountains. The radar pictures, from both flight directions, are the evidence there.
- Between November 2011 and April 2013 only Landsat 7 was flying, with gaps in every image. Over areas wider than a gap, that period often ends up in `gaps`.
- NAIP has no `change`: its values are not reflectance. The infrared view shows tree canopy.
- Days are UTC days. Near the date line a pass can carry the neighboring local date.
- Planetary Computer is a preview service. Sentinel-2 has a second source; the other collections there do not.
- An empty search looks the same for no pass, no coverage, and no data upstream, so the server says which window and source it searched.

## API Reference

`PC` = `https://planetarycomputer.microsoft.com/api`, `HOT` = `https://api.imagery.hotosm.org`, `ES` = `https://earth-search.aws.element84.com/v1`.

| Call | Use |
|:-----|:----|
| `POST {PC}/stac/v1/search` | `collections` (required), `bbox` or `intersects`, `datetime`, `query`, `sortby`, `fields`, `limit` |
| `GET {PC}/data/v1/item/bbox/{w,s,e,n}/{W}x{H}.jpg?collection=&item=&assets=` | Rendered crop. Repeat `assets` for each band and `rescale=lo,hi` for each limit, in the same order |
| `GET {PC}/data/v1/item/bbox/{w,s,e,n}/{W}x{H}.npy?…&nodata=0` | Raw values, shape `(bands + 1, H, W)`, C order, last layer the mask (0 or 255). Types `\|u1`, `<u2`, `<f4`; mixed bands take the wider type. Media type `application/x-binary` |
| `GET {PC}/sas/v1/sign?href=` | Given to the user, never called |
| `GET {HOT}/stac/search?collections=&intersects=&datetime=&ids=&sortby=&fields=&limit=` | High-resolution scenes. The box goes in as a GeoJSON polygon, because `bbox` is refused past 180° |
| `POST {HOT}/stac/search` | Maxar availability probe: CQL2-JSON `like` on `assets.visual.href`, optional antimeridian-safe `intersects`, `sortby` `-datetime`, `limit: 1` |
| `GET {HOT}/raster/collections/{id}/items/{item}/bbox/{w,s,e,n}/{W}x{H}.{jpg,npy}?assets=visual` | One image crop. `assets=udm2` returns Planet’s 8 bands and a mask |
| `GET https://api.impactobservatory.com/stac-aws/search` | Annual land cover tiles by `collections`, `bbox` and `token` |
| `GET https://noaa-eri-pds.s3.amazonaws.com/` | List event and flight folders with ListObjectsV2. Read tile data with HTTP Range requests |
| `POST {ES}/search` | `sentinel-2-c1-l2a`, `sentinel-2-l2a`, with `fields`, `sortby`, and `limit: 1000` |
| `GET https://{vantor,maxar}-opendata.s3.amazonaws.com/events/catalog.json` | Event list, then `collection.json` per event |
| `GET https://data.source.coop/planet/disasterdata/catalog.json` | Event list, then `catalog.json` per event |

**Requests with no data**

| Request | Answer | Mapped to |
|:--------|:-------|:----------|
| Search with no pass, no coverage, or an unknown collection | 200, `features: []`, no `next` link | No passes |
| Planetary Computer crop outside the scene | 200, empty picture; mask all 0 in the array | Cover 0 |
| Planetary Computer crop of an item that does not exist | 404, JSON `detail` | See Shared HTTP behavior |
| HOT crop without pixels | 204 or a masked 200 response | Cover 0 |
| Geocoder without a match | 200, `[]` | `place_not_found` |

**Sentinel-1 values** are linear power as 32-bit floats, with −32768 where there is no data.

**Radar crop:** `expression=10*log10(vv)&asset_as_band=true&rescale=-22,0`, URL-encoded.
