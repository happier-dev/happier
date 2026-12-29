import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import type { MachineCapabilitiesCacheState } from '@/hooks/server/useMachineCapabilitiesCache';

import { PluginInstallationReviewSchema } from '@happier-dev/protocol/marketplace/internal';
import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { resolvePluginDetailFacts } from '../detail/PluginDetailHeader';
import type { PluginMarketplaceCatalogEntry } from '../readPluginMarketplaceCatalog';

import {
  createPluginSettingsViews,
  filterInstalledPlugins,
  indexInstalledPluginIdsByCatalogEntry,
  projectBrowseSections,
  projectDevelopmentPluginPresentation,
  projectInstalledPluginLifecycleCapabilities,
  projectAccountInstalledPlugins,
  projectInstalledPluginPresentation,
  readDevelopmentPlugins,
  readInstalledPlugins,
  readPendingPluginChangeReview,
  readPendingPluginChangeStatus,
  readPendingPluginChanges,
  projectPluginMutationResult,
  resolvePluginDaemonOperationsAvailability,
  resolvePluginInstallTargetPrompt,
  resolvePluginReadOnlySnapshotNotice,
  resolvePluginTruthReadState,
  installedPluginVersionLabel,
  partitionInstalledPlugins,
  type DevelopmentPluginEntry,
  type InstalledPluginEntry,
} from './pluginMarketplaceModel';
import { createMachineAdministrationTargetSelectionFixture } from '@/dev/testkit/fixtures/machineAdministrationTargetSelectionFixtures';

/**
 * Built from the canonical serialized-review fixture beside the cross-process
 * schema, so these tests parse and present the exact review shape the CLI
 * daemon projects instead of a UI-local copy that can drift from it.
 */
const completeReview = createPluginInstallationReviewFixture({
  pluginId: 'example.plugin',
  displayName: 'Example',
  version: '2.0.0',
  packageIdentity: { name: '@example/plugin', version: '2.0.0' },
  publisherIdentity: {
    status: 'unverified',
    id: 'example',
    displayName: 'Example Publisher',
  },
  source: {
    kind: 'npm',
    locator: 'https://registry.example.test/example-plugin.tgz',
    integrity: 'sha512-exact',
    integrityBasis: 'expected',
  },
  updateChannel: {
    kind: 'npm',
    packageName: '@example/plugin',
    registryOrigin: 'https://registry.example.test',
    registryProfileId: 'registry_private',
    marketplaceSource: {
      id: 'marketplace:curated',
      kind: 'curated',
      sourceUrl: 'https://marketplace.example.test/catalog.json',
    },
  },
  signature: { status: 'verified', keyId: 'registry-key-1' },
  provenance: {
    status: 'retrievedUnverified',
    predicateTypes: ['https://slsa.dev/provenance/v1'],
  },
  curation: {
    status: 'approved',
    sourceId: 'marketplace:curated',
    reviewedAt: '2026-07-24T00:00:00.000Z',
    reason: 'Reviewed for the curated channel',
  },
  executableRealms: ['daemon'],
  contributions: [{ family: 'actions', count: 1 }],
  uiArtifacts: { status: 'none', contributionIds: [] },
  requiredHostAccess: [
    {
      id: 'network',
      capability: 'network',
      reason: 'Connect to the service',
      authorizationClass: 'cooperativeDisclosure',
      normalizedScope: {
        targets: [{ kind: 'fixedOrigin', origin: 'https://api.example.test' }],
      },
    },
  ],
  optionalHostAccess: [
    {
      id: 'sessions',
      capability: 'sessions',
      reason: 'Use selected sessions',
      authorizationClass: 'hostResourceSelection',
      normalizedScope: { access: ['read'] },
    },
  ],
  rawCredentialAccess: [],
  compatibility: { happier: '^0.3.0', runtimeApiVersion: 1 },
  updatePolicy: 'allowed',
});

const installed: InstalledPluginEntry = {
  pluginId: 'example.plugin',
  title: 'Example',
  description: null,
  version: '1.0.0',
  enabled: true,
  source: {
    kind: 'marketplace',
    locator: '@example/plugin',
    trustPolicy: 'prompt',
    installPolicy: 'managed_install',
  },
  install: {
    mode: 'managed_install',
    manifestVersion: '1',
  },
  compatibility: {
    status: 'compatible',
    diagnostics: [],
  },
  diagnostics: [],
};

const CHOSEN_MACHINE = createMachineAdministrationTargetSelectionFixture({ selectedMachineId: 'machine-a' });
const NO_MACHINE_CHOSEN = createMachineAdministrationTargetSelectionFixture({
  machines: [{ machineId: 'machine-a', displayName: 'Mac' }, { machineId: 'machine-b', displayName: 'Studio' }], selectedMachineId: null,
});

describe('selected plugin truth read lifecycle', () => {
  it('keeps captured daemon power last-known in a retained review', () => {
    const review = PluginInstallationReviewSchema.parse({ ...completeReview, daemonRights: {
      freshness: 'current', observation: {
        version: 1, observedAt: 1, daemonUid: 0, daemonUsername: 'root', daemonIdentity: 'root',
        rootEquivalentGroups: [], passwordlessSudoToRoot: 'denied', managedDropIn: 'absent',
        tailscaledOperator: { authorization: 'allowed' },
      },
    } });
    const parsed = readPendingPluginChangeReview({ action: 'install', pluginId: review.pluginId, change: {
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null,
      authorityExpansion: [], pendingChangeId: 'held-before-reconnect', review,
    } }, 'install', review.pluginId);
    const expected = { hostAuthority: 'unknown', lastKnownHostAuthority: 'administrator', freshness: 'stale',
      tailscaledOperator: { authorization: 'allowed', currentAuthorization: 'unknown', freshness: 'stale' } };
    expect(parsed?.authority).toMatchObject(expected);
  });

  it('keeps an online target unresolved until its fresh execution target exists', () => {
    expect(
      resolvePluginTruthReadState({
        targetOnline: true,
        hasExecutionTarget: false,
        capabilitiesLoaded: false,
        daemonAdministrationAvailable: false,
        projectionPhase: 'idle',
      }),
    ).toEqual({
      targetResolving: true,
      installedPluginsRead: false,
      pluginTruthSettled: false,
    });
  });

  it('settles no-target truth but keeps a failed enrichment independent of installed inventory', () => {
    expect(
      resolvePluginTruthReadState({
        targetOnline: false,
        hasExecutionTarget: false,
        capabilitiesLoaded: false,
        daemonAdministrationAvailable: false,
        projectionPhase: 'idle',
      }),
    ).toEqual({
      targetResolving: false,
      installedPluginsRead: true,
      pluginTruthSettled: true,
    });
    expect(
      resolvePluginTruthReadState({
        targetOnline: true,
        hasExecutionTarget: true,
        capabilitiesLoaded: true,
        daemonAdministrationAvailable: true,
        projectionPhase: 'error',
      }),
    ).toEqual({
      targetResolving: false,
      installedPluginsRead: true,
      pluginTruthSettled: false,
    });
  });
});

describe('installed plugin lifecycle capabilities', () => {
  it.each(['trusted', 'untrusted', 'revoked'] as const)('preserves %s Account installation trust while lifecycle actions stay on the administered machine', (trustState) => {
    const rows = projectAccountInstalledPlugins([installed], [
        {
          pluginId: 'elsewhere.plugin',
          installations: [
            {
              materialization: {
                serverIdentityId: 'home',
                machineId: 'machine-b',
                materializationId: 'elsewhere',
                pluginId: 'elsewhere.plugin',
                version: '2.0.0',
                sourceClass: 'registryPackage',
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState,
                observedAt: 10,
              },
              declaration: null,
              declarationState: 'preparing',
              uiDeclarationState: 'preparing',
              release: null,
              execution: {
                releaseContent: 'unknown',
                validation: { kind: 'rejected', reason: 'unknown' },
              },
            },
          ],
        },
    ]);
    expect(rows.map((row) => row.pluginId)).toEqual([
      'example.plugin',
      'elsewhere.plugin',
    ]);
    expect(rows[0]).toBe(installed);
    // A placeholder is never shown as a version.
    expect(resolvePluginDetailFacts({ ...rows[1]!, version: '0.0.0' }, null).some(fact => fact.key === 'version')).toBe(false);
    expect(resolvePluginDetailFacts(rows[1]!, null).find(fact => fact.key === 'version')?.text).toBe('2.0.0');
    const expectedTrust = trustState === 'trusted' ? 'trusted' : 'untrusted';
    expect(resolvePluginDetailFacts(rows[1]!, null).find(fact => fact.key === 'trust')?.text)
      .toBe(t(`settingsPlugins.trustPolicy.${expectedTrust}`));
    const installation = rows[1]!.accountInstallations![0]!;
    const mixed = projectAccountInstalledPlugins([], [{ pluginId: 'elsewhere.plugin', installations: [installation, { ...installation,
        materialization: { ...installation.materialization, machineId: 'machine-c',
          trustState: trustState === 'trusted' ? 'revoked' : 'trusted' } }] }]);
    expect(resolvePluginDetailFacts(mixed[0]!, null).find(fact => fact.key === 'trust')?.text)
      .toBe(t('common.unavailable'));
    // Where it came from is known from its installation; the card and the detail name it like any other.
    expect(projectInstalledPluginPresentation(rows[1]!).sourceLabel).toBe(t('settingsPlugins.rowSource.npm'));
    expect(projectInstalledPluginLifecycleCapabilities(rows[1]!)).toEqual({
      canEnable: false,
      canDisable: false,
      canRollback: false,
      canUninstall: false,
      canForgetTrust: false,
      canUpdate: false,
    });
  });
  it('names an Account installation without a declaration by its catalog Agent, never by its raw id', () => {
    const rows = projectAccountInstalledPlugins([], [
        {
          pluginId: 'happier.agent.claude',
          installations: [
            {
              materialization: {
                serverIdentityId: 'home',
                machineId: 'machine-b',
                materializationId: 'claude',
                pluginId: 'happier.agent.claude',
                version: '0.3.0',
                sourceClass: 'bundledFirstParty',
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState: 'trusted',
                observedAt: 10,
              },
              declaration: null,
              declarationState: 'preparing',
              uiDeclarationState: 'preparing',
              release: null,
              execution: {
                releaseContent: 'unknown',
                validation: { kind: 'rejected', reason: 'unknown' },
              },
            },
          ],
        },
    ]);
    expect(rows[0]?.title).not.toBe('happier.agent.claude');
    expect(rows[0]?.title.length).toBeGreaterThan(0);
  });
  it('names every bundled first-party Account installation without a declaration, including non-Agent plugins', async () => {
    const { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } =
      await import('../../../../../../cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests');
    const plugins = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.map(({ pluginId }) => {
      return {
        pluginId,
        installations: [
          {
            materialization: {
              serverIdentityId: 'home',
              machineId: 'machine-b',
              materializationId: pluginId,
              pluginId,
              version: '0.3.0',
              sourceClass: 'bundledFirstParty' as const,
              portableRelease: true,
              uiArtifacts: [],
              enabled: true,
              trustState: 'trusted' as const,
              observedAt: 10,
            },
            declaration: null,
            declarationState: 'preparing' as const,
            uiDeclarationState: 'preparing' as const,
            release: null,
            execution: {
              releaseContent: 'unknown' as const,
              validation: {
                kind: 'rejected' as const,
                reason: 'unknown' as const,
              },
            },
          },
        ],
      };
    });
    const rows = projectAccountInstalledPlugins([], plugins);
    expect(rows).toHaveLength(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.length);
    for (const row of rows) {
      expect(row.title).not.toBe(row.pluginId);
      expect(row.title.length).toBeGreaterThan(0);
      const presentation =
        BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[row.pluginId];
      expect(presentation).toBeDefined();
      expect(row.description).toBe(resolvePluginLocalizedText({
        projection: null, pluginId: row.pluginId, value: presentation?.description,
      }) || null);
    }
  });
  it('allows bundled enablement while preserving host package custody', () => {
    expect(
      projectInstalledPluginLifecycleCapabilities({
        ...installed,
        enabled: true,
        rollbackAvailability: 'available',
        source: {
          kind: 'bundled',
          locator: '@happier-dev/plugins-bundled',
          trustPolicy: 'local_trusted',
        },
      }),
    ).toEqual({
      canEnable: false,
      canDisable: true,
      canRollback: false,
      canUninstall: false,
      canForgetTrust: false,
      canUpdate: false,
    });
    const mine = { ...installed, enabled: true, rollbackAvailability: 'available',
      source: { kind: 'npm', locator: '@acme/tool', trustPolicy: 'local_trusted' } } as const;
    const offered = (rule: 'required' | 'blocked', scope?: 'account') => {
      const { canEnable, canDisable, canUninstall, canForgetTrust, canUpdate } = projectInstalledPluginLifecycleCapabilities(
        { ...mine, accountEnabled: true, organizationPolicy: { rule, organization: 'Example' } }, scope);
      return { canEnable, canDisable, canUninstall, canForgetTrust, canUpdate };
    };
    expect(offered('required')).toEqual({ canEnable: false, canDisable: false, canUninstall: false, canForgetTrust: false, canUpdate: true });
    expect(offered('blocked')).toEqual({ canEnable: false, canDisable: false, canUninstall: true, canForgetTrust: true, canUpdate: false });
    // The Account's switch still speaks for the person's other computers.
    expect(offered('required', 'account').canDisable).toBe(true);
  });

  it('keeps a required plugin this computer lacks installable, and offers no update for it', () => {
    const listing = { id: installed.pluginId } as PluginMarketplaceCatalogEntry;
    const missing: InstalledPluginEntry = { ...installed, enabled: false, organizationPolicy: { rule: 'required', organization: 'Example' },
      source: { kind: 'marketplace', locator: installed.pluginId, trustPolicy: 'prompt' },
      install: { mode: 'managed_install', manifestVersion: 'unknown', installedPath: null } };
    const listed = (entry: InstalledPluginEntry) => indexInstalledPluginIdsByCatalogEntry(new Map([[entry.pluginId, entry]]))(listing);
    expect(listed(missing)).toBeNull();
    expect(projectInstalledPluginLifecycleCapabilities(missing).canUpdate).toBe(false);
    const present: InstalledPluginEntry = { ...missing, enabled: true, install: { ...missing.install, installedPath: '/plugins/example' } };
    expect(listed(present)).toBe(installed.pluginId);
    expect(projectInstalledPluginLifecycleCapabilities(present).canUpdate).toBe(true);
  });

  it('offers each scope from its own desired state when Account disablement masks Machine enablement', () => {
    const bundled = {
      ...installed, enabled: false, accountEnabled: false, machineEnabled: true,
      source: { kind: 'bundled', locator: 'example.bundled' },
    };
    expect(projectInstalledPluginLifecycleCapabilities(bundled, 'account')).toMatchObject({ canEnable: true, canDisable: false });
    expect(projectInstalledPluginLifecycleCapabilities(bundled, 'machine')).toMatchObject({ canEnable: false, canDisable: true });
  });

  it('projects only currently meaningful lifecycle actions for user-managed plugins', () => {
    expect(
      projectInstalledPluginLifecycleCapabilities({
        ...installed,
        enabled: false,
        rollbackAvailability: 'available',
        source: {
          ...installed.source,
          trustPolicy: 'untrusted',
        },
      }),
    ).toEqual({
      canEnable: true,
      canDisable: false,
      canRollback: true,
      canUninstall: true,
      canForgetTrust: false,
      // A record whose trust was forgotten has no trusted update channel
      // left for the daemon update owner to advance.
      canUpdate: false,
    });
  });

  it('offers the canonical update action from the installed record alone, with no marketplace listing in sight', () => {
    expect(
      projectInstalledPluginLifecycleCapabilities({
        ...installed,
        enabled: true,
        source: {
          ...installed.source,
          trustPolicy: 'prompt',
        },
      }),
    ).toMatchObject({ canUpdate: true });
  });
});

describe('installed marketplace catalog formatting', () => {
  it.each(['loading', 'error'] as const)(
    'keeps direct administration available while the merged projection is %s',
    (projectionPhase) => {
      const capabilityState = {
        status: 'loaded' as const,
        snapshot: {
          response: {
            protocolVersion: 1 as const,
            results: {
              'tool.plugins': { ok: true as const, checkedAt: 1, data: {} },
            },
          },
        },
      };

      expect(
        resolvePluginDaemonOperationsAvailability({
          hasExactExecutionTarget: true,
          daemonTransportOnline: true,
          capabilityStateIsCurrent: true,
          capabilityState,
          projectionPhase,
        }),
      ).toEqual({ administration: true, projection: false });
    },
  );

  it('fails both operation ceilings closed without a current reachable daemon capability', () => {
    expect(
      resolvePluginDaemonOperationsAvailability({
        hasExactExecutionTarget: true,
        daemonTransportOnline: false,
        capabilityStateIsCurrent: true,
        capabilityState: {
          status: 'loaded',
          snapshot: {
            response: {
              protocolVersion: 1,
              results: {
                'tool.plugins': { ok: true, checkedAt: 1, data: {} },
              },
            },
          },
        },
        projectionPhase: 'ready',
      }),
    ).toEqual({ administration: false, projection: false });
  });

  it('resolves all four management labels from the current translation function on each render', () => {
    expect(createPluginSettingsViews((key) => key)[0]?.label).toBe(
      'settingsPlugins.views.installed',
    );
    expect(createPluginSettingsViews((key) => `es:${key}`)[0]?.label).toBe(
      'es:settingsPlugins.views.installed',
    );
  });

  it('treats a sole Machine picked for the person as chosen, as the page\'s own Run on row does', () => {
    // The selection owner picked the only Machine; nothing is stored yet. The page must not also say "Choose a machine".
    const pickedForYou = createMachineAdministrationTargetSelectionFixture({ selectedMachineId: null });
    expect(pickedForYou.state.kind).not.toBe('unselected');
    expect(pickedForYou.selectedTarget).toBeNull();
    expect(resolvePluginReadOnlySnapshotNotice({ targetSelection: pickedForYou, daemonOperationsAvailable: false,
      daemonTransportOnline: false, projectionPhase: 'idle', hasCapabilitySnapshot: false, installedPluginCount: 0,
      developmentPluginCount: 0 })?.reason).not.toBe('noTarget');
  });

  it('distinguishes no selected Machine from a selected disconnected Machine', () => {
    const input = { targetSelection: NO_MACHINE_CHOSEN, daemonOperationsAvailable: false, daemonTransportOnline: false,
      projectionPhase: 'idle' as const, hasCapabilitySnapshot: false, installedPluginCount: 0,
      developmentPluginCount: 0 };
    expect(resolvePluginReadOnlySnapshotNotice(input)).toMatchObject({ reason: 'noTarget' });
    expect(resolvePluginReadOnlySnapshotNotice({ ...input, targetSelection: CHOSEN_MACHINE })).toEqual({ reason: 'disconnected' });
  });

  it('marks catalog-only cached management metadata as a read-only snapshot while the daemon is unavailable', () => {
    expect(
      resolvePluginReadOnlySnapshotNotice({
        targetSelection: CHOSEN_MACHINE,
        daemonOperationsAvailable: false,
        daemonTransportOnline: false,
        projectionPhase: 'idle',
        hasCapabilitySnapshot: false,
        installedPluginCount: 0,
        developmentPluginCount: 0,
      }),
    ).toEqual({ reason: 'disconnected' });
  });

  it('reports a projection failure rather than a disconnect when the machine is still reachable', () => {
    expect(
      resolvePluginReadOnlySnapshotNotice({
        targetSelection: CHOSEN_MACHINE,
        daemonOperationsAvailable: false,
        daemonTransportOnline: true,
        projectionPhase: 'error',
        hasCapabilitySnapshot: true,
        installedPluginCount: 2,
        developmentPluginCount: 0,
      }),
    ).toEqual({ reason: 'projectionUnavailable' });
  });

  it('reports a projection failure when a reachable daemon does not serve the registry projection', () => {
    expect(
      resolvePluginReadOnlySnapshotNotice({
        targetSelection: CHOSEN_MACHINE,
        daemonOperationsAvailable: false,
        daemonTransportOnline: true,
        projectionPhase: 'unsupported',
        hasCapabilitySnapshot: true,
        installedPluginCount: 1,
        developmentPluginCount: 0,
      }),
    ).toEqual({ reason: 'projectionUnavailable' });
  });

  it('does not report a disconnect while a reachable transport is still reading plugin truth', () => {
    expect(
      resolvePluginReadOnlySnapshotNotice({
        targetSelection: CHOSEN_MACHINE,
        daemonOperationsAvailable: false,
        daemonTransportOnline: true,
        projectionPhase: 'loading',
        hasCapabilitySnapshot: true,
        installedPluginCount: 1,
        developmentPluginCount: 0,
      }),
    ).toEqual({ reason: 'refreshing' });
  });

  it('reads a selected machine that is still resolving as checking, never as disconnected', () => {
    const resolving = {
      targetSelection: CHOSEN_MACHINE,
      daemonOperationsAvailable: false,
      daemonTransportOnline: false,
      targetResolving: true,
      projectionPhase: 'idle' as const,
      hasCapabilitySnapshot: false,
      installedPluginCount: 0,
      developmentPluginCount: 0,
    };
    expect(resolvePluginReadOnlySnapshotNotice(resolving)).toBeNull();
    expect(
      resolvePluginReadOnlySnapshotNotice({
        ...resolving,
        hasCapabilitySnapshot: true,
        installedPluginCount: 2,
      }),
    ).toEqual({ reason: 'refreshing' });
    // A cached read failure from before is not proof the machine is gone.
    expect(
      resolvePluginReadOnlySnapshotNotice({
        ...resolving,
        capabilityReadFailed: true,
      }),
    ).toBeNull();
    // Once resolved and away, it is offline.
    expect(
      resolvePluginReadOnlySnapshotNotice({
        ...resolving,
        targetResolving: false,
      }),
    ).toEqual({ reason: 'disconnected' });
  });

  it('never shows a version that means nothing: none for plugins that ship with Happier, none for 0.0.0', () => {
    const base = {
      pluginId: 'p',
      title: 'P',
      description: null,
      enabled: true,
      install: { mode: 'copy' as const, manifestVersion: '1.0.0' },
      compatibility: { status: 'compatible' as const, diagnostics: [] },
      diagnostics: [],
    };
    expect(
      installedPluginVersionLabel({
        ...base,
        version: '1.2.0',
        source: { kind: 'npm', locator: '@acme/p' },
      } as never),
    ).toBe('1.2.0');
    expect(
      installedPluginVersionLabel({
        ...base,
        version: '0.0.0',
        source: { kind: 'npm', locator: '@acme/p' },
      } as never),
    ).toBeNull();
    expect(
      installedPluginVersionLabel({
        ...base,
        version: '0.6.0',
        source: { kind: 'bundled', locator: 'p' },
      } as never),
    ).toBeNull();
  });

  it('separates the plugins the user added from the ones that ship with Happier', () => {
    const entry = (pluginId: string, kind: string) =>
      ({ pluginId, source: { kind, locator: pluginId } }) as never;
    const { added, included } = partitionInstalledPlugins([
      entry('a', 'npm'),
      entry('b', 'bundled'),
      entry('c', 'localPath'),
    ]);
    expect(added.map((row: { pluginId: string }) => row.pluginId)).toEqual([
      'a',
      'c',
    ]);
    expect(included.map((row: { pluginId: string }) => row.pluginId)).toEqual([
      'b',
    ]);
  });

  it('shows no notice when daemon operations are available', () => {
    expect(
      resolvePluginReadOnlySnapshotNotice({
        targetSelection: CHOSEN_MACHINE,
        daemonOperationsAvailable: true,
        daemonTransportOnline: true,
        projectionPhase: 'ready',
        hasCapabilitySnapshot: true,
        installedPluginCount: 1,
        developmentPluginCount: 0,
      }),
    ).toBeNull();
  });

  it('parses the bounded staged installation review returned by the daemon capability', () => {
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-1',
            review: completeReview,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toEqual({
      pendingChangeId: 'pending-1',
      authority: expect.objectContaining({ hostAuthority: 'unknown' }),
      reason: 'firstInstall',
      currentVersion: null,
      authorityExpansion: [],
      review: completeReview,
    });
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: '',
            review: {},
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
  });

  it('accepts archive observed integrity but rejects local path and npm observed integrity claims', () => {
    const review = {
      ...completeReview,
      packageIdentity: { name: null, version: '2.0.0' },
      publisherIdentity: { status: 'unavailable' },
      source: {
        kind: 'path',
        locator: '/tmp/example-plugin',
        integrity: 'sha512-fabricated-local',
      },
      updateChannel: {
        kind: 'path',
        locator: '/tmp/example-plugin',
        development: false,
      },
      signature: { status: 'notProvided' },
      provenance: { status: 'notProvided' },
      curation: { status: 'notApplicable' },
      updatePolicy: 'allowed',
    };

    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-local-integrity',
            review,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-archive-observed',
            review: {
              ...completeReview,
              source: {
                kind: 'archive',
                locator: 'https://registry.example.test/example-plugin.tgz',
                integrity: 'sha512-observed',
                integrityBasis: 'observed',
              },
            },
          },
        },
        'install',
        'example.plugin',
      )?.pendingChangeId,
    ).toBe('pending-archive-observed');
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-npm-observed',
            review: {
              ...completeReview,
              source: { ...completeReview.source, integrityBasis: 'observed' },
            },
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
  });

  it('retains and explains bounded newer versions rejected before the selected artifact download', () => {
    const review = {
      ...completeReview,
      compatibility: {
        ...completeReview.compatibility,
        blockedNewerVersions: [
          {
            version: '2.1.0',
            diagnostics: [
              {
                code: 'plugin_manifest_semantic_invalid',
                message: 'Plugin manifest requires happier >=9999.0.0',
              },
            ],
          },
        ],
      },
    };
    const parsed = readPendingPluginChangeReview(
      {
        action: 'install',
        pluginId: 'example.plugin',
        change: {
          kind: 'reviewRequired',
          reviewKind: 'installation',
          reason: 'firstInstall',
          currentVersion: null,
          authorityExpansion: [],
          pendingChangeId: 'pending-blocked-newer',
          review,
        },
      },
      'install',
      'example.plugin',
    );

    expect(parsed?.review.compatibility.blockedNewerVersions).toEqual(
      review.compatibility.blockedNewerVersions,
    );
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-invalid-blocked-newer',
            review: {
              ...review,
              compatibility: {
                ...review.compatibility,
                blockedNewerVersions: [
                  {
                    version: '2.1.0',
                    diagnostics: [{ code: 'plugin_manifest_semantic_invalid' }],
                  },
                ],
              },
            },
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
  });

  it('accepts the bounded daemon-entry compatibility diagnostic emitted before download', () => {
    const review = {
      ...completeReview,
      compatibility: {
        ...completeReview.compatibility,
        blockedNewerVersions: [
          {
            version: '2.1.0',
            diagnostics: [
              {
                code: 'plugin_manifest_semantic_invalid',
                message: 'Plugin daemon entry uses an unsupported extension',
              },
            ],
          },
        ],
      },
    };

    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-daemon-entry',
            review,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toEqual({
      pendingChangeId: 'pending-daemon-entry',
      authority: expect.objectContaining({ hostAuthority: 'unknown' }),
      reason: 'firstInstall',
      currentVersion: null,
      authorityExpansion: [],
      review,
    });
  });

  it('accepts the bounded generated UI artifact compatibility diagnostic emitted before download', () => {
    const review = {
      ...completeReview,
      compatibility: {
        ...completeReview.compatibility,
        blockedNewerVersions: [
          {
            version: '2.1.0',
            diagnostics: [
              {
                code: 'plugin_compatibility_projection_invalid',
                message:
                  'Generated UI artifact compatibility check failed: generated_ui_host_api_mismatch.',
              },
            ],
          },
        ],
      },
    };

    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-ui-artifact',
            review,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toEqual({
      pendingChangeId: 'pending-ui-artifact',
      authority: expect.objectContaining({ hostAuthority: 'unknown' }),
      reason: 'firstInstall',
      currentVersion: null,
      authorityExpansion: [],
      review,
    });
  });

  it('accepts the bounded incompatible-engine compatibility diagnostic emitted before download', () => {
    const review = {
      ...completeReview,
      compatibility: {
        ...completeReview.compatibility,
        blockedNewerVersions: [
          {
            version: '2.1.0',
            diagnostics: [
              {
                code: 'plugin_manifest_semantic_invalid',
                message:
                  'Plugin manifest requires a compatible Happier CLI version',
              },
            ],
          },
        ],
      },
    };

    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-incompatible-engine',
            review,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toEqual({
      pendingChangeId: 'pending-incompatible-engine',
      authority: expect.objectContaining({ hostAuthority: 'unknown' }),
      reason: 'firstInstall',
      currentVersion: null,
      authorityExpansion: [],
      review,
    });
  });

  it('accepts the bounded selected-engine compatibility declaration', () => {
    const review = {
      ...completeReview,
      compatibility: {
        ...completeReview.compatibility,
        happier: 'Declared compatible Happier CLI range',
      },
    };

    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-selected-engine',
            review,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toEqual({
      pendingChangeId: 'pending-selected-engine',
      authority: expect.objectContaining({ hostAuthority: 'unknown' }),
      reason: 'firstInstall',
      currentVersion: null,
      authorityExpansion: [],
      review,
    });
  });

  it('accepts the optional engine omission without inventing a host floor', () => {
    const review = {
      ...completeReview,
      compatibility: { runtimeApiVersion: 1 },
    };
    const parsed = readPendingPluginChangeReview(
      {
        action: 'install',
        pluginId: 'example.plugin',
        change: {
          kind: 'reviewRequired',
          reviewKind: 'installation',
          reason: 'firstInstall',
          currentVersion: null,
          authorityExpansion: [],
          pendingChangeId: 'pending-no-engine',
          review,
        },
      },
      'install',
      'example.plugin',
    );

    expect(parsed?.review.compatibility).toEqual({ runtimeApiVersion: 1 });
  });

  it('fails closed when any complete review-fact class is absent and renders every semantic class', () => {
    const { signature: _missing, ...incompleteReview } = completeReview;
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-1',
            review: incompleteReview,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-1',
            review: { ...completeReview, displayName: '' },
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
  });

  it('requires raw Voice credential disclosures and states that plugin code can receive and copy them', () => {
    const rawReview = {
      ...completeReview,
      rawCredentialAccess: [
        {
          accessMode: 'raw',
          contribution: { pluginId: 'acme.voice', localId: 'conversation' },
          credentialSlot: {
            id: 'voice_auth',
            title: 'Voice credential',
            purpose: 'voice.client-auth',
          },
          sourceClass: { kind: 'savedSecret', secretKinds: ['apiKey'] },
          realm: 'web',
          phase: 'connection',
          request: {
            kind: 'httpHeaders',
            origin: 'https://voice.example.test',
            headerNames: ['authorization'],
          },
        },
      ],
    };
    const parsed = readPendingPluginChangeReview(
      {
        action: 'install',
        pluginId: 'example.plugin',
        change: {
          kind: 'reviewRequired',
          reviewKind: 'installation',
          reason: 'firstInstall',
          currentVersion: null,
          authorityExpansion: [],
          pendingChangeId: 'pending-raw',
          review: rawReview,
        },
      },
      'install',
      'example.plugin',
    );
    const {
      rawCredentialAccess: _omittedRawCredentialAccess,
      ...undisclosedReview
    } = completeReview;

    expect(parsed).not.toBeNull();
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: 'example.plugin',
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-missing-raw',
            review: undisclosedReview,
          },
        },
        'install',
        'example.plugin',
      ),
    ).toBeNull();
  });

  it('accepts the bounded review and committed result shapes for marketplace updates', () => {
    const updateReview = {
      action: 'update',
      pluginId: 'example.plugin',
      change: {
        kind: 'reviewRequired',
        reviewKind: 'installation',
        reason: 'firstInstall',
        currentVersion: null,
        authorityExpansion: [],
        pendingChangeId: 'pending-update-1',
        review: {
          ...completeReview,
          requiredHostAccess: [],
          optionalHostAccess: [],
        },
      },
    };

    expect(
      readPendingPluginChangeReview(updateReview, 'update', 'example.plugin')
        ?.pendingChangeId,
    ).toBe('pending-update-1');
    expect(
      readPendingPluginChangeReview(updateReview, 'install', 'example.plugin'),
    ).toBeNull();
    expect(
      readPendingPluginChangeReview(updateReview, 'update', 'other.plugin'),
    ).toBeNull();
    expect(projectPluginMutationResult(updateReview, 'update', 'example.plugin').kind).toBe(
      'reviewRequired',
    );
    expect(
      projectPluginMutationResult(
        {
          action: 'update',
          pluginId: 'example.plugin',
          change: { kind: 'committed' },
        },
        'update',
        'example.plugin',
      ).kind,
    ).toBe('committed');
    expect(
      projectPluginMutationResult(updateReview, 'install', 'example.plugin').kind,
    ).toBeNull();
    expect(
      projectPluginMutationResult(updateReview, 'update', 'other.plugin').kind,
    ).toBeNull();
  });

});

describe('daemon-issued pending plugin changes', () => {
  it('presents operator-only and stale daemon power through the shared authority owner', () => {
    for (const freshness of ['current', 'stale'] as const) {
      const review = createPluginInstallationReviewFixture({ daemonRights: {
        freshness,
        observation: { version: 1, observedAt: 1, daemonUid: 1000, daemonUsername: 'happier',
          daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' }, passwordlessSudoToRoot: 'denied',
          managedDropIn: 'absent', tailscaledOperator: { authorization: 'allowed' } },
      } });
      const result = readPendingPluginChangeReview({ action: 'install', pluginId: review.pluginId,
        change: { kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'power-review',
          reason: 'firstInstall', currentVersion: null, authorityExpansion: [], review },
      }, 'install', review.pluginId);
      expect(result?.authority).toMatchObject({ hostAuthority: 'unknown', lastKnownHostAuthority: 'ordinary', freshness: 'stale',
        tailscaledOperator: { authorization: 'allowed', currentAuthorization: 'unknown' } });
    }
  });

  const sourceRootReview = {
    pendingChangeId: 'pending-1',
    review: {
      source: { kind: 'path', locator: '/workspace/plugins/agent-authored' },
    },
  } as const;
  const installationReview = {
    pendingChangeId: 'pending-2',
    reason: 'firstInstall',
    currentVersion: null,
    authorityExpansion: [],
    review: completeReview,
  } as const;
  const sourceRootEntry = {
    kind: 'reviewRequired',
    reviewKind: 'projectTrust',
    ...sourceRootReview,
  } as const;
  const installEntry = {
    kind: 'reviewRequired',
    reviewKind: 'installation',
    ...installationReview,
  } as const;

  const stateWith = (pendingChanges: readonly unknown[]) => ({
    status: 'loaded' as const,
    snapshot: {
      response: {
        protocolVersion: 1 as const,
        results: {
          'tool.plugins': {
            ok: true as const,
            checkedAt: 0,
            data: { installedPlugins: [], pendingChanges },
          },
        },
      },
    },
  });

  it('parses a real CLI-projected review directly, by listing, and through the by-id rejoin', () => {
    // Built exactly as the CLI daemon projects a review with a declared
    // request policy: schema-sorted origins and methods, integer priority.
    const review = createPluginInstallationReviewFixture({
      requestInterceptors: [
        {
          id: 'rewrite-example-api',
          origins: ['https://a.example.test', 'https://b.example.test'],
          methods: ['GET', 'POST'],
          priority: 10,
        },
      ],
    });
    // The value must remain one the CLI can actually emit: it satisfies the
    // one cross-process installation-review schema.
    expect(PluginInstallationReviewSchema.safeParse(review).success).toBe(true);

    const installationReview = {
      pendingChangeId: 'pending-cli-review',
      reason: 'firstInstall' as const,
      currentVersion: null,
      authorityExpansion: [],
      review,
    };

    // Direct: the change this app started.
    expect(
      readPendingPluginChangeReview(
        {
          action: 'install',
          pluginId: review.pluginId,
          change: {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-cli-review',
            review,
          },
        },
        'install',
        review.pluginId,
      ),
    ).toEqual({ ...installationReview, authority: expect.objectContaining({ hostAuthority: 'unknown' }) });

    // By-id rejoin: the same review re-read at the daemon change owner.
    expect(
      readPendingPluginChangeStatus({
        action: 'changeStatus',
        pendingChangeId: 'pending-cli-review',
        status: {
          kind: 'reviewRequired',
          reviewKind: 'installation',
          reason: 'firstInstall',
          currentVersion: null,
          authorityExpansion: [],
          pendingChangeId: 'pending-cli-review',
          review,
        },
      }),
    ).toEqual({ kind: 'installation', installationReview: {
      ...installationReview, authority: expect.objectContaining({ hostAuthority: 'unknown' }),
    } });

    // Raw daemon reviews are no longer projected as a second decision
    // surface; their ordinary approval Artifact is visible in the Inbox.
    expect(
      readPendingPluginChanges(
        stateWith([
          {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            ...installationReview,
          },
        ]) as never,
      ),
    ).toEqual([]);
  });

  it('lists only daemon-owned applying state, not raw trust decisions', () => {
    expect(
      readPendingPluginChanges(
        stateWith([
          sourceRootEntry,
          installEntry,
          { kind: 'applying', pendingChangeId: 'pending-3' },
        ]) as never,
      ),
    ).toEqual([{ kind: 'applying', pendingChangeId: 'pending-3' }]);
  });

  it('drops an entry it cannot fully type instead of offering it for approval', () => {
    // A half-read review would let a user approve host access the app never
    // rendered, so an unreadable entry is not listed at all.
    expect(
      readPendingPluginChanges(
        stateWith([
          {
            kind: 'reviewRequired',
            reviewKind: 'installation',
            reason: 'firstInstall',
            currentVersion: null,
            authorityExpansion: [],
            pendingChangeId: 'pending-4',
            review: { pluginId: 'example.plugin' },
          },
          { kind: 'applying' },
          { kind: 'terminal', pendingChangeId: 'pending-5' },
          sourceRootEntry,
        ]) as never,
      ),
    ).toEqual([]);
  });

  it('reports no pending changes for a machine whose snapshot predates the enumeration', () => {
    expect(
      readPendingPluginChanges({
        status: 'loaded',
        snapshot: {
          response: {
            protocolVersion: 1,
            results: {
              'tool.plugins': {
                ok: true,
                checkedAt: 0,
                data: { installedPlugins: [] },
              },
            },
          },
        },
      } as never),
    ).toEqual([]);
  });

  it('projects every by-id rejoin arm the change owner can answer with', () => {
    const status = (value: unknown) =>
      readPendingPluginChangeStatus({
        action: 'changeStatus',
        pendingChangeId: 'pending-1',
        status: value,
      });

    expect(status(sourceRootEntry)).toEqual({
      kind: 'projectTrust',
      projectTrustReview: sourceRootReview,
    });
    expect(status({ kind: 'applying', pendingChangeId: 'pending-1' })).toEqual({
      kind: 'applying',
      pendingChangeId: 'pending-1',
    });
    expect(status({ kind: 'expired' })).toEqual({ kind: 'expired' });
    expect(status({ kind: 'daemonUnavailable' })).toEqual({
      kind: 'daemonUnavailable',
    });
    expect(
      status({
        kind: 'terminal',
        pendingChangeId: 'pending-1',
        result: { kind: 'committed', pluginId: 'example.plugin' },
      }),
    ).toEqual({
      kind: 'terminal',
      pendingChangeId: 'pending-1',
      outcome: 'committed',
      pluginId: 'example.plugin',
    });
    // A terminal outcome that names no plugin still reconciles by pending
    // id alone; the affected-plugin identity stays null rather than absent.
    expect(
      status({
        kind: 'terminal',
        pendingChangeId: 'pending-1',
        result: { kind: 'cancelled' },
      }),
    ).toEqual({
      kind: 'terminal',
      pendingChangeId: 'pending-1',
      outcome: 'cancelled',
      pluginId: null,
    });
    expect(
      status({ kind: 'somethingElse', pendingChangeId: 'pending-1' }),
    ).toBeNull();
    // A status read is never confused with the develop action's envelope.
    expect(
      readPendingPluginChangeStatus({
        action: 'develop',
        status: sourceRootEntry,
      }),
    ).toBeNull();
  });
});

/**
 * The row presentation replaces a pipe-separated subtitle that concatenated the
 * enablement word, the raw source kind and locator, a raw compatibility code
 * and the first diagnostic message into one line. These tests pin the two
 * properties that made that a defect: a row states exactly one status, and it
 * never carries a technical code a reader cannot act on.
 */
describe('installed plugin row presentation', () => {
  it('states one status and a concise origin, and keeps raw locators and codes off the row', () => {
    const presentation = projectInstalledPluginPresentation({
      ...installed,
      source: { ...installed.source, kind: 'npm', locator: '@example/plugin' },
    });

    expect(presentation.status).toMatchObject({
      id: 'enabled',
      variant: 'success',
    });
    expect(presentation.attentionLabel).toBeNull();
    expect(presentation.sourceLabel).not.toContain('@example/plugin');
    expect(presentation.sourceLabel).not.toContain('npm:');
    expect(
      [presentation.sourceLabel, presentation.status.label].join(' '),
    ).not.toContain('|');
  });

  it('ranks withdrawn trust above a compatibility refusal and a reported defect', () => {
    const incompatibleAndUntrusted = {
      ...installed,
      source: { ...installed.source, trustPolicy: 'untrusted' },
      compatibility: {
        status: 'requires_newer_host',
        diagnostics: [
          {
            code: 'plugin_requires_newer_host',
            message: 'Needs a newer Happier.',
          },
        ],
      },
      diagnostics: [
        { code: 'plugin_load_failed', message: 'The plugin did not load.' },
      ],
    } satisfies InstalledPluginEntry;

    expect(
      projectInstalledPluginPresentation(incompatibleAndUntrusted).status.id,
    ).toBe('trustRemoved');
    expect(
      projectInstalledPluginPresentation({
        ...incompatibleAndUntrusted,
        source: { ...installed.source, trustPolicy: 'prompt' },
      }).status.id,
    ).toBe('incompatible');
    expect(
      projectInstalledPluginPresentation({
        ...incompatibleAndUntrusted,
        source: { ...installed.source, trustPolicy: 'prompt' },
        compatibility: { status: 'compatible', diagnostics: [] },
      }).status.id,
    ).toBe('needsAttention');
  });

  it('surfaces the canonical diagnostic message and never its code', () => {
    const presentation = projectInstalledPluginPresentation({
      ...installed,
      diagnostics: [
        {
          code: 'plugin_entry_missing',
          message: 'The plugin entry file is missing.',
        },
      ],
    });

    expect(presentation.attentionLabel).toBe(
      'The plugin entry file is missing.',
    );
    expect(presentation.attentionLabel).not.toContain('plugin_entry_missing');
  });

  it('reports a disabled plugin as user intent rather than as a defect', () => {
    expect(
      projectInstalledPluginPresentation({ ...installed, enabled: false })
        .status,
    ).toMatchObject({ id: 'disabled', variant: 'neutral' });
  });
});

describe('development plugin row presentation', () => {
  const development = {
    installed: { ...installed, pluginId: 'acme.dev', title: 'Acme dev' },
    sourceRootPath: '/home/ada/projects/acme-dev',
    phase: 'active',
    occurrenceId: 'occurrence-dev',
    uiArtifactDigest: 'sha256:dev',
    actions: { test: true, pack: true, unregister: false },
  } satisfies DevelopmentPluginEntry;

  it('shows the daemon-canonical source root home-relative, like a Session working directory', () => {
    expect(
      projectDevelopmentPluginPresentation(development, '/home/ada')
        .sourcePathLabel,
    ).toBe('~/projects/acme-dev');
  });

  it('keeps the absolute root when the selected machine reports no home directory', () => {
    expect(
      projectDevelopmentPluginPresentation(development).sourcePathLabel,
    ).toBe('/home/ada/projects/acme-dev');
  });

  it('does not treat a sibling-prefixed home as containing the root', () => {
    expect(
      projectDevelopmentPluginPresentation(development, '/home/ad')
        .sourcePathLabel,
    ).toBe('/home/ada/projects/acme-dev');
  });

  it('carries the reload diagnostic as the one actionable line when a rebuild needs attention', () => {
    const presentation = projectDevelopmentPluginPresentation(
      {
        ...development,
        phase: 'retained_incumbent',
        diagnostic: {
          code: 'plugin_build_failed',
          message: 'The last build did not finish.',
        },
      },
      '/home/ada',
    );

    expect(presentation.status).toMatchObject({
      id: 'needsAttention',
      variant: 'warning',
    });
    expect(presentation.attentionLabel).toBe('The last build did not finish.');
  });

  it('explains a folder with no manifest in the user language instead of repeating the root inside the daemon text', () => {
    const presentation = projectDevelopmentPluginPresentation(
      {
        ...development,
        phase: 'unavailable',
        diagnostic: {
          code: 'plugin_manifest_missing',
          message:
            'Plugin manifest not found at /home/ada/projects/acme-dev/.happier-plugin/plugin.json',
        },
      },
      '/home/ada',
    );

    expect(presentation.attentionLabel).toBe(
      t('settingsPlugins.developmentDiagnostic.manifestMissing'),
    );
    expect(presentation.attentionLabel).not.toContain('/home/ada');
  });
});

describe('development status projection', () => {
  it('drops malformed daemon status instead of exposing unvalidated development actions', () => {
    const state = {
      status: 'loaded',
      snapshot: {
        response: {
          protocolVersion: 1,
          results: {
            'tool.plugins': {
              ok: true,
              checkedAt: 1,
              data: {
                installedPlugins: [installed],
                developmentStatus: {
                  roots: null,
                  plugins: [
                    {
                      pluginId: installed.pluginId,
                      sourceRootPath: '/daemon/root',
                      phase: 'active',
                    },
                  ],
                },
              },
            },
          },
        },
      },
    } satisfies MachineCapabilitiesCacheState;
    expect(readInstalledPlugins(state)).toEqual([installed]);
    expect(readDevelopmentPlugins(state, [installed])).toEqual([]);
  });

  it('uses the daemon phase, occurrence, digest, root, and diagnostic instead of deriving reload state from the catalog', () => {
    const developmentInstalled = {
      ...installed,
      pluginId: 'acme.dev',
      source: {
        ...installed.source,
        kind: 'path',
        locator: '/catalog/stale',
        devWatch: true,
      },
      diagnostics: [
        {
          code: 'catalog_stale',
          message: 'This must not classify development state.',
        },
      ],
    } satisfies InstalledPluginEntry;
    const state = {
      status: 'loaded',
      snapshot: {
        response: {
          protocolVersion: 1,
          results: {
            'tool.plugins': {
              ok: true,
              checkedAt: 1,
              data: {
                developmentActions: {
                  create: true,
                  develop: true,
                  unregister: true,
                },
                developmentStatus: {
                  roots: [
                    {
                      kind: 'explicit',
                      rootPath: '/daemon/root',
                      trusted: true,
                      persisted: true,
                    },
                  ],
                  plugins: [
                    {
                      pluginId: 'acme.dev',
                      sourceRootPath: '/daemon/root',
                      phase: 'retained_incumbent',
                      occurrenceId: 'occurrence-daemon',
                      uiArtifactDigest: 'sha256:daemon',
                      diagnostic: {
                        code: 'candidate_failed',
                        message: 'Previous version remains active.',
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    };

    expect(
      readDevelopmentPlugins(state as never, [developmentInstalled]),
    ).toEqual([
      expect.objectContaining({
        sourceRootPath: '/daemon/root',
        phase: 'retained_incumbent',
        occurrenceId: 'occurrence-daemon',
        uiArtifactDigest: 'sha256:daemon',
        diagnostic: expect.objectContaining({ code: 'candidate_failed' }),
        actions: { test: true, pack: true, unregister: true },
      }),
    ]);
  });
});

describe('development sources the daemon could not load', () => {
  // B04 (PLUGQA 2026-10-15): the CLI listed six unavailable roots while Settings said
  // "No development sources reported" — a source that never became an installed plugin
  // is exactly the one the author needs to see.
  const state = {
    status: 'loaded',
    snapshot: {
      response: {
        protocolVersion: 1,
        results: {
          'tool.plugins': {
            ok: true,
            checkedAt: 1,
            data: {
              installedPlugins: [installed],
              developmentStatus: {
                roots: [
                  {
                    kind: 'explicit',
                    rootPath: '/home/ada/plugins/qa-notes',
                    trusted: true,
                    persisted: true,
                  },
                  {
                    kind: 'explicit',
                    rootPath: '/home/ada/plugins/broken-manifest',
                    trusted: true,
                    persisted: true,
                  },
                ],
                plugins: [
                  {
                    pluginId: 'qa.notes',
                    sourceRootPath: '/home/ada/plugins/qa-notes',
                    phase: 'unavailable',
                    diagnostic: {
                      code: 'plugin_dev_dependency_preparation_failed',
                      message: 'Dependencies could not be prepared.',
                    },
                  },
                  {
                    sourceRootPath: '/home/ada/plugins/broken-manifest',
                    phase: 'unavailable',
                    diagnostic: {
                      code: 'plugin_manifest_invalid',
                      message: 'happier.plugin.json is missing.',
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  } satisfies MachineCapabilitiesCacheState;

  it('lists every reported source, installed or not, with the actions its root supports', () => {
    const entries = readDevelopmentPlugins(state, [installed]);
    expect(
      entries.map((entry) => [entry.sourceRootPath, entry.installed]),
    ).toEqual([
      ['/home/ada/plugins/qa-notes', null],
      ['/home/ada/plugins/broken-manifest', null],
    ]);
    expect(entries[0]?.actions).toEqual({
      test: true,
      pack: true,
      unregister: true,
    });
  });

  it('names an unloaded source and says why it is unavailable', () => {
    const [byId, byFolder] = readDevelopmentPlugins(state, [installed]);
    const named = projectDevelopmentPluginPresentation(byId!, '/home/ada');
    expect(named).toMatchObject({
      title: 'qa.notes',
      sourcePathLabel: '~/plugins/qa-notes',
      attentionLabel: 'Dependencies could not be prepared.',
      status: { id: 'needsAttention', variant: 'danger' },
    });
    expect(
      projectDevelopmentPluginPresentation(byFolder!, '/home/ada').title,
    ).toBe('broken-manifest');
  });
});

describe('Browse sections', () => {
  function listing(id: string, categories: string[], sourceId = 'source:curated', sourceTitle = 'Happier picks') {
    return { id, sourceId, sourceTitle, categories } as unknown as Parameters<typeof projectBrowseSections>[0][number];
  }
  const entries = [
    listing('c1', ['monitoring']),
    listing('c2', ['deploy', 'monitoring']),
    listing('v1', [], 'source:claude', 'Claude plugins'),
    listing('c3', ['monitoring']),
    listing('c4', ['monitoring']),
    listing('n1', ['deploy']),
  ];

  it('sections results by their first category, first-seen order, with uncategorized results under their source after them', () => {
    const view = projectBrowseSections(entries, { focusedSectionId: null });
    expect(view.sections.map((section) => [section.id, section.title, section.entries.map((e) => e.id), section.hiddenCount])).toEqual([
      ['category:monitoring', 'Monitoring', ['c1', 'c3', 'c4'], 0],
      ['category:deploy', 'Deploy', ['c2', 'n1'], 0],
      ['source:source:claude', 'Claude plugins', ['v1'], 0],
    ]);
  });

  it('keeps each section to one row of cards and says how many more it holds', () => {
    const many = [...entries, listing('c5', ['monitoring'])];
    const view = projectBrowseSections(many, { focusedSectionId: null });
    expect(view.sections[0]).toMatchObject({ id: 'category:monitoring', hiddenCount: 1 });
    expect(view.sections[0]!.entries.map((e) => e.id)).toEqual(['c1', 'c3', 'c4']);
  });

  it('shows one whole section when it is focused ("All"), and forgets a focus the new results cannot honour', () => {
    const many = [...entries, listing('c5', ['monitoring'])];
    const focused = projectBrowseSections(many, { focusedSectionId: 'category:monitoring' });
    expect(focused.sections.map((section) => [section.id, section.entries.length, section.hiddenCount]))
      .toEqual([['category:monitoring', 4, 0]]);
    const stale = projectBrowseSections([listing('n1', ['deploy'])], { focusedSectionId: 'category:monitoring' });
    expect(stale.focusedSectionId).toBeNull();
    expect(stale.sections.map((section) => section.id)).toEqual(['category:deploy']);
    expect(projectBrowseSections([], { focusedSectionId: null }).sections).toEqual([]);
  });
});

describe('Installed search and status filter', () => {
  const entry = (
    overrides: Partial<InstalledPluginEntry>,
  ): InstalledPluginEntry => ({ ...installed, ...overrides });
  const triage = entry({
    pluginId: 'happier.triage',
    title: 'Triage',
    description: 'Sort GitHub issues into queues',
  });
  const linear = entry({
    pluginId: 'acme.linear',
    title: 'Linear',
    enabled: false,
  });
  const broken = entry({
    pluginId: 'acme.pdf',
    title: 'PDF preview',
    compatibility: { status: 'incompatible', diagnostics: [] },
  });
  const all = [triage, linear, broken];

  it('matches the query against name, purpose and id, ignoring case and surrounding space', () => {
    expect(
      filterInstalledPlugins(all, { query: '  GITHUB ', status: 'all' }).map(
        (e) => e.pluginId,
      ),
    ).toEqual(['happier.triage']);
    expect(
      filterInstalledPlugins(all, { query: 'acme.', status: 'all' }).map(
        (e) => e.pluginId,
      ),
    ).toEqual(['acme.linear', 'acme.pdf']);
    expect(filterInstalledPlugins(all, { query: '', status: 'all' })).toBe(all);
  });

  it('narrows by the status the row shows: enabled, disabled, or needing a decision', () => {
    expect(
      filterInstalledPlugins(all, { query: '', status: 'enabled' }).map(
        (e) => e.pluginId,
      ),
    ).toEqual(['happier.triage']);
    expect(
      filterInstalledPlugins(all, { query: '', status: 'disabled' }).map(
        (e) => e.pluginId,
      ),
    ).toEqual(['acme.linear']);
    expect(
      filterInstalledPlugins(all, { query: '', status: 'attention' }).map(
        (e) => e.pluginId,
      ),
    ).toEqual(['acme.pdf']);
  });
});

describe('install target prompt', () => {
  it('asks for a first Machine when the Home has none, and for a choice otherwise', () => {
    expect(resolvePluginInstallTargetPrompt({ reason: 'noTarget', need: { kind: 'noMachine' } }))
      .toBe(t('settingsPlugins.targetSelection.noMachine'));
    for (const notice of [{ reason: 'noTarget', need: { kind: 'choose' } } as const, { reason: 'disconnected' } as const, null]) {
      expect(resolvePluginInstallTargetPrompt(notice)).toBe(t('settingsPlugins.surfaces.listingChooseMachine'));
    }
  });
});
