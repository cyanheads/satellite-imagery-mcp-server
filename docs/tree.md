# satellite-imagery-mcp-server - Directory Structure

Generated on: 2026-12-31 05:50:09

```text
satellite-imagery-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── index-noaa.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── satellite-imagery-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── compare-dates/
│   │   │   │   ├── change-output.ts
│   │   │   │   ├── make-pair.ts
│   │   │   │   ├── measure-change.ts
│   │   │   │   ├── pair-notices.ts
│   │   │   │   ├── pick-pair.ts
│   │   │   │   ├── plan.ts
│   │   │   │   ├── search-sides.ts
│   │   │   │   ├── shared-orbits.ts
│   │   │   │   ├── side-output.ts
│   │   │   │   └── sides.ts
│   │   │   ├── definitions/
│   │   │   │   ├── compare-dates.tool.ts
│   │   │   │   ├── find-disasters.tool.ts
│   │   │   │   ├── find-scenes.tool.ts
│   │   │   │   ├── get-image.tool.ts
│   │   │   │   ├── get-land-cover.tool.ts
│   │   │   │   ├── index.ts
│   │   │   │   ├── list-reference.tool.ts
│   │   │   │   ├── measure-area.tool.ts
│   │   │   │   └── save-picture.tool.ts
│   │   │   ├── find-scenes/
│   │   │   │   ├── find-passes.ts
│   │   │   │   ├── list-notices.ts
│   │   │   │   ├── list-request.ts
│   │   │   │   ├── nearest-call.ts
│   │   │   │   ├── read-page.ts
│   │   │   │   ├── scene-files.ts
│   │   │   │   └── side-by-side.ts
│   │   │   ├── get-image/
│   │   │   │   ├── find-picture.ts
│   │   │   │   ├── image-notices.ts
│   │   │   │   └── sharper.ts
│   │   │   ├── get-land-cover/
│   │   │   │   ├── cover-figures.ts
│   │   │   │   ├── cover-map.ts
│   │   │   │   ├── read-years.ts
│   │   │   │   └── years-input.ts
│   │   │   ├── measure-area/
│   │   │   │   ├── ground.ts
│   │   │   │   ├── measure-series.ts
│   │   │   │   ├── period-pick.ts
│   │   │   │   ├── periods.ts
│   │   │   │   ├── series-notice.ts
│   │   │   │   └── series.ts
│   │   │   └── shared/
│   │   │       ├── area-input.ts
│   │   │       ├── caps.ts
│   │   │       ├── dates.ts
│   │   │       ├── format.ts
│   │   │       ├── in-turn.ts
│   │   │       ├── inputs.ts
│   │   │       ├── measured-area.ts
│   │   │       ├── missing-disasters.ts
│   │   │       ├── newest-passes.ts
│   │   │       ├── outputs.ts
│   │   │       ├── paging.ts
│   │   │       ├── picture-notices.ts
│   │   │       ├── picture.ts
│   │   │       ├── temperature-notice.ts
│   │   │       ├── terrain.ts
│   │   │       └── years-text.ts
│   │   └── server-instructions.ts
│   ├── services/
│   │   ├── catalog/
│   │   │   ├── catalog-records.ts
│   │   │   ├── catalog-service.ts
│   │   │   ├── oam-copies.ts
│   │   │   ├── pass-grouping.ts
│   │   │   ├── record-weight.ts
│   │   │   └── scene-id.ts
│   │   ├── disasters/
│   │   │   ├── disaster-index.ts
│   │   │   ├── event-dates.ts
│   │   │   ├── event-text.ts
│   │   │   └── photographed-areas.ts
│   │   ├── earth-search/
│   │   │   ├── cog-reader.ts
│   │   │   ├── earth-search-items.ts
│   │   │   ├── earth-search-provider.ts
│   │   │   ├── earth-search-records.ts
│   │   │   ├── record-reader.ts
│   │   │   ├── tiff-lzw.ts
│   │   │   ├── utm-lattice.ts
│   │   │   └── utm.ts
│   │   ├── geo/
│   │   │   ├── area-resolver.ts
│   │   │   ├── box.ts
│   │   │   ├── footprint.ts
│   │   │   ├── grid.ts
│   │   │   ├── input-geometry.ts
│   │   │   ├── polygon-mask.ts
│   │   │   └── ring-edges.ts
│   │   ├── land-cover/
│   │   │   ├── land-cover-service.ts
│   │   │   └── supercells.ts
│   │   ├── noaa/
│   │   │   ├── flight-catalog.ts
│   │   │   ├── flight-index.ts
│   │   │   ├── flight-reader.ts
│   │   │   └── flights.json
│   │   ├── pictures/
│   │   │   └── recent-pictures.ts
│   │   ├── pixels/
│   │   │   ├── area-check.ts
│   │   │   ├── class-detail.ts
│   │   │   ├── class-layers.ts
│   │   │   ├── crop-reader.ts
│   │   │   ├── crop-requests.ts
│   │   │   ├── earth-search-copy.ts
│   │   │   ├── either-service.ts
│   │   │   ├── layer-values.ts
│   │   │   ├── merge.ts
│   │   │   ├── npy.ts
│   │   │   ├── open-water.ts
│   │   │   ├── pixel-service.ts
│   │   │   ├── static-tiles.ts
│   │   │   └── view-painting.ts
│   │   ├── place/
│   │   │   ├── place-choice.ts
│   │   │   └── place-service.ts
│   │   ├── raster/
│   │   │   ├── change-detection.ts
│   │   │   ├── change-map.ts
│   │   │   ├── indices.ts
│   │   │   ├── jpeg-encoder.ts
│   │   │   ├── pixel-groups.ts
│   │   │   ├── pixel-values.ts
│   │   │   ├── png-encoder.ts
│   │   │   ├── radar-change.ts
│   │   │   ├── reflectance.ts
│   │   │   ├── slope.ts
│   │   │   ├── stretch.ts
│   │   │   ├── sunlight.ts
│   │   │   └── temperature.ts
│   │   ├── reference/
│   │   │   └── reference-tables.ts
│   │   ├── selection/
│   │   │   ├── beside.ts
│   │   │   ├── pass-order.ts
│   │   │   ├── scene-picker.ts
│   │   │   └── search-scope.ts
│   │   ├── shared/
│   │   │   ├── cache.ts
│   │   │   ├── call-budget.ts
│   │   │   ├── earth-search-switch.ts
│   │   │   ├── http.ts
│   │   │   ├── raster-gate.ts
│   │   │   ├── stac-client.ts
│   │   │   ├── text.ts
│   │   │   └── time.ts
│   │   ├── water/
│   │   │   ├── record-cells.ts
│   │   │   └── water-record-service.ts
│   │   ├── init-services.ts
│   │   ├── registry.ts
│   │   └── types.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── catalog/
│   │   │   └── items.json
│   │   ├── disasters/
│   │   │   └── catalogs.json
│   │   ├── earth-search/
│   │   │   ├── items.json
│   │   │   └── scl-head.bin
│   │   └── geocoder/
│   │       ├── amazon.json
│   │       ├── bali.json
│   │       ├── georgia.json
│   │       ├── hawaii.json
│   │       ├── jamaica.json
│   │       ├── kansas-city.json
│   │       ├── mississippi.json
│   │       ├── new-york.json
│   │       ├── north-sea.json
│   │       ├── paris.json
│   │       ├── rhodes-greece.json
│   │       ├── santiago.json
│   │       ├── sao-paulo-brazil.json
│   │       ├── springfield.json
│   │       ├── taveuni.json
│   │       ├── tokyo.json
│   │       ├── valencia-spain.json
│   │       └── zurich.json
│   ├── fuzz/
│   │   └── tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── areas.ts
│   │   ├── caller-values.ts
│   │   ├── catalog.ts
│   │   ├── cells.ts
│   │   ├── clock.ts
│   │   ├── cog.ts
│   │   ├── comparison.ts
│   │   ├── disasters.ts
│   │   ├── earth-search.ts
│   │   ├── failure.ts
│   │   ├── fake-network.ts
│   │   ├── file-clock.ts
│   │   ├── fresh-clock.ts
│   │   ├── garbage.ts
│   │   ├── geocoder.ts
│   │   ├── grids.ts
│   │   ├── jpeg.ts
│   │   ├── land-cover-maps.ts
│   │   ├── listed-tools.ts
│   │   ├── markdown.ts
│   │   ├── measuring.ts
│   │   ├── nothing-found.ts
│   │   ├── npy.ts
│   │   ├── open-tiles.ts
│   │   ├── outlines.ts
│   │   ├── painted-scenes.ts
│   │   ├── png.ts
│   │   ├── random.ts
│   │   ├── renderer.ts
│   │   ├── scenes.ts
│   │   ├── shared-reasons.ts
│   │   ├── shown-in-text.ts
│   │   ├── tool-call.ts
│   │   ├── tool-input.ts
│   │   └── water-ground.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── compare-dates/
│   │       │   ├── plan.test.ts
│   │       │   ├── shared-orbits.test.ts
│   │       │   └── sides.test.ts
│   │       ├── definitions/
│   │       │   ├── compare-dates.change.test.ts
│   │       │   ├── compare-dates.radar.test.ts
│   │       │   ├── compare-dates.terrain.test.ts
│   │       │   ├── compare-dates.tool.test.ts
│   │       │   ├── compare-dates.unfinished.test.ts
│   │       │   ├── find-disasters.tool.test.ts
│   │       │   ├── find-scenes.tool.test.ts
│   │       │   ├── get-image.tool.test.ts
│   │       │   ├── get-land-cover.tool.test.ts
│   │       │   ├── landsat.tool.test.ts
│   │       │   ├── list-reference.tool.test.ts
│   │       │   ├── measure-area.figures.test.ts
│   │       │   ├── measure-area.terrain.test.ts
│   │       │   ├── measure-area.tool.test.ts
│   │       │   └── save-picture.tool.test.ts
│   │       ├── find-scenes/
│   │       │   ├── list-notices.test.ts
│   │       │   ├── list-request.test.ts
│   │       │   ├── scene-files.test.ts
│   │       │   └── side-by-side.test.ts
│   │       ├── get-image/
│   │       │   └── image-notices.test.ts
│   │       ├── get-land-cover/
│   │       │   ├── cover-figures.test.ts
│   │       │   ├── cover-map.test.ts
│   │       │   ├── read-years.test.ts
│   │       │   └── years-input.test.ts
│   │       ├── measure-area/
│   │       │   ├── ground.test.ts
│   │       │   ├── measure-series.test.ts
│   │       │   ├── period-pick.test.ts
│   │       │   ├── periods.test.ts
│   │       │   ├── season-ahead.test.ts
│   │       │   └── series-notice.test.ts
│   │       └── shared/
│   │           ├── area-input.test.ts
│   │           ├── caps.test.ts
│   │           ├── dates.test.ts
│   │           ├── format.test.ts
│   │           ├── in-turn.test.ts
│   │           ├── inputs.test.ts
│   │           ├── measured-area.test.ts
│   │           ├── outputs.test.ts
│   │           ├── paging.test.ts
│   │           ├── picture-notices.test.ts
│   │           ├── picture.test.ts
│   │           └── years-text.test.ts
│   ├── services/
│   │   ├── catalog/
│   │   │   ├── catalog-records.test.ts
│   │   │   ├── catalog-service.test.ts
│   │   │   ├── landsat.test.ts
│   │   │   ├── oam-copies.test.ts
│   │   │   ├── pass-grouping.test.ts
│   │   │   ├── record-weight.test.ts
│   │   │   └── scene-id.test.ts
│   │   ├── disasters/
│   │   │   ├── disaster-index.test.ts
│   │   │   ├── event-dates.test.ts
│   │   │   └── event-text.test.ts
│   │   ├── earth-search/
│   │   │   ├── cog-reader.test.ts
│   │   │   ├── earth-search-items.test.ts
│   │   │   ├── earth-search-provider.test.ts
│   │   │   ├── earth-search-records.test.ts
│   │   │   ├── record-reader.test.ts
│   │   │   ├── tiff-lzw.test.ts
│   │   │   ├── utm-lattice.test.ts
│   │   │   └── utm.test.ts
│   │   ├── geo/
│   │   │   ├── area-resolver.test.ts
│   │   │   ├── footprint.test.ts
│   │   │   ├── grid.test.ts
│   │   │   └── polygon-mask.test.ts
│   │   ├── land-cover/
│   │   │   ├── land-cover-service.test.ts
│   │   │   └── year-range.test.ts
│   │   ├── noaa/
│   │   │   ├── flight-catalog.test.ts
│   │   │   └── flight-id.test.ts
│   │   ├── pixels/
│   │   │   ├── area-check.test.ts
│   │   │   ├── class-detail.test.ts
│   │   │   ├── class-layers.test.ts
│   │   │   ├── crop-reader.test.ts
│   │   │   ├── crop-requests.test.ts
│   │   │   ├── earth-search-copy.test.ts
│   │   │   ├── merge.test.ts
│   │   │   ├── npy.test.ts
│   │   │   ├── open-water.test.ts
│   │   │   ├── pixel-service.test.ts
│   │   │   ├── static-tiles.test.ts
│   │   │   └── view-painting.test.ts
│   │   ├── place/
│   │   │   └── place-service.test.ts
│   │   ├── raster/
│   │   │   ├── change-detection.test.ts
│   │   │   ├── change-map.test.ts
│   │   │   ├── indices.test.ts
│   │   │   ├── jpeg-encoder.test.ts
│   │   │   ├── pixel-groups.test.ts
│   │   │   ├── png-encoder.test.ts
│   │   │   ├── radar-change.test.ts
│   │   │   ├── reflectance.test.ts
│   │   │   ├── slope.test.ts
│   │   │   ├── stretch.test.ts
│   │   │   ├── sunlight.test.ts
│   │   │   └── temperature.test.ts
│   │   ├── reference/
│   │   │   └── reference-tables.test.ts
│   │   ├── selection/
│   │   │   ├── beside.test.ts
│   │   │   ├── pass-order.test.ts
│   │   │   ├── scene-picker.test.ts
│   │   │   └── search-scope.test.ts
│   │   ├── shared/
│   │   │   ├── cache.test.ts
│   │   │   ├── call-budget.test.ts
│   │   │   ├── earth-search-switch.test.ts
│   │   │   ├── http.test.ts
│   │   │   ├── raster-gate.test.ts
│   │   │   ├── stac-client.test.ts
│   │   │   └── text.test.ts
│   │   └── water/
│   │       ├── record-cells.test.ts
│   │       └── water-record-service.test.ts
│   └── smoke/
│       └── definitions.smoke.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
