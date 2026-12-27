import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { canonicalizeProviderContributionKeyV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { projectAvailableProviderContributionsV1 } from '@happier-dev/protocol/providers/connections/sourceFactsV1';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { CapabilityAddDetailAction, CapabilityAddModalBody, openCapabilityAddModalHost, type CapabilityAddModalConfig } from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import type { CustomModalDismissGuard, CustomModalInjectedProps } from '@/modal/types';
import { readAccountAgentProviderDeclarations, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { projectProviderDeclarationDetail, type ProviderDeclarationDetail, type ProviderDeclarationNeed } from '@/providers/catalog/providerDeclarationDetail';
import { Text } from '@/components/ui/text/Text';
import { ProviderIcon } from '@/providers/connection/ProviderIcon';
import { presentDetectedProvider } from '@/providers/connection/detectedProviderPresentation';
import { useProviderSettingsTarget } from '@/providers/hooks/targetMachine';
import { useProviderConnections, type ProviderConnectionRefreshScope } from '@/providers/hooks/useProviderConnections';
import { useRetireProviderStateOnAccountChange } from '@/providers/hooks/accountLifetimeRetirement';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { useAuthoringDraftExitGuard } from '@/utils/navigation/useAuthoringDraftExitGuard';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { ProviderAddDetailSections } from './ProviderAddDetailSections';
import { ProviderErrorItems } from '../ProviderErrorItems';
import { useProviderFeatureAvailability } from '../ProviderFeatureAvailability';
import { buildProviderCollection, providerConnectionDetailRoute, type ProviderAvailableContribution, type ProviderCollectionFoundRow } from '../collection/providerCollectionModel';
import { useProviderConnectionEditor, type ProviderConnectionAuthoringScreenProps } from '../ProviderConnectionAuthoringScreen';
import { providerSetupDraftRoute, useProviderFoundContinuation, type ProviderSetupDraft } from '../collection/useProviderFoundContinuation';

type ProviderAddRow = Readonly<{ kind: 'contribution'; key: string; provider: ProviderAvailableContribution; detail: ProviderDeclarationDetail }>
    | Readonly<{ kind: 'found'; key: string; found: ProviderCollectionFoundRow;
        /** The found server's provider in the catalog: its details say what it needs, works with and holds. */
        contribution: Readonly<{ provider: ProviderAvailableContribution; detail: ProviderDeclarationDetail }> | null }>;
/** A connection the dialog made or switched on, and the name it was offered under. */
export type ProviderAddedConnection = Readonly<{ connectionId: string; label: string }>;
type ProviderAddParams = Readonly<{
    initialTarget?: MachineAdministrationTargetV1;
    /** Which part of the dialog the pressed control names; the catalog when it names none. */
    modeKey?: 'browse' | 'custom';
}> & (
    /** The provider pages: setup and the new provider open there. */
    | Readonly<{ onAdd: (href: string) => void; onCreated?: never }>
    /** A caller that goes on with the new connection: setup stays in the dialog, so the page behind it keeps its work. */
    | Readonly<{ onCreated: (connection: ProviderAddedConnection) => void; onAdd?: never }>
);
type RegisterDismissGuard = (guard: CustomModalDismissGuard | undefined) => void;
type ProviderAddModalProps = Readonly<{
    params: ProviderAddParams;
    registerDismissGuard: RegisterDismissGuard;
    continueAfterClose: (continuation: () => void) => void;
    retire: () => void;
}>;
const TEST_ID = 'providers.add';

/** Every Provider Add entry uses the capability picker; setup remains the existing authoring owner. */
export function openProviderAddModal(params: ProviderAddParams): Readonly<{ close: () => void }> {
    let dismissGuard: CustomModalDismissGuard | undefined;
    let continuation: (() => void) | undefined;
    const modal = openCapabilityAddModalHost(ProviderAddModal, {
        params,
        registerDismissGuard: (guard) => { dismissGuard = guard; },
        continueAfterClose: (next) => { continuation = next; },
        retire: () => modal.close(),
    }, {
        title: t('settingsProvidersCollection.pickerTitle'), testID: TEST_ID,
        onDismissRequest: (reason) => {
            const result = dismissGuard?.(reason);
            if (result === undefined || result === true) return result;
            return Promise.resolve(result).then(allowed => {
                if (allowed === false) continuation = undefined;
                return allowed;
            });
        },
        onRequestClose: () => {
            const next = continuation;
            continuation = undefined;
            next?.();
        },
    });
    return modal;
}

function ProviderAddModal({ params, onClose, registerDismissGuard, continueAfterClose, retire, ...injected }: CustomModalInjectedProps & ProviderAddModalProps) {
    const { theme } = useUnistyles();
    const { enabled } = useProviderFeatureAvailability();
    const accountLifetime = useRetireProviderStateOnAccountChange(retire);
    const target = useProviderSettingsTarget({ initialTarget: params.initialTarget });
    const initialTarget = target.selection.initialTarget;
    const localDiscoveryEnabled = useFeatureEnabled('providers.localDiscovery');
    const query = useProviderConnections({ enabled: enabled && target.accountAddressAvailable,
        machineId: target.machineId, serverId: target.accountServerId });
    const refresh = React.useCallback(async (scope?: ProviderConnectionRefreshScope) => { await query.refresh(scope); }, [query.refresh]);
    const [mode, setMode] = React.useState<string>(params.modeKey ?? 'browse');
    const [setup, setSetup] = React.useState<Readonly<{ key: number; label: string; draft: ProviderSetupDraft }> | null>(null);
    const openDraft = (draft: ProviderSetupDraft, label: string) => {
        if (!accountLifetime?.isCurrent()) return;
        if (params.onCreated) {
            setSetup(current => ({ key: (current?.key ?? 0) + 1, label, draft }));
            setMode('setup');
            return;
        }
        const { onAdd } = params;
        continueAfterClose(() => { if (accountLifetime?.isCurrent()) onAdd(providerSetupDraftRoute(draft, initialTarget)); });
        onClose();
    };
    const openConnection = (connectionId: string, label: string) => {
        continueAfterClose(() => {
            if (!accountLifetime?.isCurrent()) return;
            if (params.onCreated) params.onCreated({ connectionId, label });
            else params.onAdd(providerConnectionDetailRoute(connectionId, { machine: initialTarget }));
        });
        onClose();
    };
    const customEditor = useProviderConnectionEditor({
        initialTarget,
        fixedTarget: params.onCreated !== undefined,
        onCreated: connectionId => openConnection(connectionId, t('settingsProvidersCollection.customEndpoint')),
        onDiscard: onClose,
    }, mode === 'custom', true);
    const foundLabel = React.useRef('');
    const foundContinuation = useProviderFoundContinuation({ target, refresh,
        openDraft: draft => openDraft(draft, foundLabel.current),
        openConnection: connectionId => openConnection(connectionId, foundLabel.current) });
    const [search, setSearch] = React.useState('');
    const available = React.useMemo(() => {
        // The Account declaration owner supplies bundled and admitted dynamic Providers.
        const declarations = new Map(readAccountProviderDeclarations(query.declarationContext)
            .map(declaration => [canonicalizeProviderContributionKeyV1(declaration.contributionKey), declaration]));
        const agents = new Map(readAccountAgentProviderDeclarations({ kind: 'account' }).map(agent => [agent.agentTargetKey, agent]));
        for (const agent of readAccountAgentProviderDeclarations(query.declarationContext)) agents.set(agent.agentTargetKey, agent);
        const agentDeclarations = [...agents.values()];
        return projectAvailableProviderContributionsV1({ connections: query.catalog?.connections ?? [], definitions: [...declarations.values()] })
            .map(provider => ({ provider, detail: projectProviderDeclarationDetail(declarations.get(canonicalizeProviderContributionKeyV1(provider.contributionKey))!, agentDeclarations) }));
    }, [query.catalog?.connections, query.declarationContext]);
    const found = React.useMemo(() => buildProviderCollection({ data: query.data, query: '', localDiscoveryEnabled,
        declarationContext: query.declarationContext }).found, [query.data, query.declarationContext, localDiscoveryEnabled]);
    const rows = React.useMemo<readonly ProviderAddRow[]>(() => {
        if (!enabled || !target.accountAddressAvailable) return [];
        const needle = search.trim().toLocaleLowerCase();
        const byContribution = new Map(available.map(entry => [canonicalizeProviderContributionKeyV1(entry.provider.contributionKey), entry]));
        return [
            ...found.map(row => ({ kind: 'found' as const, key: row.key, found: row,
                contribution: byContribution.get(canonicalizeProviderContributionKeyV1(foundContributionKey(row))) ?? null })),
            ...available.map(({ provider, detail }) => ({ kind: 'contribution' as const, key: `contribution:${provider.contributionKey}`, provider, detail })),
        ].filter(row => title(row).toLocaleLowerCase().includes(needle));
    }, [available, enabled, found, search, target.accountAddressAvailable]);
    // A row's mark stands in its leading column; the details' at the header's mark size (as MCP and Agents draw them).
    const mark = (row: ProviderAddRow, size = 20) => <ProviderIcon contributionKey={row.kind === 'contribution' ? row.provider.contributionKey
        : foundContributionKey(row.found)}
        icon={row.kind === 'contribution' ? row.provider.icon : row.found.icon} size={size} color={theme.colors.text.secondary} />;
    function renderFrame(setupEditor?: ProviderEditor) {
    const config: CapabilityAddModalConfig<ProviderAddRow> = {
        title: t('settingsProvidersCollection.pickerTitle'), testID: TEST_ID,
        initialModeKey: setup ? 'setup' : params.modeKey ?? 'browse',
        onModeChange: setMode,
        modes: [
            { key: 'browse', label: t('settingsProvidersCollection.menuCatalogCategory'), icon: 'magnifying-glass', kind: 'catalog' },
            // A custom endpoint is set up in the dialog by the one authoring owner; saving opens the new provider.
            { key: 'custom', label: t('settingsProvidersCollection.customEndpoint'), icon: 'plus', kind: 'input',
                renderBody: customEditor.render },
            // The chosen provider's own setup, beside the catalog it came from.
            ...(setup && setupEditor ? [{ key: 'setup', label: setup.label, icon: 'plug' as const, kind: 'input' as const,
                renderBody: setupEditor.render }] : []),
        ],
        catalog: { query: search, onQueryChange: setSearch, searchPlaceholder: t('settingsProviders.searchPlaceholder'),
            items: rows, itemKey: row => row.key, loading: query.loading && available.length === 0,
            groups: [
                { key: 'found', title: t('settingsProvidersCollection.addFoundGroup'), itemKeys: rows.filter(row => row.kind === 'found').map(row => row.key) },
                { key: 'providers', title: t('settingsProvidersCollection.addProvidersGroup'), itemKeys: rows.filter(row => row.kind === 'contribution').map(row => row.key) },
            ].filter(group => group.itemKeys.length > 0),
            anatomy: buildCapabilityCollectionAnatomy({ title, description, facts: () => ({}), mark: row => mark(row),
                accessibilityLabel: row => [title(row), description(row)].filter(Boolean).join(', '),
                testID: row => `${TEST_ID}:item:${row.key}` }),
            empty: <EmptyState layout="line" title={t(search.trim() ? 'settingsProviders.searchEmptyTitle' : 'settingsProviders.emptyTitle')} /> },
        // What the computer could not say concerns the servers found on it; a catalog provider needs only the Account.
        renderDetail: row => <>
            <CapabilityDetailHeader title={title(row)} purpose={purpose(row) ?? undefined} mark={mark(row, 28)}
                facts={row.kind === 'found' && row.found.kind === 'candidate' ? (() => {
                    const candidate = row.found.candidate;
                    const details = presentDetectedProvider(candidate,
                        target.machineRows.find(machine => machine.target.machineId === candidate.machineId)?.displayName ?? candidate.machineId);
                    const facts = headerFacts(row);
                    return { ...facts, extra: [...(facts.extra ?? []), details.where, details.availability] };
                })() : headerFacts(row)} testID={`${TEST_ID}:detail:${row.key}`} />
            <CapabilityAddDetailAction />
            {row.kind === 'contribution'
                ? <ProviderAddDetailSections name={row.provider.name} detail={row.detail} testID={`${TEST_ID}:detail:${row.key}`} />
                : row.contribution
                    ? <ProviderAddDetailSections name={row.contribution.provider.name}
                        detail={row.contribution.detail} testID={`${TEST_ID}:detail:${row.key}`} /> : null}
            {query.error || row.kind === 'found' && query.machineError || foundContinuation.mutation.error || foundContinuation.selectionError
                ? <ProviderErrorItems size="line" error={foundContinuation.selectionError ?? foundContinuation.mutation.error ?? query.error ?? query.machineError}
                    retry={foundContinuation.mutation.error ? foundContinuation.mutation.retry : refresh} /> : null}
        </>,
        detailFooter: row => ({
            ...(row.kind === 'contribution' && row.detail.nextStep ? {
                provenance: <Text variant="meta" style={{ color: theme.colors.text.secondary }}>{t('settingsProvidersCollection.addNextApiKey')}</Text>,
            } : {}),
            primary: {
                label: t(row.kind === 'contribution' ? 'settingsProvidersCollection.connect' : row.found.kind === 'candidate'
                    ? 'settingsProvidersCollection.connect' : 'settingsProvidersCollection.start'),
                ...(row.kind === 'found' && row.found.kind === 'installation' && !row.found.installation.managedStartAvailable
                    ? { disabledReason: description(row) ?? t('settingsProviders.local.installedNotRunning') } : {}),
                onPress: async () => {
                    if (row.kind === 'contribution') {
                        openDraft({ contributionKey: row.provider.contributionKey }, row.provider.name);
                        return null;
                    }
                    foundLabel.current = title(row);
                    const result = row.found.kind === 'candidate'
                        ? await foundContinuation.connectDetectedCandidate(row.found.candidate)
                        : await foundContinuation.startLocalInstallation(row.found.installation);
                    if (result?.status !== 'success') return null;
                    if (params.onCreated && 'connection' in result) {
                        openConnection(result.connection.connectionId, foundLabel.current);
                        return null;
                    }
                    return { itemId: row.key };
                },
            },
        }),
    };
        return <ProviderAddFrame customEditor={customEditor} setupEditor={setupEditor}
            registerDismissGuard={registerDismissGuard} onClose={onClose}>
            <CapabilityAddModalBody key={setup?.key ?? 0} {...injected} onClose={onClose} config={config} />
        </ProviderAddFrame>;
    }

    return setup ? <ProviderSetupEditor key={setup.key} presented={mode === 'setup'} editor={{
        initialTarget,
        contributionKey: setup.draft.contributionKey,
        candidateId: setup.draft.candidateId,
        displayName: setup.draft.displayName ?? undefined,
        onCreated: connectionId => openConnection(connectionId, setup.label),
        onDiscard: onClose,
    }}>{renderFrame}</ProviderSetupEditor> : renderFrame();
}

type ProviderEditor = ReturnType<typeof useProviderConnectionEditor>;

function ProviderSetupEditor(props: Readonly<{
    presented: boolean;
    editor: ProviderConnectionAuthoringScreenProps;
    children: (editor: ProviderEditor) => React.ReactNode;
}>) {
    return props.children(useProviderConnectionEditor(props.editor, props.presented, true));
}

function ProviderAddFrame({ customEditor, setupEditor, registerDismissGuard, onClose, children }: React.PropsWithChildren<Readonly<{
    customEditor: ProviderEditor;
    setupEditor?: ProviderEditor;
    registerDismissGuard: RegisterDismissGuard;
    onClose: () => void;
}>>) {
    const customDirty = customEditor.dirtyRef.current;
    const setupDirty = setupEditor?.dirtyRef.current === true;
    const dirty = customDirty || setupDirty;
    const dirtyRef = React.useRef(dirty);
    dirtyRef.current = dirty;
    const discard = () => {
        if (customEditor.dirtyRef.current) customEditor.discard();
        if (setupEditor?.dirtyRef.current) setupEditor.discard();
    };
    const dirtyEditor = customDirty === setupDirty ? undefined : customDirty ? customEditor : setupEditor;
    const { requestExit } = useAuthoringDraftExitGuard({
        isDirty: dirty,
        isDirtyRef: dirtyRef,
        onDiscard: discard,
        canSave: dirtyEditor?.canSave,
        onSave: dirtyEditor?.save,
        onContinue: onClose,
        message: t('settingsProviders.authoring.unsavedDescription'),
    });
    React.useLayoutEffect(() => {
        registerDismissGuard(() => {
            dirtyRef.current = customEditor.dirtyRef.current || setupEditor?.dirtyRef.current === true;
            return requestExit();
        });
        return () => registerDismissGuard(undefined);
    }, [customEditor.dirtyRef, registerDismissGuard, requestExit, setupEditor?.dirtyRef]);
    return children;
}

/** The header's one sentence: what connecting gives you (the row's kind line moves to the header facts). */
function purpose(row: ProviderAddRow): string | null {
    if (row.kind === 'found') return description(row);
    return t(row.detail.auth?.required ? 'settingsProvidersCollection.addDescription' : 'settingsProvidersCollection.addDetail.purpose', { provider: row.provider.name });
}
function headerFacts(row: ProviderAddRow): React.ComponentProps<typeof CapabilityDetailHeader>['facts'] {
    // A found server's header carries its catalog provider's facts, as that provider's own details do.
    const entry = row.kind === 'contribution' ? row : row.contribution;
    if (entry === null) return {};
    const { provider, detail } = entry;
    const extra = [provider.kind === 'frontier' || provider.kind === 'local' ? null : t(`settingsProviders.kind.${provider.kind}`),
        provider.provenance === 'external' ? t('settingsProviders.compatibility.experimental') : null].filter((fact): fact is string => fact !== null);
    return detail.source.provenance === 'first_party' ? { source: { kind: 'happier' }, extra } : { extra };
}
function foundContributionKey(found: ProviderCollectionFoundRow): string {
    return found.kind === 'candidate' ? found.candidate.contributionKey : found.installation.contributionKey;
}

const ROW_NEED_COPY = {
    apiKey: 'settingsProvidersCollection.addDetail.rowNeeds.apiKey',
    connectedAccount: 'settingsProvidersCollection.addDetail.rowNeeds.connectedAccount',
    localServer: 'settingsProvidersCollection.addDetail.rowNeeds.localServer',
    apiKeyOptional: 'settingsProvidersCollection.addDetail.rowNeeds.apiKeyOptional',
    nothing: 'settingsProvidersCollection.addDetail.rowNeeds.nothing',
} as const satisfies Record<ProviderDeclarationNeed, string>;

function title(row: ProviderAddRow): string { return row.kind === 'contribution' ? row.provider.name : row.found.title; }
function description(row: ProviderAddRow): string | null {
    if (row.kind === 'found') return row.found.kind === 'candidate'
        ? t('settingsProvidersCollection.foundOnThisMachine')
        : t(row.found.installation.status === 'app_running_server_off' ? 'settingsProviders.local.appRunningServerOff' : 'settingsProviders.local.installedNotRunning');
    // A catalog row says what connecting asks for and which agents use it (lab `m:provider`), from the declaration only;
    // the kind word moves to the details header. The local kind's "Runs on this machine" stays off: found rows say where.
    const { needs: declared, worksWith } = row.detail;
    // The row leads with the need that blocks most: a required key, an account, a server, then an optional key.
    const lead = (['apiKey', 'connectedAccount', 'localServer', 'apiKeyOptional'] as const).find(need => declared.includes(need)) ?? 'nothing';
    const needs = t(ROW_NEED_COPY[lead]);
    const agents = [...new Set(worksWith.map(fit => fit.name ?? t('settingsProvidersCollection.addDetail.worksWithAgent')))];
    return [needs, agents.length > 0 ? formatAgentNameListFolded(agents, 2) : null,
        row.provider.provenance === 'external' ? t('settingsProviders.compatibility.experimental') : null].filter(Boolean).join(' · ') || null;
}
