import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createRegistryHostV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { createRegistryUpdateCheck } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';

import { npmHttpRequestBoundary, npmHttpResponse } from '@/plugins/distribution/testkit/npmHttp';
import { createPluginRegistryUpdateTracker } from '@/registries/updates/trackers/pluginUpdateTracker';
import { pluginUpdateNpmMetadata, seedPluginUpdateChannels } from '@/registries/updates/trackers/pluginUpdateTracker.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { resolvePluginGitRelease } from './gitRelease';

const locator = 'https://github.com/example/plugin';

const nativeRequest = vi.hoisted(() => vi.fn());
const spawn = vi.hoisted(() => vi.fn(() => { throw new Error('Unexpected checkout process'); }));
vi.mock('node:https', async importOriginal => ({
  ...await importOriginal<typeof import('node:https')>(), request: nativeRequest,
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn,
}));

describe('Git plugin release selection', () => {
  it('selects a current release tag every time, and uses HEAD only when GitHub reports no release', async () => {
    const responses = [Response.json({ tag_name: 'v1' }), Response.json({ tag_name: 'v2' }), new Response(null, { status: 404 })];
    const fetchImpl = async () => responses.shift()!;
    await expect(resolvePluginGitRelease(locator, { fetchImpl })).resolves.toBe('v1');
    await expect(resolvePluginGitRelease(locator, { fetchImpl })).resolves.toBe('v2');
    await expect(resolvePluginGitRelease(locator, { fetchImpl })).resolves.toBeUndefined();
    await expect(resolvePluginGitRelease(locator, { fetchImpl: async () => new Response(null, { status: 403 }) })).rejects.toThrow();
  });

  it('Check now preserves a quota-refused release and the newer sibling without checking out Git', async () => withTempDir('plugin-git-quota-', async happyHomeDir => {
    const request = npmHttpRequestBoundary({ responses: [npmHttpResponse('', {
      statusCode: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' },
    })], seen: [] });
    nativeRequest.mockImplementation((url: string, _options: object, callback: (response: IncomingMessage) => void) => {
      expect(url).toBe('https://api.github.com/repos/example/plugin/releases/latest');
      return request(new URL(url), callback);
    });
    try {
      await seedPluginUpdateChannels(happyHomeDir, [
        { pluginId: 'acme.limited', distribution: { kind: 'git', locator } },
        { pluginId: 'acme.healthy' },
      ]);
      const tracker = createPluginRegistryUpdateTracker({ happyHomeDir,
        createNpmClient: () => ({ getJson: async ({ url }) => pluginUpdateNpmMetadata(url) }) });
      const unexpected = async () => { throw new Error('Unexpected catalog request'); };
      const http = { getJson: unexpected, getText: unexpected, getBytes: unexpected };
      const check = createRegistryUpdateCheck({ trackers: [tracker], ctx: { http }, readSources: async () => [] });
      const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [], updates: check.checkNow });
      expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await host.execute('registries.updates.check', {})).results)
        .toEqual([
          { kind: 'plugin', key: 'acme.limited', upstream: { state: 'unchecked', reason: { state: 'rate_limited', retryAt: 1000 } } },
          { kind: 'plugin', key: 'acme.healthy', upstream: { state: 'update_available', latest: { kind: 'version', version: '1.1.0' } } },
        ]);
      expect(nativeRequest).toHaveBeenCalledOnce();
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      nativeRequest.mockReset();
    }
  }));
});
