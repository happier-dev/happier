import { createPluginHttpFixture, createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { describe, expect, it } from 'vitest';

import { CURSOR_PLUGIN } from '../../manifest.js';

const credentialRef = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'qa-cursor' };
const encoder = new TextEncoder();
const repo = 'https://github.com/acme/app';
const env = { id: '8f14e45f-ceea-4e6b-9c3a-1d2e3f4a5b6c', name: 'Web app', owner: 'team',
  repos: [{ url: repo }], createdAt: '2026-09-01T16:20:00.000Z', updatedAt: '2026-09-29T21:05:00.000Z' };

async function fixture(respond: (url: URL) => { status: number; body: unknown }) {
  const calls: HttpRequest[] = [];
  const http = createPluginHttpFixture({
    async request(request) {
      calls.push(request);
      const response = respond(new URL(request.url));
      return { status: response.status, headers: {}, body: encoder.encode(JSON.stringify(response.body)) };
    },
  });
  const kit = await createPluginTestkit({ manifest: CURSOR_PLUGIN.manifest, module: CURSOR_PLUGIN, services: { http } });
  return { kit, calls };
}

describe('Cursor Cloud environment inventory', () => {
  it('carries repository, update time and pin state through the existing option shape', async () => {
    const { kit } = await fixture(() => ({ status: 200, body: { items: [{ ...env, pinned: false }], nextCursor: 'next' } }));
    try {
      const options = kit.registration('resources', 'cloud-environment-options');
      if (!options) throw new Error('Expected the registered environment options Resource');
      const body = await options.read(createTestResourceInvocationContext({
        query: { fieldPath: 'savedEnvironment', draftInput: { credentialRef } },
        async readAction(ref, input, invocation) {
          expect(ref.pluginId).toBe(CURSOR_PLUGIN.manifest.id);
          return { ok: true, result: await kit.invokeAction(ref.localId, input, { surface: 'plugin', ...invocation }) };
        },
      }));
      expect(JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body))).toEqual({
        options: [{
          value: { id: env.id, name: env.name, repository: repo, updatedAt: env.updatedAt, pinned: false },
          label: env.name,
          description: repo,
        }],
        nextCursor: 'next',
      });
    } finally { await kit.dispose(); }
  });

  it('uses the selected authenticated client and carries the repository, search, and vendor cursor on every page', async () => {
    const { kit, calls } = await fixture(url => ({ status: 200, body: url.searchParams.has('cursor')
      ? { items: [] }
      : { items: [env, { ...env, id: 'pinned-env', pinned: true }, { ...env, id: 'unnamed-env', name: undefined }], nextCursor: 'MjA+' } }));
    const input = { credentialRef, repositoryOrigin: 'git@github.com:acme/app.git', query: 'web' };
    try {
      const first = await kit.invokeAction('cloud-environments', input);
      expect(first).toEqual({ items: [
        { id: env.id, name: env.name, repository: repo, updatedAt: env.updatedAt },
        { id: 'pinned-env', name: env.name, repository: repo, updatedAt: env.updatedAt, pinned: true },
      ], nextCursor: 'MjA+' });
      await expect(kit.invokeAction('cloud-environments', { ...input, cursor: 'MjA+' })).resolves.toEqual({ items: [] });
      const requestQuery = { limit: '100', named: 'true', repo: 'github.com/acme/app', query: 'web' };
      expect(calls.map(call => {
        const url = new URL(call.url);
        expect(call.method).toBe('GET');
        expect(url.origin + url.pathname).toBe('https://api.cursor.com/v1/environments');
        return Object.fromEntries(url.searchParams);
      })).toEqual([requestQuery, { ...requestQuery, cursor: 'MjA+' }]);
      expect(calls[0]?.credentialBinding).toMatchObject({
        kind: 'connectedAccountPurpose', purpose: 'cloud-session', origin: 'https://api.cursor.com', method: 'GET',
      });
    } finally { await kit.dispose(); }
  });

  it('uses the shared typed refusal for the environment Action', async () => {
    const { kit } = await fixture(() => ({ status: 403, body: { error: {
      code: 'forbidden', message: 'Environment access denied', requestId: 'environment-request',
    } } }));
    try {
      await expect(kit.invokeAction('cloud-environments', { credentialRef })).rejects.toMatchObject({
        code: 'provider_endpoint_auth_required',
        details: { httpStatus: 403, vendorCode: 'forbidden', requestId: 'environment-request' },
      });
    } finally { await kit.dispose(); }
  });

  it.each([
    { title: 'HTTP auth refusal', response: () => ({ status: 403, body: {} }), code: 'provider_endpoint_auth_required' },
    { title: 'network failure', response: () => { throw new TypeError('fetch failed'); }, code: 'cursor_cloud_environment_network_unavailable' },
    { title: 'invalid vendor payload', response: () => ({ status: 200, body: { items: [{ id: 8, name: 'bad' }] } }), code: 'cursor_cloud_environment_response_invalid' },
  ])('preserves a typed cause on $title', async ({ response, code }) => {
    const { kit, calls } = await fixture(response);
    try {
      await expect(kit.invokeAction('cloud-environments', { credentialRef })).rejects.toMatchObject({ code });
      expect(calls).toHaveLength(1);
      expect(new URL(calls[0]!.url).searchParams.has('repo')).toBe(false);
    } finally { await kit.dispose(); }
  });
});
