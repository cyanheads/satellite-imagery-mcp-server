/**
 * @fileoverview Tests of the settings read from the environment. The module keeps what it parsed, so every test loads it anew.
 * @module tests/config/server-config.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { thrownBy } from '../helpers/failure.js';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('IMAGERY_GEOCODER_URL', undefined);
  vi.stubEnv('IMAGERY_CLAMP_LIMITS', undefined);
  vi.stubEnv('IMAGERY_SAVE_DIR', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function readConfig(env: Record<string, string> = {}) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { getServerConfig } = await import('@/config/server-config.js');
  return getServerConfig();
}

describe('getServerConfig', () => {
  const defaults = { geocoderUrl: 'https://nominatim.openstreetmap.org', clampLimits: true };

  it('has a default for every setting', async () => {
    await expect(readConfig()).resolves.toEqual(defaults);
  });

  it('reads a blank value as not set', async () => {
    const blank = { IMAGERY_GEOCODER_URL: '', IMAGERY_CLAMP_LIMITS: '', IMAGERY_SAVE_DIR: '' };
    await expect(readConfig(blank)).resolves.toEqual(defaults);
  });

  it.each([
    ['https://geo.example.org', 'https://geo.example.org'],
    ['https://geo.example.org/', 'https://geo.example.org'],
    ['https://geo.example.org/nominatim//', 'https://geo.example.org/nominatim'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
  ])('takes the geocoder address %s without a slash at its end', async (url, base) => {
    const { geocoderUrl } = await readConfig({ IMAGERY_GEOCODER_URL: url });
    expect(geocoderUrl).toBe(base);
  });

  it.each([
    ['true', true],
    ['1', true],
    ['yes', true],
    ['false', false],
    ['FALSE', false],
    ['0', false],
    ['no', false],
  ])('reads IMAGERY_CLAMP_LIMITS=%s as %s', async (text, value) => {
    const { clampLimits } = await readConfig({ IMAGERY_CLAMP_LIMITS: text });
    expect(clampLimits).toBe(value);
  });

  it.each([
    ['IMAGERY_GEOCODER_URL', 'geo.example.org'],
    ['IMAGERY_GEOCODER_URL', 'ftp://geo.example.org'],
    ['IMAGERY_GEOCODER_URL', 'file:///etc/hosts'],
    ['IMAGERY_CLAMP_LIMITS', 'maybe'],
  ])('stops the start and names %s when it is %s', async (name, value) => {
    const error = await thrownBy(() => readConfig({ [name]: value }));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      message: expect.stringContaining(name),
    });
  });

  it('keeps the configured picture directory, including spaces in its name', async () => {
    await expect(readConfig({ IMAGERY_SAVE_DIR: 'My maps' })).resolves.toEqual({
      ...defaults,
      saveDir: 'My maps',
    });
  });

  it('parses once', async () => {
    const { getServerConfig } = await import('@/config/server-config.js');
    const first = getServerConfig();
    vi.stubEnv('IMAGERY_CLAMP_LIMITS', 'false');
    expect(getServerConfig()).toBe(first);
  });
});
