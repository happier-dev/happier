import { readFile } from 'node:fs/promises';

import { definePlugin } from '@happier-dev/plugin-sdk';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { TriageSourceConnectedAccountInputsV1, TriageSourcesContributionProtocolV1 } from '@happier-dev/triage-protocol/v1';
import { assertTriageSourceContributionV1 } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it } from 'vitest';

import {
  SENTRY_ACCOUNT_NETWORK_HOST_ACCESS_ID,
  SENTRY_CLOUD_NETWORK_HOST_ACCESS_ID,
  SENTRY_CLOUD_REGION_ORIGINS,
  SENTRY_CONNECTED_ACCOUNT_ID,
  SENTRY_CONNECTED_ACCOUNT_PURPOSE,
} from './sentryContracts.js';

import {
  PLUGIN_MANIFEST,
  SENTRY_ACTION_IDS,
  SENTRY_DETAIL_FALLBACK_RENDERER_ID,
  SENTRY_DETAIL_RENDERER_ID,
} from './manifest.js';

type SentryNetworkGrant = Extract<
  (typeof PLUGIN_MANIFEST)['hostAccess']['required'][number],
  { capability: 'network' }
>;

describe('Sentry plugin manifest', () => {
  it('exports checkpoint Collection callbacks through its author entry', async () => {
    const entry = await import('./index.js');
    const collections = PLUGIN_MANIFEST.contributes.accountCollections;
    expect(collections).not.toHaveLength(0);
    expect(entry).toHaveProperty('collectionMigrations', Object.fromEntries(
      collections.map((collection) => [collection.id, []]),
    ));
  });

  it('publishes the manifest subpath consumed by the bundled-plugin registry', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as Readonly<{ exports: Readonly<Record<string, unknown>> }>;

    expect(packageJson.exports['./manifest']).toEqual({
      'happier-source': './src/manifest.ts',
      types: './dist/manifest.d.ts',
      default: './dist/manifest.js',
    });
  });

  it('does not declare Protocol as a direct package dependency', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as Readonly<{ dependencies: Readonly<Record<string, string>> }>;

    expect(packageJson.dependencies['@happier-dev/protocol']).toBeUndefined();
  });

  it('declares one conforming Triage source contribution bound to its own renderer', () => {
    expect(() => assertTriageSourceContributionV1(PLUGIN_MANIFEST)).not.toThrow();

    const [contribution] = PLUGIN_MANIFEST.contributes.targetedPluginContributions;
    expect(contribution?.target).toEqual({ pluginId: 'happier.triage', pointId: 'sources' });
    expect(contribution?.operations).toEqual({
      listInstances: SENTRY_ACTION_IDS.listInstances,
      listScopeUnits: SENTRY_ACTION_IDS.listScopeUnits,
      scan: SENTRY_ACTION_IDS.scan,
      get: SENTRY_ACTION_IDS.get,
    });
    expect(contribution?.surfaces).toEqual({
      detail: {
        renderer: SENTRY_DETAIL_RENDERER_ID,
        fallbackRenderers: [SENTRY_DETAIL_FALLBACK_RENDERER_ID],
      },
    });
  });

  it('declares only the compact selected-evidence Composer reference', () => {
    const contributes = PLUGIN_MANIFEST.contributes as Readonly<Record<string, unknown>>;
    expect(contributes.composerReferences).toEqual([{
      id: 'sentry-evidence',
      title: expect.objectContaining({ fallback: 'Sentry occurrence' }),
      icon: 'error',
    }]);
    for (const family of ['composerAttachments', 'composerControls', 'composerRegions']) {
      expect(contributes[family] ?? []).toEqual([]);
    }
    const [contribution] = PLUGIN_MANIFEST.contributes.targetedPluginContributions;
    // `prepareReviewWorkspace` is the optional pull-request role. An error
    // group has no branch to materialize, so it is deliberately unbound.
    expect(contribution?.operations).not.toHaveProperty('prepareReviewWorkspace');
  });

  it('admits reads and exact issue PUTs on both Cloud deployments and the account origin', () => {
    expect(PLUGIN_MANIFEST.hostAccess.required).toEqual(expect.arrayContaining([{
      id: SENTRY_CLOUD_NETWORK_HOST_ACCESS_ID,
      capability: 'network',
      reason: expect.any(String),
      scope: {
        targets: [
          { kind: 'fixedOrigin', origin: SENTRY_CLOUD_REGION_ORIGINS.us },
          { kind: 'fixedOrigin', origin: SENTRY_CLOUD_REGION_ORIGINS.de },
        ],
        methods: ['GET', 'PUT'],
      },
    }, {
      id: SENTRY_ACCOUNT_NETWORK_HOST_ACCESS_ID,
      capability: 'network',
      reason: expect.any(String),
      scope: {
        targets: [{ kind: 'connectedAccountOrigin', service: SENTRY_CONNECTED_ACCOUNT_ID }],
        methods: ['GET', 'PUT'],
        privateNetwork: true,
      },
    }, {
      id: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
      capability: 'connectedAccounts',
      reason: expect.any(String),
      scope: {
        serviceRefs: [SENTRY_CONNECTED_ACCOUNT_ID],
        operations: ['use'],
        materializationKinds: ['httpHeaders'],
      },
    }]));
  });

  it('grants private-network reach to the configured account origin and to nothing else', () => {
    const network = PLUGIN_MANIFEST.hostAccess.required.filter(
      (request): request is SentryNetworkGrant => request.capability === 'network',
    );
    expect(network.map((request) => request.id)).toEqual([
      SENTRY_CLOUD_NETWORK_HOST_ACCESS_ID,
      SENTRY_ACCOUNT_NETWORK_HOST_ACCESS_ID,
    ]);
    const byId = new Map(network.map((request) => [request.id, request]));

    // A self-hosted Sentry may live on a private network, so the grant holding
    // only the host-published account origin declares it...
    expect(byId.get(SENTRY_ACCOUNT_NETWORK_HOST_ACCESS_ID)?.scope.privateNetwork).toBe(true);
    // ...and the grant holding the two Cloud origins must not. Final host
    // admission resolves and pins each selected origin, so the split prevents
    // the self-hosted private-network capability from widening Cloud.
    expect(byId.get(SENTRY_CLOUD_NETWORK_HOST_ACCESS_ID)?.scope.privateNetwork).not.toBe(true);

    // The same invariant stated independently of the two ids, so a later grant
    // cannot reintroduce the pairing under a different name.
    for (const request of network) {
      if (request.scope.privateNetwork !== true) continue;
      expect(request.scope.targets.filter((target) => target.kind === 'fixedOrigin')).toEqual([]);
    }

    expect(network.flatMap((request) => request.scope.methods ?? [])).toEqual(['GET', 'PUT', 'GET', 'PUT']);
    expect(network.flatMap((request) => request.scope.targets)).toEqual([
      { kind: 'fixedOrigin', origin: SENTRY_CLOUD_REGION_ORIGINS.us },
      { kind: 'fixedOrigin', origin: SENTRY_CLOUD_REGION_ORIGINS.de },
      { kind: 'connectedAccountOrigin', service: SENTRY_CONNECTED_ACCOUNT_ID },
    ]);
  });

  it('binds every Action to the exact account and grants, with approval defaults on writes', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [
      action.id,
      action,
    ]));
    for (const id of Object.values(SENTRY_ACTION_IDS)) {
      const action = actions.get(id);
      if (action === undefined) continue;
      if (id === SENTRY_ACTION_IDS.setupIssueEvent || id === SENTRY_ACTION_IDS.resetIssueEvent) {
        expect(action.hostAccess ?? []).toEqual([]);
        continue;
      }
      // Both halves of the split network grant are declared on every read: the
      // host authorizes scopes by the exact ids an Action names, so omitting
      // the account half would leave a self-hosted read with no allowed origin.
      expect(action.hostAccess).toEqual([
        SENTRY_CONNECTED_ACCOUNT_PURPOSE,
        SENTRY_CLOUD_NETWORK_HOST_ACCESS_ID,
        SENTRY_ACCOUNT_NETWORK_HOST_ACCESS_ID,
      ]);
      const writes = [SENTRY_ACTION_IDS.resolve, SENTRY_ACTION_IDS.archive, SENTRY_ACTION_IDS.assign];
      expect(action.dangerLevel).toBe(writes.some((id) => id === action.id) ? 'writesRemote' : 'safe');
    }
    // Every Action that receives an account declares where that account is,
    // including `scan`: the canonical Action parser now walks a union-shaped
    // input, so the published two-arm scan input is addressable at the exact
    // path both arms carry.
    for (const id of [
      SENTRY_ACTION_IDS.get,
      SENTRY_ACTION_IDS.scan,
      SENTRY_ACTION_IDS.readIssue,
      SENTRY_ACTION_IDS.listIssueEvents,
      SENTRY_ACTION_IDS.listTagValues,
    ]) {
      expect(actions.get(id)?.connectedAccountPurposeBindings).toEqual([{
        path: 'instance.binding.account',
        purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
      }]);
    }
    // Discovery produces account references rather than receiving one.
    expect(actions.get(SENTRY_ACTION_IDS.listInstances)?.connectedAccountPurposeBindings)
      .toBeUndefined();
  });

  it('has its scan purpose binding enforced, not merely tolerated', () => {
    const sources = TriageSourcesContributionProtocolV1;
    const declare = (path: string) => definePlugin({
      id: 'happier.sentry',
      version: '0.0.0',
      displayName: 'Sentry',
      description: 'Declaration-time check of the union-input purpose binding.',
      engines: { happier: '^0.0.0' },
      runtime: { apiVersion: 1 },
      entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
      hostAccess: { required: [], optional: [] },
      actions: {
        [SENTRY_ACTION_IDS.scan]: {
          title: 'Scan Sentry issues',
          description: 'Reads one page of the configured Sentry organization issue walk.',
          scopes: ['global'],
          surfaces: sources.operations.scan.declaration.surfaces,
          execution: { target: 'daemon' },
          dangerLevel: sources.operations.scan.declaration.dangerLevel,
          inputSchema: TriageSourceConnectedAccountInputsV1.scan.jsonSchema,
          resultSchema: sources.operations.scan.declaration.resultSchema.jsonSchema,
          connectedAccountPurposeBindings: [{
            path,
            purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
          }],
          run: async () => ({ kind: 'failed', failure: { class: 'unknown', code: 'x' } }),
        },
      },
    });

    // The walker runs at manifest ingest, which is what a host puts every
    // manifest through before it may contribute anything. `definePlugin` is an
    // authoring projector that validates no contribution schema, so probing it
    // for a throw observed nothing and could not fail.
    const bindingRejections = (path: string): readonly string[] => {
      const parsed = parsePluginManifest(declare(path).manifest);
      if (parsed.ok) return [];
      return parsed.diagnostics
        .filter((diagnostic) => diagnostic.message.includes('Connected Account purpose bindings'))
        .map((diagnostic) => diagnostic.path.join('.'));
    };

    // The published scan input is a two-arm union. The account path both arms
    // carry is accepted...
    expect(parsePluginManifest(declare('instance.binding.account').manifest).ok).toBe(true);
    // ...and a path that is not an exact credential ref in every arm is
    // refused, which is what makes the accepted declaration meaningful rather
    // than a field the parser walked past.
    expect(bindingRejections('page.continuation.token'))
      .toEqual(['contributes.actions.0.connectedAccountPurposeBindings.0.path']);
  });

  it('declares the four source-native detail reads the detail body invokes', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [
      action.id,
      action,
    ]));
    for (const id of [
      SENTRY_ACTION_IDS.readIssue,
      SENTRY_ACTION_IDS.listIssueEvents,
      SENTRY_ACTION_IDS.readEvent,
      SENTRY_ACTION_IDS.listTagValues,
    ]) {
      const action = actions.get(id);
      expect(action?.surfaces).toEqual(id === SENTRY_ACTION_IDS.readEvent
        ? ['ui', 'agent', 'mcp', 'cli', 'plugin']
        : ['ui', 'agent', 'mcp', 'cli', 'plugin']);
      expect(action?.inputSchema).toBeDefined();
      expect(action?.resultSchema).toBeDefined();
      // Every detail read reaches the provider through the exact selected
      // account, so each declares both grants and the binding that names it.
      expect(action?.connectedAccountPurposeBindings)
        .toEqual([{ path: 'instance.binding.account', purpose: 'sentry-account-use' }]);
    }
  });

  it('declares the exact mounted-only placement for its UI-capable reads', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [
      action.id,
      action,
    ]));
    const sources = TriageSourcesContributionProtocolV1;

    // Discovery and the authoritative read keep their Protocol-owned `plugin`
    // + `ui` surfaces — the Triage daemon consumes `plugin`, and this source's
    // own mounted surfaces hold present-user `ui` authority — while the four
    // source-native detail reads also admit agents. All reads declare the same
    // mounted-only placement: the explicit empty list withdraws them from
    // global placement discovery without disabling any invocation surface.
    for (const [id, requiredSurfaces] of [
      [SENTRY_ACTION_IDS.listInstances, sources.operations.listInstances.declaration.surfaces],
      [SENTRY_ACTION_IDS.get, sources.operations.get.declaration.surfaces],
    ] as const) {
      expect(actions.get(id)?.surfaces, id).toEqual(requiredSurfaces);
      expect(actions.get(id)?.placementBindings, id).toEqual([]);
    }
    for (const id of [
      SENTRY_ACTION_IDS.readIssue,
      SENTRY_ACTION_IDS.listIssueEvents,
      SENTRY_ACTION_IDS.readEvent,
      SENTRY_ACTION_IDS.listTagValues,
    ]) {
      expect(actions.get(id)?.surfaces, id).toEqual(id === SENTRY_ACTION_IDS.readEvent
        ? ['ui', 'agent', 'mcp', 'cli', 'plugin']
        : ['ui', 'agent', 'mcp', 'cli', 'plugin']);
      expect(actions.get(id)?.placementBindings, id).toEqual([]);
    }
    // `scan` remains a programmatic role: no `ui` surface, so the grammar asks
    // for no placement decision and the projection supplies none.
    expect(actions.get(SENTRY_ACTION_IDS.scan)?.surfaces)
      .toEqual(sources.operations.scan.declaration.surfaces);
    expect(actions.get(SENTRY_ACTION_IDS.scan)?.placementBindings).toBeUndefined();
    // The mounted-only list includes the safe project directory, never an app placement.
    expect(
      PLUGIN_MANIFEST.contributes.actions
        .filter((action) => action.placementBindings !== undefined
          && action.placementBindings.length === 0)
        .map((action) => action.id)
        .sort(),
    ).toEqual([
      SENTRY_ACTION_IDS.listInstances,
      SENTRY_ACTION_IDS.listScopeUnits,
      SENTRY_ACTION_IDS.get,
      SENTRY_ACTION_IDS.readIssue,
      SENTRY_ACTION_IDS.listIssueEvents,
      SENTRY_ACTION_IDS.readEvent,
      SENTRY_ACTION_IDS.listTagValues,
      SENTRY_ACTION_IDS.setupIssueEvent,
    ].sort());
  });

  it('declares the exact deployment as host-owned Connected Account origin configuration', () => {
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors
      ?.find((entry) => entry.id === SENTRY_CONNECTED_ACCOUNT_ID);
    const modes = new Map((descriptor?.authentication.modes ?? []).map((mode) => [mode.id, mode]));
    expect([...modes.keys()]).toEqual(['auth-token', 'self-hosted-auth-token']);
    for (const mode of modes.values()) {
      expect(mode.configuration?.scope).toBe('account');
      expect(mode.configuration?.changeBehavior).toBe('reconnect');
    }

    // Cloud is a closed named choice, never a typed URL: the user picks a region
    // and the descriptor — not this source, and not a response — declares the
    // exactly one origin that choice routes to.
    const cloudFields = modes.get('auth-token')?.configuration?.fields ?? [];
    expect(cloudFields).toEqual([expect.objectContaining({
      id: 'region',
      semantic: 'connectedAccountFixedOrigin',
      schema: expect.objectContaining({ type: 'string', enum: ['us', 'de'] }),
      originByValue: {
        us: SENTRY_CLOUD_REGION_ORIGINS.us,
        de: SENTRY_CLOUD_REGION_ORIGINS.de,
      },
      required: true,
      // The person choosing a region reads its name in their own language, so
      // the label is a declared key rather than an English string the connect
      // dialog would show every locale.
      title: expect.objectContaining({ key: 'plugins.sentry.auth.region.title' }),
      description: expect.objectContaining({ key: 'plugins.sentry.auth.region.description' }),
    })]);

    // A self-hosted deployment has no closed choice set, so it stays the exact
    // configured origin the host normalizes and republishes.
    const selfHostedFields = modes.get('self-hosted-auth-token')?.configuration?.fields ?? [];
    expect(selfHostedFields).toEqual([expect.objectContaining({
      id: 'origin',
      semantic: 'connectedAccountOrigin',
      required: true,
      title: expect.objectContaining({ key: 'plugins.sentry.auth.origin.title' }),
    })]);
    // Neither is a credential. `secret` is asked for by absence-or-false rather
    // than pinned to one spelling, because what must never happen is a
    // deployment choice marked secret and hidden behind a credential control.
    for (const field of [...cloudFields, ...selfHostedFields]) {
      expect((field as Readonly<{ secret?: unknown }>).secret ?? false).toBe(false);
    }
    // The bearer credential is the only secret, and it is never configuration.
    expect(JSON.stringify(descriptor)).not.toContain('Bearer');
  });

  it('binds the detail surface to a declarative fallback beside the native renderer', () => {
    const renderers = new Map(
      (PLUGIN_MANIFEST.contributes.ui?.renderers ?? []).map((renderer) => [renderer.id, renderer]),
    );
    expect(renderers.get(SENTRY_DETAIL_RENDERER_ID)?.kind).toBe('reactNative');

    // A host that cannot mount the React Native artifact must still see a
    // truthful region rather than an empty one.
    const fallback = renderers.get(SENTRY_DETAIL_FALLBACK_RENDERER_ID);
    expect(fallback?.kind).toBe('declarative');
    expect(JSON.stringify(fallback)).toContain('plugins.sentry.detail.fallback.body');

    const [contribution] = PLUGIN_MANIFEST.contributes.targetedPluginContributions;
    expect(contribution?.surfaces).toEqual({
      detail: {
        renderer: SENTRY_DETAIL_RENDERER_ID,
        fallbackRenderers: [SENTRY_DETAIL_FALLBACK_RENDERER_ID],
      },
    });
  });
});
