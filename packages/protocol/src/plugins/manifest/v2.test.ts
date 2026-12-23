import { artifactHtmlBundleFromBodyV1 } from '../../artifacts/artifactHtmlV1.js';
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  PluginManifestV2Schema,
  ingestPluginManifestV2,
  type ParsedPluginManifestV2,
  type PluginManifestV2,
} from '../../index.js';
import { MAX_PLUGIN_COMPOSER_ATTACHMENTS_V1 } from '../contributions/composerAttachments.js';
import { PLUGIN_UI_TARGETED_CONTRIBUTION_PROTOCOLS_MAX_V1 } from '../ui/targetedContributions.js';
import { resolvePluginActionConnectedAccountUseRequestsV2 } from './v2.js';
import { SessionTargetV1ProtocolSchema } from '../../actions/sessionTargetV1.js';
import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolUnion } from '../actions/protocolComposableSchema.js';
import { PluginActionContributionV2Schema } from '../actions/v2.js';
import { QualifiedConnectedAccountRefJsonSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    id: 'com.acme.fixture',
    version: '1.0.0',
    displayName: 'Fixture',
    engines: { happier: '^0.3.0' },
    runtime: { apiVersion: 1 },
    ...overrides,
  };
}

describe('plugin manifest v2 root contract', () => {
  it('admits only explicitly located read-only Machine filesystem observations', () => {
    const request = (location: unknown, access = ['read']) => manifest({ hostAccess: { required: [{
      id: 'journal-identity', capability: 'filesystem', reason: 'Observe native journal rotation',
      scope: { locations: [location], access },
    }], optional: [] } });
    expect(PluginManifestV2Schema.safeParse(request({ root: 'machine', pathPrefix: '/var/log/journal' })).success).toBe(true);
    for (const location of [{ root: 'machine' }, { root: 'machine', pathPrefix: 'relative' }]) {
      expect(PluginManifestV2Schema.safeParse(request(location)).success).toBe(false);
    }
    expect(PluginManifestV2Schema.safeParse(request({ root: 'machine', pathPrefix: '/var/log/journal' }, ['read', 'write'])).success).toBe(false);
  });
  it('admits the Account chooser across an explicitly mapped native credential arm', () => {
    const action = { id: 'setup', title: 'Setup', scopes: ['global'], surfaces: ['plugin'],
      dangerLevel: 'safe', execution: { target: 'daemon' },
      connectedAccountPurposeBindings: [{ path: 'credentialRef', nativeServicePath: 'nativeService', purpose: 'authentication' }],
      inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
      inputSchema: { oneOf: [
        { type: 'object', properties: { credentialRef: QualifiedConnectedAccountRefJsonSchema }, required: ['credentialRef'], additionalProperties: false },
        { type: 'object', properties: { nativeService: { type: 'object', properties: {
          pluginId: { type: 'string' }, localId: { type: 'string' },
        }, required: ['pluginId', 'localId'], additionalProperties: false } }, required: ['nativeService'], additionalProperties: false },
      ] },
    };
    expect(PluginActionContributionV2Schema.safeParse(action).success).toBe(true);
    expect(PluginActionContributionV2Schema.safeParse({ ...action, connectedAccountPurposeBindings: [] }).success).toBe(false);
  });
  it('admits closed declaration-only configuration activation without executing plugin code', () => {
    const configuration = { accountCollections: [{ pluginId: 'happier.channels', collectionId: 'state' }], automationEventSources: true };
    const admitted = ingestPluginManifestV2(manifest({ activation: { configuration } }));
    expect(admitted.ok ? admitted.manifest.activation : admitted.diagnostics).toEqual({ events: [], configuration });
    for (const invalid of [{}, { automationEventSources: false }, { accountCollections: [] },
      { accountCollections: [{ pluginId: 'happier.channels', collectionId: 'state', enabled: true }] }]) {
      expect(ingestPluginManifestV2(manifest({ activation: { configuration: invalid } })).ok).toBe(false);
    }
  });
  it('admits notification buttons only for the declaring plugin Actions and pages', () => {
    const action = { id: 'merge', title: 'Merge', scopes: ['global'], surfaces: ['plugin'],
      execution: { target: 'daemon' }, dangerLevel: 'safe' };
    const button = { id: 'Merge this review', label: 'Merge', effect: { kind: 'action', invocation: {
      action: { pluginId: 'com.acme.fixture', localId: 'merge' }, input: { reviewId: '42' },
    } } };
    const create = (buttons: unknown[]) => manifest({ contributes: {
      actions: [action], notifications: [{ id: 'review', title: 'Review', kind: 'plugin', eventIds: [], buttons }],
      ui: { renderers: [{ id: 'reviews-renderer', kind: 'declarative', root: { kind: 'text', text: 'Reviews' } }],
        views: [{ id: 'reviews', container: 'appPage', target: { kind: 'app' }, renderer: 'reviews-renderer', title: 'Reviews' }] },
    } });
    const open = { id: 'Open exact review', label: 'Open review', effect: { kind: 'open', page: { pageId: 'reviews', subPath: 'changes/42' } } };
    const admitted = ingestPluginManifestV2(create([button, open, { id: 'Open', label: 'Open', effect: { kind: 'open' } }]));
    expect(admitted.ok ? admitted.manifest.contributes.notifications[0]?.buttons : admitted.diagnostics).toEqual([
      button, open, { id: 'Open', label: 'Open', effect: { kind: 'open' } },
    ]);
    for (const invalid of [
      { ...button, effect: { kind: 'action', invocation: { ...button.effect.invocation, action: { pluginId: 'other.plugin', localId: 'merge' } } } },
      { ...button, effect: { kind: 'action', invocation: { ...button.effect.invocation, action: { pluginId: 'com.acme.fixture', localId: 'missing' } } } },
      { id: 'Open', label: 'Open', effect: { kind: 'open', page: { pageId: 'missing' } } },
    ]) expect(ingestPluginManifestV2(create([invalid]))).toMatchObject({ ok: false });
  });
  it('admits Session-targeted get/configure arms beside an untargeted Account list arm', () => {
    const closed = { policy: 'closed' } as const;
    const inputSchema = defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('list') }, closed),
      defineProtocolObject({ kind: defineProtocolLiteral('get'), sessionId: SessionTargetV1ProtocolSchema }, closed),
      defineProtocolObject({ kind: defineProtocolLiteral('configure'), sessionId: SessionTargetV1ProtocolSchema }, closed),
    ]).jsonSchema;
    const action = { id: 'watch', title: 'Watch', scopes: ['global', 'session'], surfaces: ['plugin'],
      execution: { target: 'daemon' }, dangerLevel: 'safe', inputSchema,
      sessionTarget: { field: 'sessionId', cardinality: 'one' } };
    const admitted = ingestPluginManifestV2(manifest({ contributes: { actions: [action] } }));
    expect(admitted.ok ? admitted.manifest.contributes.actions[0]?.sessionTarget : admitted.diagnostics)
      .toEqual(action.sessionTarget);
    const optional = ingestPluginManifestV2(manifest({ contributes: { actions: [{ ...action,
      inputSchema: defineProtocolObject({ sessionId: SessionTargetV1ProtocolSchema.optional() }, closed).jsonSchema,
    }] } }));
    expect(optional.ok ? optional.ok : optional.diagnostics).toBe(true);
    for (const invalid of [
      { ...action, sessionTarget: { ...action.sessionTarget, field: 'typoSessionId' } },
      { ...action, inputSchema: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('list') }, closed),
        defineProtocolObject({ kind: defineProtocolLiteral('get'), sessionId: SessionTargetV1ProtocolSchema }, closed),
        defineProtocolObject({ kind: defineProtocolLiteral('configure'), sessionId: defineProtocolNumber() }, closed),
      ]).jsonSchema },
    ]) expect(ingestPluginManifestV2(manifest({ contributes: { actions: [invalid] } }))).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({
        code: 'plugin_manifest_invalid', path: ['contributes', 'actions', 0, 'sessionTarget', 'field'],
      })]),
    });
  });
  it('admits an optional automatic Run-on opt-out while keeping routing declarations closed', () => {
    const result = ingestPluginManifestV2(manifest({ executionTarget: { autoPick: false } }));
    expect(result.ok ? result.manifest.executionTarget : result.diagnostics).toEqual({ autoPick: false });
    expect(ingestPluginManifestV2(manifest({ executionTarget: { autoPick: 'false' } }))).toMatchObject({ ok: false });
    expect(ingestPluginManifestV2(manifest({ executionTarget: { autoPick: false, machineId: 'other' } }))).toMatchObject({ ok: false });
  });
  it('preserves an optional installation default hint and rejects other target declarations', () => {
    const admitted = ingestPluginManifestV2(manifest({ executionTarget: { default: 'installation' } }));
    expect(admitted.ok ? admitted.manifest.executionTarget : admitted.diagnostics)
      .toEqual({ default: 'installation' });
    const omitted = ingestPluginManifestV2(manifest());
    expect(omitted.ok).toBe(true);
    if (omitted.ok) expect(omitted.manifest).not.toHaveProperty('executionTarget');
    for (const executionTarget of [
      { default: 'firstOnline' },
      { default: 'installation', machineId: 'machine-a' },
      { default: 'installation', permission: 'execute' },
      null,
    ]) expect(ingestPluginManifestV2(manifest({ executionTarget }))).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'plugin_manifest_invalid' })]),
    });
  });

  it('projects credential use from only the selected Action HostAccess requests', () => {
    const accountRequest = (id: string, operations: readonly string[]) => ({ id, capability: 'connectedAccounts', reason: id,
      scope: { serviceRefs: ['account'], operations } });
    const parsed = PluginManifestV2Schema.parse(manifest({ hostAccess: {
      required: [accountRequest('acquire-account', ['use']), accountRequest('other-account', ['use']), accountRequest('select-only', ['select'])],
      optional: [accountRequest('optional-account', ['use'])],
    }, contributes: { actions: [{ id: 'acquire', title: 'Acquire', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
      execution: { target: 'daemon' }, inputSchema: { type: 'object', additionalProperties: false }, resultSchema: { type: 'object', additionalProperties: false },
      hostAccess: ['select-only', 'acquire-account', 'optional-account'] }] } }));
    expect(resolvePluginActionConnectedAccountUseRequestsV2(parsed, 'acquire')).toEqual([
      { request: parsed.hostAccess.required[0], required: true }, { request: parsed.hostAccess.optional[0], required: false },
    ]);
    expect(resolvePluginActionConnectedAccountUseRequestsV2(parsed, 'missing')).toBeNull();
    const dangling = { ...parsed, contributes: { ...parsed.contributes, actions: [{ ...parsed.contributes.actions[0]!, hostAccess: ['missing'] }] } };
    expect(resolvePluginActionConnectedAccountUseRequestsV2(dangling, 'acquire')).toBeNull();
  });
  it.each(['actions', 'hooks', 'resources'] as const)('resolves dotted HostAccess request ids for %s', family => {
    const requestId = family === 'resources' ? 'storage.account' : 'deploy.manage';
    const request = family === 'resources'
      ? { id: requestId, capability: 'storage.account', reason: 'Read Account state', scope: { enabled: true } }
      : { id: requestId, capability: 'connectedAccounts', reason: 'Use the selected deployment account',
        scope: { serviceRefs: [{ pluginId: 'acme.accounts', localId: 'account' }], operations: ['use'] } };
    const contribution = family === 'actions'
      ? { id: 'inspect', title: 'Inspect', scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe',
        execution: { target: 'daemon' }, hostAccess: [requestId] }
      : family === 'hooks' ? { id: 'inspect', on: 'agent.request.before', hostAccess: [requestId] }
        : { id: 'inspect', source: 'dynamic', kind: 'config', contentType: 'application/json', hostAccess: [requestId] };
    const input = manifest({ hostAccess: { required: [request], optional: [] }, contributes: { [family]: [contribution] } });
    const admitted = ingestPluginManifestV2(input);
    expect(admitted.ok, JSON.stringify(admitted)).toBe(true);
    if (!admitted.ok) return;
    expect(admitted.manifest.contributes[family][0]).toMatchObject({ hostAccess: [requestId] });
    if (family === 'actions') expect(resolvePluginActionConnectedAccountUseRequestsV2(admitted.manifest, 'inspect'))
      .toEqual([{ request: admitted.manifest.hostAccess.required[0], required: true }]);
    expect(ingestPluginManifestV2(manifest({ hostAccess: input.hostAccess,
      contributes: { [family]: [{ ...contribution, hostAccess: ['missing.purpose'] }] } })).ok).toBe(false);
  });
  it('admits Widget refresh dependencies only for its own declared Resources', () => {
    const resources = [{ id: 'live-status', source: 'dynamic', kind: 'config', contentType: 'text/plain' }];
    const renderer = { id: 'native', kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<p>Status</p>') };
    const ingest = (resource: unknown) => ingestPluginManifestV2(manifest({ contributes: {
      resources, ui: { renderers: [renderer], views: [{ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' }, id: 'status', container: 'widget', renderer: 'native',
        target: { kind: 'app' }, resources: [resource] }] },
    } }));
    const admitted = ingest({ pluginId: 'com.acme.fixture', localId: 'live-status' });
    expect(admitted.ok ? admitted.ok : admitted.diagnostics).toEqual(true);
    for (const resource of [
      { pluginId: 'com.acme.fixture', localId: 'missing' },
      { pluginId: 'com.acme.other', localId: 'live-status' },
    ]) expect(ingest(resource)).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'plugin_manifest_dangling_reference' }),
    ]) });
  });

  it('admits declarative roles with closed role fields and local contribution identities', () => {
    const role = {
      id: 'security-reviewer', name: 'Security reviewer', instructions: 'Review security boundaries.',
      engine: { agentTargetKey: 'agent:codex', modelId: 'review-model', effort: 'high' },
      runsAs: { kind: 'background_run', intent: 'review' },
      workspaceWrites: 'deny', secondOpinion: 'encouraged', canDelegateToOtherRoles: true, enabled: true,
    };
    const parse = (value: unknown) => PluginManifestV2Schema.safeParse(manifest({ contributes: { roles: [value] } }));
    const result = parse(role);
    expect(result.success).toBe(true);
    const structuredRole = {
      ...role,
      instructions: [
        { kind: 'inline', id: 'inline', scope: 'session', text: role.instructions },
        { kind: 'inline', id: 'second', scope: 'session', text: 'Include supporting evidence.' },
      ],
    };
    expect(result.success && result.data.contributes.roles).toEqual([{
      ...role, instructions: [structuredRole.instructions[0]],
    }]);
    const structured = parse(structuredRole);
    expect(structured.success && structured.data.contributes.roles).toEqual([structuredRole]);
    for (const invalid of [
      { ...role, id: 'plugin:com.acme.fixture/security-reviewer' },
      { ...role, instructions: null },
      { ...role, instructions: [{ ...structuredRole.instructions[0], unexpected: true }] },
      { ...role, unexpected: true },
      { ...role, canDelegateToOtherRoles: 'yes' },
      { ...role, engine: { ...role.engine, fallback: 'other' } },
      { ...role, runsAs: { kind: 'background_run' } },
    ]) expect(parse(invalid).success).toBe(false);
    expect(ingestPluginManifestV2(manifest({ contributes: { roles: [role, role] } })))
      .toMatchObject({ ok: false, diagnostics: [{ code: 'plugin_manifest_duplicate_contribution_id' }] });
  });

  it('admits declared composer attachment types independently of composer instance limits', () => {
    const composerAttachments = Array.from(
      { length: MAX_PLUGIN_COMPOSER_ATTACHMENTS_V1 },
      (_, index) => ({
        id: `attachment-${index}`,
        title: `Attachment ${index}`,
        icon: 'error',
        cardinality: 'many' as const,
        valueSchema: { type: 'object' },
      }),
    );

    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: { composerAttachments },
    })).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: { composerAttachments: [...composerAttachments, {
        id: 'attachment-over-limit',
        title: 'Attachment over limit',
        icon: 'error',
        cardinality: 'many',
        valueSchema: { type: 'object' },
      }] },
    })).success).toBe(true);
  });

  it('admits unique environment key names beyond the former declaration ceilings', () => {
    const keys = Array.from({ length: 65 }, (_, index) => `PLUGIN_${'A'.repeat(128)}_${index}`);
    const request = (names: string[]) => manifest({ hostAccess: { required: [
      { id: 'read-env', capability: 'environment', reason: 'Read tool configuration', scope: { keys: names } },
      { id: 'run-tool', capability: 'process', reason: 'Run a configured tool', scope: {
        executables: [{ kind: 'systemTool', id: { pluginId: 'com.acme.fixture', localId: 'tool' } }],
        envKeys: names,
      } },
    ] } });
    expect(PluginManifestV2Schema.safeParse(request(keys)).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(request([...keys, keys[0]!])).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(request(['INVALID=NAME'])).success).toBe(false);
  });

  it('defaults network.client private-network authority to false while preserving explicit intent', () => {
    const parsed = PluginManifestV2Schema.parse(manifest({
      hostAccess: {
        required: [{
          id: 'gateway',
          capability: 'network.client',
          reason: 'Maintain the gateway connection',
          scope: {
            targets: [{ kind: 'fixedOrigin', origin: 'https://gateway.example.test' }],
            transports: ['websocket'],
          },
        }, {
          id: 'loopback-gateway',
          capability: 'network.client',
          reason: 'Maintain the local gateway connection',
          scope: {
            targets: [{ kind: 'fixedOrigin', origin: 'http://127.0.0.1:4311' }],
            transports: ['websocket'],
            privateNetwork: true,
          },
        }],
        optional: [],
      },
    }));

    expect(parsed.hostAccess.required).toMatchObject([
      { id: 'gateway', scope: { privateNetwork: false } },
      { id: 'loopback-gateway', scope: { privateNetwork: true } },
    ]);
  });

  it('admits a declared HTTPS host-suffix family target only in its canonical normalized form', () => {
    const withTarget = (target: unknown) => PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          id: 'gateway',
          capability: 'network.client',
          reason: 'Maintain the provider-issued gateway connection',
          scope: { targets: [target], transports: ['websocket'] },
        }],
        optional: [],
      },
    }));

    const parsed = withTarget({ kind: 'httpsHostSuffix', hostSuffix: 'discord.gg' });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.hostAccess.required[0]).toMatchObject({
      scope: { targets: [{ kind: 'httpsHostSuffix', hostSuffix: 'discord.gg' }] },
    });

    // The family is a name, never a URL, a wildcard, a whole TLD or a second
    // spelling of the same grant.
    for (const hostSuffix of [
      'gg',
      '*.discord.gg',
      '.discord.gg',
      'discord.gg.',
      'Discord.GG',
      'https://discord.gg',
      'discord.gg:443',
      '93.184.216.34',
    ]) {
      expect(withTarget({ kind: 'httpsHostSuffix', hostSuffix }).success).toBe(false);
    }
    expect(withTarget({ kind: 'httpsHostSuffix', origin: 'https://discord.gg' }).success).toBe(false);
    expect(withTarget({
      kind: 'httpsHostSuffix',
      hostSuffix: 'discord.gg',
      origin: 'https://discord.gg',
    }).success).toBe(false);
  });

  it('parses the current entrypoint and activation vocabulary with canonical defaults', () => {
    const authoredManifest = {
      schemaVersion: 2,
      id: 'com.acme.fixture',
      version: '1.0.0',
      displayName: 'Fixture',
      engines: { happier: '^0.3.0' },
      runtime: { apiVersion: 1 },
      entrypoints: {
        daemon: './dist/plugin.js',
        development: './src/plugin.ts',
      },
      activation: {
        events: [{ kind: 'startup' }],
      },
    } satisfies PluginManifestV2;

    const parsed = PluginManifestV2Schema.parse(authoredManifest);

    expect(parsed).toMatchObject({
      entrypoints: authoredManifest.entrypoints,
      activation: authoredManifest.activation,
      hostAccess: { required: [], optional: [] },
    });
    expect(parsed.contributes).toBeDefined();
    expectTypeOf(parsed).toEqualTypeOf<ParsedPluginManifestV2>();
  });

  it('accepts globally namespaced plugin ids and rejects bare or non-canonical ids', () => {
    expect(PluginManifestV2Schema.safeParse(manifest({ id: 'happier.agent.codex' })).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(manifest({ id: 'codex' })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({ id: 'Happier.Agent.Codex' })).success).toBe(false);
  });

  it('accepts an absent or empty optional author-declared Happier engine gate', () => {
    const { engines: _engines, ...withoutEngines } = manifest();

    expect(PluginManifestV2Schema.safeParse(withoutEngines).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(manifest({ engines: {} })).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(manifest({ engines: { happier: '*' } })).success).toBe(false);
  });

  it('normalizes direct secret custody and admits one non-secret field id per Settings scope', () => {
    const parsed = PluginManifestV2Schema.parse(manifest({
      secrets: [
        { id: 'direct-account-default' },
        { id: 'direct-daemon', custody: 'daemon' },
      ],
      contributes: {
        settings: [{
          id: 'account-settings',
          title: 'Account settings',
          target: { kind: 'plugin' },
          scope: 'account',
          fields: [{
            id: 'reusable-non-secret',
            title: 'Reusable non-secret',
            schema: { type: 'string' },
          }, {
            id: 'account-secret',
            title: 'Account secret',
            schema: { type: 'string' },
            secret: true,
          }],
        }, {
          id: 'daemon-settings',
          title: 'Daemon settings',
          target: { kind: 'plugin' },
          scope: 'daemon',
          fields: [{
            id: 'reusable-non-secret',
            title: 'Reusable non-secret',
            schema: { type: 'string' },
          }, {
            id: 'daemon-secret',
            title: 'Daemon secret',
            schema: { type: 'string' },
            secret: { custody: 'daemon' },
          }],
        }],
      },
    }));

    expect(parsed.secrets).toEqual([
      { id: 'direct-account-default', custody: 'account' },
      { id: 'direct-daemon', custody: 'daemon' },
    ]);
    expect(parsed.contributes.settings.map((contribution) => contribution.scope)).toEqual([
      'account',
      'daemon',
    ]);

    // Settings id uniqueness (per-scope non-secret ids, plugin-global secret
    // ids) is owned by manifest ingestion; see ingest.test.ts.
  });

  it('rejects retired own-secret HostAccess requests', () => {
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          id: 'own-secret',
          capability: 'secrets',
          reason: 'Retired own-secret permission',
          scope: { secretIds: ['credential'], access: ['read'] },
        }],
        optional: [],
      },
    })).success).toBe(false);
  });

  it('rejects duplicate Voice Connected Account sources after manifest-relative qualification', () => {
    const rawGrant = {
      realm: 'daemon' as const,
      phase: 'speech' as const,
      request: {
        kind: 'httpHeaders' as const,
        origin: 'https://voice.example.test',
        headerNames: ['authorization'],
      },
    };
    const voiceManifest = (secondRawGrant: typeof rawGrant | Readonly<{
      realm: 'daemon';
      phase: 'speech';
      request: Readonly<{ kind: 'environment'; keys: readonly string[] }>;
    }>) => manifest({
      contributes: {
        voiceProviders: [{
          id: 'speech',
          title: 'Speech',
          kind: 'speech',
          roles: ['conversation_tts'],
          platforms: ['web'],
          credentials: {
            slot: { id: 'api_key', purpose: 'voice.speech', title: 'API key' },
            requirement: { kind: 'always' },
            sources: [{
              kind: 'connectedAccount', service: 'oauth', rawGrants: [rawGrant],
            }, {
              kind: 'connectedAccount',
              service: { pluginId: 'com.acme.fixture', localId: 'oauth' },
              rawGrants: [secondRawGrant],
            }],
          },
        }],
      },
    });

    expect(PluginManifestV2Schema.safeParse(voiceManifest(rawGrant)).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(voiceManifest({
      realm: 'daemon',
      phase: 'speech',
      request: { kind: 'environment', keys: ['VOICE_TOKEN'] },
    })).success).toBe(false);
  });

  it.each([
    ['uses', { uses: ['agents'] }],
    ['declares', { declares: { capabilities: [] } }],
    ['permissions', { permissions: { required: [] } }],
    ['source', { source: { kind: 'path', path: '/tmp/plugin' } }],
    ['activationEvents', { activationEvents: ['startup'] }],
    ['marketplace', { marketplace: { featured: true } }],
    ['targets', { targets: { daemon: './dist/plugin.js' } }],
    ['capabilities', { capabilities: [] }],
    ['contributions', { contributions: [] }],
  ])('rejects the retired root owner %s', (_name, retiredOwner) => {
    expect(PluginManifestV2Schema.safeParse(manifest(retiredOwner)).success).toBe(false);
  });

  it.each([
    ['main', { main: './dist/plugin.js' }],
    ['dev', { dev: './src/plugin.ts' }],
  ])('rejects the retired entrypoint %s', (_name, entrypoints) => {
    expect(PluginManifestV2Schema.safeParse(manifest({ entrypoints })).success).toBe(false);
  });

  it('rejects malformed current activation events and unknown root fields', () => {
    expect(PluginManifestV2Schema.safeParse(manifest({
      activation: { events: ['startup'] },
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({
      futureBehavior: true,
    })).success).toBe(false);
  });

  it.each([
    ['Conversation Channels descriptor registry', 'conversationChannels'],
    ['legacy Channel bridge registry', 'channelBridges'],
    ['generic extension registry', 'extensions'],
    ['generic feature-local store', 'featureStores'],
    ['Event source supervisor registry', 'durableSources'],
    ['Event Automations registry', 'eventAutomations'],
  ])('rejects a retired feature-owned %s contribution family', (_label, family) => {
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: { [family]: [] },
    })).success).toBe(false);
  });

  it('accepts catalog-backed hook registrations and rejects unknown hook ids', () => {
    const hook = {
      id: 'before-agent-request',
      on: 'agent.request.before',
    };
    const observer = { id: 'spawned', on: 'session.spawned', priority: 30, filters: { agentId: 'gemini' } };

    const parsed = PluginManifestV2Schema.parse(manifest({
      hostAccess: {
        required: [{
          id: 'account',
          capability: 'connectedAccounts',
          reason: 'Use a selected account',
          scope: {
            serviceRefs: [{ pluginId: 'acme.accounts', localId: 'primary' }],
            operations: ['use'],
          },
        }],
        optional: [],
      },
      contributes: { hooks: [{ ...hook, hostAccess: ['account'] }, observer] },
    }));
    expect(parsed.contributes.hooks).toEqual([{
      ...hook, hostAccess: ['account'], category: 'augmentation', scope: 'agent', executionKind: 'augment',
    }, {
      ...observer, category: 'lifecycle', scope: 'session', executionKind: 'observe',
    }]);
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        hooks: [{ ...hook, on: 'acme.custom.before' }],
      },
    })).success).toBe(false);
  });

  it.each(['hookApiVersion', 'compatibility', 'metadata'])('rejects the retired hook %s carrier', (field) => {
    expect(PluginManifestV2Schema.safeParse(manifest({ contributes: { hooks: [{
      id: 'spawned', on: 'session.spawned', category: 'lifecycle', scope: 'session', executionKind: 'observe',
      [field]: field === 'hookApiVersion' ? 1 : { arbitrary: true },
    }] } })).success).toBe(false);
  });

  it('rejects the retired Action metadata bag', () => {
    expect(PluginManifestV2Schema.safeParse(manifest({ contributes: { actions: [{
      id: 'inspect', title: 'Inspect', scopes: ['global'], surfaces: ['cli'],
      execution: { target: 'daemon' }, dangerLevel: 'safe', metadata: { arbitrary: true },
    }] } })).success).toBe(false);
  });

  it('requires explicit use authority for bounded Connected Account materialization kinds', () => {
    const hostAccessRequest = {
      id: 'account',
      capability: 'connectedAccounts' as const,
      reason: 'Use a selected account',
      scope: {
        serviceRefs: [{ pluginId: 'acme.accounts', localId: 'primary' }],
        operations: ['use' as const],
        materializationKinds: ['files' as const, 'environment' as const],
      },
    };

    expect(PluginManifestV2Schema.parse(manifest({
      hostAccess: { required: [hostAccessRequest], optional: [] },
    })).hostAccess.required[0]).toEqual(hostAccessRequest);
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          ...hostAccessRequest,
          scope: {
            ...hostAccessRequest.scope,
            operations: ['select'],
          },
        }],
        optional: [],
      },
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          ...hostAccessRequest,
          scope: {
            ...hostAccessRequest.scope,
            materializationKinds: [],
          },
        }],
        optional: [],
      },
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          ...hostAccessRequest,
          scope: {
            ...hostAccessRequest.scope,
            materializationKinds: ['files', 'files'],
          },
        }],
        optional: [],
      },
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          ...hostAccessRequest,
          scope: {
            ...hostAccessRequest.scope,
            materializationKinds: ['rawSecret'],
          },
        }],
        optional: [],
      },
    })).success).toBe(false);

    const inspectionOnly = {
      ...hostAccessRequest,
      scope: {
        serviceRefs: hostAccessRequest.scope.serviceRefs,
        operations: ['use' as const],
      },
    };
    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: { required: [inspectionOnly], optional: [] },
    })).success).toBe(true);
  });

  it('accepts current request interceptors without promoting generic HostAccess', () => {
    const interceptor = {
      id: 'api-egress',
      origins: ['https://api.example.test'],
      methods: ['GET'],
      priority: 20,
    };

    const parsed = PluginManifestV2Schema.parse(manifest({
      contributes: { requestInterceptors: [interceptor] },
    }));
    expect(parsed.contributes.requestInterceptors).toEqual([interceptor]);

    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          id: 'intercept-api',
          capability: 'network.intercept',
          reason: 'Apply the declared request policy to the API.',
          scope: { origins: ['https://api.example.test'] },
        }],
        optional: [],
      },
    })).success).toBe(false);

    expect(PluginManifestV2Schema.safeParse(manifest({
      hostAccess: {
        required: [{
          id: 'intercept-api',
          capability: 'network.intercept',
          reason: 'Apply the declared request policy to the API.',
          scope: { origins: ['https://api.example.test'], methods: ['GET'] },
        }],
        optional: [],
      },
    })).success).toBe(false);

    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        requestInterceptors: [{
          id: 'retired-shape',
          order: 20,
          targets: [{ scope: 'plugin-fetch' }],
        }],
      },
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        requestInterceptors: [{
          ...interceptor,
          origins: ['https://api.example.test/path'],
        }],
      },
    })).success).toBe(false);
  });

  it('keeps MCP server and discovery-source HostAccess references operation-specific', () => {
    const mcpRequest = (scope: Record<string, unknown>) => manifest({
      hostAccess: {
        required: [{
          id: 'mcp',
          capability: 'mcp',
          reason: 'Use selected MCP capabilities',
          scope,
        }],
        optional: [],
      },
    });

    expect(PluginManifestV2Schema.parse(mcpRequest({
      serverRefs: ['tools'],
      operations: ['listTools', 'callTools'],
    })).hostAccess.required[0]).toMatchObject({
      scope: {
        serverRefs: ['tools'],
        discoverySourceRefs: [],
        operations: ['listTools', 'callTools'],
      },
    });
    expect(PluginManifestV2Schema.parse(mcpRequest({
      discoverySourceRefs: ['catalog'],
      operations: ['discover'],
    })).hostAccess.required[0]).toMatchObject({
      scope: {
        serverRefs: [],
        discoverySourceRefs: ['catalog'],
        operations: ['discover'],
      },
    });
    expect(PluginManifestV2Schema.safeParse(mcpRequest({
      serverRefs: ['tools'],
      discoverySourceRefs: ['catalog'],
      operations: ['listTools', 'discover'],
    })).success).toBe(true);

    expect(PluginManifestV2Schema.safeParse(mcpRequest({
      discoverySourceRefs: ['catalog'],
      operations: ['listTools'],
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(mcpRequest({
      discoveryProviderRefs: ['catalog'],
      operations: ['discover'],
    })).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse(mcpRequest({
      serverRefs: ['tools'],
      operations: ['discover'],
    })).success).toBe(false);

    for (const scope of [
      { serverRefs: ['tools', 'tools'], operations: ['listTools'] },
      { discoverySourceRefs: ['catalog', 'catalog'], operations: ['discover'] },
    ]) {
      expect(PluginManifestV2Schema.safeParse(mcpRequest(scope)).success).toBe(false);
    }
  });

  it('rejects provider-shaped keys on a current Agent contribution', () => {
    const agent = {
      id: 'fixture-agent',
      title: 'Fixture Agent',
      runtime: { kind: 'custom' },
      primary: 'sessions',
      capabilities: {
        sessions: {
          open: ['create'],
          delivery: ['newTurn'],
          cancel: true,
        },
      },
    };

    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: { agents: [agent] },
    })).success).toBe(true);

    for (const providerKey of ['agentId', 'providerAgentId', 'providerCliRuntime']) {
      expect(PluginManifestV2Schema.safeParse(manifest({
        contributes: {
          agents: [{ ...agent, [providerKey]: 'provider-owned' }],
        },
      })).success, providerKey).toBe(false);
    }
  });

  it('rejects host-only packaged runtime binaries in manifest MCP stdio declarations', () => {
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        mcp: {
          servers: [{
            id: 'fixture-mcp',
            title: 'Fixture MCP',
            kind: 'static',
            transport: {
              kind: 'stdio',
              executable: {
                kind: 'packaged-runtime-binary',
                directorySegments: ['tools', 'unpacked'],
                executableBaseName: 'happier-cliproxyapi-managed',
              },
            },
          }],
        },
      },
    })).success).toBe(false);
  });

  it('keeps targeted contribution envelopes cold-normalizable when their target is absent', () => {
    const parsed = PluginManifestV2Schema.parse(manifest({
      contributes: {
        pluginContributionPoints: [{
          id: 'providers',
          maxContributionsPerContributor: 1,
          protocols: [{
            id: 'happier.channels/providers',
            version: 1,
            operations: {
              connectionTest: {
                required: true,
                input: { kind: 'contributorDefined' },
                resultSchema: { type: 'object' },
                action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' },
              },
            },
          }],
        }],
        targetedPluginContributions: [{
          id: 'telegram-provider',
          target: { pluginId: 'happier.channels', pointId: 'providers' },
          protocol: { id: 'happier.channels/providers', version: 1 },
          operations: { connectionTest: 'arbitrary-setup-action' },
        }],
      },
    }));

    expect(parsed.contributes.pluginContributionPoints).toHaveLength(1);
    expect(parsed.contributes.pluginContributionPoints[0]?.protocols[0]?.operations.connectionTest?.action)
      .toEqual({ surfaces: ['plugin', 'ui'], dangerLevel: 'safe' });
    expect(parsed.contributes.targetedPluginContributions).toEqual([{
      id: 'telegram-provider',
      target: { pluginId: 'happier.channels', pointId: 'providers' },
      protocol: { id: 'happier.channels/providers', version: 1 },
      operations: { connectionTest: 'arbitrary-setup-action' },
    }]);
  });

  it('does not impose an invented aggregate byte ceiling on targeted protocol schemas', () => {
    const parsed = PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        pluginContributionPoints: [{
          id: 'providers',
          protocols: [{
            id: 'happier.channels/providers',
            version: 1,
            operations: {
              connectionTest: {
                required: true,
                input: { kind: 'contributorDefined' },
                resultSchema: {
                  type: 'object',
                  description: 'x'.repeat(70 * 1024),
                },
                action: { surfaces: ['plugin'], dangerLevel: 'safe' },
              },
            },
          }],
        }],
      },
    }));

    expect(parsed.success).toBe(true);
  });

  it('defers targeted contribution quotas to the target and the active catalog', () => {
    const protocol = { id: 'acme.providers/catalog', version: 1 };
    const targetedPluginContributions = Array.from({ length: 65 }, (_, index) => ({
      id: `provider-${index}`,
      target: { pluginId: index < 17 ? 'acme.providers' : `acme.provider-${index}`, pointId: 'providers' },
      protocol,
      descriptor: { detail: index === 0 ? 'a'.repeat(17 * 1024) : 'fixture' },
      operations: {},
    }));
    const result = PluginManifestV2Schema.safeParse(manifest({ contributes: {
      pluginContributionPoints: [{
        id: 'providers', maxContributionsPerContributor: 17,
        protocols: [{ ...protocol, descriptor: { type: 'object' }, operations: {} }],
      }],
      targetedPluginContributions,
    } }));
    expect(result.success ? result.data.contributes.targetedPluginContributions.length : result.error.issues).toBe(65);
  });

  it('admits exactly the Protocol-owned number of target protocol epochs per point', () => {
    const protocol = (version: number) => ({
      id: 'happier.channels/providers',
      version,
      operations: {
        connectionTest: {
          required: true,
          input: { kind: 'contributorDefined' },
          resultSchema: { type: 'object' },
          action: { surfaces: ['plugin'], dangerLevel: 'safe' },
        },
      },
    });
    const epochs = Array.from(
      { length: PLUGIN_UI_TARGETED_CONTRIBUTION_PROTOCOLS_MAX_V1 },
      (_, index) => protocol(index + 1),
    );
    const point = { id: 'providers', protocols: epochs };

    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: { pluginContributionPoints: [point] },
    })).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        pluginContributionPoints: [{
          ...point,
          protocols: [...epochs, protocol(PLUGIN_UI_TARGETED_CONTRIBUTION_PROTOCOLS_MAX_V1 + 1)],
        }],
      },
    })).success).toBe(false);
  });

  it('carries target-owned descriptors and renderer surface bindings without creating a renderer family', () => {
    const parsed = PluginManifestV2Schema.parse(manifest({
      contributes: {
        pluginContributionPoints: [{
          id: 'sources',
          protocols: [{
            id: 'triage-sources',
            version: 1,
            descriptor: {
              type: 'object',
              properties: { title: { type: 'string' } },
              required: ['title'],
              additionalProperties: false,
            },
            operations: {
              inspect: {
                required: false,
                input: { kind: 'contributorDefined' },
                resultSchema: { type: 'object' },
                action: { surfaces: ['plugin'], dangerLevel: 'safe' },
              },
            },
            surfaces: {
              detail: {
                required: true,
                inputSchema: { type: 'object' },
                presentation: 'content',
              },
            },
          }],
        }],
        targetedPluginContributions: [{
          id: 'github-source',
          target: { pluginId: 'happier.triage', pointId: 'sources' },
          protocol: { id: 'triage-sources', version: 1 },
          descriptor: { title: 'GitHub' },
          operations: { inspect: 'inspect-source' },
          surfaces: {
            detail: {
              renderer: 'github-detail',
              fallbackRenderers: ['github-detail-fallback'],
            },
          },
        }],
      },
    }));

    expect(parsed.contributes.pluginContributionPoints[0]?.protocols[0]).toMatchObject({
      descriptor: { type: 'object' },
      surfaces: {
        detail: {
          required: true,
          presentation: 'content',
        },
      },
    });
    expect(parsed.contributes.targetedPluginContributions[0]).toMatchObject({
      descriptor: { title: 'GitHub' },
      surfaces: {
        detail: {
          renderer: 'github-detail',
          fallbackRenderers: ['github-detail-fallback'],
        },
      },
    });
    expect(PluginManifestV2Schema.safeParse(manifest({
      contributes: {
        targetedPluginContributions: [{
          id: 'duplicate-fallback',
          target: { pluginId: 'happier.triage', pointId: 'sources' },
          protocol: { id: 'triage-sources', version: 1 },
          operations: { inspect: 'inspect-source' },
          surfaces: {
            detail: {
              renderer: 'github-detail',
              fallbackRenderers: ['github-detail'],
            },
          },
        }],
      },
    })).success).toBe(false);
  });

  it('admits a surface-only point and contribution but rejects an empty role family', () => {
    const surfaceOnly = manifest({
      contributes: {
        pluginContributionPoints: [{
          id: 'details',
          protocols: [{
            id: 'triage-details',
            version: 1,
            operations: {},
            surfaces: {
              detail: {
                required: true,
                inputSchema: { type: 'object' },
                presentation: 'content',
              },
            },
          }],
        }],
        targetedPluginContributions: [{
          id: 'github-detail',
          target: { pluginId: 'happier.triage', pointId: 'details' },
          protocol: { id: 'triage-details', version: 1 },
          operations: {},
          surfaces: { detail: { renderer: 'github-detail' } },
        }],
      },
    });

    expect(PluginManifestV2Schema.safeParse(surfaceOnly).success).toBe(true);
    expect(PluginManifestV2Schema.safeParse({
      ...surfaceOnly,
      contributes: {
        ...surfaceOnly.contributes,
        pluginContributionPoints: [{
          ...surfaceOnly.contributes.pluginContributionPoints[0],
          protocols: [{
            ...surfaceOnly.contributes.pluginContributionPoints[0]!.protocols[0],
            surfaces: undefined,
          }],
        }],
      },
    }).success).toBe(false);
    expect(PluginManifestV2Schema.safeParse({
      ...surfaceOnly,
      contributes: {
        ...surfaceOnly.contributes,
        targetedPluginContributions: [{
          ...surfaceOnly.contributes.targetedPluginContributions[0],
          surfaces: undefined,
        }],
      },
    }).success).toBe(false);
  });
});
