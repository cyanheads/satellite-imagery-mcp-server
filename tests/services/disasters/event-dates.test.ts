/**
 * @fileoverview Tests of the days a disaster stands for, on IDs and image dates the publishers use.
 * @module tests/services/disasters/event-dates.test
 */

import { describe, expect, it } from 'vitest';
import { dateNames, eventSpan } from '@/services/disasters/event-dates.js';

/** What a catalog says about when an event was. */
const dates = (eventId: string, images: [first?: string, last?: string], eventDate?: string) => ({
  eventId,
  ...(images[0] && { firstImageDate: images[0] }),
  ...(images[1] && { lastImageDate: images[1] }),
  ...(eventDate && { eventDate }),
});

describe('the span of an event', () => {
  it('begins on the published day, whatever the images show', () => {
    expect(
      eventSpan(
        dates('vantor/Nepal-Flooding-Aug-2026', ['2021-10-16', '2026-09-18'], '2026-08-26'),
      ),
    ).toEqual({ from: '2026-08-26', to: '2026-09-18' });
  });

  it('ends on the published day when every image is older', () => {
    expect(
      eventSpan(
        dates('vantor/Marianas-Typhoon-Bavi-Jul-2026', ['2026-04-25', '2026-07-03'], '2026-07-06'),
      ),
    ).toEqual({ from: '2026-07-06', to: '2026-07-06' });
  });

  // Each begins on the first day of the month before the one named, and ends with the later of
  // the last day of that month and the last image.
  it.each([
    ['the last image', 'maxar/Floods-Spain-Oct24', '2024-11-10', '2024-09-01', '2024-11-10'],
    ['the month', 'maxar/Kenya-Flooding-May24', '2024-05-11', '2024-04-01', '2024-05-31'],
    ['a short month', 'vantor/Typhoon-Gezani-Feb-2026', '2026-02-15', '2026-01-01', '2026-02-28'],
  ])('begins a month before the month in the ID and ends with %s', (_, id, last, from, to) => {
    expect(eventSpan(dates(id, ['2020-01-01', last]))).toEqual({ from, to });
  });

  it.each([
    ['a whole year', 'maxar/Hurricane-Melissa-Oct-2025', '2025-11-09', '2025-09-01'],
    ['four letters', 'maxar/Libya-Floods-Sept-2023', '2023-09-22', '2023-08-01'],
    ['the whole name', 'vantor/Bordeaux-France-Wildfire-July-2026', '2026-08-02', '2026-06-01'],
    ['a dash before two digits', 'maxar/Maui-Hawaii-fires-Aug-23', '2023-08-12', '2023-07-01'],
    ['no capital', 'maxar/Emilia-Romagna-Italy-flooding-may23', '2023-05-23', '2023-04-01'],
    ['the day in front', 'maxar/shovi-georgia-landslide-8Aug23', '2023-08-08', '2023-07-01'],
    ['numbers', 'maxar/Hurricane-Ian-9-26-2022', '2022-10-08', '2022-08-01'],
    ['numbers with a short year', 'maxar/Kalehe-DRC-Flooding-5-8-23', '2023-05-12', '2023-04-01'],
    ['an ISO month', 'planet/ecuador-peru-coast-floods-2026-11', '2026-12-11', '2026-10-01'],
    ['an ISO day', 'planet/nepal-flash-flood-2026-08-26', '2026-10-19', '2026-07-01'],
  ])('reads a month written with %s', (_, id, last, from) => {
    expect(eventSpan(dates(id, ['2015-01-01', last])).from).toBe(from);
  });

  // Every form in the live catalogs that names a day. The last image is older each time.
  it.each([
    ['an ISO day', 'planet/usa-siloam-springs-tornado-2026-12-06', '2026-12-01', '2026-12-06'],
    ['the day in front', 'maxar/shovi-georgia-landslide-8Aug23', '2023-08-01', '2023-08-08'],
    ['the month first', 'maxar/Hurricane-Ian-9-26-2022', '2022-09-20', '2022-09-26'],
    ['a short year', 'maxar/Kalehe-DRC-Flooding-5-8-23', '2023-05-01', '2023-05-08'],
    ['no year', 'maxar/Cyclone-Chido-Dec15', '2025-12-02', '2025-12-15'],
    // A day that the month does not have says nothing.
    ['an impossible day', 'planet/floods-2026-11-31', '2026-11-02', '2026-11-30'],
  ])('is over on a day in the ID written as %s', (_, id, last, to) => {
    expect(eventSpan(dates(id, ['2015-01-01', last])).to).toBe(to);
  });

  it('is over with the last image when that is later than the day in the ID', () => {
    expect(eventSpan(dates('planet/tornado-2026-12-06', ['2026-12-01', '2026-12-09']))).toEqual({
      from: '2026-11-01',
      to: '2026-12-09',
    });
  });

  it('goes back into the year before for an event of January', () => {
    expect(
      eventSpan(dates('maxar/Japan-Earthquake-Jan-2024', ['2023-08-29', '2024-01-02'])),
    ).toEqual({ from: '2023-12-01', to: '2024-01-31' });
  });

  it('takes two digits far from the years of the images for a day', () => {
    expect(
      eventSpan(dates('maxar/Vanuatu-Earthquake-Dec17', ['2024-09-21', '2024-12-02'])),
    ).toEqual({ from: '2024-11-01', to: '2024-12-17' });
    // The last image is from January, so that December was the one before.
    expect(eventSpan(dates('maxar/Cyclone-Chido-Dec15', ['2024-05-23', '2025-01-01']))).toEqual({
      from: '2024-11-01',
      to: '2025-01-01',
    });
  });

  it('takes two digits for the year when the last image is from the year next to it', () => {
    expect(
      eventSpan(
        dates('maxar/McDougallCreekWildfire-BC-Canada-Aug-23', ['2022-05-18', '2022-07-14']),
      ),
    ).toEqual({ from: '2023-07-01', to: '2023-08-31' });
  });

  it('takes two digits for the year when no image is known', () => {
    expect(eventSpan(dates('maxar/Floods-Spain-Oct24', []))).toEqual({
      from: '2024-09-01',
      to: '2024-10-31',
    });
  });

  it('keeps a year of four digits, however far the images are', () => {
    expect(
      eventSpan(dates('maxar/Nepal-Earthquake-Apr-2015', ['2023-10-25', '2023-10-25'])),
    ).toEqual({ from: '2015-03-01', to: '2023-10-25' });
  });

  it('begins with the year in an ID that names no month', () => {
    expect(eventSpan(dates('planet/hurricane-melissa-2025', ['2023-10-11', '2025-11-04']))).toEqual(
      { from: '2025-01-01', to: '2025-11-04' },
    );
    expect(eventSpan(dates('maxar/tonga-volcano21', ['2021-03-27', '2022-01-18']))).toEqual({
      from: '2021-01-01',
      to: '2022-01-18',
    });
  });

  it('takes a word for a month only when a month begins with all of it', () => {
    expect(eventSpan(dates('maxar/Marshall-Fire-21-Update', ['2021-12-30', '2021-12-30']))).toEqual(
      { from: '2021-01-01', to: '2021-12-30' },
    );
  });

  // Every ID published so far names a time, so these are cut before it.
  it('begins with the first image when the ID names no time', () => {
    expect(eventSpan(dates('maxar/yellowstone-flooding', ['2022-06-15', '2022-06-18']))).toEqual({
      from: '2022-06-15',
      to: '2022-06-18',
    });
  });

  it('takes no number for the year that is far from the images', () => {
    const { from } = eventSpan(dates('maxar/tonga-volcano21', ['2025-03-27', '2026-01-18']));
    expect(from).toBe('2025-03-27');
  });

  it('is open where nothing tells', () => {
    expect(eventSpan(dates('maxar/yellowstone-flooding', []))).toEqual({});
  });
});

describe('the date of an event in words', () => {
  it('has the year in both lengths, and the month as number, name, and short name', () => {
    expect(dateNames(dates('maxar/Floods-Spain-Oct24', ['2024-03-14', '2024-11-10']))).toBe(
      '2024 24 10 october oct',
    );
  });

  it('has the day when it is published', () => {
    expect(
      dateNames(
        dates('vantor/Bordeaux-France-Wildfire', ['2025-06-28', '2026-08-02'], '2026-07-23'),
      ),
    ).toBe('2026 26 7 july jul 23');
  });

  it('is that of the latest image when the event names no month', () => {
    expect(dateNames(dates('maxar/tonga-volcano21', ['2021-03-27', '2022-01-18']))).toBe(
      '2022 22 1 january jan',
    );
  });

  it('is empty when nothing tells', () => {
    expect(dateNames(dates('maxar/yellowstone-flooding', []))).toBe('');
  });
});
