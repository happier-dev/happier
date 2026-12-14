import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture, createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { CODEX_CLOUD_ENVIRONMENT_ACTION, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '../../connectedAccounts/service.js';
import { CODEX_PLUGIN } from '../../manifest.js';

const credentialRef = { service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, accountId: 'chosen-account' };
const allowed = { id: 'personal', name: 'Personal', status: 'ready', versionRevision: 2, latestReadyVersionId: 'version' };

async function fixture(respond: (url: URL) => { body?: unknown; status?: number }) {
  const calls: HttpRequest[] = [];
  const http = createPluginHttpFixture({
    async request(request) {
      calls.push(request);
      const { body, status } = respond(new URL(request.url));
      return { status: status ?? 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body ?? {})) };
    },
  });
  const kit = await createPluginTestkit({ manifest: CODEX_PLUGIN.manifest, module: { activate: CODEX_PLUGIN.activate }, services: { http } });
  return { kit, calls };
}

describe('Codex Cloud environment options', () => {
  it('reads both scopes, follows vendor pagination, filters unusable entries and keeps the first copy of each ID', async () => {
    expect(CODEX_PLUGIN.manifest.contributes.actions?.find(action =>
      action.id === CODEX_CLOUD_ENVIRONMENT_ACTION.localId)).toMatchObject({ placementBindings: [] });
    const { kit, calls } = await fixture(url => {
      if (url.searchParams.get('scope') === 'workspace') return {
        body: { data: [allowed, { ...allowed, id: 'shared', name: 'Shared', status: 'failed' }] },
      };
      if (url.searchParams.has('cursor')) return {
        body: { data: [{ ...allowed, id: 'personal-two', name: 'Second', status: 'pending' }], nextCursor: null },
      };
      return { body: { data: [
        allowed,
        { ...allowed, id: 'asenvcfg_base' },
        { ...allowed, id: 'blank', name: ' ' },
        { ...allowed, id: 'draft', status: 'draft' },
        { ...allowed, id: 'first-version', versionRevision: 1 },
        { ...allowed, id: 'not-ready', latestReadyVersionId: null },
      ], nextCursor: 'second+' } };
    });
    try {
      const options = kit.registration('resources', 'cloud-environment-options');
      if (!options) throw new Error('Expected the registered environment options Resource');
      const bytes = await options.read(createTestResourceInvocationContext({
        query: { fieldPath: 'savedEnvironment', draftInput: { credentialRef } },
        async readAction(ref, input, invocation) {
          expect(ref.pluginId).toBe(CODEX_PLUGIN.manifest.id);
          return { ok: true, result: await kit.invokeAction(ref.localId, input, { surface: 'plugin', ...invocation }) };
        },
      }));
      expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes))).toEqual({
        options: [
          { value: { id: 'personal', name: 'Personal' }, label: 'Personal' },
          { value: { id: 'personal-two', name: 'Second' }, label: 'Second' },
          { value: { id: 'shared', name: 'Shared', shared: true }, label: 'Shared' },
        ],
      });
      expect(calls.map(call => {
        const url = new URL(call.url);
        expect(url.origin + url.pathname).toBe('https://codex-cloud-backend.chatgpt.com/v2/environment-configs');
        expect(call).toMatchObject({
          method: 'GET', redirect: 'error', headers: { 'x-openai-product-sku': 'codex' },
          credentialBinding: { kind: 'connectedAccountPurpose', headerNames: ['authorization', 'chatgpt-account-id'] },
        });
        return Object.fromEntries(url.searchParams);
      })).toEqual([
        { scope: 'user', limit: '100', omitDraft: 'true' },
        { scope: 'user', limit: '100', omitDraft: 'true', cursor: 'second+' },
        { scope: 'workspace', limit: '100', omitDraft: 'true' },
      ]);
    } finally { await kit.dispose(); }
  });

  it.each([
    { title: 'HTTP auth refusal', response: () => ({ status: 401 }), code: 'provider_endpoint_auth_required' },
    { title: 'network failure', response: () => { throw new TypeError('fetch failed'); }, code: 'codex_cloud_environment_network_unavailable' },
    { title: 'invalid vendor payload', response: () => ({ body: { data: [{ id: 8 }] } }), code: 'codex_cloud_environment_response_invalid' },
    { title: 'repeated vendor cursor', response: () => ({ body: { data: [], nextCursor: 'repeat' } }), code: 'codex_cloud_environment_response_invalid' },
  ])('returns a typed unavailable result on $title', async ({ response, code }) => {
    const { kit } = await fixture(response);
    try {
      await expect(kit.invokeAction('cloud-environments', { credentialRef })).rejects.toMatchObject({ code });
    } finally { await kit.dispose(); }
  });
});
