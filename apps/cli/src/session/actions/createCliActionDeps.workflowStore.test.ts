import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
import { createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { freezeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { WORKFLOW_STORE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createCliActionDeps } from './createCliActionDeps';

it('reaches the Store version transport through canonical CLI dependencies and preserves its refusal', async () => {
  const deps = createCliActionDeps({ token: 'fixture', credentials: { token: 'fixture', encryption: null },
    sessionId: 'session', serverId: 'home', serverHttpBaseUrl: 'https://store-cli-home.invalid', mode: 'plain', ctx: null,
    // Authenticated feature snapshot is the host environment boundary, not a feature-decision mock.
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } }, capabilities: {} }) }),
  });
  const executor = createActionExecutor({ ...deps,
    // Registry transport is the external boundary; use the real Action dispatch and CLI dependency producer.
    registryActionExecute: async () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' }),
  });
  const result = await executor.execute(WORKFLOW_STORE_ACTION_IDS_V1.version, {
    lineage: { source: { sourceId: 'community', itemId: 'review', version: '1' }, baseContentHash: 'a'.repeat(64) }, latestVersion: '2',
  }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
});

// Genuine HTTP boundary: the canonical promptsDeps producer, Registry host and Account catalog reader stay real.
it('reads an exact Store Workflow version through the real CLI Registry and Account catalog producers', async () => {
  const credentials = { token: 'fixture.' + Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url') + '.signature', encryption: null };
  const home = 'https://store-cli-home.invalid';
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(credentials)) };
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home, isCurrent: async () => true });
  const paths: string[] = [];
  const source = { id: 'community', title: 'Store', url: 'https://store-cli.test/v1/community-index/catalog.json',
    format: 'happier-catalog', kinds: ['workflow'], enabled: true, addedAt: 1 };
  const records = PromptLibraryCatalogKeyV1Schema.options.map(key => key === 'registry-sources'
    ? { key, value: { v: 2, sources: [source], disabledSourceIds: [] } } : emptyPromptLibraryRecordV1(key));
  const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'review',
    document: { text: 'Pinned version two', references: [], attachments: [] } }] };
  const publication = freezeRegistryWorkflowV1({ version: '2', definition });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: records.map(record => ({
      key: record.key, revision: 1, content: { t: 'plain', v: record } })) } };
    throw new Error('Unexpected Account GET ' + path);
  });
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    paths.push(url.pathname);
    if (url.origin === 'https://store-cli.test' && url.pathname === '/v1/community-index/listings/review/versions/2') {
      return Response.json({ summary: { sourceId: source.id, itemId: 'review', kind: 'workflow', title: 'Review', version: '2' },
        payload: publication, fetchedAt: 1 });
    }
    throw new Error('Unexpected Store fetch ' + url.href);
  });
  const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
    sessionId: 'session', serverId: 'home', serverHttpBaseUrl: home, savedSecretOperationContext: operation, mode: 'plain', ctx: null,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } }, capabilities: {} }) }),
  }));
  const result = await executor.execute(WORKFLOW_STORE_ACTION_IDS_V1.version, {
    lineage: { source: { sourceId: 'community', itemId: 'review', version: '1' }, baseContentHash: 'a'.repeat(64) }, latestVersion: '2',
  }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' });
  expect(paths, JSON.stringify(result)).toContain(PROMPT_LIBRARY_ROWS_ROUTE_V1);
  expect(paths).toContain('/v1/community-index/listings/review/versions/2');
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { title: 'Review', definition } });
});
