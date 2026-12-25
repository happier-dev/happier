import axios from 'axios';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  accountSettingsParse,
  formatSavedSecretCatalogReferenceV1,
  sealSavedSecretResourceStoredContentV1,
  type ActionExecutorDeps,
} from '@happier-dev/protocol';
import type { ConnectedAccountDirectExportProjectionV1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import {
  NO_TEAM_CAPABILITIES_V1,
  TeamCredentialResourcePageV1Schema,
  TeamCredentialResourceSummaryV1Schema,
  TeamsPageV1Schema,
  type TeamCredentialResourceSummaryV1,
} from '@happier-dev/protocol/teams';
import type { TeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { createConnectedAccountTeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { logger } from '@/utils/logger';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { refreshSavedSecretCatalogForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';

// Stored credentials are a disk boundary; every other test keeps the real reader.
const persistenceMocks = vi.hoisted(() => ({ readStoredCredentials: vi.fn() }));
vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  persistenceMocks.readStoredCredentials.mockImplementation(actual.readStoredCredentials);
  return { ...actual, readStoredCredentials: persistenceMocks.readStoredCredentials };
});

vi.mock('./teamCredentialDirectMaterialHttp', () => ({
  fetchTeamCredentialDirectMaterialCensus: vi.fn(async () => ({ recipients: [], nextCursor: null })),
  fetchTeamCredentialDirectMaterialPreparation: vi.fn(),
  upsertTeamCredentialDirectMaterial: vi.fn(),
  withdrawTeamCredentialDirectMaterial: vi.fn(async () => ({})),
}));

import { createDaemonTeamCredentialDirectMaterialReconciler, subscribeTeamCredentialDirectMaterialSourceChanges } from './daemonTeamCredentialDirectMaterialReconciler';
import {
  beginActiveConnectedAccountCatalogRefresh,
  beginActiveProviderConnectionsCatalogRefresh,
  beginActiveSavedSecretCatalogRefresh,
  clearActiveAccountSettingsSnapshot,
  commitActiveAcpCatalog,
  commitActiveNotificationChannelCatalog,
  commitActiveProviderConnectionsCatalog,
  commitActiveSavedSecretCatalog,
  getActiveAccountSettingsSnapshotLifetimeToken,
  getActiveAccountSettingsSnapshot,
  notifyActiveAccountConnectedServicesProjection,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { serializeModelVisibilityRefV1 } from '@happier-dev/protocol/providers/selection/v1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ConnectedAccountCatalogRecordV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
  fetchTeamCredentialDirectMaterialCensus,
  fetchTeamCredentialDirectMaterialPreparation,
  withdrawTeamCredentialDirectMaterial,
} from './teamCredentialDirectMaterialHttp';
import { commitActiveConnectedAccountCatalog } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';

const ACCOUNT_ID = 'custodian';

it.each(['connection', 'account-grant', 'machine-grant', 'binding', 'gateway'] as const)(
  'publishes exactly one material wake for a %s change', change => {
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: 'pc_a', source: { kind: 'contribution', contributionKey: 'plugin/p' },
        deployment: { kind: change === 'gateway' ? 'managedLocal' : 'external' },
        role: 'default', displayName: 'A', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1 }] });
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'source-account', settings: accountSettingsParse({}),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], providerConnectionsCatalog: { status: 'ready', revision: 1, catalog } });
    const wake = vi.fn();
    const unsubscribe = subscribeTeamCredentialDirectMaterialSourceChanges(wake);
    try {
      const next = ProviderConnectionsCatalogV1Schema.parse({ ...catalog,
        ...(change === 'connection' ? { connections: [] } : {}),
        ...(change === 'account-grant' ? { accountGrants: [{ v: 1, connectionId: 'pc_a', connectionSecurityFingerprint: 'security', confirmedAt: 1 }] } : {}),
        ...(change === 'machine-grant' ? { machineGrants: [{ v: 1, connectionId: 'pc_a', machineId: 'machine',
          connectionSecurityFingerprint: 'security', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }] } : {}),
        ...(change === 'binding' ? { secretBindingsByConnectionId: { pc_a: { account: { apiKey: 'secret' } } } } : {}),
        ...(change === 'gateway' ? { connections: catalog.connections.map(connection => ({ ...connection,
          deployment: { kind: 'managedLocal' },
          gatewayPlacement: { kind: 'machine', machineId: 'gateway' } })) } : {}),
      });
      commitActiveProviderConnectionsCatalog({ scopeKey: 'source-account', lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog: { status: 'ready', revision: 2, catalog: next } });
      expect(wake).toHaveBeenCalledTimes(1);
      expect(wake.mock.calls[0]?.[2].predicates).toEqual(['provider-catalog-authority']);
    } finally { unsubscribe(); resetActiveAccountSettingsSnapshotForTests(); }
  },
);

// Both page shapes are built through their own released schemas, so a fixture
// the reconciler's parser would reject fails here instead of silently
// producing an empty resource list.
const teamsPage = TeamsPageV1Schema.parse({
  items: [{
    id: 'team',
    name: 'Team',
    description: null,
    logo: null,
    archivedAt: null,
    recovery: null,
    policy: {
      v: 1,
      sessionCreationPolicy: 'private_default',
      externalSharingPolicy: 'allowed',
      defaultSessionHistoryAccess: 'from_membership',
      admissionMode: 'invite_only',
      authenticationPolicy: null,
      authenticationPolicyStatus: 'available',
    },
    viewerRole: 'member',
    capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
    admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
    counts: null,
  }],
  nextCursor: null,
});

function summary(input: Readonly<{ id: string; custodianAccountId?: string }>): TeamCredentialResourceSummaryV1 {
  return TeamCredentialResourceSummaryV1Schema.parse({
    id: input.id,
    teamId: 'team',
    custodianAccountId: input.custodianAccountId ?? ACCOUNT_ID,
    sourceOwnerDisplayName: null,
    displayName: { content: { t: 'plain', v: input.id }, recipientEnvelope: null },
    enabled: true,
    revision: 1,
    deliveryPolicy: { preferredAllowedModes: ['direct'] },
    sessionUsePolicy: 'personal_allowed',
    source: {
      v: 1,
      kind: 'provider_connection',
      connectionId: 'pc_source',
      connectionSecurityFingerprint: 'connection-security:v1:test',
      credentialSlotId: 'apiKey',
    },
    sourcePresentation: {
      kind: 'provider',
      provider: { identity: { pluginId: 'provider.test', localId: 'test' }, definitionRevision: 1 },
    },
    directExportSupport: 'supported',
    activeUsageLimitCount: 0,
    requestPolicy: null,
    brokerPlacement: null,
    allMembersAllowedRoutes: ['direct'],
    groupGrants: [],
    memberGrants: [],
    readiness: { kind: 'available' },
    recoveryAction: null,
    brokerPresentation: {
      selectedTarget: null,
      eligibleTargets: [],
      selectedPool: null,
      eligiblePools: [],
    },
    capabilities: {
      manageAudience: false,
      managePolicy: false,
      manageLimits: false,
      updateBrokerPlacement: false,
      narrowDisclosure: false,
      widenDisclosure: false,
      refreshDirectMaterial: false,
      disable: false,
      enable: false,
      delete: false,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

const sourceSnapshot = {
  currentness: {
    sourceMember: { kind: 'provider_credential_slot', connectionId: 'pc_source', credentialSlotId: 'apiKey' },
    sourceVersion: 'source-v1',
    isCurrent: async () => true,
  },
  material: {
    kind: 'provider_api_key',
    value: 'source-secret',
    runtimeBinding: {
      provider: { identity: { pluginId: 'provider.test', localId: 'test' }, definitionRevision: 1 },
      endpoints: [{
        endpointTemplateId: 'responses',
        normalizedUrl: 'https://api.example.test/v1',
        protocol: 'openai-responses',
        publicHeaders: {},
        credentialTransport: {
          id: 'api-key', protocols: ['openai-responses'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
        },
      }],
    },
  },
} as unknown as TeamCredentialSourceSnapshot;

function reconciler(homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>) {
  return createDaemonTeamCredentialDirectMaterialReconciler({
    shareAdmission: plainShareAdmission(), token: 'token',
    accountId: ACCOUNT_ID,
    homeDomainAction,
    establishedRuntimeOwner: { readMaterialSnapshot: vi.fn() },
    listAccounts: vi.fn(async () => ({ accounts: [] })),
    readGroup: vi.fn(async () => null),
    resolveProviderSource: vi.fn(async () => sourceSnapshot),
  });
}

describe('daemon Team credential direct-material reconciler', () => {
  beforeEach(() => { vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockReset(); });

  it.each(['account', 'pool'] as const)('reads only the custodian %s across 101 Teams and 351 resources, preserving withdrawal and recovery', async kind => {
    const admitted = await createAdmittedPluginRuntimeFixture();
    try {
      const teams = Array.from({ length: 101 }, (_, index) => ({ ...teamsPage.items[0]!, id: `team-${index}` }));
      const account = { service: { pluginId: 'happier.voice.openai', localId: 'openai' }, accountId: 'source-account' };
      const source = { v: 1 as const, kind: 'connected_account' as const,
        target: { kind: 'account' as const, account }, credentialIncarnation: 'incarnation' };
      let credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
      let exportProjection: ConnectedAccountDirectExportProjectionV1 | undefined;
      let sourceReads = 0;
      const establishedRuntimeOwner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
        reloadController: admitted.controller, credentials: { token: 'synthetic', encryption: null },
        getAccountEncryptionMode: async () => 'plain',
        // The qualified credential HTTP reader and configuration persistence are
        // boundaries. Admission, opening and currentness stay with their real owner.
        readCredential: async () => { sourceReads++; return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: account, revisionSemantics: 'revisioned', credentialRevision, authenticationModeId: 'api-key', configurationRevision: null,
          ...(exportProjection ? { exportProjection } : {}),
          content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
            payload: { v: 1, values: { token: 'synthetic' } }, randomBytes: length => new Uint8Array(length) }), metadata: { scopes: [] },
        }); },
        mutateCredentialHealth: async input => {
          if (input.patch.expectedCredentialRevision === null) throw new Error('Expected a revisioned credential');
          exportProjection = 'exportProjection' in input.patch ? input.patch.exportProjection : undefined;
          return { success: true, credentialRevision: input.patch.expectedCredentialRevision, configurationRevision: null };
        },
        configuration: { read: async () => null, secrets: { admit: async () => undefined, has: async () => false, read: async () => null } },
      });
      const material = await establishedRuntimeOwner.readMaterialSnapshot({ account });
      const snapshot = createConnectedAccountTeamCredentialSourceSnapshot({ source, material,
        authenticationKind: 'manual', isPersistedSourceCurrent: () => true })!;
      const group = QualifiedConnectedAccountGroupV4Schema.parse({
        v: 1, ref: { service: account.service, groupId: 'shared-pool' }, incarnation: 'pool-incarnation',
        displayName: 'Shared pool', policy: { v: 2, autoSwitch: false, preTurnProbeMode: 'when_stale' },
        activeConnectedAccountId: account.accountId, generation: 1, runtimeStateRevision: 0,
        state: {}, createdAt: 1, updatedAt: 1,
        members: [
          { v: 1, connectedAccountId: account.accountId, priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 },
          { v: 1, memberKey: 'borrowed-share', teamCredential: { teamId: 'upstream-team', resourceId: 'upstream-share' },
            priority: 2, enabled: true, state: {}, createdAt: 1, updatedAt: 1 },
        ],
      });
      const readGroup = vi.fn(async () => group);
      const resourceSource = kind === 'account' ? source : {
        v: 1, kind: 'connected_pool', target: { kind: 'group', ...group.ref }, poolIncarnation: group.incarnation,
      };
      let owned = TeamCredentialResourceSummaryV1Schema.parse({ ...summary({ id: 'owned' }), teamId: 'team-100', source: resourceSource,
        sourcePresentation: { kind: 'connected_service', service: account.service } });
      const unrelated = Array.from({ length: 350 }, (_, index) => TeamCredentialResourceSummaryV1Schema.parse({
        ...summary({ id: `foreign-${index}`, custodianAccountId: 'other-custodian' }), teamId: `team-${index % teams.length}`,
      }));
      let reads = 0;
      sourceReads = 0;
      let connected = true;
      const homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']> = async request => {
        reads++;
        const input = request.input;
        const cursor = input && typeof input === 'object' && 'cursor' in input ? Number(input.cursor ?? 0) : 0;
        if (request.actionId === 'teams.list') return TeamsPageV1Schema.parse({
          items: teams.slice(cursor, cursor + 100), nextCursor: cursor + 100 < teams.length ? String(cursor + 100) : null,
        });
        const selected = input && typeof input === 'object' && 'scope' in input && input.scope === 'custodian'
          ? (owned.custodianAccountId === ACCOUNT_ID ? [owned] : [])
          : [...unrelated, owned].filter(row => input && typeof input === 'object' && 'teamId' in input && row.teamId === input.teamId);
        return TeamCredentialResourcePageV1Schema.parse({ resources: selected.slice(cursor, cursor + 50),
          nextCursor: cursor + 50 < selected.length ? String(cursor + 50) : null,
          viewer: { manageCredentials: false, offerOwnCredential: true } });
      };
      const owner = createDaemonTeamCredentialDirectMaterialReconciler({ shareAdmission: plainShareAdmission(), token: 'synthetic', accountId: ACCOUNT_ID,
        homeDomainAction, establishedRuntimeOwner,
        listAccounts: async () => ({ accounts: connected ? [{ revisionSemantics: 'revisioned', credentialRevision,
          ref: account, status: 'connected', authenticationModeId: 'api-key', configurationReady: true, configurationRevision: null, scopes: [] }] : [] }),
        readGroup, resolveProviderSource: async () => null,
      });
      vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockResolvedValue({
        homeServerIdentityId: 'home', teamId: owned.teamId, resourceId: owned.id, resourceRevision: owned.revision,
        source: owned.source!, sourceMember: snapshot.currentness.sourceMember,
        sourceCredentialIncarnation: 'incarnation', publishedSourceVersion: snapshot.currentness.sourceVersion, recipients: [], nextCursor: null,
      });
      vi.mocked(withdrawTeamCredentialDirectMaterial).mockClear();
      await expect(owner.reconcile('startup')).resolves.toMatchObject({ failures: [] });
      expect(reads).toBe(1);
      expect(readGroup).toHaveBeenCalledTimes(kind === 'pool' ? 1 : 0);
      const initialSourceReads = sourceReads;
      expect(initialSourceReads).toBeGreaterThan(0);
      connected = false;
      expect(await owner.reconcile('source-snapshot')).toMatchObject({ failures: [{ reason: 'source_unavailable' }] });
      expect(reads).toBe(2);
      expect(withdrawTeamCredentialDirectMaterial).toHaveBeenCalledOnce();
      connected = true;
      credentialRevision = `csr_${'x'.repeat(22)}`;
      expect(await owner.reconcile('account-reconnect')).toMatchObject({ failures: [] });
      expect(reads).toBe(3);
      expect(sourceReads).toBeGreaterThan(initialSourceReads);
      const recoveredSourceReads = sourceReads;
      owned = { ...owned, custodianAccountId: 'new-custodian' };
      expect(await owner.reconcile('account-changes')).toMatchObject({ failures: [] });
      expect(reads).toBe(4);
      expect(sourceReads).toBe(recoveredSourceReads);
      expect(readGroup).toHaveBeenCalledTimes(kind === 'pool' ? 3 : 0);
    } finally { await admitted.dispose(); }
  });

  it('does no resource or account reads for 25 unrelated and cleanup-only publications across 20 resources and 5 sources', async () => {
    resetActiveAccountSettingsSnapshotForTests();
    const resources = Array.from({ length: 20 }, (_, index) => TeamCredentialResourceSummaryV1Schema.parse({
      ...summary({ id: `resource-${index}` }),
      source: {
        v: 1, kind: 'connected_account', credentialIncarnation: 'incarnation',
        target: { kind: 'account', account: {
          service: { pluginId: 'service.test', localId: `source-${index % 5}` }, accountId: 'account',
        } },
      },
    }));
    const homeDomainAction = vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async request => {
      if (request.actionId === 'teams.list') return teamsPage;
      return TeamCredentialResourcePageV1Schema.parse({
        resources, viewer: { manageCredentials: false, offerOwnCredential: true }, nextCursor: null,
      });
    });
    const listAccounts = vi.fn(async (_service: { pluginId: string; localId: string }) => ({ accounts: [] }));
    let observerCurrent = true;
    const passLog = vi.spyOn(logger, 'debug');
    const passRecords = () => passLog.mock.calls.filter(([message]) => message === '[DAEMON RUN] Team credential direct-material pass');
    const owner = createDaemonTeamCredentialDirectMaterialReconciler({
      shareAdmission: plainShareAdmission(), token: 'token', accountId: ACCOUNT_ID, homeDomainAction, listAccounts,
      isAccountChangesObserverCurrent: () => observerCurrent,
      // Unavailable accounts must never reach material admission; the real
      // reconciliation path below stops at the HTTP account-list boundary.
      establishedRuntimeOwner: { readMaterialSnapshot: async () => { throw new Error('Unexpected material read'); } },
      readGroup: async () => null,
      resolveProviderSource: async () => null,
    });
    vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockImplementation(async request => {
      const resource = resources.find(candidate => candidate.id === request.resourceId)!;
      const source = resource.source;
      if (source?.kind !== 'connected_account') throw new Error('Unexpected source');
      return {
        homeServerIdentityId: 'home', teamId: 'team', resourceId: resource.id, resourceRevision: 1,
        source, sourceMember: { kind: 'connected_account', service: source.target.account.service, connectedAccountId: 'account' },
        sourceCredentialIncarnation: 'incarnation', publishedSourceVersion: null, recipients: [], nextCursor: null,
      };
    });
    const providerCatalog = { status: 'ready' as const, revision: 1, catalog: ProviderConnectionsCatalogV1Schema.parse({
      ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: 'pc_a', source: { kind: 'contribution', contributionKey: 'plugin/p' },
        role: 'default', displayName: 'A', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1 }],
    }) };
    const configurationCatalog = { status: 'ready' as const, revision: 1,
      record: ConnectedAccountCatalogRecordV1Schema.parse({ key: 'configurations', value: { v: 1, entries: [] } }) };
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'source-account',
      settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      savedSecretResources: [], savedSecretCatalogState: 'ready',
      providerConnectionsCatalog: providerCatalog, connectedConfigurationCatalog: configurationCatalog });
    const incumbent = { scopeKey: 'source-account', lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
    const passes: Promise<unknown>[] = [];
    const sourceChanges = vi.fn();
    const unsubscribe = subscribeTeamCredentialDirectMaterialSourceChanges((...args) => {
      sourceChanges(...args);
      passes.push(owner.reconcile('source-snapshot', args[2]));
    });
    try {
      // Establish that the fixture actually reaches every owned source.
      await owner.reconcile('startup');
      // C1-02 count RED/GREEN:101 Teams/351 resources,103 Home reads→1; real source changes below still reconcile.
      expect(homeDomainAction).toHaveBeenCalledTimes(1);
      expect(listAccounts).toHaveBeenCalledTimes(5);
      expect(passRecords()).toEqual([['[DAEMON RUN] Team credential direct-material pass', {
        wakeReason: 'startup', observerCurrent: true, selectedServiceCount: 5,
        failureReasons: ['source_unavailable'],
        readsIssued: { teamPages: 0, resourcePages: 1, qualifiedAccountLists: 5,
          qualifiedGroupReads: 0, preparationPages: 20, censusPages: 0 },
      }]]);
      homeDomainAction.mockClear(); listAccounts.mockClear();
      for (let index = 0; index < 25; index++) {
        // Projection-only notices must not publish in-flight withdrawals or
        // turn an unchanged reobservation into another source-authority change.
        beginActiveProviderConnectionsCatalogRefresh(incumbent);
        notifyActiveAccountConnectedServicesProjection(incumbent.scopeKey);
        expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog?.status).toBe('loading');
        commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: structuredClone(providerCatalog) });
        beginActiveConnectedAccountCatalogRefresh({ ...incumbent, key: 'configurations' });
        notifyActiveAccountConnectedServicesProjection(incumbent.scopeKey);
        expect(getActiveAccountSettingsSnapshot()?.connectedConfigurationCatalog?.status).toBe('loading');
        commitActiveConnectedAccountCatalog({ ...incumbent, key: 'configurations', catalog: structuredClone(configurationCatalog) });
        beginActiveSavedSecretCatalogRefresh(incumbent);
        notifyActiveAccountConnectedServicesProjection(incumbent.scopeKey);
        expect(getActiveAccountSettingsSnapshot()?.savedSecretCatalogState).toBe('temporarily_unavailable');
        commitActiveSavedSecretCatalog({ ...incumbent, resources: [], state: 'ready' });
        commitActiveNotificationChannelCatalog({ ...incumbent, catalog: { status: 'ready', revision: index, channels: [], diagnostics: [] } });
        commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: { ...providerCatalog,
          cleanup: { status: 'cleanup-pending', reason: `maintenance-${index}` } } });
        commitActiveConnectedAccountCatalog({ ...incumbent, key: 'configurations', catalog: { ...configurationCatalog,
          cleanup: index % 2 ? { status: 'complete' } : { status: 'cleanup-pending', reason: 'history-incomplete' } } });
        // An independent catalog can settle while material admission is
        // withdrawn in other facets. Its publication must not expose those
        // transient withdrawals as credential changes.
        beginActiveProviderConnectionsCatalogRefresh(incumbent);
        beginActiveConnectedAccountCatalogRefresh({ ...incumbent, key: 'configurations' });
        beginActiveSavedSecretCatalogRefresh(incumbent);
        commitActiveNotificationChannelCatalog({ ...incumbent, catalog: {
          status: 'ready', revision: 100 + index, channels: [], diagnostics: [],
        } });
        expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog?.status).toBe('loading');
        expect(getActiveAccountSettingsSnapshot()?.connectedConfigurationCatalog?.status).toBe('loading');
        expect(getActiveAccountSettingsSnapshot()?.savedSecretCatalogState).toBe('temporarily_unavailable');
        commitActiveAcpCatalog({ ...incumbent, catalog: {
          status: 'ready', revision: index + 1, record: { v: 1, definitions: [] },
        } });
        commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: structuredClone(providerCatalog) });
        commitActiveConnectedAccountCatalog({ ...incumbent, key: 'configurations', catalog: structuredClone(configurationCatalog) });
        commitActiveSavedSecretCatalog({ ...incumbent, resources: [], state: 'ready' });
      }
      await Promise.all(passes);
      expect(homeDomainAction).toHaveBeenCalledTimes(0);
      expect(listAccounts).toHaveBeenCalledTimes(0);
      expect(passRecords()).toHaveLength(1);

      for (let index = 0; index < 25; index++) {
        commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: { ...providerCatalog, revision: index + 2,
          catalog: ProviderConnectionsCatalogV1Schema.parse({ ...providerCatalog.catalog,
            modelPickerVisibilityByConnectionId: { pc_a: index % 2 === 0 },
            modelVisibilityByRef: { [serializeModelVisibilityRefV1({ scope: 'allAgents', providerConnectionId: ProviderConnectionIdSchema.parse('pc_a'), modelId: 'listed' })]: 'hidden' },
            manualModelsByConnectionId: { pc_a: [{ id: `manual-${index}`, addedAt: 1 }] },
            experimentalBindingConfirmations: [{ v: 1, connectionId: 'pc_a', agentTargetKey: 'agent:codex',
              modelId: null, compatibilityFingerprint: 'test', confirmedAt: index }],
          }) } });
      }
      await Promise.all(passes);
      expect(homeDomainAction).toHaveBeenCalledTimes(0);
      expect(listAccounts).toHaveBeenCalledTimes(0);
      expect(passRecords()).toHaveLength(1);

      commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: { ...providerCatalog, revision: 27,
        catalog: { ...providerCatalog.catalog, secretBindingsByConnectionId: { [ProviderConnectionIdSchema.parse('pc_a')]: { account: { apiKey: 'secret' } } } } } });
      await Promise.all(passes);
      expect(homeDomainAction).toHaveBeenCalledTimes(1);
      expect(listAccounts).toHaveBeenCalledTimes(5);
      expect(sourceChanges.mock.calls.at(-1)?.[2]).toEqual({
        predicates: ['provider-catalog-authority'],
        previousRevisions: { settings: 1, providerCatalog: 26, connectedConfiguration: 1, accountLifetime: incumbent.lifetimeToken },
        nextRevisions: { settings: 1, providerCatalog: 27, connectedConfiguration: 1, accountLifetime: incumbent.lifetimeToken },
      });
      expect(passRecords().at(-1)?.[1]).toEqual({
        wakeReason: 'source-snapshot', observerCurrent: true, selectedServiceCount: 5,
        failureReasons: ['source_unavailable'],
        ...sourceChanges.mock.calls.at(-1)?.[2],
        readsIssued: { teamPages: 0, resourcePages: 1, qualifiedAccountLists: 5,
          qualifiedGroupReads: 0, preparationPages: 20, censusPages: 0 },
      });
      commitActiveConnectedAccountCatalog({ ...incumbent, key: 'configurations', catalog: { ...configurationCatalog, revision: 2 } });
      await Promise.all(passes);
      expect(homeDomainAction).toHaveBeenCalledTimes(2);
      expect(listAccounts).toHaveBeenCalledTimes(10);
      expect(sourceChanges.mock.calls.at(-1)?.[2].predicates).toEqual(['connected-configuration-revision']);
      commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: { status: 'unavailable', reason: 'forbidden' } });
      await Promise.all(passes);
      expect(homeDomainAction).toHaveBeenCalledTimes(3);
      expect(listAccounts).toHaveBeenCalledTimes(15);

      // One refused service read must not be repeated for each resource in a
      // pass, and must be attempted afresh by the next reconciliation.
      listAccounts.mockRejectedValue(new Error('service unavailable'));
      observerCurrent = false;
      const refused = await owner.reconcile('account-changes');
      expect(refused.failures).toHaveLength(20);
      expect(listAccounts).toHaveBeenCalledTimes(20);
      expect(passRecords().at(-1)?.[1]).toEqual({
        wakeReason: 'account-changes', observerCurrent: false, selectedServiceCount: 5,
        failureReasons: ['source_unavailable'],
        accountInvalidationReason: 'changes',
        readsIssued: { teamPages: 0, resourcePages: 1, qualifiedAccountLists: 5,
          qualifiedGroupReads: 0, preparationPages: 20, censusPages: 0 },
      });
      listAccounts.mockResolvedValue({ accounts: [] });
      await owner.reconcile();
      expect(listAccounts).toHaveBeenCalledTimes(25);
      expect(passRecords()).toHaveLength(6);
      listAccounts.mockImplementation(async service => {
        if (service.localId === 'source-0') throw new Error('service unavailable');
        return { accounts: [] };
      });
      await owner.reconcile();
      expect(listAccounts).toHaveBeenCalledTimes(30);
      expect(passRecords()).toHaveLength(7);
      expect(passRecords().at(-1)?.[1]).toMatchObject({
        selectedServiceCount: 5, readsIssued: { qualifiedAccountLists: 5 },
      });
      // A failed administration read is still one attributed pass; no payload
      // or error detail may leak into this bounded cost record.
      homeDomainAction.mockRejectedValueOnce(new Error('private transport detail'));
      await expect(owner.reconcile('account-reconnect')).rejects.toMatchObject({ code: 'provider_catalog_unavailable', phase: 'resource_catalog' });
      expect(passRecords()).toHaveLength(8);
      expect(passRecords().at(-1)?.[1]).toEqual({
        wakeReason: 'account-reconnect', observerCurrent: false, selectedServiceCount: 0,
        accountInvalidationReason: 'reconnect',
        readsIssued: { teamPages: 0, resourcePages: 1, qualifiedAccountLists: 0,
          qualifiedGroupReads: 0, preparationPages: 0, censusPages: 0 },
      });
    } finally {
      unsubscribe();
      await Promise.all(passes);
      resetActiveAccountSettingsSnapshotForTests();
      passLog.mockRestore();
    }
  });

  it('attributes every fired source predicate with payload-free revisions and Account retirement', () => {
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'private-scope',
      settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      savedSecretResources: [], savedSecretCatalogState: 'ready',
      providerConnectionsCatalog: { status: 'ready', revision: 3, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
      connectedConfigurationCatalog: { status: 'ready', revision: 4,
        record: ConnectedAccountCatalogRecordV1Schema.parse({ key: 'configurations', value: { v: 1, entries: [] } }) },
    });
    const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
    const listener = vi.fn();
    const wakes = () => listener.mock.calls.map(args => args[2]);
    const unsubscribe = subscribeTeamCredentialDirectMaterialSourceChanges(listener);
    try {
      setActiveAccountSettingsSnapshot({ source: 'cache', scopeKey: 'other-private-scope',
        settings: accountSettingsParse({ secrets: [{ id: 'private-id', name: 'private-name', kind: 'token',
          encryptedValue: { _isSecretValue: true, value: 'private-value' }, createdAt: 1, updatedAt: 1 }] }),
        settingsVersion: 2, loadedAtMs: 2, settingsSecretsReadKeys: [new Uint8Array([9])],
        savedSecretResources: [], savedSecretCatalogState: 'temporarily_unavailable',
        providerConnectionsCatalog: { status: 'unavailable', reason: 'forbidden' },
        connectedConfigurationCatalog: { status: 'unavailable', reason: 'forbidden' },
      });
      expect(wakes()).toEqual([{
        predicates: ['provider-catalog-authority', 'connected-configuration-revision', 'connected-configuration-content',
          'saved-secret-resources', 'saved-secret-state', 'secrets', 'read-keys', 'source', 'scope', 'account-lifetime'],
        previousRevisions: { settings: 1, providerCatalog: 3, connectedConfiguration: 4, accountLifetime: lifetime },
        nextRevisions: { settings: 2, providerCatalog: null, connectedConfiguration: null, accountLifetime: lifetime + 1 },
      }]);
      // Availability/content can change independently of a numeric row revision.
      commitActiveConnectedAccountCatalog({ scopeKey: 'other-private-scope',
        lifetimeToken: lifetime + 1, key: 'configurations', catalog: { status: 'unavailable', reason: 'unreachable' } });
      expect(wakes().at(-1)?.predicates).toEqual(['connected-configuration-content']);
      clearActiveAccountSettingsSnapshot();
      expect(wakes().at(-1)).toMatchObject({ predicates: expect.arrayContaining(['account-lifetime']),
        previousRevisions: { accountLifetime: lifetime + 1 },
        nextRevisions: { settings: null, providerCatalog: null, connectedConfiguration: null, accountLifetime: null },
      });
    } finally {
      unsubscribe();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('wakes for source authority and Account lifetime changes without reconciling unrelated catalog publications', () => {
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'source-account',
    });
    const observed: string[] = [];
    const unsubscribe = subscribeTeamCredentialDirectMaterialSourceChanges((_previous, next) => {
      observed.push(next === null ? 'account-cleared' : next.savedSecretCatalogState ?? 'provider-authority');
    });
    const incumbent = { scopeKey: 'source-account', lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
    const providerCatalog = { status: 'ready' as const, revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 };
    try {
      commitActiveNotificationChannelCatalog({ ...incumbent, catalog: { status: 'ready', revision: 1, channels: [], diagnostics: [] } });
      expect(observed).toEqual([]);
      commitActiveProviderConnectionsCatalog({ ...incumbent, catalog: providerCatalog });
      expect(observed).toEqual(['provider-authority']);
      commitActiveNotificationChannelCatalog({ ...incumbent, catalog: { status: 'ready', revision: 2, channels: [], diagnostics: [] } });
      expect(observed).toEqual(['provider-authority']);
      setActiveAccountSettingsSnapshot({
        ...getActiveAccountSettingsSnapshot()!,
        settings: accountSettingsParse({ analyticsOptOut: true }),
        settingsVersion: 2,
      });
      expect(observed).toEqual(['provider-authority']);
      commitActiveSavedSecretCatalog({ ...incumbent, resources: [], state: 'temporarily_unavailable' });
      expect(observed).toEqual(['provider-authority', 'temporarily_unavailable']);
      clearActiveAccountSettingsSnapshot();
      expect(observed).toEqual(['provider-authority', 'temporarily_unavailable', 'account-cleared']);
    } finally {
      unsubscribe();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  // Qualification can empty a candidate page without ending its keyset.
  it('drains every custodian page, including an empty intermediate page', async () => {
    const owned = summary({ id: 'owned-on-page-two' });
    const homeDomainAction = vi.fn(async (request: Readonly<{ actionId: string; input?: unknown }>) => {
      if (request.actionId === 'teams.list') return { ...teamsPage, retiredPageField: true,
        items: teamsPage.items.map(team => ({ ...team, retiredTeamField: true })) };
      const input = request.input as Readonly<{ cursor?: string | null; filter?: string; scope?: string }>;
      // The Home's default administration read probes broker readiness. Direct
      // preparation must use its existing delivery filter on every page.
      expect(input.filter).toBe('direct');
      expect(input.scope).toBe('custodian');
      expect(input).toMatchObject({ projection: 'sources' });
      const page = TeamCredentialResourcePageV1Schema.parse(input?.cursor === 'page-two'
        ? {
          resources: [],
          directSources: [{ id: owned.id, teamId: owned.teamId, source: owned.source }],
          viewer: { manageCredentials: false, offerOwnCredential: true },
          nextCursor: null,
        }
        : {
          resources: [],
          directSources: [],
          viewer: { manageCredentials: false, offerOwnCredential: true },
          nextCursor: 'page-two',
        });
      return { ...page, retiredPageField: true,
        resources: page.resources.map(resource => ({ ...resource, retiredResourceField: true })) };
    }) as unknown as NonNullable<ActionExecutorDeps['homeDomainAction']>;
    vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockResolvedValue({
      homeServerIdentityId: 'home',
      teamId: 'team',
      resourceId: owned.id,
      resourceRevision: 1,
      source: owned.source!,
      sourceMember: { kind: 'provider_credential_slot', connectionId: 'pc_source', credentialSlotId: 'apiKey' },
      sourceCredentialIncarnation: null,
      publishedSourceVersion: null,
      recipients: [],
      nextCursor: null,
    } as never);

    vi.mocked(fetchTeamCredentialDirectMaterialCensus).mockClear().mockResolvedValueOnce({
      recipients: [{ readiness: 'preparing' }], nextCursor: null,
    } as never);
    await expect(reconciler(homeDomainAction).reconcile()).resolves.toMatchObject({ prepared: 0, remaining: 1, failures: [] });
    expect(fetchTeamCredentialDirectMaterialCensus).toHaveBeenCalledTimes(1);

    expect(fetchTeamCredentialDirectMaterialPreparation).toHaveBeenCalledTimes(1);
    expect(fetchTeamCredentialDirectMaterialPreparation).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: owned.id }),
    );
  });
});

describe('daemon Team credential direct-material wake economy', () => {
  const providerResource = (suffix: string) => TeamCredentialResourceSummaryV1Schema.parse({
    ...summary({ id: `resource-${suffix}` }),
    source: { v: 1, kind: 'provider_connection', connectionId: `pc_${suffix}`,
      connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: 'apiKey' },
  });
  const pageFor = (resources: readonly TeamCredentialResourceSummaryV1[]) =>
    vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async () => TeamCredentialResourcePageV1Schema.parse({
      resources, viewer: { manageCredentials: false, offerOwnCredential: true }, nextCursor: null,
    }));
  const preparationFor = (resources: readonly TeamCredentialResourceSummaryV1[]) => {
    vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockImplementation(async request => {
      const resource = resources.find(candidate => candidate.id === request.resourceId)!;
      const source = resource.source;
      if (source?.kind !== 'provider_connection') throw new Error('Unexpected source');
      return { homeServerIdentityId: 'home', teamId: 'team', resourceId: resource.id, resourceRevision: 1, source,
        sourceMember: { kind: 'provider_credential_slot', connectionId: source.connectionId, credentialSlotId: 'apiKey' },
        sourceCredentialIncarnation: null, publishedSourceVersion: null, recipients: [], nextCursor: null };
    });
  };
  const passRecords = (log: MockInstance<typeof logger.debug>) => log.mock.calls
    .filter(([message]) => message === '[DAEMON RUN] Team credential direct-material pass');

  beforeEach(() => { vi.mocked(fetchTeamCredentialDirectMaterialPreparation).mockReset(); });

  it('runs one pass per source wake while that pass admits several Saved Secret batches concurrently', async () => {
    resetActiveAccountSettingsSnapshotForTests();
    const token = 'wake-economy-token';
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    const secretIds = ['secret-a', 'secret-b'];
    const values = new Map(secretIds.map(id => [id, `value-${id}`]));
    const homeRow = (resourceId: string) => ({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: resourceId, kind: 'apiKey', value: values.get(resourceId)! } }),
      entry: { ref: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId }),
        source: 'shared_resource', relationship: 'recipient', name: resourceId, kind: 'apiKey',
        ownerAccountId: 'owner-account', revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } } });
    // The Home materials route is the HTTP boundary; the catalog owner,
    // operation admission and snapshot publication below are real.
    const catalogReads = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
      const selected = (config?.params as { resourceIds?: readonly string[] } | undefined)?.resourceIds ?? secretIds;
      await new Promise(resolve => setTimeout(resolve, 1));
      return { status: 200, data: { resources: secretIds.filter(id => selected.includes(id)).map(homeRow) } };
    });
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretResources: [], savedSecretCatalogState: 'ready' });
    const resources = ['a', 'b'].map(providerResource);
    preparationFor(resources);
    const passLog = vi.spyOn(logger, 'debug');
    const owner = createDaemonTeamCredentialDirectMaterialReconciler({
      shareAdmission: plainShareAdmission(), token, accountId: ACCOUNT_ID, homeDomainAction: pageFor(resources),
      establishedRuntimeOwner: { readMaterialSnapshot: vi.fn() },
      listAccounts: async () => ({ accounts: [] }), readGroup: async () => null,
      // Provider direct preparation admits its source's Saved Secret at the
      // Home before resolving (resolveAdmittedProviderConnectionDirectSourceSnapshot).
      resolveProviderSource: async (source, signal) => {
        await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, signal,
          references: [{ ref: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource',
            id: `secret-${source.connectionId.slice('pc_'.length)}` }) }] });
        return null;
      },
    });
    const passes: Promise<unknown>[] = [];
    const drain = async () => {
      for (let settled = -1; settled < passes.length;) {
        settled = passes.length;
        await Promise.all(passes);
      }
    };
    const unsubscribe = subscribeTeamCredentialDirectMaterialSourceChanges((_previous, _next, wake) => {
      // Harness stop for the self-wake loop this test reproduces.
      if (passes.length < 10) passes.push(owner.reconcile('source-snapshot', wake).catch(() => undefined));
    });
    try {
      // One real source change: the Home grants both Saved Secrets.
      await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, refreshCatalog: true });
      await drain();
      expect(passes).toHaveLength(1);
      expect(passRecords(passLog)).toHaveLength(1);
      // One full catalog read for the change, then one selected read per source.
      expect(catalogReads).toHaveBeenCalledTimes(3);

      // A rotation found by one of the overlapping batch reads is still one
      // real change: it wakes one pass, and that pass settles unchanged.
      values.set('secret-b', 'rotated-b');
      await owner.reconcile('request');
      await drain();
      expect(passes).toHaveLength(2);
      expect(passRecords(passLog)).toHaveLength(3);
      expect(catalogReads).toHaveBeenCalledTimes(7);
      const rotated = getActiveAccountSettingsSnapshot()?.savedSecretResources?.find(row => row.resourceId === 'secret-b');
      expect(rotated?.storedContent).toEqual(homeRow('secret-b').storedContent);
    } finally {
      unsubscribe();
      await Promise.all(passes);
      catalogReads.mockRestore();
      passLog.mockRestore();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('runs at most one pass at a time and folds wakes that arrive during a pass into one trailing pass', async () => {
    const resources = ['a', 'b'].map(providerResource);
    preparationFor(resources);
    let inFlight = 0;
    let maxInFlight = 0;
    const homeDomainAction = vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight--;
      return TeamCredentialResourcePageV1Schema.parse({
        resources, viewer: { manageCredentials: false, offerOwnCredential: true }, nextCursor: null,
      });
    });
    const passLog = vi.spyOn(logger, 'debug');
    try {
      const owner = reconciler(homeDomainAction);
      const wakes = Array.from({ length: 5 }, () => owner.reconcile('source-snapshot'));
      const request = owner.reconcile('request');
      await Promise.all([...wakes, request]);
      expect(maxInFlight).toBe(1);
      expect(homeDomainAction).toHaveBeenCalledTimes(2);
      // The folded pass still owes the census its explicit request asked for.
      expect(passRecords(passLog).map(([, record]) => (record as { wakeReason: string }).wakeReason))
        .toEqual(['source-snapshot', 'request']);
      await owner.reconcile('source-snapshot');
      expect(homeDomainAction).toHaveBeenCalledTimes(3);
    } finally { passLog.mockRestore(); }
  });
});
