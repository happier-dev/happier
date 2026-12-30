import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentStaticModels } from '@happier-dev/agents';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import {
    createProviderErrorV1} from '@happier-dev/protocol/providers/errors';
import {
    DEFAULT_PROVIDER_SETTINGS_V1} from '@happier-dev/protocol/providers/settings/v1';
import {
    ProviderConnectionIdSchema} from '@happier-dev/protocol/providers/ids';
import {
    serializeModelVisibilityRefV1,
    type ProviderBoundModelRef,
} from '@happier-dev/protocol/providers/selection/v1';
import type { DaemonProviderCurrentSelectionRecoveryV1 } from '@happier-dev/protocol/rpc';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { SessionModelProjectionGroup } from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import type { OptionPickerOverlayProps } from '@/components/sessions/pickers/OptionPickerOverlay';
import { Item } from '@/components/ui/lists/Item';
import { createResolvedAgentCatalogEntryFixture } from '@/dev/testkit/fixtures/agentCatalogFixtures';
import { findTestInstanceByTypeWithProps, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createStorageModuleStub } from '@/dev/testkit/mocks/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { applyProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } from '@/sync/store/settings/providerCatalogSnapshot';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

import {
    installProfileEditFormModuleMocks,
    profileEditFormTestState,
    resetProfileEditFormTestState,
} from './profileEditFormTestHelpers';
import { resolveProfileBackendTargetKeyForEntry } from './profileBackendEntryStorage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let settingsState = settingsParse({});
let providersFeatureEnabled = true;
let optionPickerOverlayProps: Array<OptionPickerOverlayProps<ProviderBoundModelRef | null>> = [];
let providerProjectionGroups: SessionModelProjectionGroup[] = [];
let providerCurrentSelectionRecovery: DaemonProviderCurrentSelectionRecoveryV1 | null = null;
const providerProjectionRefresh = vi.fn(async () => {});

// Hoisted, unlike the helper's registration below: the static `@/dev/testkit` imports reach the
// model-picker presentation (via the sync graph), so the key-echoing text mock must exist first.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

resetProfileEditFormTestState();
installProfileEditFormModuleMocks({
    storageModule: () => createStorageModuleStub({
        useSettings: () => settingsState,
        useSetting: (key: string) => key === 'providerDefaultModelSelectionsByAgentTargetKeyV1' ? {} : undefined,
    }),
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (
        featureId: string,
        scope?: Readonly<{ scopeKind?: string; serverId?: string | null }>,
    ) => providersFeatureEnabled
        && featureId === 'providers'
        && scope?.scopeKind === 'spawn'
        && scope.serverId === 'server-profile',
}));

vi.mock('@/providers/hooks/useProviderModelProjection', async importOriginal => ({
    ...await importOriginal<typeof import('@/providers/hooks/useProviderModelProjection')>(),
    useProviderModelProjection: () => {
        const data = {
            status: 'success',
            agentTargetKey: 'agent:happier.agent.claude/claude',
            groups: providerProjectionGroups,
            currentSelectionRecovery: providerCurrentSelectionRecovery,
        };
        return {
            data,
            shownData: data,
            error: null,
            loading: false,
            status: 'success',
            refresh: providerProjectionRefresh,
        };
    },
}));

vi.mock('@/components/sessions/pickers/OptionPickerOverlay', () => ({
    OptionPickerOverlay: (props: OptionPickerOverlayProps<ProviderBoundModelRef | null>) => {
        optionPickerOverlayProps.push(props);
        return React.createElement('OptionPickerOverlay');
    },
}));

const { Modal, ModalProvider } = await vi.importActual<typeof import('@/modal')>('@/modal');

function renderProfileRouting(fields: React.ReactElement) {
    return renderScreen(<ModalProvider>{fields}</ModalProvider>);
}

function preferredModelRow(screen: Awaited<ReturnType<typeof renderProfileRouting>>) {
    const row = findTestInstanceByTypeWithProps(screen, Item, { title: 'profiles.preferredModel.title' });
    if (!row) throw new Error('Expected the preferred model row');
    return row;
}

function claudeEntry(): ResolvedBackendCatalogEntry {
    return {
        agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId: 'claude' }),
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        backendTargetKey: 'agent:claude',
        kind: 'builtInAgent',
        backendId: 'claude',
        agentId: 'claude',
        catalogAgentId: 'claude',
        builtInAgentId: 'claude',
        iconAgentId: 'claude',
        title: 'Claude',
        subtitle: 'Claude',
        cliAuthBackgroundCheckSafe: false,
    };
}

function staleProviderGroup() {
    const connectionId = ProviderConnectionIdSchema.parse('pc_stale');
    return {
        connectionId,
        providerName: 'Gateway',
        connectionName: 'Stale cache',
        connectionRole: 'named',
        connectionDisplayNameMode: 'custom',
        connectionRevision: 1,
        authorization: { authorized: true },
        manualModelPolicy: 'allowed',
        supportsFreeformModelIds: true,
        suppressedConnectedServiceIds: [],
        modelLoadAction: 'descriptor_absent',
        rows: [{
            ref: {
                agentTargetKey: 'agent:claude',
                providerConnectionId: connectionId,
                modelId: 'stale-provider-model',
            },
            descriptor: { id: 'stale-provider-model', name: 'Stale Provider model' },
            sources: { manual: false, static: true, probe: false },
            confidence: 'verified_static',
            compatibility: {
                result: {
                    status: 'verified',
                    selectedProtocol: 'openai-responses',
                    evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-07-12' },
                },
                compatibilityFingerprint: 'compatibility:v1:stale',
                confirmed: true,
            },
            endpointHealth: 'available',
            catalog: { stale: false },
            loadState: 'unknown',
            visibility: 'visible',
        }],
    } satisfies SessionModelProjectionGroup;
}

function experimentalProviderGroup() {
    const base = staleProviderGroup();
    const row = base.rows[0]!;
    return {
        ...base,
        connectionRevision: 7,
        rows: [{
            ...row,
            ref: {
                ...row.ref,
                agentTargetKey: 'agent:happier.agent.claude/claude',
                modelId: 'experimental-provider-model',
            },
            descriptor: { id: 'experimental-provider-model', name: 'Experimental Provider model' },
            compatibility: {
                result: {
                    status: 'experimental',
                    selectedProtocol: 'openai-responses',
                    reasons: ['compatibility_evidence_missing'],
                    confirmationScope: { kind: 'model', modelId: 'experimental-provider-model' },
                },
                compatibilityFingerprint: 'compatibility:v1:experimental-provider-model',
                confirmed: false,
            },
        }],
    } satisfies SessionModelProjectionGroup;
}

function sameModelProviderGroup(input: Readonly<{
    connectionId: string;
    connectionName: string;
}>) {
    const base = staleProviderGroup();
    const connectionId = ProviderConnectionIdSchema.parse(input.connectionId);
    const row = base.rows[0]!;
    return {
        ...base,
        connectionId,
        connectionName: input.connectionName,
        rows: [{
            ...row,
            ref: {
                ...row.ref,
                providerConnectionId: connectionId,
                modelId: 'shared-provider-model',
            },
            descriptor: {
                id: 'shared-provider-model',
                name: 'Shared Provider model',
            },
        }],
    } satisfies SessionModelProjectionGroup;
}

describe('saved model preference row', () => {
    const previousScope = getStorage().getState().settingsScope;
    beforeEach(() => {
        settingsState = settingsParse({});
        providersFeatureEnabled = true;
        profileEditFormTestState.modalShowSpy.mockImplementation((config: Parameters<typeof Modal.show>[0]) => Modal.show(config));
        optionPickerOverlayProps = [];
        providerProjectionGroups = [];
        providerCurrentSelectionRecovery = null;
        providerProjectionRefresh.mockClear();
        getStorage().setState({ settingsScope: { serverId: 'server-profile', accountId: 'profile-routing-fixture' } });
        resetProviderCatalogSnapshotsForTests();
    });
    afterEach(async () => {
        await act(async () => { Modal.hideAll(); });
        resetProviderCatalogSnapshotsForTests();
        getStorage().setState({ settingsScope: previousScope });
    });

    it('renders a hidden current native model as disabled recovery and omits other hidden native models', async () => {
        const models = getAgentStaticModels('claude');
        expect(models.length).toBeGreaterThanOrEqual(3);
        const current = models[0]!;
        const hiddenNonCurrent = models[1]!;
        const visible = models[2]!;
        const entry = claudeEntry();
        const agentTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
        const hiddenCurrentKey = serializeModelVisibilityRefV1({
            scope: 'agent', agentTargetKey, providerConnectionId: null, modelId: current.id,
        });
        const hiddenNonCurrentKey = serializeModelVisibilityRefV1({
            scope: 'agent', agentTargetKey, providerConnectionId: null, modelId: hiddenNonCurrent.id,
        });
        settingsState = settingsParse({
            providerSettingsV1: {
                ...DEFAULT_PROVIDER_SETTINGS_V1,
                modelVisibilityByRef: {
                    [hiddenCurrentKey]: 'hidden',
                    [hiddenNonCurrentKey]: 'hidden',
                },
            },
        });
        // Visibility is now authored by the scoped Provider catalog, not legacy Settings.
        applyProviderCatalogSnapshot({ serverId: 'server-profile', accountId: 'profile-routing-fixture' }, {
            status: 'ready', revision: 1, catalog: splitProviderSettingsV1({
                ...DEFAULT_PROVIDER_SETTINGS_V1,
                modelVisibilityByRef: { [hiddenCurrentKey]: 'hidden', [hiddenNonCurrentKey]: 'hidden' },
            }).catalog,
        }, true);
        const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
        const screen = await renderProfileRouting(<PreferredModelRowTestHost agentId="claude" agentTargetKey={agentTargetKey} machineId={null} serverId="server-profile"
            selection={{
                v: 1,
                updatedAt: 1,
                ref: { agentTargetKey, providerConnectionId: null, modelId: current.id },
            }}
            onChange={vi.fn()} />);

        const row = preferredModelRow(screen);
        expect(row.props.subtitle).toBe(current.name);
        expect(row.props.detail).toBeUndefined();
        await pressTestInstanceAsync(row);

        const options = optionPickerOverlayProps.at(-1)?.sections?.flatMap((section) => section.options) ?? [];
        expect(options.find((option) => option.value?.modelId === current.id)).toMatchObject({
            disabled: true,
        });
        expect(options.some((option) => option.value?.modelId === hiddenNonCurrent.id)).toBe(false);
        expect(options.find((option) => option.value?.modelId === visible.id)?.disabled).not.toBe(true);
    });

    it('keeps the exact Provider connection distinguishable in the closed preferred-model summary', async () => {
        const work = sameModelProviderGroup({
            connectionId: 'pc_work',
            connectionName: 'Work',
        });
        const personal = sameModelProviderGroup({
            connectionId: 'pc_personal',
            connectionName: 'Personal',
        });
        providerProjectionGroups = [work, personal];
        const entry = claudeEntry();
        const agentTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
        const selected = personal.rows[0]!.ref;
        const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
        const screen = await renderScreen(<PreferredModelRowTestHost agentId="claude" agentTargetKey={agentTargetKey} machineId={null} serverId="server-profile"
            selection={{ v: 1, updatedAt: 1, ref: selected }}
            onChange={vi.fn()} />);

        const preferredModelRow = screen.findAll((row) => (
            typeof row.props.onPress === 'function'
            && row.props.title === 'profiles.preferredModel.title'
        )).at(-1);
        expect(preferredModelRow).toBeTruthy();
        expect(preferredModelRow?.props.subtitle).toBe('Shared Provider model');
        expect(preferredModelRow?.props.detail).toContain('Personal');
        expect(preferredModelRow?.props.detail).not.toContain('Work');
        expect(preferredModelRow?.props.accessibilityLabel).toBe(
            'profiles.preferredModel.title. Gateway · Personal, Shared Provider model',
        );
    });

    it('keeps a missing exact Provider selection truthful in the closed summary', async () => {
        const entry = claudeEntry();
        const agentTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
        const selected = {
            agentTargetKey,
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_deleted'),
            modelId: 'missing-model',
        };
        providerCurrentSelectionRecovery = {
            kind: 'connection_deleted',
            ref: selected,
            error: createProviderErrorV1('provider_connection_not_found', {
                connectionId: selected.providerConnectionId,
                machineId: 'machine-profile',
            }),
            displaySnapshot: {
                providerName: 'Gateway',
                connectionName: 'Retired connection',
                modelName: 'Previous model',
            },
        };
        const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
        const screen = await renderScreen(<PreferredModelRowTestHost agentId="claude" agentTargetKey={agentTargetKey} machineId="machine-profile" serverId="server-profile"
            selection={{ v: 1, updatedAt: 1, ref: selected }}
            onChange={vi.fn()} />);

        const preferredModelRow = screen.findAll((row) => (
            typeof row.props.onPress === 'function'
            && row.props.title === 'profiles.preferredModel.title'
        )).at(-1);
        expect(preferredModelRow).toBeTruthy();
        expect(preferredModelRow?.props.subtitle).toBe('Previous model');
        expect(preferredModelRow?.props.detail).toBe('settingsProviders.errors.notFoundDescription');
        expect(preferredModelRow?.props.accessibilityLabel).toBe(
            'profiles.preferredModel.title. Gateway, Retired connection, Previous model. settingsProviders.errors.notFoundDescription',
        );
    });

    it('does not expose a retained Provider projection after the target-server feature decision disables Providers', async () => {
        providersFeatureEnabled = false;
        providerProjectionGroups = [staleProviderGroup()];
        const entry = claudeEntry();
        const agentTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
        const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
        const screen = await renderProfileRouting(<PreferredModelRowTestHost agentId="claude" agentTargetKey={agentTargetKey} machineId="machine-profile" serverId="server-profile"
            onChange={vi.fn()} />);

        await pressTestInstanceAsync(preferredModelRow(screen));

        expect(optionPickerOverlayProps.at(-1)).toBeDefined();
        const options = optionPickerOverlayProps.at(-1)?.sections?.flatMap((section) => section.options) ?? [];
        expect(options.some((option) => option.value?.providerConnectionId === 'pc_stale')).toBe(false);
    });

    it('saves an experimental Profile preference at the press', async () => {
        providerProjectionGroups = [experimentalProviderGroup()];
        const entry = claudeEntry();
        const agentTargetKey = resolveProfileBackendTargetKeyForEntry(entry);
        const onPreferredModelChange = vi.fn();
        const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
        const screen = await renderProfileRouting(<PreferredModelRowTestHost agentId="claude" agentTargetKey={agentTargetKey} machineId="machine-profile" serverId="server-profile"
            onChange={onPreferredModelChange} />);

        await pressTestInstanceAsync(preferredModelRow(screen));
        const experimentalRef = experimentalProviderGroup().rows[0]!.ref;
        const experimentalOption = optionPickerOverlayProps.at(-1)?.sections
            ?.flatMap((section) => section.options)
            .find((option) => option.value?.modelId === experimentalRef.modelId);
        expect(experimentalOption?.disabled).not.toBe(true);
        await act(async () => {
            optionPickerOverlayProps.at(-1)?.onSelect(experimentalRef);
            await Promise.resolve();
        });

        expect(onPreferredModelChange).toHaveBeenCalledWith(expect.objectContaining({
            v: 1,
            ref: experimentalRef,
        }));
    });

});

describe('SlimProfileAgentDefaultsFields per-agent defaults', () => {
    function codexEntry(): ResolvedBackendCatalogEntry {
        return {
            ...claudeEntry(),
            agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId: 'codex' }),
            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
            backendTargetKey: 'agent:codex',
            backendId: 'codex',
            agentId: 'codex',
            catalogAgentId: 'codex',
            builtInAgentId: 'codex',
            iconAgentId: 'codex',
            title: 'Codex',
            subtitle: 'Codex',
        };
    }

    it('summarizes a per-agent section in one row and opens the agents on demand', async () => {
        const claude = claudeEntry();
        const { SlimProfileAgentDefaultsFields } = await import('./SlimProfileRoutingFields');
        const render = (persistence: Record<string, 'persisted' | 'direct'>) => renderScreen(<SlimProfileAgentDefaultsFields
            entries={[claude, codexEntry()]}
            defaultPermissionModeByTargetKey={{}}
            defaultPersistenceModeByTargetKey={persistence}
            onPermissionDefaultsChange={vi.fn()}
            onPersistenceDefaultsChange={vi.fn()}
        />);
        const summaryOf = (screen: Awaited<ReturnType<typeof render>>) => screen
            .findAll((node) => node.props.testID === 'profile-routing.storage.header' && typeof node.props.title === 'string').at(0);
        const agentTriggers = (screen: Awaited<ReturnType<typeof render>>) => screen.findAll((node) => (
            node.props.itemTrigger?.title === 'Claude' || node.props.itemTrigger?.title === 'Codex'
        ));

        expect(summaryOf(await render({}))?.props.subtitle).toBe('profiles.agentDefaults.allAccountDefault');

        const screen = await render({ [resolveProfileBackendTargetKeyForEntry(claude)]: 'direct' });
        expect(summaryOf(screen)?.props.subtitle).toBe('profiles.agentDefaults.changedFor');
        expect(agentTriggers(screen)).toHaveLength(0);
        await act(async () => {
            summaryOf(screen)?.props.onPress?.();
        });
        expect(agentTriggers(screen)).toHaveLength(2);
    });

    it.each(['slim', 'legacy'] as const)('saves a configured ACP permission from the %s defaults', async (editor) => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { AgentExecutionTargetV1Schema } = await import('@happier-dev/protocol/agents/executionTargetV1');
        const { BackendTargetKeyV2Schema } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { projectSessionStartPresetV1, resolveSessionStartV1 } = await import('@happier-dev/protocol/sessions/creation/resolveSessionStartV1');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { SlimProfileAgentDefaultsFields } = await import('./SlimProfileRoutingFields');
        const { LegacyProfileDefaultsSections } = await import('./legacy/LegacyProfileDefaultsSections');
        const entry = getResolvedBackendCatalogEntries({
            enabledAgentIds: [],
            acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
                id: 'custom-backend', name: 'custom-backend', title: 'Custom Backend',
                launch: { kind: 'command', command: 'custom-acp', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
            }] }) },
        }).find((candidate) => candidate.kind === 'configuredBackend')!;
        const key = resolveProfileBackendTargetKeyForEntry(entry);
        const save = vi.fn();

        if (editor === 'slim') {
            const screen = await renderScreen(<SlimProfileAgentDefaultsFields
                entries={[entry]} permissionCeiling="read-only"
                defaultPermissionModeByTargetKey={{}} defaultPersistenceModeByTargetKey={{}}
                onPermissionDefaultsChange={save} onPersistenceDefaultsChange={vi.fn()}
            />);
            const section = screen.findAll((node) => node.props.testID === 'profile-routing.permissions.header'
                && typeof node.props.onPress === 'function').at(0);
            expect(section).toBeDefined();
            await act(async () => { section?.props.onPress(); });
            const menu = screen.findByType<typeof DropdownMenu>(DropdownMenu);
            expect(menu.props.items?.map((item) => item.id)).toEqual(['__account__', 'read-only']);
            await act(async () => { menu.props.onSelect?.('read-only'); });
        } else {
            const screen = await renderScreen(<LegacyProfileDefaultsSections
                resolvedBackendEntries={[entry]} supportedDirectBackendEntries={[]} compatibilityByTargetKey={{ [key]: true }}
                defaultPermissionModesByTargetKey={{}} sessionDefaultPermissionModeByTargetKey={{}} accountDefaultPermissionModes={{}}
                defaultTranscriptStorageModesByTargetKey={{}} accountTranscriptStorageDefaults={{ byTargetKey: {}, globalDefault: 'persisted' }}
                externalSessionsEnabled={false} openPermissionTargetKey={key} setOpenPermissionTargetKey={vi.fn()}
                openStorageTargetKey={null} setOpenStorageTargetKey={vi.fn()} popoverBoundaryRef={{ current: null }}
                getPermissionAgentId={(candidate) => candidate.agentId} getDisplayAgentIconName={() => 'terminal'}
                getPermissionIconName={() => 'shield'} setDefaultPermissionMode={(targetKey, mode) => save({ [targetKey]: mode })}
                setDefaultTranscriptStorageMode={vi.fn()}
            />);
            const menu = screen.findByType<typeof DropdownMenu>(DropdownMenu);
            expect(menu.props.items?.map((item) => item.id)).toContain('read-only');
            await act(async () => { menu.props.onSelect?.('read-only'); });
        }

        expect(save).toHaveBeenCalledWith({ [key]: 'read-only' });
        const preset = projectSessionStartPresetV1(LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1,
            defaultPermissionModeByTargetKey: save.mock.lastCall?.[0],
        }));
        const routing = { target: AgentExecutionTargetV1Schema.parse(entry.backendTarget), key: BackendTargetKeyV2Schema.parse(key) };
        const start = resolveSessionStartV1({
            composer: { target: routing }, account: {}, managed: {}, preset,
            routingFor: (targetKey) => targetKey === routing.key ? routing : undefined,
        });
        expect(start).toMatchObject({ ok: true, fields: { permissionMode: 'read-only' } });
    });

    it('leaves the chosen Agent out: its permission is the Permission row', async () => {
        const claude = claudeEntry();
        const { SlimProfileAgentDefaultsFields } = await import('./SlimProfileRoutingFields');
        const screen = await renderScreen(<SlimProfileAgentDefaultsFields
            entries={[claude, codexEntry()]}
            chosenAgentTargetKey={resolveProfileBackendTargetKeyForEntry(claude)}
            defaultPermissionModeByTargetKey={{}}
            defaultPersistenceModeByTargetKey={{}}
            onPermissionDefaultsChange={vi.fn()}
            onPersistenceDefaultsChange={vi.fn()}
        />);
        await act(async () => {
            screen.findAll((node) => node.props.testID === 'profile-routing.permissions.header' && typeof node.props.title === 'string').at(0)?.props.onPress?.();
        });
        expect(screen.findAll((node) => node.props.itemTrigger).map((node) => node.props.itemTrigger.title)).toEqual(['Codex']);
    });
});
