/**
 * @fileoverview Rebuild the bundled NOAA flight index with bun run scripts/index-noaa.ts.
 * @module scripts/index-noaa
 */
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { discoverFlights, tilesOf } from '@/services/noaa/flight-index.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';

try {
  using budget = startCallBudget(new AbortController().signal, 600_000);
  const { releases: events, incomplete } = await discoverFlights([], budget, createMockContext());
  if (incomplete)
    throw new Error(
      'NOAA returned an incomplete index. Retry before replacing the bundled flights.',
    );
  const flights = events.flatMap((event) => event.flights);
  if (!flights.length) throw new Error('The NOAA bucket listed no dated flights.');
  const output = fileURLToPath(new URL('../src/services/noaa/flights.json', import.meta.url));
  const formatted = execFileSync('bun', ['run', 'biome', 'format', `--stdin-file-path=${output}`], {
    input: JSON.stringify(events),
    timeout: 30_000,
  });
  await writeFile(output, formatted);
  console.log(
    `${events.length} events, ${flights.length} flights, ${flights.reduce((sum, flight) => sum + [...tilesOf(flight)].length, 0)} tiles`,
  );
} finally {
  disposeUpstreams();
}
