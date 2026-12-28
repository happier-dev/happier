import * as React from 'react';
import { View } from 'react-native';
import { MACHINE_MANAGE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import { type ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isMachineProvisionerAttachmentOnlyV1, readMachineProvisionerCredentialPurposeSelectorPathsV1, readMachineProvisionerSessionPlacementV1, type MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useListPresentation } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useMachinesSettingsGroups } from '../machinesSettingsViewModel';
import { selectPresetHomeGroups } from '../collection/useMachineAddOptions';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { useMachineListForServer } from '@/sync/store/hooks';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useManagedProvisioners } from './useManagedProvisioners';
import { readManagedProvisionerFailureCode } from './managedProvisionerClient';
import { readManagedProvisionerAvailabilities } from './managedProvisionerAvailability';
import { describeManagedProvisionerAccountConnection, describeManagedProvisionerReadiness } from './managedProvisionerReadiness';
import { useQualifiedConnectedAccountTargetPresentations, type QualifiedConnectedAccountPresentationTarget } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { describeManagedProvisionerFailure, useManagedProvisionerPresentation, useManagedProvisionerRuntimeHost } from './useManagedProvisionerPresentation';
import { MachineProvisionerFlowTiles, MachineProvisionerSections, MachineProvisionerSectionsSkeleton } from './MachineProvisionerSections';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { buildMachineAddHref } from '../collection/machineCollectionModel';
import { ManagedScopeRow } from './ManagedScopeRow';
import { managedProvisionerStatusHint, type ManagedProvisionerCard } from './managedMachineDisplay';
import { useManagedControllerScope, type ManagedControllerDraftSelection } from './useManagedControllerScope';
import { managedConfiguratorSoleUsableCredentials } from './managedConfiguratorModel';
import { buildManagedMachineConfigurationRoute } from './managedMachineConfigurationRoute';
import { readMachineProvisionerHostAvailability } from '@happier-dev/cli-common/machines/managed/provisioners';
import { showManagedGetTheAppModal } from './ManagedGetTheAppModal';
import { homeAdministrationReachPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { createPluginSurfaceActionFailure } from '@/components/plugins/surfaces/actionFailure';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** The cloud group's one hand-off names no single provider (R8-8). */
const showCloudHandoff = () => showManagedGetTheAppModal();

/** The availability checks this device can ask for: one per current offer its placement lets it read here. */
function provisionerCheckRequests(input: Readonly<{
    provisioners: MachineProvisionersListResultV1['provisioners']; isCurrentFor: (id: string) => boolean;
    accountHost: ReturnType<typeof useManagedProvisionerRuntimeHost>; controller: ManagedControllerV1 | undefined; homeId: string;
    accounts: Parameters<typeof managedConfiguratorSoleUsableCredentials>[1]; accountsPending: boolean;
}>) {
    return input.provisioners.flatMap(provisioner => {
        const id = buildQualifiedPluginContributionKey(provisioner.contribution);
        if (!input.isCurrentFor(id)) return [];
        const accountHost = input.accountHost && input.accountHost !== 'unavailable' ? input.accountHost : undefined;
        if (!accountHost && needsRuntimeHost(provisioner, input.controller)) return [];
        const placement = readMachineProvisionerHostAvailability({ ...(accountHost ?? { host: 'native' as const }),
            provisioner: provisioner.descriptor, acquireExecutionTarget: provisioner.acquireExecutionTarget, controller: input.controller });
        if (!placement.available || placement.requiresController) return [];
        const checkController = placement.controller;
        // A kind is checked with the one account it can use, as step two selects it (the configurator model owns that
        // rule); until the Account's names are read, which accounts are signed out is unknown, so a kind with accounts waits.
        if (input.accountsPending && provisioner.credentialPurposes?.some(({ options }) => options.length > 0)) return [];
        const credentials = managedConfiguratorSoleUsableCredentials(provisioner, input.accounts);
        return [{ id, occurrenceId: provisioner.occurrenceId,
            nativeInput: { homeId: input.homeId, ...(checkController ? { controller: checkController } : {}), contribution: provisioner.contribution,
                ...(credentials ? { credentials } : {}) } }];
    });
}

/** Host discovery is needed before placing Account roles or any recipe without a controller. */
function needsRuntimeHost(provisioner: MachineProvisionersListResultV1['provisioners'][number], controller: ManagedControllerV1 | undefined): boolean {
    return !controller || provisioner.acquireExecutionTarget === 'account';
}

export type ManagedProvisionerSelection = Readonly<{ serverId: string; provisioner: string; controller?: ManagedControllerV1; connectPurpose?: string }>;
export type MachineProvisionerPickerProps = Readonly<{
    serverId: string; presetOnly?: boolean;
    /** Machine Security configures sandboxes on its named controller. */
    controller?: ManagedControllerV1;
    draftControllerSelection?: ManagedControllerDraftSelection;
    sessionPlacement?: 'controller-local';
    /** Where "Set up this computer" leads when no machine here can manage yet (the Add form switches its own path). */
    onSetUpThisComputer?: () => void;
    /** Local presentation handoff to the same configurator, without navigation or acquisition. */
    onSelectProvisioner?: (selection: ManagedProvisionerSelection) => void;
    onSelectSetupOnly?: (serverId: string) => void;
    /**
     * The one-off flow's first step (lab machine-pick-1204 o-1): the cards become choice tiles, and the flow sheet's
     * footer ("Nothing is created until you start" · Continue) is published here; Continue takes the chosen card's step.
     */
    flow?: Readonly<{
        setFooter: (footer: React.ReactNode | null) => void;
        /** The flow leaves for a page (the Machine's Isolation): the host closes first. */
        onLeave: () => void;
        /** The kind chosen before the person came Back from step two: it stays chosen. */
        chosen?: string;
    }>;
}>;
type ProvisionerCardDemand = 'all' | Readonly<{ id: string; title: string }> | null;
const NO_PROVISIONERS: MachineProvisionersListResultV1['provisioners'] = [];
const NO_ACCOUNT_TARGETS: readonly QualifiedConnectedAccountPresentationTarget[] = [];
const NO_ACCOUNTS: ReadonlyArray<never> = [];

export function MachineProvisionerPicker(props: MachineProvisionerPickerProps) {
    return props.serverId ? <MachineProvisionerCatalog key={props.serverId} {...props} />
        : <MachineProvisionerHomeChoice {...props} />;
}

function MachineProvisionerHomeChoice(props: MachineProvisionerPickerProps) {
    const { visibleMachineGroups } = useMachinesSettingsGroups(false);
    const homes = selectPresetHomeGroups(visibleMachineGroups);
    const [chosenHome, setChosenHome] = React.useState('');
    if (chosenHome && homes.some(home => home.serverId === chosenHome)) {
        return <MachineProvisionerCatalog key={chosenHome} {...props} serverId={chosenHome} />;
    }
    if (chosenHome) setChosenHome('');
    return <View testID="managed-picker"><ItemGroup title={t('managedMachines.receipt.joins')}>
        {homes.map(home => {
            const profileId = getServerProfileById(home.serverId)?.id ?? home.serverId;
            return <Item key={home.serverId} testID={`managed-picker.home:${profileId}`} title={home.serverName} onPress={() => setChosenHome(home.serverId)} />;
        })}
    </ItemGroup></View>;
}

/**
 * The provider catalog's one reading for a Home and a controller: its offers as cards (status, repair, the next
 * step), what waits for a computer, and the page-level line. The Add-a-machine picker paints it as sections; a
 * Machine's Add a sandbox sheet paints the same cards as its kind list.
 */
export function useMachineProvisionerCatalog(props: MachineProvisionerPickerProps, cardDemand: ProvisionerCardDemand = 'all') {
    const handler = React.useRef<(registration: ActionApprovalRegistration) => void>(() => {});
    const onApprovalPending = React.useCallback((registration: ActionApprovalRegistration) => handler.current(registration), []);
    // "Managed from": the Machine that runs the offers placed on a Machine. The invoking host can also place
    // an Account role on it when the browser cannot run that role.
    const scope = useManagedControllerScope({ serverId: props.serverId, preferred: props.controller,
        delegatedPreset: props.controller !== undefined, observeThisComputer: !props.presetOnly && !props.controller,
        draftSelection: props.draftControllerSelection,
        testIDPrefix: 'managed-picker.controller' });
    const controller = props.presetOnly ? undefined : scope.controller;
    // The chosen machine's pushed presence: while it is offline, what it runs is said offline, never "Ready" from its last check.
    const controllerOffline = controller !== undefined && scope.controllerOffline;
    const catalog = useManagedProvisioners(props.serverId, onApprovalPending, controller);
    const readsCards = cardDemand !== null;
    const accountInventory = useQualifiedConnectedAccountTargetPresentations({
        binding: readsCards && !props.presetOnly ? catalog.binding : null, targets: NO_ACCOUNT_TARGETS, readAccounts: true,
    });
    const allCards = cardDemand === 'all';
    const selectedCard = cardDemand && cardDemand !== 'all' ? catalog.provisionersByKey.get(cardDemand.id) : undefined;
    const provisioners = React.useMemo(() => {
        if (!readsCards) return NO_PROVISIONERS;
        const source = allCards ? catalog.provisioners : selectedCard ? [selectedCard] : NO_PROVISIONERS;
        return source.filter(({ descriptor }) => !isMachineProvisionerAttachmentOnlyV1(descriptor) && (
            props.sessionPlacement !== 'controller-local' || descriptor.sessionPlacement?.kind === 'controller-local'
        ));
    }, [readsCards, allCards, selectedCard, catalog.provisioners, props.sessionPlacement]);
    const { checks, setChecks, isCurrentFor } = catalog;
    React.useEffect(() => {
        if (props.presetOnly || !accountInventory.resolved || accountInventory.accounts.length === 0) return;
        // A controller can supply the whole catalog before the Account declarations have loaded.
        // Their credential/configuration policy still belongs to the Account declaration owner.
        const reader = catalog.accountReader;
        for (const pluginId of new Set(provisioners.filter(provisioner => {
            const outcome = checks[buildQualifiedPluginContributionKey(provisioner.contribution)];
            return (outcome?.kind === 'failed' ? outcome.code
                : outcome?.kind === 'succeeded' ? outcome.value.code : undefined) === 'credential_unavailable';
        }).map(provisioner => provisioner.contribution.pluginId))) {
            const selected = reader?.readCurrentAccountExecution(pluginId);
            if (selected?.kind === 'unavailable' && selected.code === 'plugin_ui_declaration_pending') {
                void reader?.ensureCurrentAccountExecution(pluginId);
            }
        }
    }, [props.presetOnly, catalog.accountReader, provisioners, checks, accountInventory.resolved, accountInventory.accounts]);
    const approval = useActionApprovalContinuation({ serverId: props.serverId, scopeKey: JSON.stringify([props.serverId, catalog.binding?.accountId]), onExecuted: () => {} });
    handler.current = approval.requestApproval;
    const router = useRouter();
    const [error, setError] = React.useState<string | null>(null);
    const [repairOperation, setRepairOperation] = React.useState<Readonly<{
        id: string; binding: ServerCredentialAccountScopeBinding; controller: ManagedControllerV1 | undefined;
    } & ({ kind: 'pending' } | { kind: 'opened' }
        | { kind: 'failed'; outcome: NonNullable<ManagedProvisionerCard['repairFailure']> })> | null>(null);
    const compact = useViewportClass() === 'compact';
    const presentation = useManagedProvisionerPresentation({ serverId: props.serverId, controller: readsCards ? controller : undefined,
        accountScope: readsCards ? catalog.binding?.scope : undefined,
        purpose: props.presetOnly ? 'presentation' : 'picker', declarationsOnly: props.presetOnly, onApprovalPending });
    const { localized, markFor } = presentation;
    const accountHost = useManagedProvisionerRuntimeHost({ serverId: props.serverId, accountScope: !readsCards || props.presetOnly ? undefined : catalog.binding?.scope });
    const repairAbort = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => repairAbort.current?.abort(), [catalog.binding, controller]);
    React.useEffect(() => {
        const binding = catalog.binding;
        if (!readsCards || props.presetOnly || !binding || !catalog.homeId || !catalog.client || catalog.reading) return;
        const abort = new AbortController();
        const retirement = binding.onRetire(() => abort.abort());
        // The last answers stay while this read runs, even across a refreshed binding of the same Account;
        // a settled read replaces them, and another Account never sees them.
        // The controller returns one group of answers. Account-hosted checks can settle independently.
        const current = () => !abort.signal.aborted && binding.isCurrent();
        type Availability = Awaited<ReturnType<typeof readManagedProvisionerAvailabilities>[number]>;
        let pendingChecks: Record<string, Availability> | null = null;
        let flushHandle: number | null = null;
        let microtaskScheduled = false;
        const flushChecks = () => {
            flushHandle = null;
            microtaskScheduled = false;
            const batch = pendingChecks;
            pendingChecks = null;
            if (batch && current()) setChecks(previous => ({ ...previous, ...batch }));
        };
        const enqueueCheck = (id: string, result: Availability) => {
            pendingChecks ??= {};
            pendingChecks[id] = result;
            if (flushHandle !== null || microtaskScheduled) return;
            if (typeof requestAnimationFrame === 'function') {
                flushHandle = requestAnimationFrame(flushChecks);
            } else {
                microtaskScheduled = true;
                queueMicrotask(flushChecks);
            }
        };
        const readChecks = async () => {
          try {
            const requests = provisionerCheckRequests({ provisioners, isCurrentFor, accountHost, controller, homeId: catalog.homeId!,
                accounts: accountInventory.resolved ? accountInventory.accounts : NO_ACCOUNTS, accountsPending: accountInventory.loading && !accountInventory.resolved });
            await Promise.all(readManagedProvisionerAvailabilities({ binding, client: catalog.client!, signal: abort.signal, onApprovalPending }, requests)
                .map(async (read, index) => {
                    const result = await read;
                    if (current()) enqueueCheck(requests[index]!.id, result);
                }));
          } finally {
            if (flushHandle !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushHandle);
            flushChecks();
          }
        };
        void readChecks().then(() => { if (current()) setError(null); })
            .catch(() => { if (current()) setError('unavailable'); });
        return () => {
            if (flushHandle !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushHandle);
            pendingChecks = null;
            abort.abort();
            retirement.dispose();
        };
    }, [readsCards, props.presetOnly, catalog.binding, catalog.homeId, catalog.client, provisioners, catalog.reading, controller, onApprovalPending, accountHost, setChecks, isCurrentFor, accountInventory.resolved, accountInventory.accounts, accountInventory.loading, accountInventory.resolved]);
    // A kind's own Retry asks that kind again; the catalog and the other kinds' answers stand (REREVIEW-E-1208 defect 10).
    const recheck = useEventCallback((id: string) => {
        const binding = catalog.binding;
        if (!binding?.isCurrent() || !catalog.homeId || !catalog.client) return;
        const requests = provisionerCheckRequests({ provisioners: provisioners.filter(provisioner =>
            buildQualifiedPluginContributionKey(provisioner.contribution) === id), isCurrentFor, accountHost, controller, homeId: catalog.homeId,
            accounts: accountInventory.resolved ? accountInventory.accounts : NO_ACCOUNTS, accountsPending: accountInventory.loading && !accountInventory.resolved });
        if (requests.length === 0) { catalog.refresh(); return; }
        const abort = new AbortController();
        const retirement = binding.onRetire(() => abort.abort());
        void Promise.all(readManagedProvisionerAvailabilities({ binding, client: catalog.client, signal: abort.signal, onApprovalPending }, requests)
            .map(async (read, index) => {
                const result = await read;
                if (!abort.signal.aborted && binding.isCurrent()) setChecks(previous => ({ ...previous, [requests[index]!.id]: result }));
            })).catch(() => {}).finally(() => retirement.dispose());
    });
    const open = (contribution: string, placedController: ManagedControllerV1 | undefined, connectPurpose?: string) => {
        if (!catalog.isCurrentFor(contribution)) return;
        const handoff = placedController ? { controller: placedController } : {};
        if (props.onSelectProvisioner) {
            if (catalog.binding?.isCurrent()) props.onSelectProvisioner({ serverId: props.serverId, provisioner: contribution, ...handoff,
                ...(connectPurpose ? { connectPurpose } : {}) });
            return;
        }
        router.push(buildManagedMachineConfigurationRoute({ serverId: props.serverId, provisioner: contribution,
            ...handoff, ...(props.presetOnly ? { presetOnly: true } : {}),
            ...(connectPurpose ? { connectPurpose } : {}) }) as never);
    };
    // Home reachability belongs to the page (one line with its fix); native readiness facts stay on their cards.
    let homeUnreachable = false;
    const catalogNeedsManage = catalog.error === MACHINE_MANAGE_REQUIRED;
    let checkNeedsManage = false;
    const waiting: string[] = [];
    // Two provisioners of one product ("Cua") are told apart by what each creates, from their own declarations;
    // a card and the list of what waits for a computer name them the same way.
    const titleCounts = new Map<string, number>();
    const titledProvisioners = provisioners.map(provisioner => {
        const title = cardDemand && cardDemand !== 'all' ? cardDemand.title : localized(provisioner.contribution.pluginId, provisioner.descriptor.title);
        if (allCards) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
        return { provisioner, title };
    });
    const titleOf = (title: string, kind: string | undefined) => (titleCounts.get(title) ?? 0) > 1 && kind
        ? `${title} ${kind}` : title;
    const cards: ManagedProvisionerCard[] = titledProvisioners.flatMap<ManagedProvisionerCard>(({ provisioner, title: baseTitle }) => {
        const kind = provisioner.descriptor.kindTitle ? localized(provisioner.contribution.pluginId, provisioner.descriptor.kindTitle) : undefined;
        const title = titleOf(baseTitle, kind);
        const id = buildQualifiedPluginContributionKey(provisioner.contribution);
        const isCurrent = isCurrentFor(id);
        const local = readMachineProvisionerSessionPlacementV1(provisioner.descriptor, {})?.kind === 'controller-local';
        if (props.presetOnly) return [{ id, title,
            description: provisioner.descriptor.description ? localized(provisioner.contribution.pluginId, provisioner.descriptor.description) : '',
            location: local ? 'local' : 'cloud', billing: provisioner.descriptor.billing.location, enrollmentRole: provisioner.descriptor.enrollmentRole,
            acquire: provisioner.acquireExecutionTarget === 'daemon' ? 'daemon' : 'account', canSetUpHere: true,
            mark: (size: number) => markFor(provisioner, size),
            status: { tone: 'none', label: '' }, action: { kind: 'choose', label: t('managedMachines.add.action.choose'),
                onPress: () => open(id, undefined), disabled: !isCurrent } }];
        const location = provisioner.descriptor.billing.location;
        const currentRepair = repairOperation?.id === id && repairOperation.binding === catalog.binding
            && repairOperation.controller?.machineId === controller?.machineId
            && repairOperation.controller?.installationId === controller?.installationId ? repairOperation : null;
        const needsHost = needsRuntimeHost(provisioner, controller);
        const hostPending = needsHost && accountHost === null;
        const hostUnavailable = needsHost && accountHost === 'unavailable';
        const outcome = hostUnavailable ? undefined : checks[id];
        // The provisioner's own browser-reachability fact, read by the same owner that refuses its acquire.
        const placement = readMachineProvisionerHostAvailability({ ...(accountHost && accountHost !== 'unavailable' ? accountHost : { host: 'native' as const }),
            provisioner: provisioner.descriptor, acquireExecutionTarget: provisioner.acquireExecutionTarget, controller });
        if (placement.requiresController && local) { waiting.push(title); return []; }
        // A kind with a controller-local variant retains its offline status in either group.
        const offline = controllerOffline && provisioner.descriptor.sessionPlacement?.kind === 'controller-local';
        const needsApp = !hostPending && !hostUnavailable && !placement.available && !placement.requiresController;
        const accountSelection = catalog.accountReader?.readCurrentAccountExecution(provisioner.contribution.pluginId);
        const accountConnection = accountSelection?.kind === 'available' ? describeManagedProvisionerAccountConnection({
            manifest: accountSelection.manifest, descriptor: provisioner.descriptor,
            accounts: accountInventory.resolved ? accountInventory.accounts : undefined, now: Date.now(),
        }) : undefined;
        const checkFailure = hostUnavailable ? 'unavailable'
            : outcome?.kind === 'failed' ? readManagedProvisionerFailureCode(outcome) : null;
        if (checkFailure === MACHINE_MANAGE_REQUIRED) checkNeedsManage = true;
        // A retained offer still needs the selected controller to admit it. Independent Account offers keep their own answer.
        const needsManage = checkFailure === MACHINE_MANAGE_REQUIRED || (catalogNeedsManage && !isCurrent && placement.controller !== undefined);
        const readiness = describeManagedProvisionerReadiness({
            check: !needsManage && outcome?.kind === 'succeeded' ? outcome.value : undefined,
            failure: needsManage ? MACHINE_MANAGE_REQUIRED : checkFailure, accountConnection });
        const repairAction = readiness.repair?.action;
        // Conditionally credentialed providers enter their selector form before offering account setup.
        const connectPurpose = readiness.kind === 'needsAccount' ? provisioner.credentialPurposes?.find(({ purpose }) =>
            readMachineProvisionerCredentialPurposeSelectorPathsV1(provisioner.descriptor, purpose.purpose).length === 0)?.purpose.purpose : undefined;
        // A failed read keeps the offer with a reason and an explicit retry, never an empty disabled card.
        if (readiness.homeUnreachable) homeUnreachable = true;
        // The floor says the state in a word (lab m-add); the provider's own words, or why a check failed, are the hint.
        const statusLabel = placement.requiresController ? t('managedMachines.add.status.needsSetup') : offline ? t('status.offline') : needsApp ? t('managedMachines.add.status.needsApp')
            : readiness.homeUnreachable ? t('managedMachines.add.status.needsSetup')
            : readiness.kind === 'needsAccount' ? t('managedMachines.add.status.noAccount')
            : readiness.kind === 'ready' ? t('managedMachines.add.status.ready')
            : readiness.kind === 'needsInstall' ? t('managedMachines.add.status.notInstalled')
            : readiness.kind === 'needsSetup' ? t('managedMachines.add.status.needsSetup')
            : readiness.kind === 'unavailable' ? t('managedMachines.add.status.unavailable')
            : t('managedMachines.add.status.checking');
        // The catalog's notice covers all its cards. Isolation's single-kind setup has no catalog notice.
        const hint = offline || placement.requiresController || needsApp || readiness.homeUnreachable || readiness.kind === 'ready' ? undefined
            : needsManage ? (!allCards ? t('toolView.actionOutcome.cause.machineManageRequired') : undefined)
            : readiness.status ? managedProvisionerStatusHint(localized(provisioner.contribution.pluginId, readiness.status), statusLabel)
            : readiness.failure && readiness.kind === 'unavailable' ? describeManagedProvisionerFailure(readiness.failure) : undefined;
        return [{ id, title,
            description: provisioner.descriptor.description ? localized(provisioner.contribution.pluginId, provisioner.descriptor.description) : '',
            ...(hint ? { hint } : {}),
            ...(kind !== undefined ? { kind } : {}),
            location: local ? 'local' : 'cloud', billing: location, enrollmentRole: provisioner.descriptor.enrollmentRole,
            acquire: placement.executionTarget,
            canSetUpHere: !needsManage && placement.available && !placement.requiresController
                && (readiness.canConfigure || readiness.kind === 'unavailable' || repairAction !== undefined),
            ...(readiness.kind !== 'ready' ? { needsSetup: true as const } : {}),
            ...(outcome || needsManage || hostUnavailable ? { readiness: readiness.kind } : {}),
            ...(!outcome && readiness.kind === 'unverified' && !offline && !needsApp && !placement.requiresController ? { checking: true as const } : {}),
            ...(placement.requiresController ? { requiresController: true as const } : {}),
            ...(readiness.homeUnreachable ? { homeUnreachable: true as const } : {}),
            ...(readiness.repair ? { repairAction: readiness.repair.action,
                ...(readiness.repair.setupSources ? { setupSources: readiness.repair.setupSources } : {}) } : {}),
            mark: (size: number) => markFor(provisioner, size),
            repairFailure: currentRepair?.kind === 'failed' ? currentRepair.outcome : undefined,
            ...(currentRepair?.kind === 'pending' ? { repairPending: true as const } : {}),
            // Amber means "needs you": a service nobody connected or a tool not yet installed is an offer, so it stays quiet.
            // Unknown billing is not a state: the slot says the next step, or nothing beyond the readiness word.
            status: { tone: offline ? 'none' : readiness.tone, label: statusLabel },
            // Its configurator picks the Machine that runs it: the card offers the same Choose as a ready one.
            action: placement.requiresController ? { kind: 'choose', label: t('managedMachines.add.action.choose'),
                onPress: () => open(id, undefined), disabled: !isCurrent || hostPending || hostUnavailable }
            : offline ? { kind: 'choose', label: t('managedMachines.add.action.choose'), onPress: () => {}, disabled: true }
            : needsApp ? { kind: 'handoff', label: t('managedMachines.add.action.getTheApp'),
                onPress: () => showManagedGetTheAppModal(title) }
            : readiness.homeUnreachable ? { kind: 'repair', label: t('homeGovernance.reach.setAddress'),
                onPress: () => router.push(homeAdministrationReachPath(props.serverId) as never) }
            // Only the card's own failed check offers Retry here; a failed controller catalog is said once, by the
            // page line and its Retry, while each card keeps the step its own answer gives (Connect pairs with No account).
            : readiness.kind === 'unavailable' && !needsManage ? { kind: 'retry', label: t('common.retry'), onPress: () => recheck(id) }
            // Opening an install guide cannot tell us the install completed: offer its existing check again.
            : repairAction && currentRepair?.kind === 'opened'
                ? { kind: 'retry', label: t('machinePresets.setup.tab.checkAgain'), onPress: () => { setRepairOperation(null); catalog.refresh(); } }
            : repairAction ? { kind: 'repair', repair: readiness.repair?.kind === 'connect' ? 'connect' : readiness.repair?.kind === 'install' ? 'install' : 'setUp',
                label: t(readiness.repair?.kind === 'connect' ? 'managedMachines.add.action.connect'
                : readiness.repair?.kind === 'install' ? 'managedMachines.add.action.getApp' : 'managedMachines.add.action.setUp'),
                disabled: currentRepair?.kind === 'pending', onPress: () => {
                const binding = catalog.binding;
                if (!binding?.isCurrent()) return;
                repairAbort.current?.abort();
                const abort = new AbortController(); repairAbort.current = abort;
                const pending = { kind: 'pending' as const, id, binding, controller };
                setRepairOperation(pending);
                void presentation.repair(repairAction, binding, abort.signal).then(outcome => {
                    if (abort.signal.aborted || !binding.isCurrent()) return;
                    if (outcome.ok) { setRepairOperation({ kind: 'opened', id, binding, controller }); catalog.refresh(); }
                    else setRepairOperation({ kind: 'failed', id, binding, controller, outcome });
                }).catch(() => { if (!abort.signal.aborted && binding.isCurrent()) setRepairOperation({ kind: 'failed', id, binding, controller,
                    outcome: createPluginSurfaceActionFailure('unavailable', 'unavailable') }); })
                    .finally(() => setRepairOperation(previous => previous === pending ? null : previous));
            } } : { kind: 'choose', label: t(connectPurpose ? 'managedMachines.add.action.connect' : 'managedMachines.add.action.choose'),
                onPress: () => open(id, placement.controller, connectPurpose),
                // Retained checks describe the card; its answering catalog owns whether the handoff is current.
                ...(!isCurrent || hostPending || !readiness.canConfigure
                    ? { disabled: true } : {}) } }];
    });
    const controllerNames = useMachineListForServer(props.serverId, Boolean(scope.machine), true, 'name');
    const controllerName = scope.machine ? getMachineSentenceName(scope.machine, undefined, controllerNames ?? []) : '';
    const managedFromChoice = scope.chip && (!controller || (scope.selection?.candidates.length ?? 0) > 1) ? scope.chip : undefined;
    // A kind whose own check failed says so on its tile, with its Retry; the sheet speaks only when every one of
    // several kinds failed to answer, a cause they share (REREVIEW-E-1208 defect 10: one cause, said once).
    const checkResults = Object.values(checks);
    const failedCheck = allCards && checkResults.length > 1
        && checkResults.every(result => result.kind === 'failed' && result.code !== 'credential_unavailable') ? checkResults[0] : undefined;
    const checkFailed = failedCheck?.kind === 'failed';
    const failure = catalog.error ?? error ?? (failedCheck?.kind === 'failed' ? failedCheck.code : null);
    // A list that loaded with some checks failed is a partial read: its cards stay, and the line says only that.
    const partialRead = !catalog.error && !error && checkFailed && cards.length > 0;
    // The controller's own state, said once, and only about a catalog that answered: while the first read
    // runs, the skeleton holds the page and nothing asks for a Machine yet.
    // Account providers need no Machine (plan 58): "none online" is said only once the catalog has nothing else to offer.
    const scopeState = !allCards || props.presetOnly || catalog.loading ? null : !controller ? (scope.hasCandidates && (scope.hasOnlineCandidate || cards.length === 0)
            ? <SurfaceStateCard testID="managed-picker.no-online-controller" kind="unavailable" size="line"
            title={t(scope.hasOnlineCandidate ? 'managedMachines.add.chooseController' : 'managedMachines.add.noOnlineController')} />
            : null)
        // Offline is said once, on the page, from the controller's presence; a check failing because of it adds nothing.
        : controllerOffline ? <SurfaceStateCard testID="managed-picker.controller-offline" kind="unavailable" size="line"
            title={t('managedMachines.add.controllerOffline', { controller: controllerName })} />
        : catalogNeedsManage || (!catalog.error && checkNeedsManage)
            ? <SurfaceStateCard testID="managed-picker.unavailable" kind="unavailable" size="line"
                diagnosticCode={MACHINE_MANAGE_REQUIRED}
                title={managedFromChoice
                    ? t('managedMachines.add.controllerManageChooseAnother', {
                        computer: controllerName || t('machine.thisMachineInSentence'),
                        managedFrom: t('managedMachines.config.managedFrom'),
                    })
                    : t('managedMachines.add.controllerManageAskForAccess', {
                        computer: controllerName || t('machine.thisMachineInSentence'),
                    })} />
        : failure ? <SurfaceStateCard testID="managed-picker.unavailable" kind="error" size="line" diagnosticCode={failure}
            diagnosticDetail={failure ? describeManagedProvisionerFailure(failure) : undefined}
            title={t(partialRead ? 'managedMachines.add.checksUnreadable' : 'managedMachines.add.controllerUnreadable', { controller: controllerName })}
            action={{ label: t('common.retry'), onPress: catalog.refresh }} />
        // A Machine's sandbox catalog has nothing to make here; "create a machine" is the Add-a-machine picker's line.
        : cards.length === 0 ? <SurfaceStateCard testID="managed-picker.empty" kind="empty" size="line"
            title={props.sessionPlacement === 'controller-local'
                ? t('machineDetailPage.isolation.add.noKinds', { machine: controllerName })
                : t('managedMachines.providers.empty')} />
        : null;
    const localResourceCheck = allCards ? Object.values(checks).find(result => result.kind === 'succeeded' && result.value.localResources) : undefined;
    const localResources = localResourceCheck?.kind === 'succeeded' ? localResourceCheck.value.localResources : undefined;
    const localDescription = !allCards || props.presetOnly ? '' : !compact && localResources?.availableCpuCores !== undefined && localResources.availableMemoryBytes !== undefined
        && localResources.availableDiskBytes !== undefined
        ? t('managedMachines.add.localDescription', { computer: controllerName, cores: String(localResources.availableCpuCores),
            memory: formatAppDataBytes(localResources.availableMemoryBytes, { kind: 'memory' }), disk: formatAppDataBytes(localResources.availableDiskBytes, { kind: 'storage' }) })
        : t('managedMachines.add.localDescriptionShort', { computer: controllerName });
    const pageSections = useListPresentation() === 'page' && !compact;
    // "Managed from" sits where it applies: on the section of offers a Machine runs (MachineProvisionerSections).
    const sectionScope = !props.presetOnly && scope.chip ? { chip: scope.chip, placement: pageSections ? 'header' as const : 'row' as const } : undefined;
    const shown = cards.length > 0 || waiting.length > 0;
    const retryMachineList = () => { void getSyncSingleton().refreshMachines({ serverId: props.serverId }).catch(() => {}); };
    const setUpThisComputer = props.onSetUpThisComputer ?? (() =>
        router.push(buildMachineAddHref({ path: 'thisComputer', serverId: props.serverId }) as never));
    // The first read reserves the catalog's own layout (its cards' skeletons), not a lone loading line.
    const reading = !shown && (catalog.loading || !props.presetOnly && !scope.hasCandidates && scope.machineList === 'loading');
    // What the folded computer-run kinds wait for: a computer added at all, one online, or a choice among online ones.
    const waitingFor: 'computer' | 'online' | 'choice' = !scope.hasCandidates ? 'computer' : scope.hasOnlineCandidate ? 'choice' : 'online';
    return { approval, router, cards, waiting, waitingFor, scope, scopeState, homeUnreachable, catalog, compact, localDescription,
        sectionScope, shown, reading, pageSections, retryMachineList, setUpThisComputer, controllerName, controller, managedFromChoice };
}

function MachineProvisionerCatalog(props: MachineProvisionerPickerProps) {
    const { approval, router, cards, waiting, waitingFor, scope, scopeState, homeUnreachable, catalog, compact, localDescription,
        sectionScope, shown, reading, pageSections, retryMachineList, setUpThisComputer, controllerName, controller, managedFromChoice } = useMachineProvisionerCatalog(props);
    const flow = props.flow;
    const [chosenId, setChosenId] = React.useState<string | null>(flow?.chosen ?? null);
    const chosen = chosenId === null ? undefined : cards.find(card => card.id === chosenId);
    // Cards are rebuilt each render: the footer depends on whether Continue can be pressed, and presses through one stable handler.
    const canContinue = chosen !== undefined && !chosen.action.disabled;
    const continueWithChosen = useEventCallback(() => { if (chosen && !chosen.action.disabled) chosen.action.onPress(); });
    const setFlowFooter = flow?.setFooter;
    React.useEffect(() => {
        if (!setFlowFooter) return;
        setFlowFooter(<ModalCardFooterActions note={t('managedOneOff.nothingCreated')} noteTestID="managed-picker.flow.note">
            <RoundButton testID="managed-picker.flow.continue" title={t('common.continue')} disabled={!canContinue}
                onPress={continueWithChosen} />
        </ModalCardFooterActions>);
    }, [setFlowFooter, canContinue, continueWithChosen]);
    React.useEffect(() => setFlowFooter ? () => setFlowFooter(null) : undefined, [setFlowFooter]);
    const openIsolation = flow && controller ? () => {
        flow.onLeave();
        router.push(machinePageHref({ door: 'rail', target: { machineId: controller.machineId, serverId: props.serverId },
            tab: { id: 'security', page: 'isolation' } }) as never);
    } : undefined;
    // Several Machines can run the local kinds: which one stays a choice, drawn as the flow's field, not a card;
    // one Machine needs none, and the "On <machine>" group names it (lab o-1). The first read draws it too.
    const flowManagedFrom = flow ? managedFromChoice : undefined;
    const openApproval = () => router.push(buildApprovalHref(approval.approvalId!, props.serverId) as never);
    const homeCaveat = homeUnreachable ? <SurfaceStateCard testID="managed-picker.caveat" kind="warning" size="line" title={t('managedMachines.add.homeUnreachable')}
        action={{ label: t('homeGovernance.reach.setAddress'), onPress: () => router.push(homeAdministrationReachPath(props.serverId) as never) }} /> : null;
    useCurrentUiContextLocalCommands(approval.approvalId ? [{
        key: 'approval.open', title: t('approvals.details'), invoke: openApproval,
    }] : []);
    return <View testID="managed-picker">
        {props.onSelectSetupOnly ? <ItemGroup surface="none">
            <Item testID="managed-picker.setup-only" title={t('machinePresets.setup.title')}
                subtitle={t('machinePresets.setupOnlyPurpose')} subtitleLines={0}
                disabled={!catalog.binding}
                onPress={() => { if (catalog.binding?.isCurrent()) props.onSelectSetupOnly?.(props.serverId); }} />
        </ItemGroup> : null}
        {approval.approvalId ? <AttentionBanner testID="managed-picker.approval" title={t('approvals.title')} description={t('approvals.status.open')}
            action={{ label: t('approvals.details'), onPress: openApproval }} /> : null}
        {(props.presetOnly || !scope.hasCandidates) && !shown && catalog.error ? <SurfaceStateCard testID="managed-picker.unavailable" kind="error"
            title={t('managedMachines.providers.unavailable')} diagnosticCode={catalog.error}
            diagnosticDetail={describeManagedProvisionerFailure(catalog.error)} action={{ label: t('common.retry'), onPress: catalog.refresh }} />
            : reading ? <MachineProvisionerSectionsSkeleton compact={compact} flow={flow !== undefined} managedFrom={flowManagedFrom}
                testID="managed-picker.loading" />
            : props.presetOnly && !shown ? <SurfaceStateCard testID="managed-picker.empty" kind="empty" size="line" title={t('managedMachines.providers.empty')} />
            : !scope.hasCandidates && !shown && scope.machineList === 'unavailable' ? <SurfaceStateCard testID="managed-picker.machines-unavailable" kind="error"
            title={t('managedMachines.providers.unavailable')} action={{ label: t('common.retry'), onPress: retryMachineList }} />
            : !scope.hasCandidates && !shown ? <SurfaceStateCard testID="managed-picker.no-controller" kind="empty"
            title={t('managedMachines.add.noControllerTitle')} reason={t('managedMachines.add.noControllerReason')}
            action={{ label: t('managedMachines.add.setUpThisComputer'), onPress: setUpThisComputer }} />
            : shown ? <>
                {/* The line is page content like the sections beneath it: an edge-only section gives it the page column.
                    In the flow it leads the tile groups on the flow's own edge and rhythm instead. */}
                {!flow && (scopeState || homeUnreachable) ? <ItemGroup surface="none">{scopeState}{homeCaveat}</ItemGroup> : null}
                {flow ? <MachineProvisionerFlowTiles cards={cards} controllerName={controllerName} selectedId={chosenId} onSelect={setChosenId}
                    compact={compact} onOpenIsolation={openIsolation} testID="managed-picker.provisioners"
                    managedFrom={flowManagedFrom}
                    lead={scopeState || homeUnreachable ? <>{scopeState}{homeCaveat}</> : undefined} />
                : <MachineProvisionerSections cards={cards} compact={compact} testID="managed-picker.provisioners" scope={sectionScope}
                    localCollapsed={waiting.length > 0 ? { names: waiting, waitingFor, onAddComputer: setUpThisComputer } : undefined}
                    localTitle={t('managedMachines.add.onThisComputer')} localDescription={localDescription}
                    onHandoff={showCloudHandoff} />}
            </>
            // Nothing to offer yet: the Machine choice is the only step, so its chip stays with the line that asks for it.
            : pageSections ? <ItemGroup title={scope.chip ? t('managedMachines.config.managedFrom') : undefined} action={scope.chip ?? undefined} surface="none">{scopeState}</ItemGroup>
            : <>{scope.chip ? <ManagedScopeRow testID="managed-picker.scope" chip={scope.chip} /> : null}{scopeState}</>}
    </View>;
}
