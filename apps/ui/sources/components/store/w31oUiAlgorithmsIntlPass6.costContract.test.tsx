import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { patchInboxArtifactOrder, projectInboxArtifactItems, readInboxArtifactEntry } from '@/sync/domains/artifacts/inboxArtifacts';
import { HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ManagedInventoryFamilies, ManagedInventoryQuery, ManagedInventoryRow } from './inventory/useManagedInventory';

const textState = vi.hoisted(() => ({ language: 'en-US' }));
const reachCalls = vi.hoisted(() => ({ machineIds: [] as readonly string[][] }));
const agentFactsByMachine = vi.hoisted(() => new Map<string, { agents: readonly any[] }>());
const mockAvailabilityReader = vi.hoisted(() => ({
    current: null as null | {
        readCurrentAccountExecutionDeclarations: () => readonly any[];
        readInstalledPlugins: () => any;
        readAccountUiProjection: () => any;
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/components/ui/popover/Popover', () => ({
    Popover: (props: Record<string, any>) => props.children({ maxHeight: 390 }),
}));
vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
    FloatingOverlay: (props: Record<string, any>) => React.createElement('FloatingOverlay', props),
}));
vi.mock('@/components/ui/buttons/RoundButton', () => ({
    RoundButton: (props: Record<string, any>) => React.createElement('RoundButton', props),
}));
vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: (props: Record<string, any>) => React.createElement('Icon', props),
    ICON_SIZE: { xs: 14, sm: 16, md: 20, lg: 24, xl: 29 },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return {
        ...createTextModuleMock({ translate: (key: string) => key }),
        getPreferredLanguage: () => textState.language,
    };
});
const stableReachResult = vi.hoisted(() => ({ scope: { serverId: 'srv-1', accountId: 'acct-1' }, machines: [] as const }));
const stableFoundSkills = vi.hoisted(() => new Map());
const stableInboxSource = vi.hoisted(() => ({ scope: { serverId: 'srv-1', accountId: 'acct-1' } }));
const stableInboxItems = vi.hoisted(() => ({ openAccountNotices: [] as const }));
const stableMachinesAttention = vi.hoisted(() => [] as const);
const stableMcpTests = vi.hoisted(() => new Map());

vi.mock('@/sync/domains/capabilities/reach/useReachProjection', () => ({
    useReachMachines: (input: { machineIds: readonly string[] }) => {
        reachCalls.machineIds.push(input.machineIds);
        return stableReachResult;
    },
}));
vi.mock('@/sync/domains/skills/useFoundSkills', () => ({
    useFoundSkillsCache: () => stableFoundSkills,
}));
vi.mock('@/agents/machineAgents/useMachineAgents', () => ({
    useMachineAgentsByMachine: () => agentFactsByMachine,
}));
vi.mock('@/hooks/inbox/useInboxArtifactSource', () => ({
    useInboxArtifactSource: () => stableInboxSource,
    useInboxArtifactItems: () => stableInboxItems,
}));
vi.mock('@/components/machines/attention/useMachinesNeedingAttention', () => ({
    useMachinesNeedingAttention: () => stableMachinesAttention,
}));
vi.mock('@/components/settings/mcpServers/status/useMcpServerMachineTests', () => ({
    useHeldMcpServerMachineTests: () => stableMcpTests,
}));
vi.mock('@/agents/backendCatalog/agentCatalogProjection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/backendCatalog/agentCatalogProjection')>();
    return {
        ...actual,
        getResolvedAgentCatalogEntries: () => [
            { agentId: 'claude', title: 'Claude', backendTargetKey: 'agent:claude' },
        ],
    };
});
vi.mock('@/components/settings/agents/collection/agentCollectionModel', () => ({
    buildAgentCollection: () => ({
        onMachine: [
            { entry: { agentId: 'claude' }, trouble: true, status: 'missing' },
        ],
    }),
}));
vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    usePluginAccountAvailabilityReader: () => mockAvailabilityReader.current,
}));
vi.mock('@/components/projects/deployments/useDeploymentProject', () => ({
    useDeploymentAccountController: () => null,
}));
vi.mock('@/components/projects/deployments/useDeploymentReads', () => ({
    useDeploymentCollection: () => ({ snapshot: { status: 'ready', value: { items: [] } }, hasNextPage: false }),
    useDeploymentDomainPage: () => ({ snapshot: { status: 'ready', value: { items: [] } }, hasNextPage: false }),
}));
vi.mock('@/sync/domains/scope/activeServerAccountScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>();
    return {
        ...actual,
        captureActiveServerAccountScopeLifetime: () => ({
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        }),
    };
});
vi.mock('@/sync/domains/automations/automationReadDemand', () => ({
    retainAutomationDefinitionDetailsDemand: () => () => {},
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        ensureAutomationsRead: vi.fn(async () => {}),
        refreshAutomations: vi.fn(async () => {}),
        refreshAutomationDefinitionDetail: vi.fn(async () => null),
    },
}));
vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
    captureLazyActionAccountContext: vi.fn(async () => ({
        credentials: { token: 'test' },
        readBorrowedAccountEncryptionCurrentness: async () => ({ mode: 'plain' }),
        assertCurrent: () => {},
        dispose: () => {},
    })),
}));
vi.mock('@/sync/domains/automations/pluginEventAutomationEditSeed', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/automations/pluginEventAutomationEditSeed')>();
    return {
        ...actual,
        readPluginEventAutomationPrivateDetail: (definition: any, triggerId: string) => ({
            storedDefinition: { definitionId: definition.id, triggerId },
            trigger: {
                observation: {
                    kind: 'watcher',
                    watcher: { machineId: 'm-1', pluginId: 'plug-79', materializationId: 'mat-1' },
                },
            },
        }),
    };
});
vi.mock('@/components/projects/deployments/serviceCheckPresentation', () => ({
    projectHomeServiceCheckDefinition: (seed: any) => seed,
    readServiceCheckDefinitions: (_source: any, opts?: { kindName?: (kind: { pluginId: string; localId: string }) => string | null }) => {
        const out = [];
        for (let i = 0; i < 5; i += 1) {
            const name = opts?.kindName?.({ pluginId: 'plug-79', localId: `kind-${i}` }) ?? `fallback-${i}`;
            out.push({
                checkId: `chk-${i}`,
                customName: null,
                name,
                targetLabel: 'target',
                titleTarget: null,
                periodMs: 60_000,
                domainId: null,
                keyFlow: null,
            });
        }
        return out;
    },
}));

const { storage } = await import('@/sync/domains/state/storageStore');
const { promptStackDocumentChoices } = await import(
    '@/components/settings/prompts/stacks/promptStackDocumentChoices'
);
const { collectManagedInventoryAttention } = await import('./inventory/inventoryAttention');
const { useManagedInventoryAttention } = await import('./inventory/useManagedInventoryAttention');
const { useConfiguredCheckDefinitions } = await import('./inventory/useConfiguredCheckDefinitions');
const { DateTimePickerPopover } = await import('@/components/ui/dateTime/DateTimePickerPopover.web');
const { formatPreviewProgressMegabytes } = await import('@/components/ui/media/MediaDownloadProgress');

function countArrayReads<T>(arr: readonly T[]): { proxy: readonly T[]; getReads: () => number } {
    let reads = 0;
    const proxy = new Proxy(arr, {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    return { proxy, getReads: () => reads };
}

describe('W31-O UI Algorithms & Intl Pass 6 — O(N^2)->O(N) & Intl Cache Cost Contracts', () => {
    afterEach(async () => {
        vi.restoreAllMocks();
        await standardCleanup();
        reachCalls.machineIds.length = 0;
        agentFactsByMachine.clear();
        mockAvailabilityReader.current = null;
        textState.language = 'en-US';
    });

    it('7. promptStackDocumentChoices scales O(N + M) instead of O(N * M) over attachedRefs', () => {
        const artifacts: DecryptedArtifact[] = Array.from({ length: 400 }, (_, i) => ({
            id: `art-${i}`,
            title: `Prompt ${i}`,
            header: { kind: 'prompt_doc.v2', title: `Prompt ${i}` },
            headerVersion: 1,
            createdAt: i,
            updatedAt: i,
            seq: 1,
            isDecrypted: true,
        }));
        const rawAttached: PromptArtifactRefV1[] = Array.from({ length: 200 }, (_, i) => ({
            kind: 'doc',
            artifactId: `art-${i * 2}`,
            serverId: 'srv-home-1',
        }));
        const { proxy: attachedRefs, getReads } = countArrayReads(rawAttached);

        const choices = promptStackDocumentChoices({
            artifacts,
            serverId: 'srv-home-1',
            attachedRefs,
            untitled: 'Untitled',
        });

        expect(choices).toHaveLength(200);
        expect(choices[0]?.id).toBe('art-1');
        // O(M) indexing reads each attachedRef once (200) instead of 400 * 200 = 80,000.
        expect(getReads()).toBeLessThanOrEqual(400);
    });

    it('8. collectManagedInventoryAttention indexes plugin rows and project placements in O(N) instead of O(N^2)', () => {
        const scope = { serverId: 'srv-1', accountId: 'acct-1' };
        const rawRows: ManagedInventoryRow[] = Array.from({ length: 150 }, (_, i) => ({
            kind: 'plugin' as const,
            key: `plugin-row-${i}`,
            scope,
            native: { pluginId: `plug-${i}`, installations: [] } as any,
            installations: [],
        }));
        const { proxy: rows, getReads } = countArrayReads(rawRows);
        const rawNoticeArtifacts = Array.from({ length: 150 }, (_, i) =>
            createAccountNoticeArtifactFixture({
                id: `notice-${i}`,
                ownerAccountId: scope.accountId,
                sourceServerId: scope.serverId,
                updatedAt: 1_000 + i,
                header: {
                    type: 'blocked',
                    source: { kind: 'plugin', pluginId: `plug-${149 - i}`, itemId: `item-${i}` },
                },
            }),
        );
        const notices = projectInboxArtifactItems(
            patchInboxArtifactOrder(
                [],
                rawNoticeArtifacts.flatMap((artifact) => {
                    const entry = readInboxArtifactEntry(artifact);
                    return entry ? [{ next: entry }] : [];
                }),
            ),
            scope.accountId,
        ).openAccountNotices;

        const result = collectManagedInventoryAttention({
            query: { scope, machine: null, projectKey: null },
            rows,
            notices,
            machines: [],
            capabilities: [],
        });

        expect(result).toHaveLength(150);
        // O(rows) Map build reads each row once (150) instead of ~11,325 linear .find() reads.
        expect(getReads()).toBeLessThanOrEqual(300);
    });

    it('9. useManagedInventoryAttention indexes grants and machineAgent rows in O(N), deduplicates placedMachineIds, and stabilizes output', async () => {
        const scope = { serverId: 'srv-1', accountId: 'acct-1' };
        const rawGrants: QualifiedConnectedAccountProfileV4[] = Array.from({ length: 150 }, (_, i) => ({
            ref: { service: MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1, accountId: `mcp-${i}` },
            status: 'connected',
            scopes: [],
            configurationReady: true,
            configurationRevision: 1,
        })) as any;
        const { proxy: grants, getReads: getGrantReads } = countArrayReads(rawGrants);

        const prevProfile = storage.getState().profile;
        const prevProfileScope = storage.getState().profileScope;
        storage.setState({
            profileScope: scope,
            profile: { ...prevProfile, connectedAccountsV4: grants as any },
        });

        const mcpRows = Array.from({ length: 80 }, (_, i) => ({
            kind: 'mcpServer' as const,
            key: `mcp-row-${i}`,
            scope,
            native: {
                id: `mcp-${149 - i}`,
                name: `MCP ${i}`,
                transport: 'http',
                env: {},
                remote: { url: 'https://mcp.example.test', headers: {}, auth: { kind: 'oauth' } },
                enabled: true,
            },
            reach: [
                { machineId: 'm-dup-1', online: true, agents: [{ enabled: true }] },
                { machineId: 'm-dup-2', online: true, agents: [{ enabled: true }] },
            ],
        }));

        const rawAgentRows = Array.from({ length: 60 }, (_, i) => ({
            kind: 'agent' as const,
            subject: 'machineAgent' as const,
            key: `agent-row-${i}`,
            scope,
            native: i === 59 ? 'claude' : `other-agent-${i}`,
            machineIds: Array.from({ length: 30 }, (_, m) => `m-${m}`),
        }));
        const { proxy: agentRows, getReads: getAgentRowReads } = countArrayReads(rawAgentRows);
        for (let m = 0; m < 30; m += 1) {
            agentFactsByMachine.set(`m-${m}`, { agents: [] });
        }

        const families = {
            mcpServer: { rows: mcpRows },
            skill: {
                rows: [{
                    kind: 'skill',
                    key: 'skill-1',
                    scope,
                    native: { skillId: 'sk-1', rules: [], createdAt: 0, reach: [], machines: [] },
                    reach: [{ machineId: 'm-dup-1', online: true }],
                }],
                coverage: 'complete',
            },
            provider: { rows: [] },
            agent: { rows: agentRows },
        } as unknown as ManagedInventoryFamilies;
        const query = { scope, machine: null, projectKey: null } as unknown as ManagedInventoryQuery;
        const rows: readonly ManagedInventoryRow[] = [];

        const results: any[] = [];
        function Harness({ tick }: { tick: number }) {
            const value = useManagedInventoryAttention(query, families, rows, scope);
            results.push(value);
            return React.createElement('View', { testID: `tick-${tick}` });
        }

        const screen = await renderScreen(<Harness tick={0} />);
        await act(async () => {
            await screen.update(<Harness tick={1} />);
        });

        try {
            // O(G) grant indexing reads <= 300 instead of 80 * 150 = 12,000.
            expect(getGrantReads()).toBeLessThanOrEqual(300);
            // O(R) agentRow indexing reads <= 180 instead of 30 * 60 = 1,800.
            expect(getAgentRowReads()).toBeLessThanOrEqual(240);
            // placedMachineIds passed to useReachMachines must be deduplicated (2 unique ids, not 1 + 160 = 161).
            const lastPlaced = reachCalls.machineIds[reachCalls.machineIds.length - 1] ?? [];
            expect(new Set(lastPlaced).size).toBe(lastPlaced.length);
            expect(lastPlaced.length).toBe(2);
            // Unchanged re-render returns referentially stable result object.
            expect(results[results.length - 1]).toBe(results[results.length - 2]);
        } finally {
            storage.setState({ profile: prevProfile, profileScope: prevProfileScope });
        }
    });

    it('10. useConfiguredCheckDefinitions pre-indexes declarations and installed plugins instead of O(T * C * P) scans', async () => {
        const rawDeclarations = Array.from({ length: 80 }, (_, i) => ({
            manifest: {
                id: `decl-${i}`,
                contributes: { healthCheckKinds: [] },
            },
        }));
        const rawInstalledPlugins = Array.from({ length: 80 }, (_, i) => ({
            pluginId: `plug-${i}`,
            installations: [
                {
                    materialization: { machineId: 'm-1', pluginId: `plug-${i}`, materializationId: 'mat-1' },
                    contributorDeclaration: {
                        contributes: {
                            healthCheckKinds: Array.from({ length: 10 }, (_, k) => ({
                                id: `kind-${k}`,
                                title: `Title ${i}-${k}`,
                            })),
                        },
                    },
                },
            ],
        }));

        const { proxy: declarations, getReads: getDeclReads } = countArrayReads(rawDeclarations);
        const { proxy: installedPlugins, getReads: getInstalledReads } = countArrayReads(rawInstalledPlugins);

        mockAvailabilityReader.current = {
            readCurrentAccountExecutionDeclarations: () => declarations,
            readInstalledPlugins: () => ({ kind: 'available', plugins: installedPlugins }),
            readAccountUiProjection: () => null,
        };

        const automations = Array.from({ length: 30 }, (_, i) => ({
            id: `auto-${i}`,
            detail: { kind: 'loaded' },
            triggers: [{
                id: `trig-${i}`,
                kind: 'pluginEvent',
                sourceContractVersion: HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.sourceContractVersion,
                eventRef: HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.eventRefs[0]!,
            }],
        })) as any;

        const lifetime = {
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as any;

        let captured: any = null;
        function Harness() {
            captured = useConfiguredCheckDefinitions(lifetime, true, automations, true);
            return null;
        }

        await renderScreen(<Harness />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(captured?.byTrigger.size).toBe(30);
        // 30 triggers * 5 checks = 150 lookups: O(P) pre-indexing reads each declaration/plugin once (80),
        // NOT 150 * 80 = 12,000!
        expect(getDeclReads()).toBeLessThanOrEqual(200);
        expect(getInstalledReads()).toBeLessThanOrEqual(200);
    });

    it('11. DateTimePickerPopover.web caches Intl.DateTimeFormat across calendar and time renders', async () => {
        const OriginalDateTimeFormat = Intl.DateTimeFormat;
        let constructed = 0;
        const SpyDateTimeFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            constructed += 1;
            return new OriginalDateTimeFormat(...args);
        } as unknown as typeof Intl.DateTimeFormat;
        SpyDateTimeFormat.supportedLocalesOf = OriginalDateTimeFormat.supportedLocalesOf;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: SpyDateTimeFormat });

        const dateScreen = await renderScreen(
            <DateTimePickerPopover
                mode="date"
                anchorRef={{ current: null }}
                value={new Date(2026, 8, 11, 9, 25)}
                accentColor="#888"
                onChange={vi.fn()}
                onDismiss={vi.fn()}
            />,
        );
        for (let day = 12; day <= 15; day += 1) {
            await act(async () => {
                await dateScreen.update(
                    <DateTimePickerPopover
                        mode="date"
                        anchorRef={{ current: null }}
                        value={new Date(2026, 8, day, 9, 25)}
                        accentColor="#888"
                        onChange={vi.fn()}
                        onDismiss={vi.fn()}
                    />,
                );
            });
        }
        const timeScreen = await renderScreen(
            <DateTimePickerPopover
                mode="time"
                anchorRef={{ current: null }}
                value={new Date(2026, 8, 11, 9, 25)}
                accentColor="#888"
                onChange={vi.fn()}
                onDismiss={vi.fn()}
            />,
        );
        for (let minute = 26; minute <= 29; minute += 1) {
            await act(async () => {
                await timeScreen.update(
                    <DateTimePickerPopover
                        mode="time"
                        anchorRef={{ current: null }}
                        value={new Date(2026, 8, 11, 9, minute)}
                        accentColor="#888"
                        onChange={vi.fn()}
                        onDismiss={vi.fn()}
                    />,
                );
            });
        }

        // Before: 5 * 43 + 7 + 5 = 227 constructions. After: <= 4 cached formatters!
        expect(constructed).toBeLessThanOrEqual(4);
    });

    it('12. formatPreviewProgressMegabytes caches Intl.NumberFormat per locale across progress ticks', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructed = 0;
        const SpyNumberFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            constructed += 1;
            return new OriginalNumberFormat(...args);
        } as unknown as typeof Intl.NumberFormat;
        SpyNumberFormat.supportedLocalesOf = OriginalNumberFormat.supportedLocalesOf;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: SpyNumberFormat });

        textState.language = 'en-US';
        let last = { loaded: '', total: '' };
        for (let i = 0; i < 100; i += 1) {
            last = formatPreviewProgressMegabytes({ receivedBytes: i * 100_000, totalBytes: 10_000_000 });
        }
        expect(last).toEqual({ loaded: '9.9', total: '10.0' });
        expect(constructed).toBe(1);

        // Locale change invalidates and creates 1 new formatter for the new locale.
        textState.language = 'de-DE';
        const german = formatPreviewProgressMegabytes({ receivedBytes: 2_500_000, totalBytes: 10_000_000 });
        expect(german.loaded).toContain('2,5');
        expect(constructed).toBe(2);
    });
});
