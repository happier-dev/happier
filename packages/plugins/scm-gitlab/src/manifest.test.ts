import { assertTriageSourceContributionV1 } from '@happier-dev/triage-protocol/testing/v1';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/plugin-sdk/manifest';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';
import {
  GITLAB_CONNECTED_ACCOUNT_ID,
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
  GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
  GITLAB_TRIAGE_ACTION_IDS,
  GITLAB_TRIAGE_DETAIL_ACTION_IDS,
  GITLAB_TRIAGE_DETAIL_RENDERER_ID,
  GITLAB_TRIAGE_MUTATION_ACTION_IDS,
} from './triage/contribution.js';
import { readPluginTranslationResources } from '../../../../scripts/testing/readPluginTranslationResources.js';

const PACKAGED_UI_TRANSLATIONS = readPluginTranslationResources(new URL('../', import.meta.url), PLUGIN_MANIFEST);

const INSTANCE_ACCOUNT_BINDING = {
  path: 'instance.binding.account',
  purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
};

/** The published manifest with only the `scan` Action's binding substituted. */
function withScanBinding(binding: Readonly<{ path: string; purpose: string }>): unknown {
  return {
    ...PLUGIN_MANIFEST,
    contributes: {
      ...PLUGIN_MANIFEST.contributes,
      actions: PLUGIN_MANIFEST.contributes.actions.map((action) => (
        action.id === GITLAB_TRIAGE_ACTION_IDS.scan
          ? { ...action, connectedAccountPurposeBindings: [binding] }
          : action
      )),
    },
  };
}

describe('GitLab plugin manifest', () => {
  it('ships a localized title for the merge request status Action in every packaged locale', () => {
    const action = PLUGIN_MANIFEST.contributes.actions.find(({ id }) => id === GITLAB_TRIAGE_ACTION_IDS.readPullRequestStatus);
    const title = action?.title;
    if (!title || typeof title === 'string') throw new Error('Merge request status needs a localized title');
    for (const [locale, messages] of Object.entries(PACKAGED_UI_TRANSLATIONS)) {
      expect(messages[title.key], locale).toEqual(expect.any(String));
      if (locale !== 'en') expect(messages[title.key], locale).not.toBe(title.fallback);
    }
  });

  it('makes authenticated push and merged-MR sources reachable through the existing Event setup Actions', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    for (const event of PLUGIN_MANIFEST.contributes.events) {
      const resetRef = event.automation?.source?.historyGapResetActionRef;
      expect(resetRef).toEqual({ pluginId: PLUGIN_MANIFEST.id, localId: 'gitlab/reset-repository-event-history-gap' });
      expect(PLUGIN_MANIFEST.contributes.actions.find(action => action.id === resetRef?.localId))
        .toMatchObject({ surfaces: ['plugin'], dangerLevel: 'safe' });
    }
    expect(PLUGIN_MANIFEST.contributes.webhooks).toEqual([expect.objectContaining({
      id: 'gitlab-events', verifier: { kind: 'gitlab_token_v1', routing: 'accountEndpoint' },
      handlerAction: { localId: 'gitlab/accept-webhook' },
    })]);
    expect(PLUGIN_MANIFEST.contributes.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'automation/repository-pushed-v1', automation: expect.objectContaining({
        source: expect.objectContaining({ supportedObservationTransports: ['durablePush'],
          setupActionRef: { pluginId: 'happier.scm.forge.gitlab', localId: 'gitlab/setup-repository-event' } }),
      }) }),
      expect.objectContaining({ id: 'automation/pull-request-merged-v1' }),
      expect.objectContaining({ id: 'automation/pull-request-lifecycle-v1' }),
    ]));
    expect(PLUGIN_MANIFEST.contributes.actions.find(action => action.id === 'gitlab/setup-repository-event'))
      .toMatchObject({ surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe', inputHints: { fields: expect.arrayContaining([
        expect.objectContaining({ path: 'credentialRef', widget: 'select', connectedAccountOptions: true,
          required: true, requireExplicitSelection: true }),
        expect.objectContaining({ path: 'baseUrl', required: true }),
        expect.objectContaining({ path: 'repository', required: true }),
      ]) } });
  });
  it.each([GITLAB_TRIAGE_ACTION_IDS.prepareReviewWorkspace, GITLAB_TRIAGE_ACTION_IDS.verifyReviewWorkspace])(
    'keeps workspace source %s observable until its typed result settles', id => {
      const action = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === id);
      expect(action).toMatchObject({ execution: { target: 'daemon' },
        operation: { version: 1, visibility: 'activity', progress: 'reported' } });
    },
  );
  it('declares one conforming Triage source contribution with GitLab vocabulary', () => {
    expect(() => assertTriageSourceContributionV1(PLUGIN_MANIFEST)).not.toThrow();

    const [contribution] = PLUGIN_MANIFEST.contributes.targetedPluginContributions;
    expect(contribution?.descriptor.kinds.map((kind) => kind.id))
      .toEqual(['merge-request', 'issue']);
    expect(contribution?.descriptor.kinds.filter(kind => kind.task === true)).toMatchObject([{
      id: 'issue', taskCapabilities: { completedScan: true, completingTransitionId: 'completed',
        transitions: expect.arrayContaining([
          expect.objectContaining({ id: 'open', state: { presentation: 'active', nativeLabel: 'Open' } }),
          expect.objectContaining({ id: 'completed', state: { presentation: 'closed', nativeLabel: 'Closed', completionReason: 'completed' } }),
        ]) },
    }]);
    expect(PLUGIN_MANIFEST.contributes.actions.find(action => action.id === contribution?.operations?.transition))
      .toMatchObject({ dangerLevel: 'writesRemote', connectedAccountPurposeBindings: [INSTANCE_ACCOUNT_BINDING] });
    // Flattening GitLab's word into GitHub's is the first step toward flattening
    // the rest of its vocabulary.
    expect(JSON.stringify(contribution?.descriptor)).not.toContain('pull-request');
    expect(contribution?.surfaces.detail.renderer).toBe(GITLAB_TRIAGE_DETAIL_RENDERER_ID);
    expect(contribution?.descriptor.kinds.find((kind) => kind.id === 'merge-request')?.detailTabs)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'checks', summaryFact: 'gitlab/checks' })]));
    expect(PLUGIN_MANIFEST.contributes.ui.renderers.map(({ id }) => id))
      .toContain(GITLAB_TRIAGE_DETAIL_RENDERER_ID);
  });

  it('remains an ingestible manifest that still declares the incumbent hosting provider', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST.contributes.scmHostingProviders.map(({ id }) => id)).toEqual(['gitlab']);
    expect(PLUGIN_MANIFEST.contributes.scmHostingProviders[0])
      .toMatchObject({ authService: GITLAB_CONNECTED_ACCOUNT_ID });
    const hostingDescription = resolvePluginLocalizedStringV2Text(PLUGIN_MANIFEST.contributes.scmHostingProviders[0]!.description);
    expect(hostingDescription).toContain('GitLab.com');
    expect(hostingDescription.toLowerCase()).toContain('self-managed');
  });

  it('authorizes exact account materialization and never a caller-chosen selection', () => {
    expect(PLUGIN_MANIFEST.hostAccess.required).toEqual(expect.arrayContaining([{
      id: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      capability: 'connectedAccounts',
      reason: expect.any(String),
      scope: {
        serviceRefs: [GITLAB_CONNECTED_ACCOUNT_ID],
        operations: ['select', 'use'],
        materializationKinds: ['httpHeaders'],
      },
    }]));

    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));
    for (const id of Object.values(GITLAB_TRIAGE_ACTION_IDS)) {
      expect(actions.get(id)?.hostAccess)
        .toEqual([
          GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
          GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
          GITLAB_CONNECTED_ACCOUNT_PURPOSE,
        ]);
    }
    expect(actions.get(GITLAB_TRIAGE_ACTION_IDS.get)?.connectedAccountPurposeBindings)
      .toEqual([INSTANCE_ACCOUNT_BINDING]);
  });

  it('uses separate public and self-managed account modes so their network grants cannot overlap', () => {
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors[0];
    const modes = descriptor?.authentication.modes ?? [];
    expect(modes.map((mode) => mode.id)).toEqual([
      'personal-access-token',
      'self-hosted-personal-access-token',
    ]);
    expect(modes[0]?.configuration?.fields).toEqual([expect.objectContaining({
      id: 'baseUrl',
      semantic: 'connectedAccountFixedOrigin',
      originByValue: { 'https://gitlab.com': 'https://gitlab.com' },
    })]);
    expect(modes[1]?.configuration?.fields).toEqual([expect.objectContaining({
      id: 'baseUrl',
      semantic: 'connectedAccountBase',
    })]);
  });

  it('declares each source-native detail plane as an account-bound UI and agent-facing read', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));

    for (const id of Object.values(GITLAB_TRIAGE_DETAIL_ACTION_IDS)) {
      const action = actions.get(id);
      // Declared at all: a mounted detail body invoking an undeclared Action is
      // refused by the host, and the panel would report a contract break the user
      // cannot act on.
      expect(action, `${id} must be declared`).toBeDefined();
      // Native reads are reachable from UI and agent-facing Actions; direct
      // plugin execution remains unavailable.
      expect(action?.surfaces).toEqual(['ui', 'agent', 'mcp', 'cli', 'plugin']);
      expect(action?.dangerLevel).toBe('safe');
      expect(action?.hostAccess).toEqual([
        GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
        GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
        GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      ]);
      // Every detail plane carries a configured instance, so every one binds the
      // exact account leaf the host revalidates.
      expect(action?.connectedAccountPurposeBindings).toEqual([INSTANCE_ACCOUNT_BINDING]);
    }
    // They are NOT source-protocol roles. The two workspace operations below
    // are protocol-owned roles; none of the GitLab-native detail vocabulary is
    // published into the shared source contract. Shared pull-request status is
    // a protocol role, not one of the native detail planes.
    const contribution = PLUGIN_MANIFEST.contributes.targetedPluginContributions[0];
    expect(Object.keys(contribution?.operations ?? {}).sort())
      .toEqual(['get', 'listInstances', 'listScopeUnits', 'prepareReviewWorkspace', 'readPullRequestStatus', 'resolveResource', 'scan', 'transition', 'verifyReviewWorkspace']);
  });

  it('lets the person choose the account wherever an Action form offers one', () => {
    // The host offers accounts only for a purpose that declares selection; without it
    // the form is refused before it opens and the Action can never start from the App.
    const selectable = new Set(PLUGIN_MANIFEST.hostAccess.required.flatMap((request) => (
      request.capability === 'connectedAccounts' && request.scope.operations.includes('select') ? [request.id] : []
    )));
    const refused = PLUGIN_MANIFEST.contributes.actions.flatMap((action) => (
      (action.inputHints?.fields ?? []).filter((field) => field.connectedAccountOptions === true
        && !action.connectedAccountPurposeBindings?.some((binding) => (
          binding.path === field.path && selectable.has(binding.purpose)
        ))).map((field) => `${action.id}:${field.path}`)
    ));
    expect(refused).toEqual([]);
  });

  it('binds prepared-workspace materialization as the protocol-owned local write', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));
    const action = actions.get(GITLAB_TRIAGE_ACTION_IDS.prepareReviewWorkspace);
    const contribution = PLUGIN_MANIFEST.contributes.targetedPluginContributions[0];

    // Review preparation uses the same protocol role for the picker and an
    // authorized agent supplying the structured account selection.
    expect(contribution?.operations?.prepareReviewWorkspace)
      .toBe(GITLAB_TRIAGE_ACTION_IDS.prepareReviewWorkspace);
    expect(action).toMatchObject({
      dangerLevel: 'writesLocal',
      surfaces: ['plugin', 'ui', 'agent'],
      inputHints: { fields: [expect.objectContaining({
        path: INSTANCE_ACCOUNT_BINDING.path, widget: 'select', required: true, connectedAccountOptions: true,
      })] },
      hostAccess: [
        GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
        GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
        GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      ],
      connectedAccountPurposeBindings: [INSTANCE_ACCOUNT_BINDING],
    });
  });

  it('binds final workspace verification as the protocol-owned safe reread', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));
    const action = actions.get(GITLAB_TRIAGE_ACTION_IDS.verifyReviewWorkspace);
    const contribution = PLUGIN_MANIFEST.contributes.targetedPluginContributions[0];

    expect(contribution?.operations?.verifyReviewWorkspace)
      .toBe(GITLAB_TRIAGE_ACTION_IDS.verifyReviewWorkspace);
    expect(action).toMatchObject({
      dangerLevel: 'safe',
      surfaces: ['plugin'],
      hostAccess: [
        GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
        GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
        GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      ],
      connectedAccountPurposeBindings: [INSTANCE_ACCOUNT_BINDING],
    });
  });

  it('binds the configured-instance account leaf on every read, including the union-shaped scan', () => {
    const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));
    // `scan` publishes a two-arm union input. Both arms carry the same configured
    // instance, so the leaf is proven for every representable input and the host
    // binds and revalidates it exactly as it does for the single-arm `get`.
    expect(actions.get(GITLAB_TRIAGE_ACTION_IDS.scan)?.connectedAccountPurposeBindings)
      .toEqual([INSTANCE_ACCOUNT_BINDING]);
    // `listInstances` reaches no account: producing account references is what it
    // performs. Its published input has no position a binding could name.
    expect(actions.get(GITLAB_TRIAGE_ACTION_IDS.listInstances))
      .not.toHaveProperty('connectedAccountPurposeBindings');
  });

  it.each([
    // A real leaf that is not a qualified credential ref.
    'instance.binding',
    // A leaf only one union arm can reach, so it proves nothing about the other.
    'page.limit',
  ])('refuses admission when the scan binding names %s instead of a credential-ref leaf', (path) => {
    const rejected = ingestPluginManifestV2(withScanBinding({
      path,
      purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
    }));

    expect(rejected).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([expect.objectContaining({
        code: 'plugin_manifest_invalid',
        path: expect.arrayContaining(['connectedAccountPurposeBindings']),
      })]),
    });
    // The same substitution with the real leaf is admitted, so the rejection is the
    // path being wrong rather than the substitution itself being malformed.
    expect(ingestPluginManifestV2(withScanBinding(INSTANCE_ACCOUNT_BINDING)))
      .toMatchObject({ ok: true });
  });

  it('carries no credential, token or composer surface in its declaration', () => {
    const declaration = JSON.stringify(PLUGIN_MANIFEST);
    expect(declaration).not.toContain('glpat-');
    expect(declaration).not.toContain('composerReferences');
    expect(declaration).not.toContain('composerControls');
  });
});

describe('GitLab network authority', () => {
  it('keeps GitLab.com public-only while allowing only the exact account origin to be private', () => {
    const network = PLUGIN_MANIFEST.hostAccess.required
      .filter((entry) => entry.capability === 'network');

    expect(network.map(({ id }) => id)).toEqual([
      GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
      GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
    ]);
    expect(network[0]?.scope).toMatchObject({
      targets: [{ kind: 'fixedOrigin', origin: 'https://gitlab.com' }],
    });
    expect(network[0]?.scope).not.toHaveProperty('privateNetwork');
    expect(network[1]?.scope).toMatchObject({
      targets: [{ kind: 'connectedAccountOrigin', service: GITLAB_CONNECTED_ACCOUNT_ID }],
      privateNetwork: true,
    });
    for (const grant of network) {
      if (grant.scope.privateNetwork !== true) continue;
      expect(grant.scope.targets.filter((target) => target.kind === 'fixedOrigin')).toEqual([]);
    }
    // `PUT` is the merge and the close transition, `POST` the GraphQL draft
    // transition, `GET` every read. The host revalidates the origin AND the
    // method at dispatch, so a write missing here is refused before it reaches
    // GitLab — and no unit test would see it.
    expect(network.map((grant) => grant.scope.methods))
      .toEqual([['GET', 'POST', 'PUT'], ['GET', 'POST', 'PUT']]);
    // A verb with no declaring Action is not granted for symmetry: nothing in
    // this plugin deletes or patches over the host network.
    const methods = network.flatMap((grant) => grant.scope.methods ?? []);
    expect(methods).not.toContain('DELETE');
    expect(methods).not.toContain('PATCH');
  });
});

describe('GitLab merge-request mutation Actions', () => {
  const actions = new Map(PLUGIN_MANIFEST.contributes.actions.map((action) => [action.id, action]));

  it('declares each write with the danger level and confirmation its effect earns', () => {
    // Row-for-row with the forge mutation contract: merge is irreversible on the
    // forge, mark-ready's reviewer notification fan-out IS the write, and close
    // is an ordinary remote write.
    const expected = [
      [GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestMerge, 'destructive'],
      [GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestMarkReady, 'externalSideEffect'],
      [GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestClose, 'writesRemote'],
    ] as const;

    for (const [id, dangerLevel] of expected) {
      const action = actions.get(id);
      expect(action, `${id} must be declared`).toBeDefined();
      expect(action?.dangerLevel).toBe(dangerLevel);
      // The manifest grammar refuses a non-safe human-surfaced Action without
      // it, and the copy is per Action because the fact worth confirming is.
      expect(action?.confirmation?.title).toBeDefined();
      expect(action?.hostAccess)
        .toEqual([
          GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
          GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
          GITLAB_CONNECTED_ACCOUNT_PURPOSE,
        ]);
      expect(action?.connectedAccountPurposeBindings).toEqual([INSTANCE_ACCOUNT_BINDING]);
    }
  });

  it('exposes merge-request and issue writes through centrally approved automation surfaces', () => {
    const ids = Object.values(GITLAB_TRIAGE_MUTATION_ACTION_IDS);
    // All native writes use the shared approval gate and exact account binding.
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const surfaces = actions.get(id)?.surfaces;
      expect(surfaces, id).toContain('ui');
      expect(surfaces, id).toContain('plugin');
      expect(surfaces, id).toEqual(['ui', 'agent', 'mcp', 'cli', 'plugin']);
      expect(surfaces, id).not.toContain('voice');
    }
  });

  it('resolves every confirmation key in every locale the plugin ships', () => {
    const locales = (PLUGIN_MANIFEST.contributes.ui?.translations ?? []).map(({ locale }) => locale);
    expect(locales.length).toBeGreaterThan(1);

    const keys = Object.values(GITLAB_TRIAGE_MUTATION_ACTION_IDS).flatMap((id) => {
      const confirmation = actions.get(id)?.confirmation;
      return [confirmation?.title, confirmation?.body, confirmation?.confirmLabel]
        .filter((value): value is { key: string; fallback: string } =>
          typeof value === 'object' && value !== null && 'key' in value)
        .map(({ key }) => key);
    });
    // Derived, not counted by hand: every mutation Action declares a confirmation title, body and
    // confirm label, and a hard-coded total goes stale the moment the next Action lands — which is
    // exactly what happened when this file still said nine.
    expect(keys).toHaveLength(Object.keys(GITLAB_TRIAGE_MUTATION_ACTION_IDS).length * 3);

    for (const locale of locales) {
      const messages = PACKAGED_UI_TRANSLATIONS[
        locale as keyof typeof PACKAGED_UI_TRANSLATIONS
      ];
      for (const key of keys) {
        // A referenced-but-undefined key renders the fallback in one language
        // for everybody, which is the silent half of a missing translation.
        expect(messages?.[key as keyof typeof messages], `${locale}/${key}`).toBeTruthy();
      }
    }
  });

  it('localizes every GitLab Action declared for Search in every packaged locale', () => {
    const actions = PLUGIN_MANIFEST.contributes.actions.filter(action =>
      action.placementBindings?.includes('commandPalette'),
    );
    expect(actions.length).toBeGreaterThan(0);
    for (const { id, title } of actions) {
      if (typeof title === 'string') throw new Error(`Search Action ${id} needs a localized title`);
      for (const [locale, messages] of Object.entries(PACKAGED_UI_TRANSLATIONS)) {
        const label = messages[title.key];
        expect(label, `${locale}: ${id}`).toEqual(expect.any(String));
        expect(label.trim(), `${locale}: ${id}`).not.toBe('');
        if (locale !== 'en') expect(label, `${locale}: ${id}`).not.toBe(title.fallback);
      }
    }
  });
});
