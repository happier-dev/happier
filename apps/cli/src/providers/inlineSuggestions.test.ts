import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema,
  ProviderContributionV1Schema, ProviderSettingsV1Schema } from '@happier-dev/protocol';
import * as policyOwner from '@happier-dev/protocol/account/settings/accountSettings';
import { DaemonLspQueryRequestSchema, DaemonLspQueryResponseSchema } from '@happier-dev/protocol/machines/languageIntelligence';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { homeSavedSecretFixture, publishHomeSavedSecrets } from '@/settings/secrets/savedSecretCatalog.testkit';
import type { PinnedHttpStreamTransport } from '@/network/pinnedHttp';
import { resolveProviderContributionRegistryView } from './registry/contributions';
import { resolveProviderConnectionForMachine } from './registry/resolve';
import { createProviderInlineSuggestionQuery } from './inlineSuggestions';
import { logger } from '@/ui/logger';

const connectionId = 'pc_inline';
const machineId = 'machine-a';
const baseUrl = 'https://suggestions.example/v1';
const publicAddress = '93.184.216.34';
const privateAddress = '10.0.0.7';
const token = 'inline-account';
const inlineSecret = homeSavedSecretFixture({ resourceId: 'inline-secret', name: 'Inline fixture', value: 'fixture-only' });

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

function request(path = 'src/main.ts') {
  return DaemonLspQueryRequestSchema.parse({ rootPath: '/workspace', path, languageId: 'typescript',
    kind: 'ai.inlineSuggest', version: 3, position: { line: 0, character: 6 },
    inlineSuggestion: { connectionId, modelId: 'fim', prefix: 'const ', suffix: '\n' } });
}

function response(text = 'answer') {
  let consumed = false;
  return { status: 200, headers: {}, contentLength: null, cancel() {}, read: async () => {
    if (consumed) return null;
    consumed = true;
    return Buffer.from(JSON.stringify({ done: true, done_reason: 'stop', response: text }));
  } };
}

function fixture() {
  const definition = ProviderContributionV1Schema.parse({ v: 1, id: 'suggestions', name: 'Suggestions', kind: 'cloud',
    endpointTemplates: [{ id: 'main', protocol: 'ollama-native', baseUrl, publicHeaders: { 'accept-encoding': 'gzip' }, capabilities: {
      streaming: 'unsupported', toolRoundTrips: 'unsupported', statefulResponses: 'unsupported', reasoningControls: 'unsupported',
    } }],
    credential: { kind: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['ollama-native'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
    catalog: { source: 'static', manualModelPolicy: 'catalog-only', staticModels: [{ id: 'fim', name: 'FIM', contextWindowTokens: 8192,
      inlineCompletion: { operationId: 'fim', tokenAccounting: 'utf8-bytes', outputTokens: 64, promptOverheadTokens: 3 } },
    { id: 'next-edit', name: 'Next edit', contextWindowTokens: 8192,
      nextEdit: { operationId: 'next-edit', tokenAccounting: 'utf8-bytes', outputTokens: 64, promptOverheadTokens: 3 } }] },
    inlineCompletion: [
      { id: 'fim', mode: 'native-fim', endpointTemplateId: 'main', path: '/api/generate', wireFormat: 'ollama-generate' },
      { id: 'next-edit', mode: 'next-edit-codec', codec: 'rewrite-window-v1', endpointTemplateId: 'main', path: '/api/generate', wireFormat: 'ollama-generate' },
    ],
  });
  const registry = resolveProviderContributionRegistryView({ providersByContributionKey: new Map([['acme.suggestions/suggestions', {
    provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.suggestions',
    identity: { pluginId: 'acme.suggestions', localId: 'suggestions' }, definition,
  }]]) }, 1);
  const initial = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'acme.suggestions/suggestions' },
      role: 'default', displayName: 'Suggestions', displayNameMode: 'automatic', deployment: { kind: 'external' },
      revision: 0, createdAt: 1, updatedAt: 1 }],
    secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: inlineSecret.ref } } },
  });
  // Use the real resolver to derive the grant's exact security identity.
  const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: initial, registry,
    dnsEvidenceByEndpointUrl: new Map([[baseUrl, [publicAddress]]]) });
  if (resolved.status !== 'resolved') throw new Error('Fixture endpoint must resolve');
  const providers = ProviderSettingsV1Schema.parse({ ...initial, accountGrants: [{ v: 1, connectionId,
    connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] });
  const settings = AccountSettingsSchema.parse({ filesEditorAiSuggestionsV1: { enabled: true, connectionId, modelId: 'fim' } });
  /** The keys this Account's Home delivers when an operation asks. */
  const homeSecrets = [inlineSecret];
  let revision = 1;
  const publish = (nextProviders = providers, nextSettings = settings) => {
    publishHomeSavedSecrets({ token, secrets: homeSecrets, snapshot: { source: 'network', settings: nextSettings,
      settingsVersion: revision, loadedAtMs: revision, scopeKey: resolveAccountSettingsScopeKeyForToken(token), settingsSecretsReadKeys: [],
      providerConnectionsCatalog: { status: 'ready', revision: revision++, catalog: splitProviderSettingsV1(nextProviders).catalog } } });
  };
  publish();
  const openHttp = vi.fn<PinnedHttpStreamTransport>(async () => response());
  const resolveAddresses = vi.fn(async (_hostname: string): Promise<readonly string[]> => [publicAddress]);
  let providersEnabled = true;
  const query = createProviderInlineSuggestionQuery({ resolveRegistry: async () => registry, resolveAddresses, openHttp,
    getServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { providers: { enabled: providersEnabled } }, capabilities: {},
    }) }) });
  return { query, providers, settings, registry, homeSecrets, publish, openHttp, resolveAddresses,
    setProvidersEnabled: (enabled: boolean) => { providersEnabled = enabled; } };
}

describe('inline suggestion admission', () => {
  it('requests identity responses for both editor actions even when the endpoint advertises gzip', async () => {
    const f = fixture();
    f.publish(f.providers, { ...f.settings, filesEditorAiSuggestionsV1: {
      ...f.settings.filesEditorAiSuggestionsV1, nextEditEnabled: true, nextEditModelId: 'next-edit',
    } });
    const inlined = 'answer';
    const rewritten = 'function renamed() {}\r\nnext();\r\n';
    const original = 'function renamed() {}\r\nold();\r\n';
    const range = { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } };
    const nextEdit = DaemonLspQueryRequestSchema.parse({
      rootPath: '/workspace', path: 'src/main.ts', languageId: 'typescript', kind: 'ai.nextEdit', version: 3,
      position: { line: 0, character: 3 },
      nextEdit: { connectionId, modelId: 'next-edit', document: original, target: { range, text: original },
        recentEdits: [{ baseVersion: 2, version: 3, range: { start: { line: 0, character: 9 }, end: { line: 0, character: 12 } }, oldText: 'old', newText: 'renamed' }] },
    });
    const negotiate = (answer: string): PinnedHttpStreamTransport => async ({ headers }) => {
      if (headers['accept-encoding'] === 'identity') return response(answer);
      const encoded = gzipSync(JSON.stringify({ done: true, done_reason: 'stop', response: answer }));
      return { ...response(), headers: { 'content-encoding': 'gzip' },
        read: vi.fn<() => Promise<Uint8Array | null>>().mockResolvedValueOnce(encoded).mockResolvedValue(null) };
    };
    f.openHttp.mockImplementationOnce(negotiate(inlined)).mockImplementationOnce(negotiate(rewritten));
    expect.soft(await f.query(request(), machineId)).toMatchObject({ status: 'ok', kind: 'ai.inlineSuggest', text: inlined });
    expect(await f.query(nextEdit, machineId)).toMatchObject({ status: 'ok', kind: 'ai.nextEdit', edits: [expect.objectContaining({ oldText: 'old', newText: 'next' })] });
  });
  it('resolves policy once per request and applies a real policy change at the next admission', async () => {
    const f = fixture();
    // Observation only: the actual policy function runs on every invocation.
    const policy = vi.spyOn(policyOwner, 'resolveFilesEditorAiSuggestionPolicy');
    expect(await f.query(request(), machineId)).toMatchObject({ status: 'ok', text: 'answer' });
    expect(policy).toHaveBeenCalledTimes(1);
    f.publish(f.providers, { ...f.settings, filesEditorAiSuggestionsV1: { ...f.settings.filesEditorAiSuggestionsV1, enabled: false } });
    expect(await f.query(request(), machineId)).toEqual({ status: 'error', errorCode: 'ai_disabled' });
    expect(policy).toHaveBeenCalledTimes(2);
    expect(f.openHttp).toHaveBeenCalledTimes(1);
  });

  it('dials exactly the address its own request resolved, also when a company name leads into the private network', async () => {
    const f = fixture();
    f.resolveAddresses.mockResolvedValueOnce([publicAddress]).mockResolvedValue([privateAddress]);
    const dialed: string[][] = [];
    f.openHttp.mockImplementation(async input => { dialed.push([...input.validatedAddresses]); return response(); });
    expect(await f.query(request(), machineId)).toMatchObject({ status: 'ok', text: 'answer' });
    expect(dialed).toEqual([[publicAddress]]);
    expect(f.resolveAddresses).toHaveBeenCalledTimes(1);
    expect(await f.query(request(), machineId)).toMatchObject({ status: 'ok' });
    expect(dialed).toEqual([[publicAddress], [privateAddress]]);
  });

  it('keeps a malformed Provider response out of the diagnostics log', async () => {
    const f = fixture();
    const marker = 'MARKER-COMPLETION-TEXT';
    f.openHttp.mockImplementation(async () => ({ ...response(), read: (() => {
      let consumed = false;
      return async () => { if (consumed) return null; consumed = true; return Buffer.from(`${marker} echoed editor text`); };
    })() }));
    // Observation only: the real logger still runs.
    const debug = vi.spyOn(logger, 'debug');
    expect(await f.query(request(), machineId)).toEqual({ status: 'error', errorCode: 'request_failed' });
    const logged = debug.mock.calls.flat().map(value => value instanceof Error ? `${value.message}\n${value.stack}` : JSON.stringify(value)).join('\n');
    expect(logged).not.toContain('MARKER');
  });

  it('keeps a held answer usable across irrelevant connection changes and admits the next request afresh', async () => {
    const f = fixture();
    const reading = deferred<void>();
    const body = deferred<Uint8Array | null>();
    let first = true;
    f.openHttp.mockImplementation(async () => ({ ...response(), read: async () => {
      if (!first) return null;
      first = false; reading.resolve(); return body.promise;
    } }));
    const pending = f.query(request(), machineId);
    await reading.promise;
    const renamed = { ...f.providers, connections: f.providers.connections.map(row => ({ ...row,
      displayName: 'Renamed', displayNameMode: 'custom' as const, revision: row.revision + 1 })) };
    f.publish(renamed);
    body.resolve(Buffer.from(JSON.stringify({ done: true, done_reason: 'stop', response: 'held answer' })));
    expect(await pending).toMatchObject({ status: 'ok', text: 'held answer' });
    f.publish({ ...renamed, accountGrants: [] });
    expect(await f.query(request(), machineId)).toEqual({ status: 'error', errorCode: 'model_unavailable' });
    expect(f.openHttp).toHaveBeenCalledTimes(1);
  });

  it('permits the owner to dial a private endpoint with its exact Machine grant', async () => {
    const f = fixture();
    const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: f.providers, registry: f.registry,
      dnsEvidenceByEndpointUrl: new Map([[baseUrl, [privateAddress]]]) });
    if (resolved.status !== 'resolved') throw new Error('Private fixture endpoint must resolve');
    f.publish(ProviderSettingsV1Schema.parse({ ...f.providers, machineGrants: [{ v: 1, connectionId, machineId,
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
      endpointSetFingerprint: resolved.record.endpointSetFingerprint, confirmedAt: 1 }] }));
    f.resolveAddresses.mockResolvedValue([privateAddress]);
    expect(await f.query(request(), machineId)).toMatchObject({ status: 'ok', text: 'answer' });
    expect(f.openHttp.mock.calls.map(([input]) => input.validatedAddresses)).toEqual([[privateAddress]]);
  });

  it.each(['disabled', 'excluded', 'language', 'unauthorized', 'feature'] as const)('discloses no context or credential when %s', async denial => {
    const f = fixture();
    if (denial === 'disabled') f.publish(f.providers, { ...f.settings,
      filesEditorAiSuggestionsV1: { ...f.settings.filesEditorAiSuggestionsV1, enabled: false } });
    if (denial === 'language') f.publish(f.providers, { ...f.settings,
      filesEditorAiSuggestionsV1: { ...f.settings.filesEditorAiSuggestionsV1, disabledLanguageIds: ['typescript'] } });
    if (denial === 'unauthorized') f.publish({ ...f.providers, accountGrants: [] });
    if (denial === 'feature') f.setProvidersEnabled(false);
    expect(await f.query(request(denial === 'excluded' ? '.env.local' : undefined), machineId))
      .toMatchObject({ status: 'error', errorCode: denial === 'disabled' ? 'ai_disabled' : denial === 'excluded'
        ? 'ai_excluded' : denial === 'language' ? 'ai_language_disabled' : 'model_unavailable' });
    expect(f.openHttp).not.toHaveBeenCalled();
  });

  it('admits credentials for every new request and refuses a withdrawn secret', async () => {
    const f = fixture();
    f.openHttp.mockImplementationOnce(async () => {
      f.homeSecrets.length = 0;
      return response();
    });
    expect(await f.query(request(), machineId)).toMatchObject({ status: 'ok' });
    expect(f.openHttp.mock.calls[0]?.[0].headers.authorization?.startsWith('Bearer ')).toBe(true);
    const refused = await f.query(request(), machineId);
    expect(refused).toMatchObject({ status: 'error', errorCode: 'provider_error',
      error: createProviderErrorV1('provider_secret_missing', { connectionId, machineId, savedSecretReason: 'reference_forbidden' }) });
    expect(DaemonLspQueryResponseSchema.parse(refused)).toEqual(refused);
    expect(f.openHttp).toHaveBeenCalledTimes(1);
  });

  it('refuses changed source selection before admission without disclosure', async () => {
    const f = fixture();
    f.publish(f.providers, { ...f.settings, filesEditorAiSuggestionsV1: { ...f.settings.filesEditorAiSuggestionsV1, modelId: 'other' } });
    expect(await f.query(request(), machineId)).toEqual({ status: 'error', errorCode: 'stale_query' });
    expect(f.openHttp).not.toHaveBeenCalled();
  });

  it('cancels an admitted held response and cancels its transport', async () => {
    const f = fixture();
    const reading = deferred<void>();
    const cancel = vi.fn();
    f.openHttp.mockImplementation(async input => ({ ...response(), cancel, read: () => {
      reading.resolve(); return new Promise<Uint8Array | null>((_resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('HTTP read aborted')), { once: true });
      });
    } }));
    const controller = new AbortController();
    const pending = f.query(request(), machineId, controller.signal);
    await reading.promise;
    controller.abort();
    expect(await pending).toEqual({ status: 'error', errorCode: 'cancelled' });
    expect(f.openHttp.mock.calls[0]?.[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  });
});
