import * as React from 'react';
import { providerDeclarationContext, PROVIDER_DECLARATION_CONTEXT_SECTIONS, readAccountAgentCatalogConnectedServices } from '@/providers/catalog/accountProviderDeclarations';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { DaemonProviderCombinedModelProjectionV1, DaemonProviderCurrentSelectionRecoveryV1 } from '@happier-dev/protocol/rpc';
import { BackendTargetKeyV2Schema, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import {
  SessionModelPicker,
  type SessionModelPickerProps,
} from '@/components/sessions/modelPicker/SessionModelPicker';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import { resolveNewSessionModelCapabilityProbeContext } from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { resolveOperationalBackendTargetForAgentSelection } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import {
  buildSessionModelSelectedTriggerPresentation,
  hiddenModelVisibilityKeys,
} from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { computeOfferedModelOptionControls } from '@/sync/domains/models/modelOptions';
import { Modal } from '@/modal';
import { resolveSelectionListModalHeightBehavior, SELECTION_LIST_MODAL_CARD_SCROLL,
  SELECTION_LIST_MODAL_MAX_HEIGHT } from '@/components/ui/selectionList/selectionListModalPresentation';
import { useProviderModelProjection } from '@/providers/hooks/useProviderModelProjection';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { useProviderCatalogForServer } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { mergeOptionPickerProbes } from '@/components/sessions/pickers/mergeOptionPickerProbes';

type ProjectionGroups = NonNullable<
  ReturnType<typeof useProviderModelProjection>['data']
>['groups'];

const EMPTY_GROUPS: ProjectionGroups = [];
const EMPTY_CONNECTED_SERVICES: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {} };
const selectModelVisibility = (snapshot: ProviderCatalogSnapshot | null) =>
  snapshot?.data?.modelVisibilityByRef ?? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1.modelVisibilityByRef;


type TeamModelChoiceProps = Pick<SessionModelPickerProps, 'teamCredentialResources' | 'teamCredentialDisplayNames' | 'teamNameById' | 'homeNameByTeamId'
  | 'teamCredentialResourceStatusByKey' | 'selectedTeamCredentialModel' | 'onSelectTeamCredentialModel' | 'probe'>;

function ExactModelChoiceModal(
  props: Readonly<{
    agentTargetKey: string;
    purpose?: SessionModelPickerProps['purpose'];
    clearOption?: SessionModelPickerProps['clearOption'];
    declarationContext: NonNullable<SessionModelPickerProps['declarationContext']>;
    sourceBrowse?: SessionModelPickerProps['sourceBrowse'];
    hiddenSources?: SessionModelPickerProps['hiddenSources'];
    connectedServices?: SessionModelPickerProps['connectedServices'];
    includeProviderConnectedAccounts?: boolean;
    providerProtocols?: SessionModelPickerProps['providerProtocols'];
    nativeModels: readonly {
      value: string;
      label: string;
      description?: string;
    }[];
    providerGroups: ProjectionGroups;
    providerProjectionAuthoritative: boolean;
    providerProjectionResolving: boolean;
    projectionError: SessionModelPickerProps['projectionError'];
    projectionFailures: SessionModelPickerProps['projectionFailures'];
    pendingAccountSources: SessionModelPickerProps['pendingAccountSources'];
    retryProjection: SessionModelPickerProps['retryProjection'];
    projectionApproval: SessionModelPickerProps['projectionApproval'];
    combinedProjection?: DaemonProviderCombinedModelProjectionV1;
    combinedProjectionRequested?: boolean;
    probe: SessionModelPickerProps['probe'];
    currentSelectionRecovery?: DaemonProviderCurrentSelectionRecoveryV1 | null;
    hiddenNativeModelKeys: ReadonlySet<string>;
    selected: PersonalSessionModelRef | null;
    selectedOptionControls?: SessionModelPickerProps['selectedOptionControls'];
    modelOptionOverrides?: SessionModelPickerProps['modelOptionOverrides'];
    onSelectOptionControlValue?: SessionModelPickerProps['onSelectOptionControlValue'];
    onSelect: SessionModelPickerProps['onSelect'];
    onClose: () => void;
    onPresented: () => () => void;
  }> & TeamModelChoiceProps,
) {
  React.useEffect(props.onPresented, [props.onPresented]);
  const { onSelectTeamCredentialModel } = props;
  return (
    <SessionModelPicker
      // The card's own header already says "Model".
      showTitle={false}
      maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
      heightBehavior={resolveSelectionListModalHeightBehavior()}
      agentTargetKey={props.agentTargetKey}
      purpose={props.purpose}
      clearOption={props.clearOption}
      declarationContext={props.declarationContext}
      sourceBrowse={props.sourceBrowse}
      hiddenSources={props.hiddenSources}
      connectedServices={props.connectedServices}
      includeProviderConnectedAccounts={props.includeProviderConnectedAccounts}
      providerProtocols={props.providerProtocols}
      nativeModels={props.nativeModels}
      providerGroups={props.providerGroups}
      providerProjectionAuthoritative={props.providerProjectionAuthoritative}
      providerProjectionResolving={props.providerProjectionResolving}
      projectionError={props.projectionError}
      projectionFailures={props.projectionFailures}
      pendingAccountSources={props.pendingAccountSources}
      retryProjection={props.retryProjection}
      projectionApproval={props.projectionApproval}
      combinedProjection={props.combinedProjection}
      combinedProjectionRequested={props.combinedProjectionRequested}
      probe={props.probe}
      currentSelectionRecovery={props.currentSelectionRecovery}
      hiddenNativeModelKeys={props.hiddenNativeModelKeys}
      selected={props.selected}
      teamCredentialResources={props.teamCredentialResources}
      teamCredentialDisplayNames={props.teamCredentialDisplayNames}
      teamNameById={props.teamNameById}
      homeNameByTeamId={props.homeNameByTeamId}
      teamCredentialResourceStatusByKey={props.teamCredentialResourceStatusByKey}
      selectedTeamCredentialModel={props.selectedTeamCredentialModel}
      onSelectTeamCredentialModel={onSelectTeamCredentialModel ? (selection) => {
        const taken = onSelectTeamCredentialModel(selection);
        props.onClose();
        return taken;
      } : undefined}
      selectedOptionControls={props.selectedOptionControls}
      modelOptionOverrides={props.modelOptionOverrides}
      onSelectOptionControlValue={props.onSelectOptionControlValue}
      onSelect={(selection, binding) => {
        props.onSelect(selection, binding);
        props.onClose();
      }}
    />
  );
}

/**
 * One exact model choice for an Agent (native or a Provider source), outside a running Session: a
 * profile's preferred model, the Account default, a Run that cannot follow its Session. The row
 * reads `presentation`; `open` shows the same model picker the composer uses, in a card.
 */
type ExactModelChoiceParams = Readonly<{
    agentTargetKey: string | null;
    purpose?: SessionModelPickerProps['purpose'];
    /** The Agent whose own models lead the picker; null offers Provider sources only. */
    agentId: string | null;
    machineId: string | null;
    cwd?: string | null;
    serverId: string | null;
    selected: PersonalSessionModelRef | null;
    /** Execution hosts apply the exact purpose binding alongside the selected model. */
    includeProviderConnectedAccounts?: boolean;
    connectedServices?: SessionModelPickerProps['connectedServices'];
    providerProtocols?: SessionModelPickerProps['providerProtocols'];
    title: string;
    fallbackLabel: string;
    /** Offers clearing the choice as the picker's first row (it selects `null`). */
    clearOptionLabel?: string;
    clearOptionDescription?: string;
    enabled?: boolean;
    /** Team-capable callers supply the same catalog and selection owner as Session authoring. */
    teamModelChoice?: TeamModelChoiceProps;
    /** Callers that keep the chosen model's own options (its thinking level) supply their values and take a change. */
    modelOptionOverrides?: SessionModelPickerProps['modelOptionOverrides'];
    onSelectOptionControlValue?: SessionModelPickerProps['onSelectOptionControlValue'];
  }>;

type ExactModelChoice = ReturnType<typeof useExactModelChoiceDialog>;
type ProviderModelChoice = Omit<ExactModelChoice, 'open'> & Readonly<{
  open: (onSelect: (selection: ProviderBoundModelRef | null) => void) => void;
}>;

export function useExactModelChoice(params: ExactModelChoiceParams & { includeProviderConnectedAccounts: true }): ExactModelChoice;
export function useExactModelChoice(params: ExactModelChoiceParams & { includeProviderConnectedAccounts?: false }): ProviderModelChoice;
export function useExactModelChoice(params: ExactModelChoiceParams): ExactModelChoice {
  return useExactModelChoiceDialog(params);
}

function useExactModelChoiceOwner(params: ExactModelChoiceParams, demanded: boolean) {
  const providersEnabled = useFeatureEnabled('providers', {
    scopeKind: 'spawn',
    serverId: params.serverId,
  });
  const enabled = params.enabled !== false;
  // Closed rows observe the exact Machine's admitted cache without initiating discovery.
  const declarations = useDaemonMergedProjectionInputs({ machineId: params.machineId, serverId: params.serverId,
    sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS,
    enabled: enabled && Boolean(params.machineId), load: false });
  const declarationProjection = declarations.phase === 'ready' ? declarations.inputs?.pluginProjectionV2 : undefined;
  const declarationContext = React.useMemo(() => providerDeclarationContext(params.machineId, declarationProjection),
    [params.machineId, declarationProjection]);
  const combinedConnectedServices = React.useMemo(() => {
    if (!params.includeProviderConnectedAccounts && !params.connectedServices) return null;
    const connectedServices = params.connectedServices ?? EMPTY_CONNECTED_SERVICES;
    return params.includeProviderConnectedAccounts ? connectedServices
      : readAccountAgentCatalogConnectedServices(params.agentTargetKey ?? '', declarationContext, connectedServices);
  }, [declarationContext, params.agentTargetKey, params.connectedServices, params.includeProviderConnectedAccounts]);
  const backendTarget = React.useMemo(() => {
    const key = BackendTargetKeyV2Schema.safeParse(params.agentTargetKey);
    return key.success ? resolveOperationalBackendTargetForAgentSelection({
      backendTarget: parseBackendTargetKeyV2(key.data),
      selectedEntry: params.agentId ? { agentId: params.agentId } : null,
    }) : null;
  }, [params.agentId, params.agentTargetKey]);
  const nativeProbeContext = React.useMemo(() => backendTarget && combinedConnectedServices
    ? resolveNewSessionModelCapabilityProbeContext({
      backendTarget,
      runtimeCarrierAgentId: params.agentId,
      machineId: params.machineId,
      settings: {},
      connectedServices: combinedConnectedServices,
    }) : null, [backendTarget, combinedConnectedServices, params.agentId, params.machineId]);
  const nativeCatalog = useNewSessionPreflightModelsState({
    backendTarget,
    runtimeCarrierAgentId: params.agentId,
    selectedMachineId: params.machineId,
    cwd: params.cwd,
    probeContext: nativeProbeContext,
    capabilityServerId: params.serverId ?? '',
    enabled: demanded && enabled && params.agentId !== null && backendTarget !== null && params.machineId !== null,
  });
  const modelVisibilityByRef = useProviderCatalogForServer(params.serverId, selectModelVisibility, {
    enabled: demanded && enabled && providersEnabled,
  });
  const projection = useProviderModelProjection({
    enabled: providersEnabled && enabled,
    open: demanded,
    machineId: params.machineId,
    serverId: params.serverId,
    agentTargetKey: params.agentTargetKey,
    mode: 'picker',
    ...(params.selected ? { currentSelection: params.selected } : {}),
    ...(combinedConnectedServices ? { connectedServices: combinedConnectedServices, includeSavedConnections: true as const } : {}),
  });
  const nativeModels = React.useMemo(() => params.agentId ? nativeCatalog.modelOptions : [],
    [nativeCatalog.modelOptions, params.agentId]);
  const { agentId, modelOptionOverrides, onSelectOptionControlValue, selected } = params;
  // Source-backed rows bring their own options; the picker reads those from the row itself.
  const selectedOptionControls = React.useMemo(() => agentId && selected && modelOptionOverrides && onSelectOptionControlValue
    ? computeOfferedModelOptionControls({ providerId: agentId, modelOptions: nativeCatalog.modelOptions, modelId: selected.modelId,
      optionValues: modelOptionOverrides }) ?? undefined : undefined,
  [agentId, modelOptionOverrides, nativeCatalog.modelOptions, onSelectOptionControlValue, selected]);
  const clearOption = React.useMemo(() => params.clearOptionLabel ? { label: params.clearOptionLabel,
    ...(params.clearOptionDescription ? { description: params.clearOptionDescription } : {}) } : undefined,
  [params.clearOptionDescription, params.clearOptionLabel]);
  const hiddenNativeModelKeys = React.useMemo(
    () =>
      hiddenModelVisibilityKeys({ modelVisibilityByRef }, {
        providersFeatureEnabled: providersEnabled,
      }),
    [providersEnabled, modelVisibilityByRef],
  );
  const savedConnections = projection.data?.combinedProjection?.savedConnections;
  const shownData = projection.shownData;
  const providerGroups = providersEnabled ? shownData?.groups ?? EMPTY_GROUPS : EMPTY_GROUPS;
  const currentSelectionRecovery = providersEnabled
    ? (savedConnections
      ? (savedConnections.status === 'success' ? projection.data?.currentSelectionRecovery ?? null : null)
      : projection.data?.currentSelectionRecovery ?? null)
    : null;
  const providerProjectionAuthoritative =
    providersEnabled && projection.status === 'success';
  // The picker's header refresh owns both catalogs; its error line deliberately
  // omits a duplicate retry when that header action is available.
  const refreshCatalogs = React.useCallback(() => {
    nativeCatalog.probe.onRefresh?.();
    if (providersEnabled) void projection.refresh();
  }, [nativeCatalog.probe.onRefresh, projection.refresh, providersEnabled]);
  const probe = React.useMemo<SessionModelPickerProps['probe']>(() => mergeOptionPickerProbes([{
    ...nativeCatalog.probe,
    phase: nativeCatalog.probe.phase !== 'idle' ? nativeCatalog.probe.phase
      : providersEnabled && projection.loading ? shownData ? 'refreshing' : 'loading' : 'idle',
    ...(nativeCatalog.probe.onRefresh || providersEnabled ? { onRefresh: refreshCatalogs } : {}),
  }, params.teamModelChoice?.probe]), [nativeCatalog.probe, params.teamModelChoice?.probe, shownData, projection.loading, providersEnabled, refreshCatalogs]);
  const presentation = React.useMemo(
    () =>
      buildSessionModelSelectedTriggerPresentation({
        agentTargetKey: params.agentTargetKey ?? '',
        declarationContext,
        nativeModels,
        nativeCatalogPending: nativeCatalog.probe.namesPending,
        providerGroups,
        hiddenNativeModelKeys,
        providerProjectionAuthoritative,
        selected: params.selected,
        ...params.teamModelChoice,
        currentSelectionRecovery,
        fallbackLabel: params.selected?.modelId ?? params.fallbackLabel,
        fieldLabel: params.title,
      }),
    [
      currentSelectionRecovery,
      declarationContext,
      hiddenNativeModelKeys,
      nativeCatalog.probe.namesPending,
      nativeModels,
      params.agentTargetKey,
      params.fallbackLabel,
      params.selected,
      params.title,
      params.teamModelChoice,
      providerGroups,
      providerProjectionAuthoritative,
    ],
  );

  // The open dialog follows the owners it reads (the projection settling, an approval waiting or
  // failing) through the modal's own update, so it never shows what was true when it opened.
  const live = React.useMemo(
    () => ({
      purpose: params.purpose,
      clearOption,
      declarationContext,
      sourceBrowse: { machineId: params.machineId, serverId: params.serverId },
      hiddenSources: providersEnabled ? shownData?.hiddenSources : undefined,
      connectedServices: params.connectedServices,
      includeProviderConnectedAccounts: params.includeProviderConnectedAccounts,
      providerProtocols: params.providerProtocols,
      nativeModels,
      providerGroups,
      providerProjectionAuthoritative,
      providerProjectionResolving: providersEnabled && projection.status === 'pending',
      projectionError: providersEnabled ? projection.error : null,
      projectionFailures: providersEnabled ? projection.refreshFailures : undefined,
      pendingAccountSources: providersEnabled ? shownData?.pendingAccountSources : undefined,
      retryProjection: providersEnabled ? projection.refresh : null,
      projectionApproval: providersEnabled ? projection.pendingApproval : null,
      combinedProjection: shownData?.combinedProjection,
      combinedProjectionRequested: combinedConnectedServices !== null,
      currentSelectionRecovery,
      hiddenNativeModelKeys,
      selected: params.selected,
      ...params.teamModelChoice,
      selectedOptionControls,
      modelOptionOverrides,
      onSelectOptionControlValue,
      probe,
    }),
    [
      clearOption,
      combinedConnectedServices,
      declarationContext,
      currentSelectionRecovery,
      hiddenNativeModelKeys,
      nativeModels,
      selectedOptionControls,
      modelOptionOverrides,
      onSelectOptionControlValue,
      probe,
      params.fallbackLabel,
      params.purpose,
      params.machineId,
      params.connectedServices,
      params.includeProviderConnectedAccounts,
      params.providerProtocols,
      params.serverId,
      params.selected,
      params.teamModelChoice,
      providerGroups,
      providerProjectionAuthoritative,
      projection.error,
      shownData,
      projection.refreshFailures,
      projection.refresh,
      projection.pendingApproval,
      projection.status,
      providersEnabled,
    ],
  );
  return { live, presentation, loading: projection.loading };
}

function useExactModelChoiceDialog(params: ExactModelChoiceParams) {
  const [dialog, setDialog] = React.useState<Readonly<{
    id: string;
    agentTargetKey: string;
    onSelect: SessionModelPickerProps['onSelect'];
    onPresented: () => () => void;
  }> | null>(null);
  const { live, presentation, loading } = useExactModelChoiceOwner(params, dialog !== null);
  // Popovers may retain an opener while its catalogs settle before any modal
  // exists. Read current owner data on invocation as well as while open.
  const openState = React.useRef({ agentTargetKey: params.agentTargetKey, title: params.title, live });
  openState.current = { agentTargetKey: params.agentTargetKey, title: params.title, live };
  React.useEffect(() => {
    if (dialog) {
      const { id, ...dialogProps } = dialog;
      Modal.update(id, { ...dialogProps, ...live });
    }
  }, [dialog, live]);
  const open = React.useCallback(
    (onSelect: SessionModelPickerProps['onSelect']) => {
      const { agentTargetKey, title, live: currentLive } = openState.current;
      if (!agentTargetKey) return;
      const onDismiss = (): void => setDialog(current => current?.id === id ? null : current);
      const selectAndRelease: SessionModelPickerProps['onSelect'] = (selection, binding) => {
        onDismiss();
        if (binding) onSelect(selection, binding);
        else onSelect(selection);
      };
      const onPresented = () => {
        setDialog({ id, agentTargetKey, onSelect: selectAndRelease, onPresented });
        return onDismiss;
      };
      const id: string = Modal.show({
        component: ExactModelChoiceModal,
        props: { agentTargetKey, onSelect: selectAndRelease, onPresented, ...currentLive },
        chrome: {
          kind: 'card',
          title,
          testID: 'exact-model-choice',
          dimensions: { size: 'lg' },
          // The card keeps to its models up to the window, then they scroll inside it.
          ...SELECTION_LIST_MODAL_CARD_SCROLL,
        },
        closeOnBackdrop: true,
        onRequestClose: onDismiss,
      });
    },
    [],
  );

  return { presentation, open, loading };
}

/** The same exact-model owner in an Agent popover's existing detail pane. */
export function ExactModelChoicePicker(props: ExactModelChoiceParams & Pick<SessionModelPickerProps,
  'onSelect' | 'showTitle' | 'multiColumn' | 'fillAvailableSpace'>) {
  const { live } = useExactModelChoiceOwner(props, true);
  return props.agentTargetKey ? <SessionModelPicker {...live} agentTargetKey={props.agentTargetKey}
    multiColumn={props.multiColumn ?? true} fillAvailableSpace={props.fillAvailableSpace ?? true}
    showTitle={props.showTitle} onSelect={props.onSelect} /> : null;
}
