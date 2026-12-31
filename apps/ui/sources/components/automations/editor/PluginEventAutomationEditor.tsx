import type { PluginEventAutomationSetupSeed } from './pluginEventAutomationSetup';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { PLUGIN_EVENT_AUTOMATION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { FloatingOverlay, FloatingOverlaySheetContext } from '@/components/ui/overlays/FloatingOverlay';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { PluginUiProjectionMachineObservers } from '@/components/appShell/plugins/PluginUiProjectionMachineObservers';
import { ScopedPluginUiOriginPublicationContext, useScopedPluginAccountUiPublication, type ScopedPluginUiPublication } from '@/components/plugins/projection/useScopedPluginUiProjection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { TriggerEventDiagnostic } from '@/components/workflows/triggers/TriggerEventDiagnostic';
import { PluginPresentedExecutionOriginProjectionDemand } from '@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand';
import { PluginEventAutomationComposerContent } from './PluginEventAutomationComposerContent';
import { buildPluginEventAutomationTriggerInput } from './pluginEventAutomationDraft';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { PluginEventAutomationSetupFailure } from './pluginEventAutomationSetup';
import {
    pluginEventAutomationEditSeedFromCurrentInput,
    pluginEventAutomationEditSeedFromDraftInput,
    type PluginEventAutomationEditSeed,
} from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import {
    usePluginEventAutomationComposer,
    canMoveSavedPluginEventWebhook,
    type NewNativeSourceSetup,
    type PluginEventAutomationComposerModel,
} from './usePluginEventAutomationComposer';

type PluginEventDefinitionInput = Extract<
    AutomationTriggerDefinitionInput,
    Readonly<{ kind: 'pluginEvent'; sourceInstanceId: string }>
>;

export type PluginEventAutomationEditorIntent = Readonly<{ observationOnly?: Readonly<{ kind: 'observationOnly' }>; payloadSchema?: PluginJsonSchemaV2 | null }>;
type PluginEventEditorCompletion = (definition: PluginEventDefinitionInput, intent?: PluginEventAutomationEditorIntent) => void;
type NativeSetupPresentation = Readonly<{
    renderUnavailable: (
        retry: () => void,
        machineName: string | null,
        failure: PluginEventAutomationSetupFailure | null,
    ) => React.ReactNode;
    waitingTitle?: (machineName: string | null, phase: 'opening' | 'applying') => string;
}>;

type PluginEventEditorObservationPlacement = Readonly<{
    kind: 'checkpointedPull';
    watcherMaterializationRef: Readonly<{ machineId: string }>;
}> | Readonly<{
    kind: 'socket';
    watcherMaterializationRef: Readonly<{ machineId: string }>;
}> | Readonly<{
    kind: 'durablePush';
    endpointMaterializationRef?: Readonly<{ machineId: string }> | null;
}>;

/**
 * Resolves the machine that owns Event authoring facts. A durable-push edit
 * with no current endpoint target must stay unavailable: the Automation's
 * execution assignment is a different product concept and cannot stand in
 * for endpoint placement.
 */
export function resolvePluginEventEditorProjectionMachineId(params: Readonly<{
    observation: PluginEventEditorObservationPlacement | null;
    authoringMachineId: string | null;
    resolvedEndpointMachineId?: string | null;
    selectedWatcherMachineId?: string | null;
}>): string | null {
    if (
        params.observation?.kind === 'checkpointedPull'
        || params.observation?.kind === 'socket'
    ) {
        return params.selectedWatcherMachineId ?? params.observation.watcherMaterializationRef.machineId;
    }
    if (params.observation?.kind === 'durablePush') {
        return params.selectedWatcherMachineId ?? params.observation.endpointMaterializationRef?.machineId ?? params.resolvedEndpointMachineId ?? null;
    }
    return params.selectedWatcherMachineId ?? params.authoringMachineId;
}

export function resolvePluginEventAutomationEditorCompletion(
    model: Pick<PluginEventAutomationComposerModel, 'createDraft' | 'eligibleEvents'>,
): PluginEventDefinitionInput | null {
    const transient = model.createDraft;
    if (!transient) return null;
    const freshWatcher = transient.resolveFreshWatcherOrigin();
    if (!freshWatcher) return null;
    return buildPluginEventAutomationTriggerInput({
        eligibleEvents: model.eligibleEvents,
        draft: transient.draft,
        watcherOrigin: freshWatcher.origin,
    });
}

export async function completePluginEventAutomationEditor(
    model: Pick<PluginEventAutomationComposerModel, 'createDraft' | 'eligibleEvents' | 'invalidateConfiguredSource'>,
    onComplete: PluginEventEditorCompletion,
): Promise<void> {
    const trigger = resolvePluginEventAutomationEditorCompletion(model);
    if (trigger) {
        const observationOnly = model.createDraft?.draft.source.observationOnly;
        onComplete(trigger, { ...(observationOnly ? { observationOnly } : {}), payloadSchema: model.eligibleEvents.find(candidate => candidate.event.identity.pluginId === trigger.eventRef.pluginId
            && candidate.event.identity.localId === trigger.eventRef.localId)?.event.payloadSchema ?? null });
        return;
    }
    model.invalidateConfiguredSource();
    await Modal.alert(
        t('common.error'),
        t('automations.form.trigger.sourceUnavailable'),
    );
}

const styles = StyleSheet.create((theme) => ({
    content: { minWidth: 0, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16 },
    // Inside the step's section, which already insets its rows: the fields start on its title's edge.
    sectionContent: { minWidth: 0, paddingBottom: theme.space.s16 },
    footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
        gap: theme.space.s8, padding: theme.space.s16 },
    // The step's foot under one hairline on the rows' edge, as every trigger popover's (lab T1).
    overlayFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.space.s8,
        marginHorizontal: theme.space.s16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default,
        paddingTop: theme.space.s12, paddingBottom: theme.space.s16 },
    inFlowFooter: { marginHorizontal: 0, paddingBottom: 0 },
    // The card's own top padding already sits above the step's title, as above a trigger's title.
    inFlowHeader: { paddingTop: 0 },
}));

/**
 * `floating`: the step is its popover's or sheet's surface. `inFlow`: the step stands in a card already on the page (the
 * Steps view's trigger card), which owns the material, so it draws the same body and footer with no floating surface.
 */
export type PluginEventEditorPresentation = 'floating' | 'inFlow';

export function InlinePluginEventEditor(props: Readonly<{
    model: PluginEventAutomationComposerModel;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    onComplete: PluginEventEditorCompletion;
    onCancel: () => void;
    maxHeight?: number;
    presentation?: PluginEventEditorPresentation;
    folderSetup?: boolean;
    movesSavedWebhook?: boolean;
}>) {
    const insideSheet = React.useContext(FloatingOverlaySheetContext);
    const { model, onComplete } = props;
    const complete = React.useCallback(async () => {
        await completePluginEventAutomationEditor(model, onComplete);
    }, [model, onComplete]);
    const draft = model.createDraft?.draft;
    const sampleTrigger = React.useMemo(() => draft ? {
        eventRef: draft.eventRef,
        sourceInstanceId: draft.source.sourceInstanceId,
        sourceContractVersion: draft.source.sourceContractVersion,
        filter: draft.filter,
        maximumObservationAgeMs: draft.maximumObservationAgeMs,
    } : null, [draft]);
    const samplePayload = model.payloadBrowser.samplePayload;
    const inFlow = props.presentation === 'inFlow';
    const footer = <View style={[styles.overlayFooter, inFlow ? styles.inFlowFooter : null]}>
        <RoundButton testID="automation-plugin-event-cancel" size="small" display="inverted"
            title={t('common.cancel')} onPress={props.onCancel} />
        <RoundButton
            testID="automation-plugin-event-done"
            title={t('common.done')}
            size="small"
            onPress={props.model.createDraft ? () => { void complete(); } : undefined}
            disabled={!props.model.createDraft}
        />
    </View>;
    // The sheet's header already names the step, so its section repeats no title (as a pushed page's).
    // In flow, the card already insets its content: the step's title, fields and footer stand on the card's edge.
    const body = <ListPresentationProvider value="page" pageInsets={inFlow ? 'contained' : undefined}><ItemGroup surface="none" title={insideSheet || props.folderSetup ? undefined : t('workflows.triggers.popover.configureEvent')}
        {...(inFlow ? { constrainToContentWidth: false, headerStyle: styles.inFlowHeader } : {})}>
        <ListPresentationProvider value="grouped" floating={insideSheet}>
            <View style={styles.sectionContent}>
                <PluginEventAutomationComposerContent model={model} folderSetup={props.folderSetup} movesSavedWebhook={props.movesSavedWebhook} />
                {sampleTrigger && samplePayload !== null ? <TriggerEventDiagnostic testID="automation-plugin-event-test-sample"
                    kind="sample" sample={samplePayload} trigger={sampleTrigger} serverId={model.catalogServerId ?? null}
                    accountLifetime={props.accountLifetime} /> : null}
            </View>
        </ListPresentationProvider>
    </ItemGroup></ListPresentationProvider>;
    if (inFlow) return <View>{body}{footer}</View>;
    return (
        // One tree in the popover and its phone sheet: crossing the breakpoint keeps the open pickers and their search.
        <FloatingOverlay surfaceChrome="theme" maxHeight={props.maxHeight ?? 640} footer={footer}>{body}</FloatingOverlay>
    );
}

function AddressedWatcherProjection(props: Readonly<{
    binding: ScopedPluginUiPublication;
}>) {
    const { publication, accountLifetime } = props.binding;
    const presented = useLayoutPresentationActive();
    const readTargets = React.useCallback(() => publication.getSnapshot().projectionTargets, [publication]);
    const targets = React.useSyncExternalStore(publication.subscribe, readTargets, readTargets);
    const { serverId } = accountLifetime.scope;
    const demandTargets = React.useMemo(() => targets.map(({ machineId }) => ({ serverIdentityId: serverId, machineId })), [serverId, targets]);
    return <>
        <PluginUiProjectionMachineObservers addressed accountLifetime={accountLifetime} serverId={serverId}
            targets={targets} publication={publication} />
        {presented && <PluginPresentedExecutionOriginProjectionDemand targets={demandTargets} accountLifetime={accountLifetime} />}
    </>;
}

/**
 * The one row-scoped Event editor used by every plural Automation surface.
 * Its model is mounted for the exact active row, so changing another row can
 * never replace this row's transient source setup or currentness witnesses.
 */
export function PluginEventAutomationEditor(props: Readonly<{
    automationId: string;
    clientId: string;
    value: PluginEventDefinitionInput | null;
    seed: PluginEventAutomationEditSeed | null;
    onEditSeedApplied?: Parameters<typeof usePluginEventAutomationComposer>[0]['onEditSeedApplied'];
    /** Intent from retained activity; source setup still comes from the current catalog's real Action. */
    initialEventRef?: Readonly<{ pluginId: string; localId: string }> | null;
    initialSetupSeed?: PluginEventAutomationSetupSeed;
    /** Open the native setup form for a saved source as soon as its exact editor restores it. */
    savedSourceSetup?: NonNullable<Parameters<typeof usePluginEventAutomationComposer>[0]['savedSourceSetup']> & NativeSetupPresentation;
    /** Open the seeded native form directly and settle an observation without a workflow target. */
    newSourceSetup?: NewNativeSourceSetup & NativeSetupPresentation;
    observationOnly?: PluginEventAutomationEditorIntent['observationOnly'];
    allowsObservationOnly?: boolean;
    authoringMachineId: string | null;
    serverId: string | null;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    onComplete: PluginEventEditorCompletion;
    onCancel: () => void;
    maxHeight?: number;
    presentation?: PluginEventEditorPresentation;
    folderSetup?: boolean;
}>) {
    const { binding: credentialLifetime } = useServerCredentialAccountScopeBinding(props.accountLifetime === undefined ? props.serverId : null);
    const activeScope = useStorage(state => state.profileScope);
    const accountLifetime = props.accountLifetime !== undefined ? props.accountLifetime
        : props.serverId ? credentialLifetime : captureActiveServerAccountScopeLifetime();
    const onActiveHome = accountLifetime !== null && areServerAccountScopesEqual(accountLifetime.scope, activeScope);
    const parentPublication = React.useContext(ScopedPluginUiOriginPublicationContext);
    const addressedPublication = accountLifetime && parentPublication
        && areServerAccountScopesEqual(parentPublication.accountLifetime.scope, accountLifetime.scope) ? parentPublication : null;
    const localPublication = useScopedPluginAccountUiPublication(onActiveHome || addressedPublication ? null : accountLifetime);
    const watcherPublication = onActiveHome ? undefined : addressedPublication ?? localPublication;
    return <>
        {localPublication && <AddressedWatcherProjection key={serverAccountScopeKeySuffix(localPublication.accountLifetime.scope)}
            binding={localPublication} />}
        <BoundPluginEventAutomationEditor {...props} accountLifetime={accountLifetime} watcherPublication={watcherPublication} />
    </>;
}

function BoundPluginEventAutomationEditor(props: React.ComponentProps<typeof PluginEventAutomationEditor> & Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    watcherPublication: ScopedPluginUiPublication | null | undefined;
}>) {
    const { accountLifetime, watcherPublication } = props;
    const currentSeed = React.useMemo(() => {
        if (!props.value || !('sourceInstanceId' in props.value)) return props.seed;
        const seed = props.seed
            ? pluginEventAutomationEditSeedFromCurrentInput(props.seed, props.value)
            : pluginEventAutomationEditSeedFromDraftInput({
                automationId: props.automationId,
                triggerId: props.clientId,
                value: props.value,
            });
        return props.observationOnly ? { ...seed, source: { ...seed.source, observationOnly: props.observationOnly } } : seed;
    }, [props.automationId, props.clientId, props.observationOnly, props.seed, props.value]);
    const [endpointPlacement, setEndpointPlacement] = React.useState<Readonly<{
        seed: PluginEventAutomationEditSeed | null;
        lifetime: ActiveServerAccountScopeLifetime;
        machineId: string;
    }> | null>(null);
    const currentObservation = props.value?.observationTransport ?? currentSeed?.observation ?? null;
    const followsSelectedWatcher = currentObservation?.kind !== 'durablePush';
    const [catalogRefresh, setCatalogRefresh] = React.useState(0);
    const setup = props.savedSourceSetup ?? props.newSourceSetup;
    const movesSavedWebhook = !setup && canMoveSavedPluginEventWebhook(currentSeed);
    const chooseWatcher = props.savedSourceSetup?.chooseWatcher === true;
    const newSetup = props.newSourceSetup !== undefined && props.savedSourceSetup === undefined;
    const seededSetupMonitoringMachineId = props.initialSetupSeed?.monitoringMachineId
        && (!props.initialEventRef || arePluginContributionIdentitiesEqual(props.initialSetupSeed.eventRef, props.initialEventRef))
        ? props.initialSetupSeed.monitoringMachineId
        : null;
    const authoringMachineId = props.newSourceSetup?.seed.monitoringMachineId
        ?? seededSetupMonitoringMachineId
        ?? props.authoringMachineId;
    const placement = endpointPlacement !== null && endpointPlacement.seed === currentSeed && endpointPlacement.lifetime === accountLifetime
        && accountLifetime?.isCurrent() ? endpointPlacement.machineId : null;
    const machineId = chooseWatcher && !placement ? null : resolvePluginEventEditorProjectionMachineId({
        observation: currentObservation,
        authoringMachineId,
        resolvedEndpointMachineId: placement,
        selectedWatcherMachineId: followsSelectedWatcher || movesSavedWebhook ? placement : null,
    });
    const setupMachineName = useServerScopedMachineLabel(props.serverId, setup ? machineId : null);
    const projection = useDaemonMergedProjectionInputs({
        machineId,
        serverId: props.serverId,
        accountLifetime,
        enabled: Boolean(machineId),
        sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
        refreshKey: catalogRefresh,
    });
    const model = usePluginEventAutomationComposer({
        machineId,
        serverId: props.serverId,
        accountLifetime,
        watcherPublication,
        projectionPhase: projection.phase,
        projectionInputs: projection.inputs,
        projectionFailureReason: projection.failureReason,
        initialEditSeed: currentSeed,
        onEditSeedApplied: props.onEditSeedApplied,
        initialEventRef: props.initialEventRef,
        initialSetupSeed: props.initialSetupSeed,
        allowsObservationOnly: props.allowsObservationOnly,
        savedSourceSetup: props.savedSourceSetup,
        newSourceSetup: newSetup ? props.newSourceSetup : undefined,
        defaultWatcherMachineId: authoringMachineId,
    });
    React.useEffect(() => {
        const selectedWatcherMachineId = model.selectedWatcherOrigin
            ? getPluginMachineExecutionOriginRef(model.selectedWatcherOrigin).machineId : null;
        const selectedMachineId = followsSelectedWatcher ? selectedWatcherMachineId
            : (movesSavedWebhook ? selectedWatcherMachineId ?? currentObservation?.endpointMaterializationRef?.machineId : null)
                ?? model.seededObservationMachineId;
        setEndpointPlacement((current) => {
            if (!selectedMachineId || !accountLifetime?.isCurrent()) return current === null ? current : null;
            if (current && current.seed === currentSeed && current.lifetime === accountLifetime && current.machineId === selectedMachineId) {
                return current;
            }
            return { seed: currentSeed, lifetime: accountLifetime, machineId: selectedMachineId };
        });
    }, [accountLifetime, currentObservation, currentSeed, followsSelectedWatcher, model.seededObservationMachineId, model.selectedWatcherOrigin, movesSavedWebhook]);
    const nativeSetupStarted = React.useRef<string | null>(null);
    const nativeWatcherId = model.selectedWatcherOrigin
        ? getPluginMachineExecutionOriginRef(model.selectedWatcherOrigin).machineId : null;
    const setupKey = newSetup ? nativeWatcherId : 'saved';
    const readyToOpen = newSetup
        ? model.sourceStatus === 'idle' && nativeWatcherId === machineId && model.hasCurrentSetupEvent === true
        : model.sourceStatus === 'configured';
    React.useEffect(() => {
        if (!setup || chooseWatcher || !setupKey || nativeSetupStarted.current === setupKey || !readyToOpen) return;
        nativeSetupStarted.current = setupKey;
        model.configureSource();
    }, [chooseWatcher, model.configureSource, readyToOpen, setup, setupKey]);
    if (setup) {
        const retrySetup = () => {
            if (model.hasCurrentSetupEvent && (!newSetup || model.selectedWatcherOrigin)) model.configureSource();
            else {
                nativeSetupStarted.current = null;
                setCatalogRefresh(current => current + 1);
            }
        };
        const applying = model.sourceStatus === 'applying';
        if (chooseWatcher && model.sourceStatus !== 'settingUp' && !applying) {
            return <View style={styles.content}>
                <PluginEventAutomationComposerContent model={model} watcherOnly />
                {model.selectedWatcherOrigin && (model.sourceStatus === 'unavailable' || model.eventCatalogStatus === 'unavailable')
                    ? setup.renderUnavailable(retrySetup, setupMachineName, model.sourceFailure)
                    : model.selectedWatcherOrigin && model.eventCatalogStatus === 'loading'
                        ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : null}
                <View style={styles.footer}>
                    {/* Continue is the step's one primary; Cancel stays quiet (PAGE-ACCEPT-176 R10-D3). */}
                    <RoundButton title={t('common.cancel')} size="small" display="inverted" onPress={props.onCancel} />
                    <RoundButton title={t('common.continue')} size="small"
                        disabled={!model.selectedWatcherOrigin || model.sourceStatus !== 'configured'}
                        onPress={model.configureSource} />
                </View>
            </View>;
        }
        const waiting = model.eventCatalogStatus === 'loading' || model.sourceStatus === 'settingUp' || applying
            || (newSetup ? model.sourceStatus === 'idle' && (model.seededWatcherDiscoveryPending
                || (nativeWatcherId !== null && nativeSetupStarted.current !== setupKey && (nativeWatcherId !== machineId || readyToOpen)))
                : !chooseWatcher && model.eventCatalogStatus === 'ready' && model.sourceStatus === 'idle');
        if (waiting) return <>
            {newSetup && model.nativeSetupProjectionTargets &&
                <PluginPresentedExecutionOriginProjectionDemand targets={model.nativeSetupProjectionTargets} />}
            {/* The open setup sheet says its own opening and saving; a line behind it would only go stale (R19-D5). */}
            {model.setupSheetOpen ? null : <SurfaceStateCard size="line" kind="loading"
                title={setup.waitingTitle?.(setupMachineName, applying ? 'applying' : 'opening') ?? t('common.loading')} />}
        </>;
        if (model.sourceStatus === 'configured') return null;
        if (newSetup && !nativeWatcherId && model.sourceStatus === 'idle' && model.eventCatalogStatus === 'idle'
            && model.pendingEventRef && model.watcherCandidates.length > 0) {
            return <View style={styles.content}>
                <PluginEventAutomationComposerContent model={model} watcherOnly />
            </View>;
        }
        return setup.renderUnavailable(retrySetup, setupMachineName, model.sourceFailure);
    }
    return (
        <InlinePluginEventEditor
            accountLifetime={props.accountLifetime}
            model={model}
            onComplete={props.onComplete}
            onCancel={props.onCancel}
            maxHeight={props.maxHeight}
            presentation={props.presentation}
            folderSetup={props.folderSetup}
            movesSavedWebhook={movesSavedWebhook}
        />
    );
}
