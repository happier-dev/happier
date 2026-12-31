import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createConnectedAccountPurposeMaterializer } from '@happier-dev/cli-common/connectedAccounts';
import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { basename } from 'node:path';
import {
  QualifiedConnectedAccountPurposeBindingsV1Schema,
  type ConnectedServiceCredentialRecordV1,
  PluginConnectedAccountDescriptorContributionV2Schema,
  PluginManifestHostAccessV2Schema,
  PluginAgentCliMetadataSchema,
  type QualifiedConnectedAccountPurposeBindingV1,
  type QualifiedConnectedAccountServiceRef,
  type PluginContributionIdentityV1,
} from '@happier-dev/protocol';

import {
  createConnectedAccountPurposeBindingOwner,
  type ConnectedAccountPurposeBindingOwnerDependencies,
} from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import type { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PrepareForegroundAgentRuntimeAdmissionDependencies } from './prepareForegroundAdmission';

const pluginId = 'acme.foreground';
const localId = 'fixture-agent';

/** Canonical launch authority over an explicitly isolated Account-store boundary. */
export function createForegroundPurposeOwnerFixture(input: Readonly<{
  consumer: PluginContributionIdentityV1;
  service: QualifiedConnectedAccountServiceRef;
  accountId?: string;
  purpose?: string;
  openTeamDirect?: ConnectedAccountPurposeBindingOwnerDependencies['openTeamDirect'];
  materializeAccount: ConnectedAccountPurposeBindingOwnerDependencies['materializeAccount'];
  resolveTarget?: ConnectedAccountPurposeBindingOwnerDependencies['resolveTarget'];
  resolveCredentialRevision?: ConnectedAccountPurposeBindingOwnerDependencies['resolveCredentialRevision'];
}>) {
  const purpose = { consumer: input.consumer, purpose: input.purpose ?? 'primary' } as const;
  const binding: QualifiedConnectedAccountPurposeBindingV1 = {
    purpose, target: { kind: 'account', account: { service: input.service, accountId: input.accountId ?? 'selected-account' } },
  };
  let stored = QualifiedConnectedAccountPurposeBindingsV1Schema.parse({ v: 1, bindings: [binding] });
  const listeners = new Set<() => void>();
  const store: ConnectedAccountPurposeBindingOwnerDependencies['store'] = {
    read: async () => stored,
    update: async (mutate) => {
      stored = QualifiedConnectedAccountPurposeBindingsV1Schema.parse(mutate(stored));
      for (const listener of listeners) listener();
      return stored;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
  };
  const owner = createConnectedAccountPurposeBindingOwner({
    store,
    selectTarget: async () => { throw new Error('Foreground launch must not choose a replacement Account'); },
    // This is the Account metadata projection boundary, not a replacement for
    // purpose selection/currentness. The store and owner retain those rules.
    resolveTarget: input.resolveTarget ?? (async (target) => target.kind === 'account'
      ? { displayName: target.account.accountId, account: target.account }
      : null),
    openTeamDirect: input.openTeamDirect,
    materializeAccount: input.materializeAccount,
    ...(input.resolveCredentialRevision ? { resolveCredentialRevision: input.resolveCredentialRevision } : {}),
    projectTargetAccounts: async () => { throw new Error('Foreground admission does not list purpose Accounts'); },
    assertTargetAccountMaterializable: async () => { throw new Error('Foreground admission does not materialize listed Accounts'); },
  });
  return { owner, store, purpose, binding };
}

/** Serve a stored credential through the real qualified reader and admitted plugin runtime. */
export function createStoredConnectedAccountMaterializerFixture(
  readRecord: (service: QualifiedConnectedAccountServiceRef) => ConnectedServiceCredentialRecordV1 | undefined,
): ConnectedAccountPurposeBindingOwnerDependencies['materializeAccount'] {
  const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: pluginReloadController,
    credentials: { token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } },
    getAccountEncryptionMode: async () => 'plain',
    readCredential: async ({ ref }) => {
      const record = readRecord(ref.service);
      if (!record || record.profileId !== ref.accountId) return null;
      const compatibility = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[record.serviceId];
      const authenticationModeId = Object.entries(compatibility.authenticationModeByCredentialKind)
        .find(([kind]) => kind === record.kind)?.[1];
      if (!authenticationModeId) throw new Error('Missing fixture authentication mode');
      return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref, authenticationModeId, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
        metadata: { scopes: [] }, content: { t: 'plain', v: record },
      });
    },
    readConfiguration: async () => null,
    configuration: { read: async () => null, secrets: {
      async admit() {}, has: async () => false, read: async () => null,
    } },
    mutateCredentialHealth: async () => { throw new Error('Unexpected credential health write'); },
  });
  return createConnectedAccountPurposeMaterializer(owner);
}

/** Physical external Agent plus the canonical purpose owner over an Account-store boundary. */
export function createExternalConnectedAccountForegroundFixture(input: Readonly<{
  service: QualifiedConnectedAccountServiceRef;
  materializationKinds: readonly ('files' | 'httpHeaders' | 'environment')[];
  accountStatusConsent?: Readonly<{ notice: string; learnMoreUrl: string }>;
  launch?: AgentConnectedAccountLaunchContributionV1;
  materializeAccount: ConnectedAccountPurposeBindingOwnerDependencies['materializeAccount'];
  resolveTarget?: ConnectedAccountPurposeBindingOwnerDependencies['resolveTarget'];
  resolveCredentialRevision?: ConnectedAccountPurposeBindingOwnerDependencies['resolveCredentialRevision'];
}>) {
  const { owner, store, purpose, binding } = createForegroundPurposeOwnerFixture({
    ...input, consumer: { pluginId, localId },
  });
  const agentRuntimeSource = [
    'export function createRuntime() {',
    '  return { sessions: { async open(request) {',
    '    return { sessionId: request.sessionId, async send() { return { status: "admitted" }; },',
    '      watch() { return { dispose() {} }; }, async dispose() {} };',
    '  } } };',
    '}',
  ].join('\n');
  const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({
    id: input.service.localId,
    title: 'Foreground fixture Account',
    ...(input.accountStatusConsent ? { accountStatusConsent: input.accountStatusConsent } : {}),
    authentication: { defaultModeId: 'fixture', modes: [{
      id: 'fixture', kind: 'oauthDeviceCode', outcomeReconciliation: 'none',
      ...(input.accountStatusConsent ? { configuration: {
        scope: 'account', changeBehavior: 'reconnect',
        fields: [{ id: 'instance', title: 'Instance', schema: { type: 'string' }, secret: false }],
      } } : {}),
    }] },
  });
  // Claim runs the same real executable admission as daemon spawn. Use this
  // test process's native executable; no vendor installer or CLI probe is needed.
  const cli = PluginAgentCliMetadataSchema.parse({
    displayName: 'Foreground fixture CLI',
    executable: { binaryName: basename(process.execPath), sourcePreference: 'system-first' },
    install: { manual: { kind: 'none' } },
    auth: { support: 'unsupported', loginLaunches: [] },
  });
  const launchEnvironmentKeys = [...new Set([
    ...(input.launch?.fileEnvironmentUses ?? []).map(use => use.environmentKey),
    ...(input.launch?.environmentUses ?? []).map(use => use.environmentKey),
    ...(input.launch?.environmentUnsetUses ?? []).map(use => use.environmentKey),
    ...(input.launch?.stateSharingDescriptor?.nativeHome?.environmentKey
      ? [input.launch.stateSharingDescriptor.nativeHome.environmentKey] : []),
  ])];
  const hostAccess = PluginManifestHostAccessV2Schema.parse({
    required: launchEnvironmentKeys.length === 0 ? [] : [{
      id: 'foreground-account-environment', reason: 'Expose the isolated foreground Account home',
      capability: 'environment', scope: { keys: launchEnvironmentKeys },
    }], optional: [],
  });
  const accountRegistrationSource = [
    'const outsideFixtureBoundary = async () => { throw new Error("Foreground fixture Account operations must use the exact isolated Account-store boundary"); };',
    `api.connectedAccounts.register(${JSON.stringify(input.service.localId)}, {`,
    '  authentication: { modes: { fixture: { kind: "oauthDeviceCode",',
    '    begin: outsideFixtureBoundary, poll: outsideFixtureBoundary, async cancel() {} } } },',
    '  refresh: outsideFixtureBoundary, revoke: outsideFixtureBoundary,',
    '  status: outsideFixtureBoundary, materialize: outsideFixtureBoundary,',
    '});',
  ];
  // Admit the real referenced descriptor alongside the Agent. The purpose
  // owner below supplies the isolated Account-store boundary, not a catalog mock.
  const bundledService = loadCurrentBundledPluginLocatorResult().loadedPlugins.some(plugin => (
    plugin.manifest.id === input.service.pluginId
    && plugin.manifest.contributes.connectedAccountDescriptors?.some(descriptor => descriptor.id === input.service.localId)
  ));
  const descriptorPlugins = input.service.pluginId === pluginId || bundledService ? [] : [{
    manifest: createPluginManifestV2Fixture({
      id: input.service.pluginId,
      contributes: { connectedAccountDescriptors: [descriptor] },
    }),
    files: { 'daemon.mjs': ['export function activate(api) {', ...accountRegistrationSource, '}'].join('\n') },
  }];
  const plugins: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['plugins'][number][] = [...descriptorPlugins, {
    manifest: createPluginManifestV2Fixture({
      id: pluginId,
      hostAccess,
      contributes: {
        ...(input.service.pluginId === pluginId ? { connectedAccountDescriptors: [descriptor] } : {}),
        agents: [{
        id: localId, title: 'Foreground Account Fixture', runtime: { kind: 'custom' }, primary: 'sessions',
        cli,
        capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
        connectedAccounts: [{ purpose: 'primary', service: input.service, required: false, materializationKinds: input.materializationKinds }],
      }] },
    }),
    files: {
      'agent-runtime.mjs': agentRuntimeSource,
      'daemon.mjs': [
        'import { createRuntime } from "./agent-runtime.mjs";',
        'export function activate(api) {',
        ...(input.service.pluginId === pluginId ? accountRegistrationSource : []),
        `  api.agents.register(${JSON.stringify(localId)}, createRuntime, {`,
        '    sessionRunnerFactory: { module: "./agent-runtime.mjs", export: "createRuntime", runtimeApiVersion: 1 },',
        ...(input.launch ? [`    connectedAccountLaunch: ${JSON.stringify(input.launch)},`] : []),
        '  });',
        '}',
      ].join('\n'),
    },
  }];
  const dependencies: Pick<PrepareForegroundAgentRuntimeAdmissionDependencies,
    'activateSessionPurposeBindings' | 'resolveExternalAgentSessionPurposeBindingSnapshot'> = {
    activateSessionPurposeBindings: owner.activateSessionPurposeBindings,
    resolveExternalAgentSessionPurposeBindingSnapshot: async ({ authorizedPurposes, signal }) => (
      await owner.resolveCurrentSessionPurposeBindingSnapshot({ authorizedPurposes, signal })
    ),
  };
  return {
    plugins, owner, store, purpose, binding, dependencies,
    requestFor(registry: ResolvedExecutablePluginRuntimeRegistry) {
      const contribution = [...registry.contributes.agentDefinitionsById.values()].find(candidate => (
        candidate.identity?.pluginId === pluginId && candidate.identity.localId === localId
      ));
      if (!contribution) throw new Error('External Agent was not admitted into the canonical catalog');
      return { agentId: contribution.id, backendTarget: { kind: 'backend' as const, backendId: contribution.id } };
    },
  };
}
