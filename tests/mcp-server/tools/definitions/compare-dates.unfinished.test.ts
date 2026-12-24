/**
 * @fileoverview Tests of what `imagery_compare_dates` returns when a step fails or the time runs out: the part that was finished, and a next call that goes on from there.
 * @module tests/mcp-server/tools/definitions/compare-dates.unfinished.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { catalogOf, PLANETARY } from '../../../helpers/catalog.js';
import {
  compare,
  compareSlowly,
  landsat,
  landsatId,
  maxar,
  network,
  refused,
  serve,
  useComparison,
} from '../../../helpers/comparison.js';
import { body, delayed, type Reply, silent, status } from '../../../helpers/fake-network.js';
import { type PaintedFacts, SQUARE, STRIP } from '../../../helpers/painted-scenes.js';
import {
  type AskedCrop,
  cropIn,
  HOT_CROPS,
  PICTURE,
  PLANETARY_CROPS,
} from '../../../helpers/renderer.js';
import { fillRasterSlots } from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool } from '../../../helpers/tool-call.js';

useComparison();

const BEFORE = '2024-10-20';
const AFTER = '2024-11-05';
const LATER = '2024-11-21';
const L8 = { source: 'landsat' };

const isPicture = ({ format }: AskedCrop) => format === 'jpg';
const isBand = ({ assets, format }: AskedCrop) => format !== 'jpg' && assets.join() !== 'qa_pixel';
/** A scene that answers one kind of crop with something else. */
const when = (kind: (crop: AskedCrop) => boolean, reply: Reply): PaintedFacts => ({
  crops: (crop) => kind(crop) && reply,
});

/** What the notice tells a reader to pass next. */
function nextCall(notice = ''): Record<string, string> {
  const [, advice = ''] = /Call again with (.+) to go on from there\.$/.exec(notice) ?? [];
  return Object.fromEntries(
    advice.split(' and ').map((part) => part.split(' set to ') as [string, string]),
  );
}

describe('a picture the image service', () => {
  it('does not have is named with the pass to take instead, and that call finishes', async () => {
    serve([landsat(BEFORE), landsat(AFTER, when(isPicture, status(404))), landsat(LATER)]);
    const { pictures, result, text } = await compare({ ...L8, change: 'vegetation' });
    expect(result.before.status).toBe('usable');
    expect(result.after).toMatchObject({
      status: 'not_finished',
      scene: { scene_id: landsatId(AFTER) },
      runners_up: [{ scene_id: landsatId(LATER) }],
    });
    expect(result.after).not.toHaveProperty('image');
    expect(result.change).toMatchObject({ status: 'not_measured', reason: 'not_finished' });
    expect(result.complete).toBe(false);
    expect(result.notice).toBe(
      `The after picture was not made because the image service does not have it. Call again with before set to ${landsatId(BEFORE)} and after set to ${landsatId(LATER)} to go on from there.`,
    );
    expect(pictures).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
    const next = await compare({ ...L8, change: 'vegetation', ...nextCall(result.notice) });
    expect(next.result).toMatchObject({ change: { status: 'measured' }, complete: true });
  });

  it('fails to send closes up the numbers of the others', async () => {
    serve([landsat(BEFORE, when(isPicture, status(503))), landsat(AFTER)]);
    const { result } = await compare(L8);
    expect(result.before.status).toBe('not_finished');
    expect(result.after.image).toMatchObject({ block: 1, role: 'after' });
    expect(result.notice).toBe(
      `The before picture was not made because the image service failed. Call again with before set to ${landsatId(BEFORE)} and after set to ${landsatId(AFTER)} to go on from there.`,
    );
    serve([landsat(BEFORE), landsat(AFTER)]);
    expect((await compare({ ...L8, ...nextCall(result.notice) })).result.complete).toBe(true);
  });

  it('fails to send for either side ends the call', async () => {
    const down = when(isPicture, status(503));
    serve([landsat(BEFORE, down), landsat(AFTER, down)]);
    const { code, data, message } = await refused({ event_date: '2024-10-29', ...L8 });
    expect(code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(data.reason).toBe('source_unavailable');
    expect(message).toContain('answered HTTP 503');
  });

  it('does not have for either side ends the call, with the passes to take instead', async () => {
    const gone = when(isPicture, status(404));
    serve([landsat(BEFORE, gone), landsat('2024-10-04'), landsat(AFTER, gone), landsat(LATER)]);
    const { data, message } = await refused({ event_date: '2024-10-29', ...L8 });
    expect(data.reason).toBe('source_unavailable');
    expect(message).toBe(
      `The image service does not have the pictures of the passes found. Call again with before set to ${landsatId('2024-10-04')} and after set to ${landsatId(LATER)} to go on from there.`,
    );
  });
});

describe('a change that was not measured', () => {
  it('because its bands failed leaves both pictures, and the next call measures it', async () => {
    serve([landsat(BEFORE), landsat(AFTER, when(isBand, status(503)))]);
    const { pictures, result, text } = await compare({ ...L8, change: 'burned_area' });
    expect(pictures).toHaveLength(2);
    expect(result).toMatchObject({
      before: { status: 'usable', image: { block: 1 } },
      after: { status: 'usable', image: { block: 2 } },
      change: { status: 'not_measured', reason: 'not_finished', excluded: [], classes: [] },
      complete: false,
      notice: `The change was not measured because the image service failed. Call again with before set to ${landsatId(BEFORE)} and after set to ${landsatId(AFTER)} to go on from there.`,
    });
    expect(notInText({ result, text })).toEqual([]);
    serve([landsat(BEFORE), landsat(AFTER)]);
    const next = await compare({ ...L8, change: 'burned_area', ...nextCall(result.notice) });
    expect(next.result.change?.status).toBe('measured');
  });

  it('in time leaves both pictures, and the next call spends its time on the change', async () => {
    // Search 7 s, a check of 8.5 s and more, pictures of 19 s, and bands that never come: 25 s of tries end after 50 s.
    const slow = (day: string) => {
      let checks = 0;
      return landsat(day, {
        crops: (crop) => {
          if (isPicture(crop)) return delayed(19_000, body(PICTURE));
          return (isBand(crop) || checks++ === 0) && silent();
        },
      });
    };
    const scenes = [slow(BEFORE), slow(AFTER)];
    serve(scenes);
    network.on(PLANETARY, delayed(7000, catalogOf(scenes.map(({ item }) => item))));
    const { elapsedMs, pictures, result } = await compareSlowly({ ...L8, change: 'vegetation' });
    expect(pictures).toHaveLength(2);
    expect(result.change).toMatchObject({ status: 'not_measured', reason: 'not_finished' });
    expect(result).toMatchObject({
      complete: false,
      notice: `The change was not measured in time. Call again with before set to ${landsatId(BEFORE)} and after set to ${landsatId(AFTER)} to go on from there.`,
    });
    expect(elapsedMs).toBeLessThanOrEqual(50_100);

    // The pictures are as slow as before, and nobody asks for them again.
    const slowPictures = when(isPicture, delayed(19_000, body(PICTURE)));
    serve([landsat(BEFORE, slowPictures), landsat(AFTER, slowPictures)]);
    const pictureRequests = () =>
      network.sentTo(PLANETARY_CROPS).filter((request) => isPicture(cropIn(request))).length;
    const asked = pictureRequests();
    const next = await compareSlowly({
      ...L8,
      change: 'vegetation',
      ...nextCall(result.notice),
    });
    expect(next.result).toMatchObject({ change: { status: 'measured' }, complete: true });
    expect(next.pictures).toHaveLength(3);
    expect(pictureRequests()).toBe(asked);
  });
});

describe('the end of the time', () => {
  /** Twelve passes after the event, of which half answer 404 and half never. */
  const unreadable = Array.from({ length: 12 }, (_, index) =>
    landsat(`2024-11-${10 + index}`, { crops: () => (index % 2 ? status(404) : silent()) }),
  );

  it('for the passes of one side leaves the other, and says which call goes on', async () => {
    serve([landsat(BEFORE), ...unreadable]);
    const { pictures, result, text } = await compareSlowly({ ...L8, change: 'vegetation' });
    expect(result.before.status).toBe('usable');
    expect(result.after).toEqual({ status: 'not_finished', runners_up: [] });
    expect(result.change).toMatchObject({ status: 'not_measured', reason: 'not_finished' });
    expect(result).toMatchObject({
      complete: false,
      notice: `No pass for after could be read for cloud in time. Call again with before set to ${landsatId(BEFORE)} to go on from there.`,
    });
    expect(pictures).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('during one of two large pictures leaves the one made first', async () => {
    const [first, second] = ['105001003E84F500', '10300101074E6F00'];
    serve([
      maxar(BEFORE, first, { crops: (crop) => isPicture(crop) && delayed(19_500, body(PICTURE)) }),
      maxar(AFTER, second, { crops: (crop) => isPicture(crop) && silent() }),
    ]);
    const args = { bbox: SQUARE, source: 'maxar', size_px: 1200 };
    const free = fillRasterSlots();
    setTimeout(free, 9000);
    const { pictures, result } = await compareSlowly(args);
    expect(pictures).toHaveLength(1);
    expect(result.before).toMatchObject({ status: 'cloud_unknown', image: { block: 1 } });
    expect(result.after.status).toBe('not_finished');
    expect(result.notice).toContain(
      `The after picture was not made in time. Call again with before set to maxar/${first} and after set to maxar/${second} to go on from there.`,
    );
    // One after the other: the second was asked for when the first had come.
    const [one, two] = network.sentTo(HOT_CROPS).filter((request) => isPicture(cropIn(request)));
    expect((two?.atMs ?? 0) - (one?.atMs ?? 0)).toBe(19_500);
  });

  it('asks for two pictures of the usual size side by side', async () => {
    serve([landsat(BEFORE), landsat(AFTER)]);
    await compare(L8);
    const asked = network
      .sentTo(PLANETARY_CROPS)
      .filter((request) => isPicture(cropIn(request)))
      .map(({ atMs }) => atMs);
    expect(asked[1]).toBe(asked[0]);
  });

  it('before any picture ends the call, with the passes to name next', async () => {
    const slow = (day: string) => {
      let checks = 0;
      return landsat(day, { crops: (crop) => (isPicture(crop) || checks++ === 0) && silent() });
    };
    const scenes = [slow(BEFORE), slow(AFTER)];
    serve(scenes);
    network.on(PLANETARY, delayed(7500, catalogOf(scenes.map(({ item }) => item))));
    const free = fillRasterSlots();
    // Search and checks take 16 s, the wait for a slot 9.5 s more, and 25 s of tries end after 50 s.
    setTimeout(free, 25_800);
    const { code, data, message, text } = await refused({ event_date: '2024-10-29', ...L8 });
    expect(code).toBe(JsonRpcErrorCode.Timeout);
    expect(data.reason).toBe('deadline_exceeded');
    expect(message).toBe(
      `The time for one call ran out before a picture was made. Call again with before set to ${landsatId(BEFORE)} and after set to ${landsatId(AFTER)} to go on from there.`,
    );
    expect(text).toContain('retry in a minute');
  });
});

it('a caller who leaves ends the call, and nothing more is asked for', async () => {
  serve([landsat(BEFORE, when(isPicture, silent())), landsat(AFTER)]);
  const leaving = new AbortController();
  setTimeout(() => leaving.abort(new DOMException('The caller left.', 'AbortError')), 3000);
  const args = { bbox: STRIP, size_px: 100, event_date: '2024-10-29', change: 'vegetation', ...L8 };
  await expect(callTool(compareDatesTool, args, leaving.signal)).rejects.toThrow();
  const asked = network.sent.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(network.sent).toHaveLength(asked);
  expect(network.sentTo(PLANETARY_CROPS).map(cropIn).filter(isBand)).toEqual([]);
});
