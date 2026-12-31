/**
 * @fileoverview The `imagery_list_reference` tool: what the other tools accept and how they work, printed from the tables they compute from.
 * @module mcp-server/tools/definitions/list-reference.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  CHANGE_CLASSES,
  CHANGE_EXCLUSIONS,
  CHANGE_KINDS,
  CHANGE_METHODS,
  DATES,
  EXCLUSIONS,
  isNonCommercial,
  LAND_COVER,
  LAND_COVER_CLASSES,
  LAND_COVER_LICENSE,
  LAYER_ASSETS,
  LIMITS,
  landCoverCredit,
  MEASURE_METHODS,
  MEASURES,
  type MethodFacts,
  NAIP_VIEW_BANDS,
  PLACE_CREDIT,
  PUBLISHERS,
  READ_TIMEOUTS,
  SCENE_SOURCES,
  SLOPE_CREDIT,
  SOURCE_ALIASES,
  SOURCE_LICENSES,
  SOURCE_TERMS,
  SOURCES,
  type SourceFacts,
  sceneCredit,
  TEMPERATURE_LEGEND,
  THRESHOLDS,
  VIEW_ALIASES,
  VIEW_CHANNELS,
  VIEWS,
  WATER_RECORD_CREDIT,
} from '@/services/reference/reference-tables.js';
import type { SceneSource, View } from '@/services/types.js';

const TOPICS = [
  'sources',
  'views',
  'measures',
  'change_methods',
  'land_cover_classes',
  'licenses',
  'limits',
] as const;

/** One entry before its facts are turned into a list. A fact without a value is left out. */
interface Entry {
  description: string;
  facts: Readonly<Record<string, string | undefined>>;
  id: string;
}

const entriesByTopic: Readonly<Record<(typeof TOPICS)[number], () => Entry[]>> = {
  sources: sourceEntries,
  views: viewEntries,
  measures: () => MEASURES.map((id) => methodEntry(id, MEASURE_METHODS[id], measureNotes(id))),
  change_methods: () =>
    CHANGE_KINDS.map((id) => methodEntry(id, CHANGE_METHODS[id], changeNotes(id))),
  land_cover_classes: landCoverEntries,
  licenses: licenseEntries,
  limits: limitEntries,
};

/** Prints one reference table. */
export const listReferenceTool = tool('imagery_list_reference', {
  description:
    'Look up what the imagery tools accept and how they work: sources with their dates and sharpness, views, measures, change methods with formulas and thresholds, land cover classes, licenses with credit lines, and limits.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: ['tool:imagery_list_reference:read'],
  input: z.object({
    topic: z.enum(TOPICS).describe('Table to return.'),
  }),
  output: z.object({
    topic: z.string().describe('The topic returned.'),
    rows: z
      .array(
        z
          .object({
            id: z
              .string()
              .describe(
                'Name of the entry: a source, view, measure, kind of change, land cover class, dataset, or limit.',
              ),
            description: z.string().describe('What it is.'),
            facts: z
              .array(
                z
                  .object({
                    name: z.string().describe('Property name.'),
                    value: z.string().describe('Property value.'),
                  })
                  .describe('One property.'),
              )
              .describe('Its properties, such as dates, bands, formula, or credit line.'),
          })
          .describe('One entry.'),
      )
      .describe('Entries of the topic.'),
  }),

  handler({ topic }) {
    const rows = entriesByTopic[topic]().map(({ id, description, facts }) => ({
      id,
      description,
      facts: Object.entries(facts).flatMap(([name, value]) =>
        value === undefined ? [] : [{ name, value }],
      ),
    }));
    return { topic, rows };
  },

  format: ({ topic, rows }) => [
    {
      type: 'text',
      text: [
        `## ${escapeMarkdownInline(topic)}`,
        ...rows.map(({ id, description, facts }) =>
          [
            `### ${escapeMarkdownInline(id)}`,
            escapeMarkdownInline(description),
            '',
            ...facts.map(
              ({ name, value }) =>
                `- ${escapeMarkdownInline(name)}: ${escapeMarkdownInline(value)}`,
            ),
          ].join('\n'),
        ),
      ].join('\n\n'),
    },
  ],
});

function sourceEntries(): Entry[] {
  const release = PUBLISHERS.join(', ');
  return [
    ...SCENE_SOURCES.map((id): Entry => {
      const source = SOURCES[id];
      return {
        id,
        description: source.description,
        facts: {
          dates: datesOf(source),
          coverage: source.coverage,
          ...(id === 'noaa' && {
            'flight limit': `${LIMITS.noaaTiles} tiles per pass. Use a smaller bbox for larger flights.`,
          }),
          'pixel size': `${range(source.pixelM)} m`,
          views: source.views.join(', '),
          'cloud over the area': source.cloud,
          searched:
            source.kind === 'regular'
              ? 'search_days back from today, or either side of a date'
              : `${LIMITS.occasionalSearchDays} days either side of a date, and without a limit for latest`,
          'also accepted': spellings(SOURCE_ALIASES, id),
        },
      };
    }),
    {
      id: 'auto',
      description: 'The default. Picks the satellite by date.',
      facts: {
        rule: `sentinel-2 when the wanted dates are ${DATES.autoSentinel2From} or later, landsat before that`,
        'without a pass': 'landsat is searched in the same window when sentinel-2 has none there',
        imagery_compare_dates: `with change none, ${release} images are used when they cover ${THRESHOLDS.usableCoverPercent}% of the area on both sides`,
        imagery_measure_area: `landsat for surface_temperature or a series starting before ${DATES.landsatSeriesBeforeYear}, otherwise sentinel-2`,
        temperature: 'landsat only, using L2SP records with a temperature band',
      },
    },
    {
      id: 'disaster_release',
      description: `The sources ${release} together.`,
      facts: { 'where to look': 'imagery_find_disasters lists the events they cover' },
    },
  ];
}

const VIEW_DESCRIPTIONS: Readonly<Record<View, string>> = {
  temperature: MEASURE_METHODS.surface_temperature.description,
  natural: 'True color, close to what the eye sees.',
  infrared: 'Near infrared shown as red. Healthy plants are bright red, water is dark.',
  shortwave: 'Shortwave infrared. Separates burned ground, bare soil, and water.',
  radar: 'Radar brightness in gray. Smooth water is dark; sees through cloud and darkness.',
};

function viewEntries(): Entry[] {
  return VIEWS.map((id): Entry => {
    if (id === 'temperature') {
      const method = MEASURE_METHODS.surface_temperature;
      return {
        id,
        description: method.description,
        facts: {
          sources: 'landsat',
          'landsat bands': method.inputs.landsat?.bands,
          legend: TEMPERATURE_LEGEND.map(({ color, label }) => `${color} ${label}`).join(', '),
          formula: method.formula,
          caveat: method.caveat,
        },
      };
    }
    const channels = VIEW_CHANNELS[id];
    const unit = id === 'radar' ? 'dB' : 'reflectance';
    const sources = SCENE_SOURCES.filter((source) => SOURCES[source].views.includes(id));
    return {
      id,
      description: VIEW_DESCRIPTIONS[id],
      facts: {
        sources: sources.join(', '),
        ...Object.fromEntries(sources.map((source) => [`${source} bands`, bandsOf(source, id)])),
        'black to white': `${channels.map(({ hi, layer, lo }) => `${layer} ${lo} to ${hi}`).join(', ')} (${unit}), the same for every picture; 8-bit images are shown unchanged`,
        'also accepted': spellings(VIEW_ALIASES, id),
      },
    };
  });
}

/** Bands shown as red, green, and blue, in the source's own names. */
function bandsOf(source: SceneSource, view: Exclude<View, 'temperature'>): string {
  const assets = LAYER_ASSETS[source];
  if (source === 'naip' && (view === 'natural' || view === 'infrared')) {
    return `bands ${NAIP_VIEW_BANDS[view].join(', ')} of ${assets.visual}`;
  }
  if (view === 'natural' && assets.visual) return assets.visual;
  return VIEW_CHANNELS[view].map(({ layer }) => assets[layer]).join(', ');
}

function methodEntry(id: string, method: MethodFacts, notes: Entry['facts']): Entry {
  const inputs = SCENE_SOURCES.flatMap((source) => {
    const input = method.inputs[source];
    return input
      ? [[source, `${input.bands}; pixels of ${input.pixelM} m or coarser`] as const]
      : [];
  });
  return {
    id,
    description: method.description,
    facts: {
      formula: method.formula,
      threshold: method.threshold,
      counted: method.counted,
      ...Object.fromEntries(inputs),
      'undated layers': method.undated,
      ...notes,
      caveat: method.caveat,
    },
  };
}

function measureNotes(id: (typeof MEASURES)[number]): Entry['facts'] {
  if (id !== 'open_water') return {};
  return {
    'long record': `JRC Global Surface Water, ${DATES.waterRecordFrom} to ${DATES.waterRecordTo}: water seen at least once, water in ${THRESHOLDS.usualWaterPercent}% of the observations or more, and how it changed`,
  };
}

function changeNotes(id: (typeof CHANGE_KINDS)[number]): Entry['facts'] {
  return {
    ...Object.fromEntries(
      CHANGE_CLASSES[id].map(({ color, counted, key, label, rule }) => [
        `class ${key}`,
        `${label}: ${rule}; ${color}; ${counted ? 'part of changed_km2' : 'not part of changed_km2'}`,
      ]),
    ),
    'left out': CHANGE_EXCLUSIONS[id]
      .map((reason) => `${reason} (${EXCLUSIONS[reason].label}, ${EXCLUSIONS[reason].color})`)
      .join('; '),
  };
}

function landCoverEntries(): Entry[] {
  return LAND_COVER_CLASSES.map((id) => {
    const { code, color, description, label } = LAND_COVER[id];
    return {
      id,
      description,
      facts: {
        label,
        color,
        'code in the map files': String(code),
        years: `${DATES.landCoverFirstYear} to ${DATES.landCoverLastYear}`,
      },
    };
  });
}

function licenseEntries(): Entry[] {
  const placeholders = {
    year: '{year}',
    satelliteNumber: '{number}',
    producer: '{producer}',
    license: '{license}',
  };
  return [
    ...SCENE_SOURCES.map((id): Entry => {
      const license = SOURCE_LICENSES[id];
      const declared = id === 'openaerialmap';
      return {
        id,
        description: SOURCE_TERMS[id],
        facts: {
          license: declared ? `The uploader's, or "${license}"` : license,
          non_commercial: declared
            ? 'True when the license of the image has an NC term'
            : String(isNonCommercial(license)),
          credit: sceneCredit(id, placeholders),
        },
      };
    }),
    {
      id: 'land_cover',
      description: 'Annual land cover maps by Impact Observatory and Esri: credit required.',
      facts: {
        license: LAND_COVER_LICENSE,
        non_commercial: String(isNonCommercial(LAND_COVER_LICENSE)),
        credit: landCoverCredit('{years}'),
      },
    },
    {
      id: 'surface_water_record',
      description:
        'JRC Global Surface Water, used for water_record, for the usual water of open_water, and for the permanent water of new_water_radar: free to use with acknowledgement and citation.',
      facts: { credit: WATER_RECORD_CREDIT },
    },
    {
      id: 'elevation',
      description:
        'Copernicus DEM GLO-30, used for the slopes of open_water and new_water_radar, where ground without elevation data counts as flat: free license, with this notice on modified data.',
      facts: { credit: SLOPE_CREDIT },
    },
    {
      id: 'place_lookup',
      description: 'OpenStreetMap data under the Open Database License: credit required.',
      facts: { credit: PLACE_CREDIT },
    },
  ];
}

function limitEntries(): Entry[] {
  return [
    {
      id: 'area',
      description: 'Side of the area, as a box around it.',
      facts: {
        smallest: `${LIMITS.minSideKm} km; a smaller box is padded to it`,
        largest: `${LIMITS.maxSideKm} km a side`,
        'small places': `padded to ${LIMITS.minPlaceSideKm} km`,
        'large places': `cut to ${LIMITS.cutPlaceSideKm} km around the center`,
        point: `${LIMITS.pointSideKm} km a side without size_km`,
        geometry: `up to ${LIMITS.geometryPositions} positions`,
      },
    },
    {
      id: 'dates',
      description: 'Days that can be asked for, in UTC.',
      facts: { earliest: DATES.earliestDay, latest: 'today' },
    },
    {
      id: 'size_px',
      description: 'Longest side of a picture or map in pixels.',
      facts: {
        smallest: String(LIMITS.minPicturePx),
        largest: String(LIMITS.maxPicturePx),
        default: String(LIMITS.defaultPicturePx),
        maps: `${LIMITS.measureGridPx} at most`,
        'finest pixel': `${LIMITS.finestPictureShare} of the sensor's pixel, so a small area gives a smaller picture`,
      },
    },
    {
      id: 'search_days',
      description: `Days searched in ${SCENE_SOURCES.filter((id) => SOURCES[id].kind === 'regular').join(', ')}.`,
      facts: {
        largest: String(LIMITS.maxSearchDays),
        'default in imagery_get_image': String(LIMITS.defaultImageSearchDays),
        'default in imagery_compare_dates': `${LIMITS.defaultCompareSearchDays} a side`,
        'other sources': `${LIMITS.occasionalSearchDays} days either side of a date`,
      },
    },
    {
      id: 'passes_read',
      description: 'Passes read for cloud over the area in one call.',
      facts: {
        imagery_get_image: String(LIMITS.imageChecks),
        imagery_compare_dates: `${LIMITS.compareChecksPerSide} a side`,
        imagery_measure_area: `${LIMITS.periodChecks} a period`,
        imagery_find_scenes: `${LIMITS.listChecksPerRow} for each row of limit`,
      },
    },
    {
      id: 'max_points',
      description: 'Periods worked through in one call of imagery_measure_area.',
      facts: { largest: String(LIMITS.maxPoints), default: String(LIMITS.defaultPoints) },
    },
    {
      id: 'limit',
      description: 'Rows on one page.',
      facts: {
        imagery_find_scenes: `up to ${LIMITS.maxScenesPerPage}, default ${LIMITS.defaultScenesPerPage}`,
        imagery_find_disasters: `up to ${LIMITS.maxEventsPerPage}, default ${LIMITS.defaultEventsPerPage}`,
      },
    },
    {
      id: 'scene_ids',
      description: 'Passes listed by ID in one call of imagery_find_scenes.',
      facts: { largest: String(LIMITS.maxSceneIds) },
    },
    {
      id: 'assets',
      description: 'Asset names requested in one call of imagery_find_scenes.',
      facts: { largest: String(LIMITS.maxAssets) },
    },
    {
      id: 'catalog_search',
      description: 'Records one search returns.',
      facts: { largest: String(LIMITS.searchRecords) },
    },
    {
      id: 'pixels_measured',
      description: 'Longest side of the grid that is measured or checked.',
      facts: {
        measurements: `${LIMITS.measureGridPx} pixels, never finer than the sensor`,
        'cloud and cover': `${LIMITS.checkGridPx} pixels`,
      },
    },
    {
      id: 'time',
      description: 'Time one call may take. What is finished by then is returned.',
      facts: {
        call: seconds(LIMITS.callMs),
        'choosing a pass in imagery_get_image': seconds(LIMITS.imagePickMs),
        'choosing passes in imagery_compare_dates': seconds(LIMITS.comparePickMs),
        'catalog search or cloud check': `${seconds(READ_TIMEOUTS.search.ladderMs)} with retries`,
        'picture or band read': `${seconds(READ_TIMEOUTS.read.ladderMs)} with retries`,
      },
    },
    {
      id: 'calls_at_once',
      description: 'Shared by all callers of this server.',
      facts: {
        'pictures and measurements': `${LIMITS.rasterCalls} calls at once; ${LIMITS.rasterQueue} more wait up to ${seconds(LIMITS.rasterWaitMs)}, then server_busy`,
        'place lookups': `1 every ${seconds(LIMITS.geocoderGapMs)}`,
      },
    },
  ];
}

function datesOf({
  from,
  until,
  untilScope,
}: Pick<SourceFacts, 'from' | 'until' | 'untilScope'>): string {
  if (!from) return 'set by the uploads';
  if (!until) return `${from} to today`;
  return untilScope ? `${from} to ${until} (end of ${untilScope})` : `${from} to ${until}`;
}

function range([finest, coarsest]: readonly [number, number]): string {
  return finest === coarsest ? String(finest) : `${finest} to ${coarsest}`;
}

/** Accepted spellings besides the value itself. `undefined` when there are none. */
function spellings(aliases: ReadonlyMap<string, string>, value: string): string | undefined {
  const others = [...aliases].flatMap(([spelling, target]) =>
    target === value && spelling !== value ? [spelling] : [],
  );
  return others.length > 0 ? others.join(', ') : undefined;
}

function seconds(ms: number): string {
  return `${ms / 1000} s`;
}
