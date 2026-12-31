/**
 * @fileoverview The `imagery_find_disasters` tool: disasters with free images that show single houses, found by place, words, or date.
 * @module mcp-server/tools/definitions/find-disasters.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import { parseWindow } from '@/mcp-server/tools/shared/dates.js';
import { fieldLine, formatArea, renderNotice } from '@/mcp-server/tools/shared/format.js';
import { blank, CursorSchema, DateTextSchema } from '@/mcp-server/tools/shared/inputs.js';
import {
  AreaSchema,
  areaOutput,
  resultEnrichment,
  SHARED_ERRORS,
} from '@/mcp-server/tools/shared/outputs.js';
import {
  CURSOR_MISMATCH,
  INVALID_CURSOR,
  inOrder,
  listName,
  readCursor,
  type SortKey,
  writeCursor,
} from '@/mcp-server/tools/shared/paging.js';
import { listed } from '@/mcp-server/tools/shared/picture-notices.js';
import { eventsTouching, otherReleases } from '@/services/disasters/disaster-index.js';
import { eventSpan } from '@/services/disasters/event-dates.js';
import { matchEvents, nearMatches } from '@/services/disasters/event-text.js';
import { IMAGES_SEARCHABLE, LIMITS, PUBLISHERS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { normalizeText } from '@/services/shared/text.js';
import type { AreaInput, DateWindow, DisasterEvent, ImagesSearchable } from '@/services/types.js';

const EventSchema = z
  .object({
    event_id: z.string().describe('Publisher and event, such as maxar/Floods-Spain-Oct24.'),
    name: z.string().describe('Event name written by the publisher. Quoted text.'),
    publisher: z.enum(PUBLISHERS).describe('Who released the images.'),
    event_date: z.string().optional().describe('Date of the event, when published.'),
    first_image_date: z.string().optional().describe('Date of the earliest image.'),
    last_image_date: z.string().optional().describe('Date of the latest image.'),
    areas: z
      .array(z.array(z.number()).length(4).describe('One box.'))
      .describe(
        `Boxes photographed, as [west, south, east, north], largest first. Each fits the ${LIMITS.maxSideKm} km limit.`,
      ),
    image_count: z
      .number()
      .int()
      .optional()
      .describe('Images released, counted by flight for NOAA, when known.'),
    images_searchable: z
      .enum(IMAGES_SEARCHABLE)
      .describe(
        'How much the image tools can search through NOAA or OpenAerialMap. Values are all, some (later dates or areas missing), none (use catalog_url for the files), or unknown (could not check).',
      ),
    description: z
      .string()
      .optional()
      .describe('Description written by the publisher. Quoted text.'),
    license: z.string().describe('License of the images.'),
    non_commercial: z.boolean().describe('True when the license forbids commercial use.'),
    credit: z.string().describe('Credit line to show with the images.'),
    other_releases: z
      .array(z.string())
      .describe(
        'Event IDs of what other publishers released for the same ground and time. Pass one as query to see it.',
      ),
    catalog_url: z.string().describe("The publisher's catalog page for the event."),
  })
  .describe('One event.');

type EventOutput = z.infer<typeof EventSchema>;

/** Most ways to shorten a query that a notice offers. */
const NEAR_MATCHES = 3;

/** Most events a notice names one by one. */
const NAMED_EVENTS = 3;

/** Lists the disaster releases. */
export const findDisastersTool = tool('imagery_find_disasters', {
  description:
    'Find earthquakes, floods, fires, storms, and other disasters with free imagery from Vantor, Maxar, Planet, or NOAA. Search by place, words in the event name or description, or date. All filters are optional. Where images_searchable is all or some, pass a 1 to 2 km bbox inside a listed area to imagery_find_scenes with sources set to the publisher. Use imagery_compare_dates with event_date to see individual houses before and after. NOAA lists events since 2005 and searchable flights from 2021. Older events may lack a footprint, so search by name or date. Open catalog_url to browse the files.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_find_disasters:read'],
  input: z.object({
    query: blank(z.string().max(LIMITS.maxQueryChars).optional()).describe(
      'Words in the event name, date, or description, such as "Spain flood" or "earthquake 2026". Every word must match. Publishers rarely name towns, so search for a town with place.',
    ),
    ...areaInput,
    place: areaInput.place.describe(
      'Name of a place on Earth, such as "Valencia, Spain" or "Florida". Add a state or country when the name is common. Give at most one of place, bbox, latitude with longitude, or geometry. A country or a state is searched whole, by its outline.',
    ),
    bbox: areaInput.bbox.describe(
      'Box in decimal degrees as [west, south, east, north], of any size. West greater than east means the box crosses the 180° meridian.',
    ),
    geometry: areaInput.geometry.describe(
      `GeoJSON Polygon or MultiPolygon in longitude, latitude order, of any size and up to ${LIMITS.geometryPositions} positions. Events with images inside it are listed.`,
    ),
    since: blank(DateTextSchema.optional()).describe(
      'Leave out events that were over before this day, month, or year. An event lasts until its date or its last image, whichever is later.',
    ),
    until: blank(DateTextSchema.optional()).describe(
      'Leave out events that began after this day, month, or year. Where the publisher names only a month, the month before it counts too.',
    ),
    publisher: blank(
      z.enum(PUBLISHERS).optional(),
      new Map(PUBLISHERS.map((publisher) => [publisher, publisher])),
    ).describe('Only this publisher, one of vantor, maxar, planet, or noaa.'),
    limit: blank(z.number().int().min(1).default(LIMITS.defaultEventsPerPage)).describe(
      `Events per page. Default ${LIMITS.defaultEventsPerPage}; a larger value than ${LIMITS.maxEventsPerPage} is lowered to ${LIMITS.maxEventsPerPage} and says so.`,
    ),
    cursor: blank(CursorSchema.optional()).describe(
      'next_cursor from the previous page, with the same inputs. limit may change.',
    ),
  }),
  output: z.object({
    area: AreaSchema.extend({
      bbox: z
        .array(z.number())
        .length(4)
        .describe(
          `Box around the area searched, as [west, south, east, north]. A place over ${LIMITS.maxSideKm} km on a side is searched by its outline, and its box can hold much ground outside.`,
        ),
    })
      .optional()
      .describe('The area searched. Absent when none was given.'),
    total_events: z.number().int().describe('Events that match.'),
    events: z.array(EventSchema).describe('Matching events, latest image first.'),
    publishers_missing: z
      .array(z.enum(PUBLISHERS))
      .describe('Publishers asked for whose catalog could not be read in full.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    {
      ...SHARED_ERRORS.invalid_area,
      when: 'More than one form of area was given, or the one given is incomplete or malformed. The message names the problem.',
      recovery:
        'Pass at most one of place, bbox as [west, south, east, north], latitude with longitude, or geometry, and size_km only with place or with latitude and longitude.',
    },
    SHARED_ERRORS.ambiguous_place,
    SHARED_ERRORS.place_not_found,
    SHARED_ERRORS.geocoder_unavailable,
    SHARED_ERRORS.invalid_date,
    SHARED_ERRORS.over_limit,
    CURSOR_MISMATCH,
    INVALID_CURSOR,
    {
      ...SHARED_ERRORS.source_unavailable,
      when: 'None of the disaster catalogs could be read.',
      recovery:
        'Retry shortly, or call imagery_find_scenes with an area and sources set to vantor, maxar, planet, and noaa.',
    },
    {
      ...SHARED_ERRORS.deadline_exceeded,
      recovery: 'Call again in a minute.',
    },
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const { areas, disasters } = getServices();
    const { cursor, publisher, query, since, until } = input;
    const limit = applyCap('limit', input.limit, LIMITS.maxEventsPerPage);
    const period = parseWindow(['since', since], ['until', until]);

    try {
      const [area, { events, missing }] = await Promise.all([
        namesArea(input) ? areas.resolveWhole(input, budget, ctx) : undefined,
        disasters.events(budget, ctx),
      ]);
      const eligible = (area ? eventsTouching(area, events) : events).filter(
        (event) =>
          (publisher === undefined || event.publisher === publisher) && isWithin(event, period),
      );
      const matching = query === undefined ? eligible : matchEvents(query, eligible);
      const unlocated =
        area && (!publisher || publisher === 'noaa')
          ? events.filter(
              (event) =>
                event.publisher === 'noaa' && !event.areas.length && isWithin(event, period),
            )
          : [];
      const unknown = query === undefined ? unlocated : matchEvents(query, unlocated);

      const list = listName([
        'imagery_find_disasters',
        query && normalizeText(query),
        area && [area.bbox, area.geometry],
        since,
        until,
        publisher,
      ]);
      const place = readCursor(cursor, list, ctx);
      const following = inOrder(matching, sortKeyOf, place?.after);
      const page = following.slice(0, limit.value);
      const last = page.at(-1);
      const availability = await disasters.availabilityOf(page, budget, ctx);

      const unread = missing.filter((id) => publisher === undefined || id === publisher);
      const isUnread = unread.length === (publisher === undefined ? PUBLISHERS.length : 1);
      const filters = [
        area && 'area',
        since && 'since',
        until && 'until',
        publisher && 'publisher',
      ];
      const notices = [
        limit.notice,
        matching.length === 0 && !isUnread && !unknown.length
          ? emptyNotice(
              query,
              { all: events, eligible, incomplete: unread.length > 0 },
              filters.filter((name) => name !== undefined),
            )
          : undefined,
        unread.length > 0 ? missingNotice(unread) : undefined,
        unknown.length
          ? `The area filter could not check ${unknown.length} NOAA releases without mapped bounds. Leave out the area to list them by name or date.`
          : undefined,
      ].filter((notice) => notice !== undefined);
      if (unread.length > 0 || unknown.length) ctx.enrich({ complete: false });
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      return {
        ...(area && { area: areaOutput(area) }),
        total_events: matching.length,
        events: page.map((event) =>
          eventOutput(
            event,
            otherReleases(event, events),
            availability.get(event.eventId) ?? 'unknown',
          ),
        ),
        publishers_missing: unread,
        ...(last &&
          following.length > page.length && {
            next_cursor: writeCursor(
              list,
              { after: sortKeyOf(last), offset: (place?.offset ?? 0) + page.length },
              limit.value,
            ),
          }),
      };
    } catch (error) {
      if (!budget.expired) throw error;
      throw ctx.fail(
        'deadline_exceeded',
        `The catalogs could not be read within ${LIMITS.callMs / 1000} s.`,
        {},
        { cause: error },
      );
    }
  },

  format: ({ area, events, next_cursor, publishers_missing, total_events }) => [
    {
      type: 'text',
      text: [
        [
          `## Events on this page: ${events.length}`,
          fieldLine({
            total_events,
            publishers_missing: publishers_missing.join(', ') || 'none',
          }),
          fieldLine({ next_cursor }),
        ].join('\n'),
        ...(area ? [formatArea(area)] : []),
        ...events.map(formatEvent),
      ].join('\n\n'),
    },
  ],
});

/** Whether any field of an area is set. Half an area counts too, so that the resolver names what is missing. */
function namesArea(input: AreaInput): boolean {
  const { bbox, geometry, latitude, longitude, place, size_km } = input;
  return [bbox, geometry, latitude, longitude, place, size_km].some((field) => field !== undefined);
}

/** Whether an event reaches into the period. One without any date stays in. */
function isWithin(event: DisasterEvent, { from, to }: DateWindow): boolean {
  const { from: begins, to: ends } = eventSpan(event);
  const isBefore = from !== undefined && ends !== undefined && ends < from;
  const isAfter = begins !== undefined && begins > to;
  return !isBefore && !isAfter;
}

/** Latest image first. Events without a date come last. */
function sortKeyOf({ eventId, lastImageDate }: DisasterEvent): SortKey {
  return [lastImageDate === undefined ? 0 : -Date.parse(lastImageDate), eventId];
}

/**
 * Says why nothing was found.
 * @param events All of them, and those that pass the filters other than the query.
 * @param filters Names of these filters.
 */
function emptyNotice(
  query: string | undefined,
  {
    all,
    eligible,
    incomplete,
  }: {
    all: readonly DisasterEvent[];
    eligible: readonly DisasterEvent[];
    incomplete: boolean;
  },
  filters: readonly string[],
): string {
  if (query === undefined) {
    if (incomplete)
      return 'No matching event in the available records. imagery_compare_dates covers any land at 10 m.';
    const [of, others] = filters.includes('publisher')
      ? ['of this publisher ', ' Leave publisher out to search the others.']
      : ['', ''];
    return `No event ${of}was released for this ${filters.includes('area') ? 'area and ' : ''}period.${others} imagery_compare_dates covers any land at 10 m.`;
  }
  const worded = matchEvents(query, all).length;
  if (worded === 0) {
    const scope = incomplete ? 'No event in the available records' : 'No released event';
    return `${scope} matches every word. ${nearNotice(query, eligible)}Use fewer words, or give place or bbox instead of query.`;
  }
  const others = listed(filters, 'disjunction');
  return `${worded === 1 ? '1 event matches the words of query, but it does' : `${worded} events match the words of query, but they do`} not fit the ${others} given. Leave that out to see ${worded === 1 ? 'it' : 'them'}.`;
}

/** Says which words of a query keep events out, and which events they are when they are few. */
function nearNotice(query: string, events: readonly DisasterEvent[]): string {
  const nearest = nearMatches(query, events).slice(0, NEAR_MATCHES);
  const parts = nearest.map(({ events: found, lacking }) => {
    const count = found.length === 1 ? '1 event matches' : `${found.length} events match`;
    const ids =
      found.length <= NAMED_EVENTS ? `: ${found.map(({ eventId }) => eventId).join(', ')}` : '';
    const words = listed(
      lacking.map((word) => `"${word}"`),
      'conjunction',
    );
    return `Without ${words}, ${count}${ids}. `;
  });
  return parts.join('');
}

function missingNotice(publishers: readonly string[]): string {
  if (publishers.includes('noaa')) {
    const others = publishers.filter((id) => id !== 'noaa');
    return `The NOAA catalog could not be fully refreshed. The index may lack recent flights. Retry in a few minutes.${others.length ? ` ${missingNotice(others)}` : ''}`;
  }
  const names = listed(publishers, 'conjunction');
  return publishers.length === 1
    ? `The ${names} catalog could not be read, so its events are not listed; call again in a few minutes.`
    : `The ${names} catalogs could not be read, so their events are not listed; call again in a few minutes.`;
}

function eventOutput(
  event: DisasterEvent,
  others: readonly DisasterEvent[],
  imagesSearchable: ImagesSearchable,
): EventOutput {
  const { description, eventDate, firstImageDate, imageCount, lastImageDate } = event;
  return {
    event_id: event.eventId,
    name: event.name,
    publisher: event.publisher,
    ...(eventDate !== undefined && { event_date: eventDate }),
    ...(firstImageDate !== undefined && { first_image_date: firstImageDate }),
    ...(lastImageDate !== undefined && { last_image_date: lastImageDate }),
    areas: event.areas.map((box) => [...box]),
    ...(imageCount !== undefined && { image_count: imageCount }),
    images_searchable: imagesSearchable,
    ...(description !== undefined && { description }),
    license: event.license,
    non_commercial: event.nonCommercial,
    credit: event.credit,
    other_releases: others.map(({ eventId }) => eventId),
    catalog_url: event.catalogUrl,
  };
}

function formatEvent(event: EventOutput): string {
  return [
    `### ${escapeMarkdownInline(event.name)}`,
    fieldLine({
      event_id: event.event_id,
      publisher: event.publisher,
      images_searchable: event.images_searchable,
    }),
    fieldLine({
      event_date: event.event_date,
      first_image_date: event.first_image_date,
      last_image_date: event.last_image_date,
      image_count: event.image_count,
    }),
    `- areas: ${event.areas.map((box) => `[${box.join(', ')}]`).join('; ') || 'none'}`,
    fieldLine({
      non_commercial: event.non_commercial,
      license: event.license,
      credit: event.credit,
    }),
    fieldLine({ other_releases: event.other_releases.join(', ') || 'none' }),
    `- catalog_url: ${markdownLink(event.publisher === 'noaa' ? 'NOAA files' : 'JSON', event.catalog_url)}`,
    event.description === undefined
      ? fieldLine({ description: undefined })
      : `- description:\n\n${renderNotice(event.description)}`,
  ].join('\n');
}
