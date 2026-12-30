import { isLimaPreparedDefaultV1, readManagedMachinePresetPreparationPreferenceV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildManagedMachineAcquireInput, runManagedMachineCreation } from './managedMachineCreation';
import * as React from 'react';
import { showManagedGetTheAppModal } from './ManagedGetTheAppModal';
import { presentMachineAddSheet } from '@/components/machines/add/presentMachineAddSheet';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { describeManagedCreationFailureCode } from './managedCreationPresentation';
import { describeManagedActionFailureDiagnostic, describeManagedNativeFailureDiagnostic, describeManagedPresetUnopened } from './managedNativeFailurePresentation';
import { randomUUID } from '@/platform/randomUUID';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import type { OpenedMachinePresetActionOutputV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
type PresetMutationResultV1 = OpenedMachinePresetActionOutputV1<'machines.presets.update'>;
import { hasOpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { machinePresetCopyDraft, machinePresetEditContinuationDraft, machinePresetEditDraftContent, type MachinePresetEditContinuation, type MachinePresetEditDraft, type SavedMachinePresetReference } from './machinePresetEditDraft';
import { createManagedCredentialSelectionV1, readManagedCredentialSelectionValueV1, type ManagedControllerV1, type ManagedCredentialSelectionV1, type ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedConfigurationCost, type ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { ExternalActionManagedAdmissionReceiptV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveManagedAcquireReviewV1, type ManagedAcquireInputV1, type ManagedMachineActionOutputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { projectManagedProvisionerFailure, type ManagedProvisionerFailure } from './managedProvisionerClient';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { isMachineProvisionerCredentialPurposeRequiredV1, readMachineProvisionerCredentialPurposeSelectorPathsV1, readMachineProvisionerPrerequisitesV1, readMachineProvisionerSessionPlacementV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ConnectedServiceCredentialKind } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';
import { type QualifiedConnectedAccountRef, sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { isConnectedAccountSignedOut, parseDisplayableCredentialHealthStatus } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import { describeConnectSheetSavedAccount } from '@/components/settings/connectedServices/setup/connectSheetSavedAccount';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { seedInputByFieldHints, writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { isMachineRetainedWakeEligibleV1, resolveHomeMadeMachineRetentionV1, resolveMachineRetentionPolicyV1, supportedMachineRetentionEffectsV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { useIsMachineListSettled, useMachineListForServerSelection } from '@/sync/store/hooks';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { HomeSignInAddressSetup } from '@/components/settings/home/governance/HomeSignInAddressSetup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { Modal } from '@/modal';
import { useGiveBackModalCardHeightOnClose } from '@/modal/components/card/modalCardShownHeight';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { getPreferredLanguage, t } from '@/text';
import { useManagedConfigurationProvisioners } from './useManagedProvisioners';
import { useManagedMachineAccountSettings } from './useManagedMachineAccountSettings';
import { isPresetManagedBySomebodyElse, useGetsFullAccessDespiteRestricted } from './cloudMachineDefaultAccess';
import { CloudComputerMark, describeManagedProvisionerFailure, ManagedPresetMark, MANAGED_PROVISIONER_MARK_SIZE, ManagedProvisionerRepairFailureNotice, useManagedProvisionerPresentation, projectManagedPresetProvisioner, type ManagedProvisionerRepairFailure } from './useManagedProvisionerPresentation';
import { createPluginSurfaceActionFailure } from '@/components/plugins/surfaces/actionFailure';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useManagedProvisionerOptionsInput } from './useManagedProvisionerOptionsInput';
import { usesUiManagedHostedSsh } from '@/sync/api/machines/managedMachineHostedSsh';
import { readManagedConfiguration } from './readManagedConfiguration';
import { useSettledSelectors } from './useSettledSelectors';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { buildSessionActionFieldOptionsResolver } from '@/components/sessions/actions/sessionActionFieldOptions';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { actionInputOptionValueKey, resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { deriveActionInputHints } from '@happier-dev/protocol/actions/schemaInputHints';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { createMachinePresetCollectionClient } from './machinePresetCollectionClient';
import type { MachinePresetCollectionOptions, MachinePresetCollectionSettledResult } from './machinePresetCollectionClient';
import { useMachinePresetQuery, useMachinePresets, isMachinePresetAccessLost } from './useMachinePresets';
import { ManagedStartFromSection, managedStartFromPresets } from './ManagedStartFromSection';
import { showManagedCreationReview } from './ManagedCreationReview';
import { readManagedAcquireAccountSignInReviewV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { readMachineSetupRecipeInputState } from './machineSetupRecipeInputsModel';
import { isAuthoritativeScopedSnapshotRefusal } from '@/sync/domains/scope/scopedSnapshotFacts';
import { ManagedScopeRow } from './ManagedScopeRow';
import { allowMachinePresetCloudRuns, MachinePresetCloudRunsSection, MachinePresetCloudRunsStart } from './MachinePresetCloudRunsSection';
import { canHomeManageProvider, readHomeRunnableProviderAccount } from './managedProvisionerKind';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { ManagedPresetControllerSection } from './ManagedPresetControllerSection';
import { useMachinePoolName, useMachinePoolView } from '@/sync/engine/machines/useMachinePoolProjections';
import type { MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import { ManagedMachineConfigurator } from './ManagedMachineConfigurator';
import { ManagedCreationDisabledBanner } from './ManagedMachineStateRow';
import { useManagedControllerScope } from './useManagedControllerScope';
import { buildManagedConfigurationReceipt, readDeclaredManagedBilling, describeLocalHeadroom, describeManagedConfigurationSummary, formatManagedSizeBytes, managedAgentSignInReceiptFacts, managedCredentialReceiptTargets, managedCredentialPresentations } from './managedConfigurationPresentation';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachineSetupSection, describeMachineSetup } from './MachineSetupSection';
import { ManagedEnrollmentIdentitySection, describeManagedEnrollmentIdentityFact, isManagedEnrollmentIdentityReviewed } from './ManagedEnrollmentIdentitySection';
import { revisionedSettingsDraftTransition } from '@/components/settings/identity/revisionedSettingsDraft';
import { ManagedFieldRow, managedPresetLimitRow } from './MachinePresetDetail';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import type { ManagedReceiptModel } from './MachineConfigurationReceipt';
import { createManagedConfiguratorDraft, refreshManagedConfiguratorOptions, refreshManagedConfiguratorProvisioner, beginManagedConfiguratorRead, settleManagedConfiguratorRead,
    managedConfiguratorFacts, managedConfiguratorPresetLaunch, managedConfiguratorProjection, managedConfiguratorStoredChoices, managedConfiguratorFieldDimension, managedConfiguratorMissingDimension, managedConfiguratorOneOffSelection, managedConfiguratorAcquireInput, resolveManagedConfiguratorAcquireDraft, managedConfiguratorOptionsSelectors, setManagedConfiguratorOptionsSelectors, setManagedConfiguratorCredentials, managedConfiguratorCredentialSelections, managedConfiguratorCapabilities,
    managedConfiguratorRefusedSelectorPath, isBlankInput, type ManagedConfiguratorDimension, type ManagedConfiguratorDraft } from './managedConfiguratorModel';
import { cloudComputerDisclosure } from '@/components/sessions/new/components/machineSelection/cloudComputerOffers';
import { describeCloudComputerHours } from './cloudComputerPresentation';
import { cloudComputerSizeText } from './managedSizePresentation';
import { useCloudComputerOffer } from './useCloudComputerOffer';
import { useCloudComputerHoldsHours } from './useRunningCloudComputers';
import { describeKeepCosts, describeRetentionConsequence, describeRetainedWorkspaceComputer, describeScheduledPresetRule, describeArchiveChoiceConsequence, describeStopDeletion, isLeftToItsPerson, offeredRetentionEffects, offeredWorkflowRunEndEffects, withoutDeleteDefaults, type WorkflowRunEndEffect } from './managedRetentionPresentation';
import { useAgentSignInTargets } from '@/components/settings/connectedServices/defaults/useAgentSignInTargets';
import { countryName } from './managedMachineDisplay';
import { formatProviderAmount, formatPriceUnit, presentManagedCost } from '@/components/ui/presentation/providerCostPresentation';
import { ManagedImagePreview, useManagedImagePreviews } from './useManagedImagePreviews';
import { refreshManagedProvisionerAvailability } from './managedProvisionerAvailability';
import { ManagedSizeTable, ManagedImageTiles, ManagedLocationGroup, ManagedNetworkGroup } from './ManagedChoiceSections';
import { managedConfiguratorChoiceOwnsField, managedConfiguratorDimensionChoices, managedConfiguratorDimensionSelection, managedConfiguratorEnrollmentDefault, selectManagedConfiguratorDimension, managedConfiguratorSoleUsableCredential } from './managedConfiguratorModel';
import { isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin, type ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { ManagedMachineUse } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import type { ManagedPrerequisiteV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatRetentionDuration } from './managedRetentionPresentation';
import type { ManagedMachineCreationScope } from '@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers';
import { presentConnectSheet } from '../../connectedServices/setup/ConnectedServiceSetupModal';
import { ConnectedServiceMark } from '../../connectedServices/ConnectedServiceMark';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FIELD_ROW_METRICS, HappierChoiceField, HappierField, HappierFieldRow, HappierInlineStateRow, HappierPageRowFieldLayoutContext, HappierPressable, HappierTextField, type HappierPageRowFieldLayout } from '@happier-dev/plugin-ui/presentation';
import { ALWAYS_ON_OFFER_UNAVAILABLE, Checkbox, LookedAfterByField } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { ManagedMachineKeepControl, ManagedMachineKeepWake } from './ManagedMachineKeepControl';
import { ManagedFlowSwitchLine } from './ManagedFlowSwitchLine';
import { ManagedNativeDurationField } from './ManagedNativeDurationField';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { resolveConnectedServiceSettingsErrorMessage } from '../../connectedServices/connectedServiceSettingsErrors';
import { connectedAccountSignInNeedsMachine } from '@/sync/domains/connectedServices/connectedAccountBrowserSignInMachineSupport';
import { resolveConnectedAccountPurposeSetupHandoff, type ConnectedAccountPurposeSetupHandoff } from '@/sync/domains/connectedServices/connectedAccountPurposeSetup';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

const MORE_TEAMS = '__more-teams';

export type ManagedMachineConfigurationViewProps = Readonly<{
    serverId: string; provisioner: string; presetId?: string; presetOnly?: boolean; initialController?: ManagedControllerV1;
    /** A preset authored for one machine's Isolation (the add-sandbox sheet) is that machine's own: no Who can use it or Running at once. */
    presetFor?: 'isolation';
    /** Authored inside a sheet: the configurator draws one column and publishes Save as the sheet's footer. */
    sheetFooter?: (footer: React.ReactNode | null) => void;
    /**
     * A step of a flow sheet (the one-off machine flow, lab machine-pick-1204 o-2): the host's question head carries
     * this heading instead of a page header, and `onCancel` is the step's Back.
     */
    flowHeading?: (heading: string, subtitle?: string) => void;
    /** Where Connect leads when only one of your machines can run the kind and none is connected; absent, the Connect a machine sheet. */
    onConnectMachine?: () => void;
    /** Exact caller-supplied native query; never inferred from the viewing device's filesystem. */
    initialOptionsSelectors?: Readonly<Record<string, unknown>>;
    initialEnrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
    /** A failed one-off's Edit settings: the name, accounts and archive choice it reviewed before. */
    initialName?: string;
    initialCredentials?: ManagedConfiguratorDraft['credentials'];
    initialArchiveEffect?: ManagedMachineSelectionDraft['archiveEffect'];
    initialConnectPurpose?: string;
    /** A retained creation flow keeps the admitted resource here rather than opening the Machine route. */
    onCreated?: (machine: Readonly<{ serverId: string; managedId: string }>) => void;
    /** Closes the window this form stands in once the machine's own page opens; the page behind it stays mounted. */
    onMachineOpened?: () => void;
    /** The host's Back shares the receipt's busy lifecycle, so acquisition cannot lose its result. */
    onCancel?: () => void;
    /** Composer review returns intent; its creation owner admits any requested acquisition. */
    onUse?: ManagedMachineUse;
    /** Add returns to the original composer, whose creation owner creates only the Machine. */
    createOnUse?: boolean;
    /**
     * Opened from a composer holding a drafted prompt (58d receipt, Q2): the one primary press is "Create and start
     * a session", which uses the machine and asks the composer's own Send to run (`{ send: true }`).
     */
    startsSession?: boolean;
    workflowPreset?: import('@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers').WorkflowMachinePresetReview;
    /**
     * What a composer's Use creates the machine for, so its archive choice names that end (a Workflow's task). A schedule
     * keeps no rule of its own: its review says the preset's instead of offering a choice.
     */
    creationScope?: ManagedMachineCreationScope;
    allowPrewarm?: boolean;
    /** Add-to-Preset hand-off: the editor starts from this draft plus the item, and returns after its own Save or Cancel. */
    presetContinuation?: MachinePresetEditContinuation;
    /** A host that embeds new-preset authoring (Machine Isolation's add flow) keeps the saved preset instead of opening its page. */
    onPresetSaved?: (preset: SavedMachinePresetReference) => void;
}>;
/** A flow field held until its account is connected says when it opens (lab o-2none). */
const awaitsAccountReading = () => ({ reading: t('managedOneOff.afterYouConnect') });
/**
 * Whether the one-off flow was opened for a Session (the composer hands the reviewed machine back), rather than from
 * Settings, which creates the machine itself: the flow's copy then names the machine, not a Session (REREVIEW-E-1208 #5).
 */
export function managedFlowIsForSession(request: Readonly<{ onUse?: unknown; createOnUse?: boolean }>): boolean {
    return request.onUse !== undefined && !request.createOnUse;
}
/** Once an account is connected the field waits on choosing one, and says so (REREVIEW-E-1208 #4). */
const awaitsAccountChoiceReading = () => ({ reading: t('managedOneOff.afterYouChooseAccount') });
function blockedCreation<Reason extends string>(reason: Reason, message: string) {
    return { kind: 'disabled', reason, message } as const;
}

const NO_SERVERS: readonly string[] = [];
const NO_PRESETS: readonly OpenedManagedMachinePresetV1[] = [];

export function isManagedPoolUnavailableAtReview(view: Pick<MachinePoolViewV1, 'availability'> | null, reviewable: boolean): boolean {
    return reviewable && view?.availability.state === 'known' && view.availability.connectedCount === 0;
}

type ProvisionerRepairTarget = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    controller: ManagedControllerV1 | undefined;
    occurrenceId: string;
}>;

function sameProvisionerRepairTarget(left: ProvisionerRepairTarget | undefined, right: ProvisionerRepairTarget | undefined): boolean {
    return left?.binding === right?.binding && left?.occurrenceId === right?.occurrenceId
        && left?.controller?.machineId === right?.controller?.machineId
        && left?.controller?.installationId === right?.controller?.installationId;
}

function describePresetSaveFailure(code: string, details?: unknown): string | undefined {
    if (code === 'invalid_request') return t('pluginRuntime.invalidParameters');
    if (code === 'recipient_key_unavailable' && details && typeof details === 'object'
        && 'reason' in details && details.reason === 'encryption_inconsistent') {
        return t('secrets.catalog.recipientEncryptionRepairRequired');
    }
    return resolveActionExecutionFailureMessage({ ok: false, errorCode: code, details }, '') || undefined;
}

function findProvisionerRepairAccount(remediation: ManagedProvisionerFailure['remediation'],
    credentials: readonly ManagedCredentialSelectionV1[] | undefined): QualifiedConnectedAccountRef | undefined {
    if (remediation?.kind !== 'selectAccount' || !credentials) return undefined;
    let account: QualifiedConnectedAccountRef | undefined;
    for (const selection of credentials) {
        if (!('account' in selection)) continue;
        const candidate = selection.account;
        if (candidate.service.pluginId !== remediation.service.pluginId || candidate.service.localId !== remediation.service.localId) continue;
        if (account && !sameQualifiedConnectedAccountRef(account, candidate)) return undefined;
        account = candidate;
    }
    return account;
}

export function ManagedMachineConfigurationView(props: ManagedMachineConfigurationViewProps) {
    // "Start from" is chosen above the per-preset draft below, so its own list stays while that draft is re-read.
    const offersStartFrom = !props.presetOnly && (!props.onUse || props.createOnUse === true) && !!props.provisioner;
    const serverIds = React.useMemo(() => offersStartFrom ? [props.serverId] : NO_SERVERS, [offersStartFrom, props.serverId]);
    const presets = useMachinePresets(serverIds);
    const listed = presets.presetsByServerId[props.serverId] ?? NO_PRESETS;
    // Start from sits above the form; until the list has answered the form holds its place rather than being pushed down mid-typing.
    const startFromPending = offersStartFrom && !presets.statesByServerId[props.serverId]?.value && presets.statesByServerId[props.serverId]?.loading !== false;
    const startFromPresets = React.useMemo(() => managedStartFromPresets(listed, props.provisioner), [listed, props.provisioner]);
    const [startFrom, setStartFrom] = React.useState<Readonly<{ routePresetId: string | undefined; presetId: string | undefined }> | null>(null);
    const presetId = startFrom && startFrom.routePresetId === props.presetId ? startFrom.presetId : props.presetId;
    const routePresetId = props.presetId;
    const onStartFromChange = React.useCallback((next: string | null) =>
        setStartFrom({ routePresetId, presetId: next ?? undefined }), [routePresetId]);
    const showsStartFrom = offersStartFrom && startFromPresets.length > 0 && (!presetId || startFromPresets.some(preset => preset.id === presetId));
    const draftKey = React.useMemo(() => stableJsonStringify([props.serverId, props.provisioner, presetId, props.initialOptionsSelectors]),
        [props.serverId, props.provisioner, presetId, props.initialOptionsSelectors]);
    return <ManagedMachineConfigurationViewBody key={draftKey} {...props} presetId={presetId}
        startFrom={showsStartFrom ? { presets: startFromPresets, onChange: onStartFromChange } : undefined} startFromPending={startFromPending} />;
}
function ManagedMachineConfigurationViewBody(props: ManagedMachineConfigurationViewProps & Readonly<{
    startFrom?: Readonly<{ presets: readonly OpenedManagedMachinePresetV1[]; onChange: (presetId: string | null) => void }>;
    startFromPending: boolean;
}>) {
    const approvalHandler = React.useRef<(registration: ActionApprovalRegistration) => void>(() => {});
    const onApprovalPending = React.useCallback((registration: ActionApprovalRegistration) => approvalHandler.current(registration), []);
    const router = useRouter();
    const workflowPreset = props.workflowPreset;
    const workflowFunding = workflowPreset?.funding;
    const [workflowEffect, setWorkflowEffect] = React.useState<WorkflowRunEndEffect>('delete');
    const [fundedWorkflowName, setFundedWorkflowName] = React.useState(workflowPreset?.name ?? '');
    const compact = useViewportClass() === 'compact';
    const machineListSettled = useIsMachineListSettled(props.serverId);
    const [draft, setDraft] = React.useState<ManagedConfiguratorDraft | null>(null);
    const hasDraft = draft !== null;
    const presetEdited = React.useRef(false);
    const editDraft = React.useCallback((next: React.SetStateAction<ManagedConfiguratorDraft | null>) => {
        presetEdited.current = true;
        setDraft(next);
    }, []);
    // A setup-only preset uses this editor for its name and setup, with no provider.
    const setupOnlyEdit = props.presetOnly === true && !props.provisioner && (!!props.presetId || !!props.presetContinuation);
    const createsSetupOnly = setupOnlyEdit && !props.presetId;
    const [cloudRunsChoice, setCloudRunsChoice] = React.useState<Readonly<{ account: QualifiedConnectedAccountRef; wanted: boolean }> | null>(null);
    const [cloudRunsFailure, setCloudRunsFailure] = React.useState<string | null>(null);
    const [setupOnlyDraft, setSetupOnlyDraft] = React.useState<MachinePresetEditDraft | null>(null);
    const [preset, setPreset] = React.useState<OpenedManagedMachinePresetV1 | null>(null);
    const creationPreset = hasOpenedManagedMachinePresetCreationV1(preset) ? preset : undefined;
    const pooledDraft = draft ? draft.controllerPoolId !== undefined : creationPreset?.controllerPoolId !== undefined;
    const targetEdited = props.presetOnly && draft && (draft.controllerPoolId !== creationPreset?.controllerPoolId
        || !pluginJsonValuesEqual(draft.controller ?? null, creationPreset?.controller ?? null));
    const delegatedPreset = !props.presetOnly && !targetEdited && creationPreset?.teamAcquireDelegated === true;
    const poolId = pooledDraft ? draft?.controllerPoolId ?? creationPreset?.controllerPoolId : undefined;
    const poolView = useMachinePoolView(props.serverId, poolId);
    // The shared Pool projection already owns the current availability answer. A known zero-connected
    // pool cannot satisfy Use or Create; show its typed refusal at review before either is attempted.
    const poolUnavailableAtReview = isManagedPoolUnavailableAtReview(poolView, !props.presetOnly && poolId !== undefined);
    // Nor can a managing computer known to be off. Somebody who can't see that computer reads it from the Home's refusal.
    const presetController = props.presetOnly ? undefined : creationPreset?.controller;
    const presetControllerRow = useMachineListForServerSelection(presetController ? props.serverId : null,
        React.useCallback((machines: readonly Machine[]) => machines.find(row => row.id === presetController?.machineId
            && row.installationId === presetController?.installationId), [presetController?.machineId, presetController?.installationId]));
    const presetControllerNowMs = useMachinePresenceNowMs(React.useMemo(() => presetControllerRow ? [presetControllerRow] : [], [presetControllerRow]));
    const placementUnavailable = poolUnavailableAtReview ? t('machinePresets.poolNoMachine')
        : presetControllerRow && isMachineOnline(presetControllerRow, presetControllerNowMs) === false ? t('managedMachines.controller.requiredUnnamed') : null;
    const [delegatedName, setDelegatedName] = React.useState<string | null>(null);
    const [work, setBusy] = React.useState<boolean | 'creating'>(false);
    const busy = work !== false;
    const [prewarm, setPrewarm] = React.useState(false);
    // What happens to a machine created for this Session once it is archived: one more Keep it choice (owner ruling
    // 2026-12-05). The reviewed selection carries it into acquisition; Edit settings brings it back.
    const [archiveEffect, setArchiveEffect] = React.useState<ManagedMachineSelectionDraft['archiveEffect']>(props.initialArchiveEffect ?? 'keep');
    // A flow step's More settings and its "Also save as a preset" (lab machine-pick-1204 o-2).
    const [flowMoreOpen, setFlowMoreOpen] = React.useState(false);
    const [flowSavesPreset, setFlowSavesPreset] = React.useState(false);
    // The preset this step already saved: trying a refused start again updates it instead of saving a second one.
    const flowSavedPreset = React.useRef<OpenedManagedMachinePresetV1 | null>(null);
    const [repairFailure, setRepairFailure] = React.useState<Readonly<{
        target: ProvisionerRepairTarget; outcome: ManagedProvisionerRepairFailure;
    }> | null>(null);
    const [accountSetup, setAccountSetup] = React.useState<ConnectedAccountPurposeSetupHandoff | null>(null);
    const [pendingCredential, setPendingCredential] = React.useState<Readonly<{
        setup: NonNullable<typeof accountSetup>; account: QualifiedConnectedAccountRef;
    }> | null>(null);
    // "Managed from" is the page's scope: the header chip, starting on the handed-off or preset controller.
    const scope = useManagedControllerScope({ serverId: props.serverId, preferred: delegatedPreset ? creationPreset?.controller
        : props.presetOnly && draft?.controller ? draft.controller : creationPreset?.controller ?? props.initialController,
        observeThisComputer: !props.presetOnly,
        delegatedPreset,
        selectorDisabled: busy, testIDPrefix: 'managed-config.controller',
        onSelect: React.useCallback((next: ManagedControllerV1) => editDraft(current => current
            ? { ...current, controller: next, controllerPoolId: undefined, check: undefined, optionStatus: 'loading' } : current), [editDraft]) });
    // Pool authoring reads choices in the existing controller scope; acquire alone binds its target.
    const controllerCandidate = pooledDraft ? delegatedPreset ? undefined : scope.controller
        : creationPreset ? draft ? draft.controller : creationPreset.controller : draft?.controller ?? scope.controller;
    const catalog = useManagedConfigurationProvisioners({ serverId: props.serverId, provisionerKey: props.provisioner,
        catalogContributionKey: props.provisioner, onApprovalPending,
        presetOnly: props.presetOnly === true, standalone: !props.presetOnly && !props.presetId, pooled: pooledDraft,
        enabled: !workflowFunding && !setupOnlyEdit && !delegatedPreset && (!props.presetId || !!creationPreset),
        controllerCandidate, controllerIsNamed: scope.controllerIsNamed });
    const { accountAcquire, accountHost, hostAvailability, presetReads, requestedController, catalogController, catalogPlacementAvailable,
        provisioner: catalogProvisioner } = catalog;
    // A plain Account that chose Restricted still gets Full on a computer somebody else manages.
    const managingController = props.presetOnly ? undefined : creationPreset?.controller ?? catalogController;
    const managingComputerShared = useMachineListForServerSelection(managingController ? props.serverId : null,
        React.useCallback((machines: readonly Machine[]) => machines.find(row => row.id === managingController?.machineId
            && row.installationId === managingController?.installationId)?.isShared, [managingController?.machineId, managingController?.installationId]));
    const managedBySomebodyElse = !props.presetOnly && isPresetManagedBySomebodyElse({ delegated: delegatedPreset, pooled: pooledDraft },
        { controllerShared: managingComputerShared, managesPool: poolView?.access?.canManage === true });
    const signInConsequence = useGetsFullAccessDespiteRestricted(managedBySomebodyElse ? catalog.binding : null)
        ? t('machineSignIn.consequenceFull') : t('machineSignIn.consequence');
    // A page that names its controller (deep link, reload, handoff) before the Home's machine list has synced
    // has not been refused anything: it waits for the list that will either contain the controller or not.
    const controllerAwaitsMachineList = !props.presetOnly && !delegatedPreset && !!requestedController && !catalogController && !machineListSettled;
    const accountSettings = useManagedMachineAccountSettings(catalog.binding, catalog.resolution);
    const [teamId, setTeamId] = React.useState('');
    const [limit, setLimit] = React.useState<number | undefined>();
    // One failure line for the page; it names the operation that failed so a refused Create or Save isn't told as a read.
    const [error, setErrorState] = React.useState<(Readonly<{ code: string; during: 'read' | 'create' | 'save'; reason?: string; diagnosticDetail?: string;
        repairAccount?: QualifiedConnectedAccountRef; repairTarget?: ProvisionerRepairTarget; openUrl?: string }>
        & Pick<ManagedProvisionerFailure, 'optionsRefusal'>) | null>(null);
    const setError = React.useCallback((code: string | null, during: 'read' | 'create' | 'save' = 'read', reason?: string,
        diagnosticDetail?: string, failure?: Pick<ManagedProvisionerFailure, 'remediation' | 'optionsRefusal'>,
        credentials?: readonly ManagedCredentialSelectionV1[], repairTarget?: ProvisionerRepairTarget) => {
        const repairAccount = findProvisionerRepairAccount(failure?.remediation, credentials);
        const optionsRefusal = failure?.optionsRefusal;
        // The provider's own way forward ("Open Vercel"), when its typed refusal names one.
        const openUrl = failure?.remediation?.kind === 'openUrl' ? failure.remediation.url : undefined;
        setErrorState(current => current?.code === code && current.during === during && current.reason === reason
            && current.openUrl === openUrl
            && current.diagnosticDetail === diagnosticDetail && pluginJsonValuesEqual(current.repairAccount ?? null, repairAccount ?? null)
            && pluginJsonValuesEqual(current.optionsRefusal ?? null, optionsRefusal ?? null)
            && sameProvisionerRepairTarget(current.repairTarget, repairTarget) ? current
            : code === null ? null : { code, during, reason, diagnosticDetail, repairAccount, optionsRefusal, repairTarget, openUrl });
    }, []);
    const [readRevision, bumpReadRevision] = React.useReducer((value: number) => value + 1, 0);
    const [saved, setSaved] = React.useState<SavedMachinePresetReference | null>(null);
    const continuation = props.presetContinuation;
    // The item joins the hand-off draft through the canonical union; a differing copy of it already there is a conflict.
    const continuationSetup = React.useMemo(() => continuation
        ? machinePresetEditContinuationDraft(continuation) : undefined, [continuation]);
    const continuationSeed = continuationSetup?.ok ? continuationSetup.draft.setup : continuation?.draft.setup;
    const continuationEntered = React.useRef(false);
    const continuationRevision = React.useRef<number | undefined>(undefined);
    const approval = useActionApprovalContinuation({ serverId: props.serverId,
        scopeKey: JSON.stringify([props.serverId, catalog.binding?.accountId, props.provisioner]), onExecuted: () => {} });
    approvalHandler.current = approval.requestApproval;
    const mutationAbort = React.useRef<AbortController | null>(null);
    const optionsAbort = React.useRef<AbortController | null>(null);
    const reviewed = React.useRef<ManagedConfigurationFactsV1 | null>(null);
    // Retry refreshes refused form reads along with native options.
    const retry = () => {
        if (optionsInput.kind === 'unavailable' || launchFormUnreadable) bumpReadRevision();
        if (catalog.binding && catalog.homeId && catalogProvisioner) refreshManagedProvisionerAvailability(catalog.binding,
            { homeId: catalog.homeId, ...(controller ? { controller } : {}), contribution: catalogProvisioner.contribution });
        readOptions();
    };
    const declaredAcquireTarget = catalogProvisioner?.acquireExecutionTarget;
    const managedByAccount = creationPreset ? declaredAcquireTarget === 'account' : hostAvailability?.executionTarget === 'account';
    // An unassigned preset needs the host decision before asking a provider for live options.
    const needsAccountHost = !props.presetOnly && (declaredAcquireTarget === 'account'
        || !!creationPreset && !pooledDraft && controllerCandidate === undefined);
    const accountHostPending = needsAccountHost && accountHost === null;
    const accountHostUnreadable = needsAccountHost && accountHost === 'unavailable';
    const requiresControllerSelection = hostAvailability?.requiresController === true;
    // Nothing here can create it: this device can't, and no computer is chosen that could.
    const cannotCreateHere = hostAvailability?.available === false;
    const needsApp = cannotCreateHere && !hostAvailability.requiresController;
    // The Home creates from the person's own preset, so a device that can't create it sends what the preset saved.
    // The Home may still miss its permission to use that account: the start asks for it here.
    const homeCreates = !!creationPreset && managedMachinePresetOrigin(creationPreset).homeCreates === true;
    const cloudRunsStartAccount = cannotCreateHere && !props.presetOnly && creationPreset && !homeCreates && isHomeManagedPreset(creationPreset)
        ? readHomeRunnableProviderAccount(creationPreset.launch.provider, creationPreset.launch.credentials, creationPreset.contentEncryptionMode) : null;
    const reviewsSavedPreset = delegatedPreset || cannotCreateHere && !props.presetOnly && (homeCreates || cloudRunsStartAccount !== null);
    const pageChip = accountAcquire || pooledDraft || props.presetOnly ? null : scope.chip;
    // A retained catalog remains readable while the selected controller answers, but cannot admit credential-bearing work.
    const catalogCurrent = catalog.current;
    // Async authentication callbacks read the current mounted handoff, never a retired render's draft.
    const purposeHandoff = React.useRef({ activeHandoff: accountSetup, pendingCredential, binding: catalog.binding,
        controller: catalogController, provisioner: catalogProvisioner, available: catalogCurrent });
    purposeHandoff.current = { activeHandoff: accountSetup, pendingCredential, binding: catalog.binding,
        controller: catalogController, provisioner: catalogProvisioner, available: catalogCurrent };
    // A preset reads its choices for the Account and names no controller here, so Connect signs in for the Account too.
    const connectsWithoutController = accountAcquire || props.presetOnly === true && !catalogController;
    const openAccountSetup = async (purposeId: string, credentialKinds?: readonly ConnectedServiceCredentialKind[]) => {
        const binding = catalog.binding;
        const purpose = catalogProvisioner?.credentialPurposes?.find(entry => entry.purpose.purpose === purposeId)?.purpose;
        if (!catalogCurrent || !draft || !binding?.isCurrent() || !catalogProvisioner || !purpose || busy
            || !connectsWithoutController && (!catalogController || !scope.selection)) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        const credential = draft.credentials?.find(entry => qualifiedPurposeKey(entry.purpose) === qualifiedPurposeKey(purpose));
        const selected = credential && 'account' in credential ? credential.account : null;
        const setup: ConnectedAccountPurposeSetupHandoff = { request: { scope: binding.scope, ...(catalogController ? { machineId: catalogController.machineId } : {}), purpose }, lifetime,
            ...(catalogController ? { controller: catalogController } : {}), occurrenceId: catalogProvisioner.occurrenceId };
        const selection = connectsWithoutController ? undefined : scope.selection;
        const services = presentation.purposeServiceRefs(purpose.purpose);
        setAccountSetup(setup);
        try {
            const result = await presentConnectSheet({ service: selected?.service ?? (services?.length === 1 ? services[0] : undefined),
                purpose, purposeRequest: setup.request, intent: 'link',
                ...(credentialKinds ? { credentialKinds } : { account: selected ?? undefined }),
                ...(selection ? { targetSelection: { ...selection, resolveExecutionTarget: () => {
                    const target = selection.resolveExecutionTarget() ?? null;
                    return resolveConnectedAccountPurposeSetupHandoff(setup, { ...purposeHandoff.current,
                        controller: target ? { machineId: target.machine.id, installationId: target.machine.installationId } : undefined }).ok ? target : null;
                } } } : {}) });
            if (result.kind === 'dismissed') return;
            const handoff = resolveConnectedAccountPurposeSetupHandoff(setup, purposeHandoff.current);
            if (!handoff.ok) throw handoff.error;
            setPendingCredential({ setup, account: result.account });
            catalog.refresh();
        } catch (error) {
            Modal.alert(t('common.error'), resolveConnectedServiceSettingsErrorMessage(error));
        } finally {
            setAccountSetup(null);
        }
    };
    const initialConnectConsumed = React.useRef(false);
    // The selected catalog occurrence supplies purpose choices; Account inventory supplies their display names.
    const credentialPurposes = catalogProvisioner?.credentialPurposes;
    const requiredCredentialPurposes = React.useMemo(() => catalogProvisioner?.credentialPurposes?.filter(({ purpose }) =>
        isMachineProvisionerCredentialPurposeRequiredV1(catalogProvisioner.descriptor, purpose.purpose,
            draft?.optionsSelectors ?? draft?.selected?.launch)), [catalogProvisioner, draft?.optionsSelectors, draft?.selected]);
    const credentialSelections = React.useMemo(() => draft && catalogProvisioner
        ? managedConfiguratorCredentialSelections(draft, catalogProvisioner) : [], [catalogProvisioner, draft?.credentials, draft?.optionsSelectors, draft?.selected]);
    const requiredCredentials = draft?.credentials?.filter(credential => !catalogProvisioner || isMachineProvisionerCredentialPurposeRequiredV1(
        catalogProvisioner.descriptor, credential.purpose.purpose, draft.optionsSelectors ?? draft.selected?.launch)) ?? [];
    const requiredCredentialSelections = credentialSelections.filter(credential => requiredCredentialPurposes?.some(({ purpose }) =>
        qualifiedPurposeKey(purpose) === qualifiedPurposeKey(credential.purpose)));
    const credentialsCurrent = pluginJsonValuesEqual(requiredCredentials, requiredCredentialSelections);
    const credentialsReady = delegatedPreset || requiredCredentialPurposes !== undefined
        && requiredCredentialSelections.length === requiredCredentialPurposes.length && credentialsCurrent;
    const credentialStep = credentialsReady ? null
        : requiredCredentialPurposes?.some(({ options }) => options.length === 0) ? 'connectAccount' : 'chooseAccount';
    const credentialInput = React.useMemo(() => Object.fromEntries((credentialPurposes ?? []).map(({ purpose }, index) => {
        const selected = credentialSelections.find(credential => qualifiedPurposeKey(credential.purpose) === qualifiedPurposeKey(purpose));
        return [String(index), selected ? readManagedCredentialSelectionValueV1(selected) : undefined];
    })), [credentialPurposes, credentialSelections]);
    // A retained draft describes what was reviewed; only the current catalog admits new reads or mutations.
    const retainedProvisioner = catalogProvisioner ?? draft?.provisioner;
    const controller = hostAvailability ? hostAvailability.controller : requestedController;
    const presentation = useManagedProvisionerPresentation({ serverId: props.serverId, controller: catalogController, accountScope: catalog.binding?.scope, provisioner: retainedProvisioner, refreshKey: readRevision,
        provider: creationPreset?.launch.provider, schemaVersion: creationPreset?.launch.schemaVersion,
        purpose: props.presetOnly ? 'presentation' : 'repair', declarationsOnly: props.presetOnly, onApprovalPending });
    const provisioner = retainedProvisioner ?? projectManagedPresetProvisioner(creationPreset, presentation.descriptor);
    const optionsInput = useManagedProvisionerOptionsInput({ binding: catalog.binding, controller: catalogController,
        provisioner: delegatedPreset && !props.presetOnly ? undefined : catalogProvisioner,
        declarationsOnly: props.presetOnly, refreshKey: readRevision });
    const localizeActionText = usePluginLocalizedTextResolver({ projection: presentation.projection });
    // The account a purpose draws on is named by its service, never by the purpose id.
    const connectedServices = useProjectedConnectedServicesRegistry();
    const localizeServiceText = useProjectedPluginLocalizedTextResolver();
    const { purposeServiceRefs } = presentation;
    const purposeService = React.useCallback((purpose: string) => purposeServiceRefs(purpose)?.[0], [purposeServiceRefs]);
    const purposeAccountTitle = React.useCallback((purpose: string) => {
        const service = purposeService(purpose);
        return service ? resolveQualifiedConnectedServiceRegistryDisplayName(connectedServices, service, t, localizeServiceText) : undefined;
    }, [purposeService, connectedServices, localizeServiceText]);
    const credentialFieldOptions = React.useMemo(() => buildSessionActionFieldOptionsResolver({}), []);
    // The form comes from the catalog occurrence's own options Action. `missing` means the controller's presentation
    // doesn't describe that occurrence (not loaded, or still an earlier one after a plugin reload).
    const optionPresentation = React.useMemo(() => {
        if (optionsInput.kind !== 'ready') return { hints: undefined, missing: false };
        const projected = createPluginUiProjectedActionResolver(presentation.projection.actionsById)({
            pluginId: optionsInput.action.pluginId, localId: optionsInput.action.id });
        const action = optionsInput.presentation ?? (projected?.occurrenceId === optionsInput.action.occurrenceId ? projected : undefined);
        if (!action) return { hints: undefined, missing: true };
        return { hints: resolvePluginProjectedActionPresentation({ pluginId: optionsInput.action.pluginId,
            presentation: action, projection: presentation.projection, localize: localizeActionText }).inputHints ?? undefined, missing: false };
    }, [optionsInput, presentation.projection, localizeActionText]);
    // Presets author the complete launch declaration; native discovery retains its own options-query form.
    const optionHints = React.useMemo(() => props.presetOnly
        ? deriveActionInputHints(provisioner?.descriptor.launchSchema, optionPresentation.hints)
        : optionPresentation.hints,
    [props.presetOnly, optionsInput, provisioner?.descriptor.launchSchema, optionPresentation.hints]);
    const launchPresentationPending = !delegatedPreset && !optionHints && !presentation.projectionReady && !presentation.projectionFailed;
    // Settled without the form: say so with a re-read, rather than offering a size nobody can edit (R93).
    // A preset's form is its launch declaration, which this page has.
    const launchFormUnreadable = !props.presetOnly && optionPresentation.missing && !launchPresentationPending;
    const selectors = React.useMemo(() => draft && optionsInput.kind === 'ready'
        ? managedConfiguratorOptionsSelectors(draft, optionsInput.schema, optionHints, props.presetOnly) : null,
        [draft?.optionsSelectors, draft?.selected, draft?.preset, optionsInput, optionHints, props.presetOnly]);
    const selectorKey = JSON.stringify(selectors);
    // A form that doesn't parse names the field whose own value the provider refuses, so that is said once, by name.
    const refusedSelectorPath = React.useMemo(() => selectors === null && draft?.optionsSelectors && optionsInput.kind === 'ready'
        ? managedConfiguratorRefusedSelectorPath(optionsInput.schema, draft.optionsSelectors, (optionHints?.fields ?? []).map(field => field.path))
        : undefined, [selectors, draft?.optionsSelectors, optionsInput, optionHints]);
    // The fields show the live draft; the provider is asked once the person pauses editing.
    const readSelectors = useSettledSelectors(selectors, selectorKey);
    const readSelectorKey = JSON.stringify(readSelectors);
    // The fields show what the read is asked with: the person's values over the provider's declared defaults.
    const fieldInput = React.useMemo<Record<string, unknown>>(() => {
        const stored = props.presetOnly && draft ? managedConfiguratorStoredChoices(draft) : undefined;
        let base = draft?.optionsSelectors ? { ...draft.optionsSelectors } : stored ? { ...stored }
            : selectors && typeof selectors === 'object' && !Array.isArray(selectors) ? { ...selectors } : {};
        if (draft?.preset) return base;
        // Only declared form fields consume native defaults. Fixed launch facts (for example
        // Cua's `on`) are not options operands, and deliberate edits remain authoritative.
        const defaults = draft?.selected?.launch ?? draft?.options?.base?.launch;
        for (const field of optionHints?.fields ?? []) {
            const value = readInputPath(defaults, field.path);
            if (value !== undefined && readInputPath(base, field.path) === undefined) base = writeInputPath(base, field.path, value);
        }
        return seedInputByFieldHints({ inputHints: optionHints }, base);
    }, [props.presetOnly, draft?.optionsSelectors, draft?.selected, draft?.options?.base?.launch, draft?.preset, draft?.choicesSchema, selectorKey, optionHints]);
    // A preset keeps every choice its launch declares, also those its provider is never asked with, so an edit isn't
    // answered by a new read: only the operands of the options query start one.
    const authorLaunch = (current: ManagedConfiguratorDraft, launch: Readonly<Record<string, unknown>>) => {
        const next = setManagedConfiguratorOptionsSelectors(current, launch);
        return props.presetOnly ? { ...next, optionStatus: current.optionStatus } : next;
    };
    const chooseDimension = (current: ManagedConfiguratorDraft, dimension: ManagedConfiguratorDimension, id: string) => {
        if (!props.presetOnly) return selectManagedConfiguratorDimension(current, dimension, id,
            optionsInput.kind === 'ready' ? optionsInput.schema : undefined);
        const next = selectManagedConfiguratorDimension({ ...current, optionsSelectors: fieldInput }, dimension, id,
            current.provisioner.descriptor.launchSchema);
        return { ...next, optionStatus: current.optionStatus };
    };
    // Fields the provider fills with its own defaults (a store, an image location, a driver) are reviewed rarely: they
    // fold into one Advanced disclosure. The set is decided once, when the provider first answers, so no field moves
    // while the person types; a required field it left blank stays in view.
    const advancedPaths = React.useRef<Readonly<{ key: string; paths: ReadonlySet<string> }> | null>(null);
    // Where the form's fields stand (size, image, place) follows the provider's last answer that drew its choices;
    // see `placementDimensions`.
    const placementAnswer = React.useRef<Readonly<{ key: string; dimensions: NonNullable<ManagedConfiguratorDraft['options']>['dimensions'] }> | null>(null);
    const [advancedOpen, setAdvancedOpen] = React.useState(false);
    const requiredLaunchPaths = React.useMemo(() => new Set(deriveActionInputHints(provisioner?.descriptor.launchSchema, undefined)?.fields
        ?.filter(field => field.required).map(field => field.path)), [provisioner?.descriptor.launchSchema]);
    const fields = React.useMemo(() => {
        if (!props.presetOnly && optionsInput.kind !== 'ready') return [];
        const effective = resolveEffectiveActionInputFields({ inputHints: optionHints }, fieldInput);
        // Option presentation supplies labels and units. The saved launch also requires its schema's own choices.
        return props.presetOnly ? effective.map(field => !field.required && requiredLaunchPaths.has(field.path)
            ? { ...field, required: true } : field) : effective;
    }, [props.presetOnly, optionsInput.kind, optionHints, fieldInput, requiredLaunchPaths]);
    const fieldRequests = React.useMemo(() => optionsInput.kind === 'ready' ? fields.map(field => ({ field,
        actionId: buildQualifiedPluginContributionKey({ pluginId: optionsInput.action.pluginId, localId: optionsInput.action.id }), draftInput: fieldInput })) : [],
        [fields, fieldInput, optionsInput]);
    const { localized, mark } = presentation;
    const receiptMark = presentation.markAt(MANAGED_PROVISIONER_MARK_SIZE.receipt);
    const title = presentation.title ?? '';
    const { flowHeading } = props;
    // A flow step's Account row already says what connecting shows; its footer says only what Start waits for (lab o-2none).
    const credentialReason = credentialStep === 'connectAccount'
        ? flowHeading && !props.presetOnly ? t('managedOneOff.connectToStart', { provider: title }) : t('managedMachines.credential.required')
        : t('managedMachines.credential.choose');
    // A saved preset starts under the name the person gave it; a one-off names the kind of machine.
    const flowTitle = props.presetId && preset ? preset.name : !presentation.kindTitle ? title : t('managedOneOff.startTitle', { provider: title, kind: presentation.kindTitle });
    // A read retries its read and a stale preset is reviewed; a refused Create or Save is retried by its own action.
    const errorRecovery = !error ? undefined : error.code === 'conflict' ? { label: t('common.refresh'), onPress: () => refreshPreset() }
        : error.during === 'read' ? { label: t('managedMachines.actions.tryAgain'), onPress: retry } : undefined;
    const homeName = resolveHomeDisplayLabel(getServerProfileById(props.serverId), props.serverId);
    const hostedAccountMode = usePluginSurfaceAccountEncryptionMode({
        accountLifetime: props.presetOnly || flowSavesPreset ? catalog.binding : null,
    });
    const hostedMode = preset?.contentEncryptionMode ?? (hostedAccountMode.status === 'ready' ? hostedAccountMode.mode : null);
    // A personal preset can name the Home itself, by the provider alone while its account isn't chosen yet. A sandbox
    // preset made for one machine belongs to that machine.
    const homeRunsPreset = props.presetOnly === true && props.presetFor !== 'isolation' && provisioner !== undefined
        && canHomeManageProvider(provisioner.contribution, hostedMode);
    const homeRunsPresetPending = props.presetOnly === true && !preset && hostedAccountMode.status === 'loading'
        && provisioner !== undefined && canHomeManageProvider(provisioner.contribution, 'plain');
    const offersHome = homeRunsPreset && !pooledDraft && !teamId && preset?.owner.kind !== 'team';
    const homeManages = offersHome && !!draft && !draft.controller;
    // Who creates comes first: a preset the Home makes, or one this device makes with the person's account, needs none
    // of their machines. What isn't read yet has answered nothing.
    const createsWithoutMachine = accountAcquire || delegatedPreset || homeCreates || cloudRunsStartAccount !== null
        || !!creationPreset && hostAvailability?.available === true && hostAvailability.executionTarget === 'account';
    const creatorPending = accountHostPending || !!props.presetId && !creationPreset || !catalogProvisioner && catalog.loading;
    // Otherwise one of the person's machines starts it; with none, the page or step says so once and leads to Connect a machine.
    const needsMachine = !props.presetOnly && !pooledDraft
        && !createsWithoutMachine && !creatorPending && scope.machineList === 'settled' && !scope.hasCandidates;
    const connectMachine = props.onConnectMachine
        ?? (() => { presentMachineAddSheet({ serverId: props.serverId, purpose: 'machine', onUseMachine: () => {} }); });
    const teams = useTeamsDirectory({ serverIds: [props.serverId], enabled: !!draft });
    const team = useTeamBinding(props.serverId, teamId || (preset?.owner.kind === 'team' ? preset.owner.teamId : ''));
    const ownPreset = preset?.owner.kind === 'account' && preset.owner.accountId === catalog.binding?.accountId;
    const teamWritable = !teamId && (!preset || ownPreset)
        || team.kind === 'bound' && team.state.kind === 'ready'
        && team.state.mutationsAvailable && team.state.team.capabilities.manageSettings;
    const presetClient = React.useMemo(() => catalog.binding && catalog.homeId ? createMachinePresetCollectionClient(catalog.binding.scope, catalog.homeId) : null, [catalog.binding, catalog.homeId]);
    const retirePending = React.useCallback(() => {
        mutationAbort.current?.abort(); optionsAbort.current?.abort(); setBusy(false);
    }, []);
    const clearProtectedPreset = React.useCallback((code: string) => {
        retirePending(); reviewed.current = null;
        continuationRevision.current = undefined; presetEdited.current = false;
        setDraft(null); setSetupOnlyDraft(null); setPreset(null); setLimit(undefined); setSaved(null); setError(code);
        setAccountSetup(null); setPendingCredential(null); setTeamId('');
    }, [retirePending]);
    const readPreset = React.useMemo(() => presetClient && catalog.homeId && props.presetId
        ? async (options: MachinePresetCollectionOptions<OpenedManagedMachinePresetV1>): Promise<MachinePresetCollectionSettledResult<OpenedManagedMachinePresetV1>> => {
            const result = await presetClient.read('machines.presets.get', { homeId: catalog.homeId!, id: props.presetId! },
                { signal: options.signal, onApprovalPending: options.onApprovalPending });
            if (result.kind === 'failed') return result;
            return result.value.kind === 'found' ? { kind: 'succeeded', value: result.value.preset }
                : { kind: 'failed', code: result.value.code };
        } : null, [presetClient, catalog.homeId, props.presetId]);
    const presetQuery = useMachinePresetQuery({ serverId: props.serverId, homeId: catalog.homeId, presetId: props.presetId,
        binding: catalog.binding, resolution: catalog.resolution, read: readPreset, refreshRevision: readRevision, onApprovalPending,
        onAccessLost: clearProtectedPreset, onInvalidated: retry });
    const startFromPresets = props.startFrom?.presets;
    const displayedStartFromPresets = React.useMemo(() => preset
        ? startFromPresets?.map(row => row.id === preset.id ? preset : row)
        : startFromPresets, [startFromPresets, preset]);
    const latestPreset = presetQuery.state.value;
    const presetTransition = latestPreset && revisionedSettingsDraftTransition({
        origin: preset ? { resourceId: preset.id, revision: continuationRevision.current ?? preset.revision } : null,
        current: { resourceId: latestPreset.id, revision: latestPreset.revision },
        dirty: presetEdited.current,
    });
    const adoptPreset = React.useCallback((row: OpenedManagedMachinePresetV1) => {
        const creation = hasOpenedManagedMachinePresetCreationV1(row);
        if (creation && buildQualifiedPluginContributionKey(row.launch.provider) !== props.provisioner) {
            setError('invalid_parameters');
            return;
        }
        // The saved row, editable values and reviewed facts must come from the same revision.
        optionsAbort.current?.abort();
        reviewed.current = null;
        const handOff = !continuationEntered.current && continuation?.preset?.id === row.id ? continuation : undefined;
        continuationRevision.current = handOff?.preset?.revision;
        presetEdited.current = !!handOff;
        setPreset(row);
        setDraft(null);
        setLimit(row.simultaneousLimit?.maximum);
        setTeamId(row.owner.kind === 'team' ? row.owner.teamId : '');
        setDelegatedName(null);
        setCloudRunsChoice(null);
        setCloudRunsFailure(null);
        setPrewarm(false);
        setArchiveEffect(props.initialArchiveEffect ?? 'keep');
        setAccountSetup(null);
        setPendingCredential(null);
        setError(null);
        if (!creation) {
            const setup = handOff ? continuationSeed : row.setup;
            setSetupOnlyDraft(row.funding ? machinePresetCopyDraft({ ...row, setup }, row.name)
                : { name: row.name, ...(setup ? { setup } : {}) });
            if (handOff) {
                continuationEntered.current = true;
                if (continuationSetup?.ok === false) setError('machine_setup_conflict', 'save');
            }
        }
    }, [props.provisioner, props.initialArchiveEffect, continuation, continuationSeed, continuationSetup, setError]);
    // A refusal stays in the sheet and names itself (lab o-fail): the step's question becomes what failed, and its
    // subtitle what that left behind. The cause and its guidance stand under the fields; the footer offers the way on.
    const flowFailure = flowHeading && !props.presetOnly && error && !(error.code === 'conflict' && presetTransition === 'conflict') && !(poolUnavailableAtReview && error.during === 'read') ? error : null;
    const creationOutcomeUnknown = flowFailure?.during === 'create' && isActionOutcomeUnknownErrorCodeV1(flowFailure.code);
    const flowFailureTitle = !flowFailure ? null : creationOutcomeUnknown ? t('managedMachines.inspect.checkFailed') : flowFailure.during === 'create'
        ? t('managedOneOff.failedTitle', { provider: title, kind: presentation.kindTitle ?? '' })
        : flowFailure.during === 'save' ? t('managedMachines.options.saveFailed') : t('managedOneOff.readFailedTitle', { provider: title });
    const failureUrl = flowFailure?.openUrl;
    const refreshPreset = () => {
        if (busy) return;
        if (latestPreset && presetTransition === 'conflict') adoptPreset(latestPreset);
        else presetQuery.refreshWithResult(row => {
            if (preset && row.revision > (continuationRevision.current ?? preset.revision)) adoptPreset(row);
        });
    };
    const fieldOptions = useInputFieldOptions({ requests: fieldRequests, enabled: (!props.presetOnly || presetReads) && catalogCurrent && presetQuery.sameScope && !!draft && credentialsReady && optionsInput.kind === 'ready',
        serverId: catalog.binding?.serverId ?? props.serverId, machineId: controller?.machineId, accountLifetime: catalog.binding });
    const teamDenied = !!props.presetId && (preset?.owner.kind === 'team' || !!teamId) && team.kind === 'bound'
        && (team.state.kind === 'ready' && !team.state.team.capabilities.viewTeam
            || team.state.kind === 'unavailable' && isAuthoritativeScopedSnapshotRefusal(team.state.error));
    React.useEffect(() => {
        if (teamDenied && presetQuery.state.value) presetQuery.withdraw('permission_denied');
    }, [teamDenied, presetQuery.state.value, presetQuery.withdraw]);
    React.useEffect(() => {
        if (!presetQuery.sameScope || !catalogPlacementAvailable || catalog.placementPending || props.presetId || !provisioner || accountHostPending || accountHostUnreadable || homeRunsPresetPending) return;
        // A new preset starts with the Home where it can run it, unless the way here named a machine.
        const initial = homeRunsPreset && !props.initialController ? undefined : props.presetOnly ? requestedController : catalogController;
        setDraft(current => current ?? createManagedConfiguratorDraft({ provisioner, controller: initial,
            // A new preset started from a Store door has no name yet: it takes the provider's, as Add does.
            name: props.workflowPreset?.name ?? (props.initialName || continuation?.draft.name || title),
            ...(props.initialCredentials?.length ? { credentials: props.initialCredentials } : {}),
            optionsSelectors: props.initialOptionsSelectors, enrollmentIdentity: props.initialEnrollmentIdentity,
            ...(continuation ? { setup: continuationSeed, preparation: continuation.draft.preparation } : {}) }));
        if (continuation && !continuationEntered.current) {
            continuationEntered.current = true;
            if (continuationSetup?.ok === false) setError('machine_setup_conflict', 'save');
        }
    }, [props.presetOnly, homeRunsPreset, homeRunsPresetPending, props.initialController, presetQuery.sameScope, requestedController, catalogController, catalogPlacementAvailable, catalog.placementPending, accountHostPending, accountHostUnreadable, props.presetId, props.initialOptionsSelectors, props.initialEnrollmentIdentity, props.initialName, props.workflowPreset?.name, props.initialCredentials, provisioner, title, continuation, continuationSeed, continuationSetup, setError]);
    React.useEffect(() => {
        const base = preset;
        if (!presetQuery.sameScope || hasDraft || !hasOpenedManagedMachinePresetCreationV1(base) || !provisioner || teamDenied) return;
        // A hand-off seeds the open editor once. Taking a saved version replaces that unsaved draft.
        const handOff = !continuationEntered.current && continuation?.preset?.id === base.id ? continuation : undefined;
        const seed = handOff?.draft.creation ?? base;
        const initial = createManagedConfiguratorDraft({ provisioner, controller: seed.controllerPoolId ? undefined : seed.controller ?? catalogController,
            controllerPoolId: seed.controllerPoolId,
            name: handOff ? handOff.draft.name : base.name,
            enrollmentIdentity: props.initialEnrollmentIdentity,
            credentials: delegatedPreset && !props.presetOnly ? undefined : seed.launch.credentials, setup: handOff ? continuationSeed : base.setup,
            preparation: handOff?.draft.preparation ?? base.preparation,
            preset: { id: base.id, revision: continuationRevision.current ?? base.revision, name: base.name, retention: seed.retention, wakeOnAcceptedMessage: seed.wakeOnAcceptedMessage } });
        setDraft(current => current ?? { ...initial, selected: { id: `preset:${base.id}`, title: base.name, launch: seed.launch.choices } });
        if (handOff) {
            continuationEntered.current = true;
            setLimit(handOff.draft.creation ? handOff.draft.creation.simultaneousLimit?.maximum : base.simultaneousLimit?.maximum);
            if (continuationSetup?.ok === false) setError('machine_setup_conflict', 'save');
        }
    }, [presetQuery.sameScope, preset, hasDraft, provisioner, catalogController, teamDenied, props.initialEnrollmentIdentity, props.presetOnly, delegatedPreset, continuation, continuationSeed, continuationSetup, setError]);

    React.useEffect(() => {
        if (delegatedPreset && !props.presetOnly || !presetQuery.sameScope || !catalogProvisioner || !catalogPlacementAvailable || catalog.placementPending
            || !props.presetOnly && catalogProvisioner.credentialPurposes === undefined) return;
        setDraft(current => current ? refreshManagedConfiguratorProvisioner(current, catalogProvisioner,
            props.presetOnly ? current.controller : pooledDraft ? undefined : catalogController) : current);
    }, [props.presetOnly, delegatedPreset, pooledDraft, presetQuery.sameScope, catalogProvisioner, catalogController, catalogPlacementAvailable, catalog.placementPending, draft?.credentials, draft?.provisioner]);

    React.useEffect(() => {
        if (!pendingCredential || catalog.reading) return;
        const { setup, account } = pendingCredential;
        const handoff = resolveConnectedAccountPurposeSetupHandoff(setup, { ...purposeHandoff.current,
            activeHandoff: purposeHandoff.current.pendingCredential?.setup ?? null });
        const selection = handoff.ok ? managedConfiguratorCredentialSelections({ credentials: [{ purpose: setup.request.purpose, account }] }, handoff.provisioner) : [];
        if (selection.length && handoff.ok) editDraft(value => value ? setManagedConfiguratorCredentials({ ...value, provisioner: handoff.provisioner }, [
            ...(value.credentials ?? []).filter(entry => qualifiedPurposeKey(entry.purpose) !== qualifiedPurposeKey(setup.request.purpose)), ...selection,
        ]) : value);
        else setError(handoff.ok ? 'credential_unavailable' : handoff.error.code);
        setPendingCredential(null);
    }, [pendingCredential, catalog.reading, catalog.error, catalog.binding, catalogProvisioner, catalogController, editDraft]);

    // Credential retirement cancels IO; a same-Account bearer refresh keeps the local setup draft.
    React.useEffect(() => {
        const binding = catalog.binding;
        if (!binding) return;
        const retirement = binding.onRetire(() => {
            retirePending(); reviewed.current = null;
        });
        return () => { retirement.dispose(); mutationAbort.current?.abort(); optionsAbort.current?.abort(); };
    }, [catalog.binding, retirePending]);

    const setupLifetime = accountSetup?.lifetime ?? pendingCredential?.setup.lifetime;
    React.useEffect(() => {
        const retirement = setupLifetime?.onRetire(() => { setAccountSetup(null); setPendingCredential(null); });
        return () => retirement?.dispose();
    }, [setupLifetime]);

    React.useEffect(() => {
        if (teamDenied) return;
        if (createsSetupOnly) {
            if (continuationSetup?.ok) setSetupOnlyDraft(current => current ?? continuationSetup.draft);
            else if (continuationSetup?.ok === false) setError('machine_setup_conflict', 'save');
            return;
        }
        if (latestPreset && presetTransition === 'adopt' && !busy) adoptPreset(latestPreset);
        else if (presetQuery.state.error) setError(presetQuery.state.error);
    }, [latestPreset, presetTransition, adoptPreset, busy, presetQuery.state.error, teamDenied, createsSetupOnly, continuationSetup, setError]);

    const readOptions = React.useCallback(() => {
        optionsAbort.current?.abort();
        const binding = catalog.binding;
        // Without an account, or where this device can't ask, a preset is still written by its plain fields.
        if (props.presetOnly && !(presetReads && credentialsReady) || delegatedPreset || poolUnavailableAtReview || !catalogCurrent || !presetQuery.sameScope || !binding || !catalog.homeId || !catalog.client) return;
        // A provider this device reaches only through a machine is asked nothing until that machine is chosen: a read
        // sent without one can only fail (owner 2026-12-07: Boat's raw outcome_unknown, SSH's offline controller).
        if (accountHostPending || accountHostUnreadable || needsApp || requiresControllerSelection) return;
        if (!catalogProvisioner || !catalogPlacementAvailable || !credentialsReady) {
            setDraft(current => current && current.optionStatus !== 'unavailable'
                ? { ...current, optionStatus: 'unavailable', check: undefined } : current);
            return;
        }
        if (!draft || draft.provisioner !== catalogProvisioner) return;
        const abort = new AbortController();
        optionsAbort.current = abort;
        // Retry keeps the settled failure until a different answer arrives.
        if (optionsInput.kind === 'unavailable') setError(optionsInput.error);
        setDraft(current => current ? beginManagedConfiguratorRead(current,
            optionsInput.kind === 'unavailable' ? 'unavailable' : 'loading') : current);
        const credentials = requiredCredentialSelections;
        const reader = props.presetOnly ? catalogController : controller;
        const input = { homeId: catalog.homeId, ...(reader ? { controller: reader } : {}), contribution: catalogProvisioner.contribution, ...(credentials.length ? { credentials } : {}) };
        void readManagedConfiguration({ binding, client: catalog.client, nativeInput: input, occurrenceId: catalogProvisioner.occurrenceId,
            provisioner: catalogProvisioner.descriptor,
            ...(optionsInput.kind === 'ready' && readSelectors !== null ? { selectors: readSelectors } : {}),
            signal: abort.signal, onApprovalPending }).then(result => {
            if (result.kind === 'retired') return;
            setDraft(current => current ? settleManagedConfiguratorRead(current, result, readSelectors ?? undefined,
                optionsInput.kind === 'loading' ? 'loading' : 'unavailable') : current);
            setError(result.failure ? describeManagedNativeFailureDiagnostic(result.failure.code, result.failure.nativeCause)
                : optionsInput.kind === 'unavailable' ? optionsInput.error : null, 'read', result.failure
                    ? resolveActionExecutionFailureMessage({ ...result.failure, ok: false, errorCode: result.failure.code },
                        result.failure.code === 'controller_unavailable' ? t('managedMachines.controller.requiredUnnamed')
                            : t('managedMachines.options.error')) ?? undefined : undefined, undefined, result.failure, credentials,
                result.failure ? { binding, controller: input.controller, occurrenceId: catalogProvisioner.occurrenceId } : undefined);
        });
    }, [props.presetOnly, presetReads, catalogCurrent, presetQuery.sameScope, catalog.binding, catalog.homeId, catalog.client, catalogProvisioner, catalogController, catalogPlacementAvailable, controller?.machineId, controller?.installationId,
        draft?.credentials, draft?.provisioner, credentialsReady, optionsInput, readSelectorKey, delegatedPreset, pooledDraft, poolUnavailableAtReview,
        accountHostPending, accountHostUnreadable, needsApp, requiresControllerSelection]);

    React.useEffect(() => { readOptions(); return () => optionsAbort.current?.abort(); }, [readOptions]);

    // What the Home makes from a saved preset follows its own rule, so only a computer nobody looks after needs this.
    const retentionDefaults = React.useMemo(() => {
        const defaults = accountSettings.settings?.machineRetentionDefaultsV1;
        const retention = accountAcquire && draft ? managedConfiguratorCapabilities(draft).retention : undefined;
        return retention && !retention.finiteOnly ? withoutDeleteDefaults(defaults, retention.supportedIntents) : defaults;
    }, [accountAcquire, draft, accountSettings.settings]);
    const effectiveDraft = React.useMemo(() => presetQuery.sameScope && draft && accountSettings.settings
        ? { ...draft, categoryPreferences: retentionDefaults } : null, [presetQuery.sameScope, draft, accountSettings.settings, retentionDefaults]);
    const projection = React.useMemo(() => effectiveDraft ? managedConfiguratorProjection(effectiveDraft) : null, [effectiveDraft]);
    const facts = React.useMemo(() => effectiveDraft ? managedConfiguratorFacts(effectiveDraft, projection) : null, [effectiveDraft, projection]);
    // The Create's own selection says whether it signs the new machine into the person's account (BL63).
    const accountSignInLine = (() => {
        if (props.presetOnly || !effectiveDraft || !catalog.homeId) return null;
        const selection = effectiveDraft.preset
            ? { kind: 'preset' as const, homeId: catalog.homeId, id: effectiveDraft.preset.id, revision: effectiveDraft.preset.revision }
            : facts?.optionStatus === 'current' && effectiveDraft.check?.available !== false
                ? managedConfiguratorOneOffSelection(facts, catalog.homeId) : null;
        return selection && readManagedAcquireAccountSignInReviewV1(selection) === 'requester_confirms' ? signInConsequence : null;
    })();
    const presetAuthoring = React.useMemo(() => props.presetOnly && presetQuery.sameScope && draft
        ? managedConfiguratorPresetLaunch(draft, fieldInput, fields, requiredLaunchPaths) : null,
        [props.presetOnly, presetQuery.sameScope, draft, fieldInput, fields, requiredLaunchPaths]);
    const presetLaunch = presetAuthoring?.launch ?? null;
    const launchRefusal = effectiveDraft?.optionStatus === 'current' ? projection?.unavailableReason : undefined;
    React.useEffect(() => { if (facts) reviewed.current = facts; }, [facts]);
    // A settings refresh may withdraw mutation authority, not what the person already reviewed.
    // A changed draft never borrows the old choice's facts, and only fresh `facts` can be submitted.
    const captured = reviewed.current;
    const receiptFacts = facts ?? (presetQuery.sameScope && catalog.binding?.isCurrent() && captured && draft?.selected
        && draft.name === captured.launch.name && pluginJsonValuesEqual(draft.controller, captured.controller)
        && pluginJsonValuesEqual(draft.credentials ?? [], captured.launch.credentials ?? [])
        && pluginJsonValuesEqual(draft.selected.launch, captured.launch.choices) ? captured : null);
    // Agents sign in as the Account's per-agent defaults on any machine; one presenter names them beside the provider accounts.
    const agentSignInTargets = useAgentSignInTargets();
    const receiptLaunch = receiptFacts?.launch ?? (ownPreset ? creationPreset?.launch : undefined);
    const credentialTargets = React.useMemo(() => [
        ...(credentialPurposes ?? []).flatMap(({ options }) => options.flatMap(({ value }) => 'accountId' in value ? [{
            key: `credential-choice:${actionInputOptionValueKey(value)}`,
            target: { kind: 'account' as const, account: value },
            serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(connectedServices, value.service, t, localizeServiceText),
        }] : [])),
        ...(!props.presetOnly ? agentSignInTargets : []),
        ...(!props.presetOnly && receiptLaunch ? managedCredentialReceiptTargets(receiptLaunch) : []),
    ], [props.presetOnly, credentialPurposes, connectedServices, localizeServiceText, receiptLaunch, agentSignInTargets]);
    const credentialAccounts = useQualifiedConnectedAccountTargetPresentations({ binding: catalog.binding, targets: credentialTargets });
    const credentialPresentations = React.useMemo(() => managedCredentialPresentations({ credentialPurposes,
        credentials: receiptLaunch?.credentials, personal: credentialAccounts.presentationsByKey }),
    [credentialAccounts.presentationsByKey, credentialPurposes, receiptLaunch?.credentials]);
    // Choose an existing account in place. With none, the step keeps its Connect card until pressed (lab o-2none).
    React.useEffect(() => {
        if (props.presetOnly || initialConnectConsumed.current || !props.initialConnectPurpose || !catalogCurrent || !draft || !catalogProvisioner
            // The purposes and their accounts are read with the catalog; until then which one applies is unknown.
            || catalogProvisioner.credentialPurposes === undefined) return;
        const entry = catalogProvisioner.credentialPurposes.find(candidate => candidate.purpose.purpose === props.initialConnectPurpose);
        // Which accounts are signed out is read with their names; until then nothing is chosen for the person.
        if (entry?.options.length && credentialAccounts.loading && !credentialAccounts.resolved) return;
        initialConnectConsumed.current = true;
        const usable = entry?.options.find(option => {
            const ref = 'accountId' in option.value ? option.value as QualifiedConnectedAccountRef : null;
            const account = ref ? credentialAccounts.accounts.find(candidate => sameQualifiedConnectedAccountRef(candidate.ref, ref)) : undefined;
            const status = parseDisplayableCredentialHealthStatus(account?.status);
            return status === null || !isConnectedAccountSignedOut(status);
        });
        const parsed = usable ? ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(usable.value) : undefined;
        if (!entry || !parsed?.success) return;
        const purposeKey = qualifiedPurposeKey(entry.purpose);
        setDraft(current => !current || current.credentials?.some(credential => qualifiedPurposeKey(credential.purpose) === purposeKey) ? current
            : setManagedConfiguratorCredentials(current, managedConfiguratorCredentialSelections({
                credentials: [...(current.credentials ?? []), createManagedCredentialSelectionV1(entry.purpose, parsed.data)] }, catalogProvisioner)));
    }, [props.presetOnly, props.initialConnectPurpose, catalogCurrent, draft, catalogProvisioner, catalogController,
        credentialAccounts.loading, credentialAccounts.resolved, credentialAccounts.accounts]);
    // A flow step chooses the only connected account a purpose has for you (lab o-2, REREVIEW-E-1208 #4); with several,
    // or one that is signed out, the person chooses. Once per purpose: what they change afterwards stays theirs.
    const preselectedPurposes = React.useRef(new Set<string>());
    React.useEffect(() => {
        if (!flowHeading || props.presetOnly || !catalogCurrent || !draft || !catalogProvisioner || !requiredCredentialPurposes) return;
        if (credentialAccounts.loading && !credentialAccounts.resolved) return;
        const picks = requiredCredentialPurposes.flatMap(entry => {
            const key = qualifiedPurposeKey(entry.purpose);
            if (entry.options.length !== 1 || preselectedPurposes.current.has(key)
                || draft.credentials?.some(credential => qualifiedPurposeKey(credential.purpose) === key)) return [];
            const pick = managedConfiguratorSoleUsableCredential(entry, credentialAccounts.accounts);
            if (!pick) return [];
            preselectedPurposes.current.add(key);
            return [pick];
        });
        if (picks.length === 0) return;
        setDraft(current => current ? setManagedConfiguratorCredentials(current, managedConfiguratorCredentialSelections({
            credentials: [...(current.credentials ?? []).filter(credential => !picks.some(pick =>
                qualifiedPurposeKey(pick.purpose) === qualifiedPurposeKey(credential.purpose))), ...picks] }, catalogProvisioner)) : current);
    }, [flowHeading, props.presetOnly, catalogCurrent, draft, catalogProvisioner, requiredCredentialPurposes,
        credentialAccounts.loading, credentialAccounts.resolved, credentialAccounts.accounts]);
    // The chooser and receipt consume the same Account names, rather than native option placeholders.
    const credentialFields = React.useMemo(() => resolveEffectiveActionInputFields({ inputHints: { fields: (credentialPurposes ?? []).flatMap(({ purpose, options }, index) => options.length === 0 ? [] : [{
        path: String(index), title: purposeAccountTitle(purpose.purpose) ?? t('managedMachines.receipt.account'), widget: 'select' as const,
        required: requiredCredentialPurposes?.some(entry => qualifiedPurposeKey(entry.purpose) === qualifiedPurposeKey(purpose)) === true,
        options: options.map(option => {
            const name = credentialPresentations[`credential-choice:${actionInputOptionValueKey(option.value)}`]!;
            return { ...option, label: name.primaryLabel, description: name.secondaryLabel };
        }),
    }]) } }, credentialInput), [credentialPurposes, requiredCredentialPurposes, credentialInput, purposeAccountTitle, credentialPresentations]);
    // Pending only until the Account's names are first read (a refresh keeps them); a failed read says Unavailable.
    const agentSignIn = props.presetOnly ? undefined : agentSignInTargets.map(entry => ({ agent: entry.agent,
        account: credentialAccounts.loading && !credentialAccounts.resolved ? null
            : credentialAccounts.presentationsByKey[entry.key]?.primaryLabel ?? null }));
    const selectedCapabilities = draft ? managedConfiguratorCapabilities(draft, projection ?? undefined) : provisioner?.descriptor;
    const billing = selectedCapabilities?.billing;
    const retentionCapabilities = selectedCapabilities?.retention;
    const defaultPolicy = billing ? resolveMachineRetentionPolicyV1({ billing,
        nativeCapabilities: retentionCapabilities, presetOverride: props.presetOnly ? undefined : draft?.preset, categoryPreferences: retentionDefaults }) : null;
    const finiteOnly = retentionCapabilities?.finiteOnly === true;
    const nativeDurationField = finiteOnly && provisioner?.descriptor.nativeDurationInput
        ? fields.find(field => field.path === provisioner.descriptor.nativeDurationInput?.path) : undefined;
    const launchFields = fields.filter(field => field !== nativeDurationField);
    const keepPolicy = facts ?? (finiteOnly ? defaultPolicy : null);
    const nativeExpiry = retentionCapabilities?.nativeExpiry;
    const receiptController = homeManages ? undefined : receiptFacts?.controller ?? controller;
    // Only a composer's Use creates for one Session, and only a controller can carry out the archive effect.
    const scheduled = props.creationScope === 'schedule';
    const archiveEffects = props.onUse && !scheduled && !props.createOnUse && !props.presetOnly && receiptController && retentionCapabilities
        ? supportedMachineRetentionEffectsV1(retentionCapabilities.supportedIntents) : [];
    const reviewedArchiveEffect = archiveEffect !== 'keep' && archiveEffects.includes(archiveEffect) ? archiveEffect : 'keep';
    const savedControllerName = receiptController && preset?.controller && preset.controller.machineId === receiptController.machineId
        && preset?.controller?.installationId === receiptController?.installationId ? preset?.controllerDisplayName : undefined;
    // Two computers of one name are told apart, so the name needs the whole list; only a changed name draws again.
    const liveControllerName = useMachineListForServerSelection(receiptController ? props.serverId : null,
        React.useCallback((machines: readonly Machine[]) => {
            const machine = machines.find(row => row.id === receiptController?.machineId && row.installationId === receiptController?.installationId);
            return machine && isMachineVisibleForSelection(machine) ? getMachineDisplayName(machine, machines) : null;
        }, [receiptController?.machineId, receiptController?.installationId]));
    const knownControllerName = homeManages ? homeName : liveControllerName ?? savedControllerName;
    // Sentences ("Runs on …", "How much CPU and memory … has free") never say "Unknown": an unnamed controller is the
    // computer that manages it. A delegated receipt also uses that label without reading the controller.
    // A pool-backed preset is managed by whichever connected machine in its pool takes it. Its editor names the pool;
    // a delegated review can use the shared availability without reading private pool members.
    const poolName = useMachinePoolName(props.serverId, props.presetOnly && pooledDraft ? draft?.controllerPoolId || null : null);
    const controllerName = pooledDraft ? poolName ?? t('machinePresets.controllerPoolAny') : knownControllerName ?? t('managedMachines.receipt.managingComputer');
    const controllerSentence = !pooledDraft ? controllerName : poolName ? t('machinePresets.controllerPoolIn', { pool: poolName })
        : t('machinePresets.controllerPoolInUnnamed');
    const activeBinding = catalog.binding;
    const fundedOffer = useCloudComputerOffer(activeBinding, { enabled: workflowFunding !== undefined });
    const fundedHoursHeld = useCloudComputerHoldsHours(props.serverId, activeBinding?.accountId, workflowFunding ?? null);
    const repairTarget = catalogCurrent && activeBinding && catalogProvisioner && (catalogController || accountAcquire)
        ? { binding: activeBinding, controller: catalogController, occurrenceId: catalogProvisioner.occurrenceId } : undefined;
    const currentRepairTarget = React.useRef(repairTarget);
    currentRepairTarget.current = repairTarget;
    const isRepairTargetCurrent = (target: ProvisionerRepairTarget) =>
        target.binding.isCurrent() && sameProvisionerRepairTarget(target, currentRepairTarget.current);
    const setupProjection = !props.presetOnly && (draft?.preset && draft.setup || reviewsSavedPreset && creationPreset?.setup) && activeBinding
        ? readCurrentAppShellPluginUiProjection({ scope: activeBinding.scope, declarationsOnly: true }) : null;
    const setupInputsValid = props.presetOnly || !draft?.preset || !draft.setup
        || readMachineSetupRecipeInputState(draft.setup, setupProjection).valid;
    const editSetupInputs = () => {
        if (draft?.preset) router.push(`/settings/machines/presets/${encodeURIComponent(draft.preset.id)}?serverId=${encodeURIComponent(props.serverId)}&edit=true` as never);
    };
    // For a one-off, the selected launch can supply a value the options query leaves to the provider.
    const missingLaunchField = props.presetOnly ? presetAuthoring?.missingField
        : launchFields.find(field => isBlankInput(readInputPath(fieldInput, field.path))
            && (field.required || (requiredLaunchPaths.has(field.path) && draft?.optionStatus !== 'loading'
                && isBlankInput(readInputPath(draft?.selected?.launch, field.path)))));
    const missingDimension = draft ? managedConfiguratorMissingDimension(draft, projection) : undefined;
    const requiredChoice = (dimension: ManagedConfiguratorDimension) => t('session.actionsDraft.validation.requiredField', {
        field: dimension === 'duration' ? t('managedRetention.ends') : t(`managedMachines.config.${dimension}`) });
    // A field drawn as a choice is missing by the choice's name, never the provider's own ("Server type id").
    const missingFieldDimension = draft && missingLaunchField ? managedConfiguratorFieldDimension(draft, missingLaunchField.path) : undefined;
    const missingLaunchFieldReason = !missingLaunchField ? null : missingFieldDimension ? requiredChoice(missingFieldDimension)
        : t('session.actionsDraft.validation.requiredField', { field: missingLaunchField.title });
    const refusedLaunchField = refusedSelectorPath === undefined ? undefined : launchFields.find(field => field.path === refusedSelectorPath);
    // Account roles can require a managing Machine for delivery. Their Account input comes first.
    const accountCredentialFirst = requiresControllerSelection && declaredAcquireTarget === 'account'
        && !creationPreset && requiredCredentialPurposes && requiredCredentialPurposes.length > 0;
    // A page asks for that account in its form before it asks for a machine; a flow step asks for the machine first.
    const asksForMachine = needsMachine && (!!props.flowHeading || !(accountCredentialFirst && credentialStep));
    const creationReadiness = busy ? blockedCreation('busy', work === 'creating' && draft
            ? t('managedMachines.creation.starting', { name: draft.name }) : t('common.loading'))
        : !activeBinding?.isCurrent() ? blockedCreation('homeUnavailable', t('common.unavailable'))
        // Delegated review consumes its saved facts; authoring consumes the current options scope.
        : (!delegatedPreset && !catalogCurrent) || !catalogProvisioner ? blockedCreation('provisionerUnavailable', t('managedMachines.providers.unavailable'))
        : accountCredentialFirst && credentialStep ? blockedCreation(credentialStep, credentialReason)
        : needsApp ? blockedCreation('needsApp', t('managedMachines.add.status.needsApp'))
        : needsMachine ? blockedCreation('needsMachine', t('managedOneOff.needsMachine', { provider: title }))
        : requiresControllerSelection ? blockedCreation('chooseController', t('managedMachines.add.chooseController'))
        : accountHostUnreadable ? blockedCreation('hostUnavailable', t('common.unavailable'))
        : accountHostPending ? blockedCreation('hostPending', t('managedMachines.options.loading', { provider: title }))
        : (!catalogPlacementAvailable || (teamId || preset?.owner.kind === 'team') && !pooledDraft && !catalogController) && !delegatedPreset
            ? blockedCreation('controllerUnavailable', t('managedMachines.controller.requiredUnnamed'))
        : poolUnavailableAtReview ? blockedCreation('poolUnavailable', t('machinePresets.poolNoMachine'))
        : credentialStep ? blockedCreation(credentialStep, credentialReason)
        : !props.presetOnly && accountSettings.settings?.managedMachineCreationEnabled === false
            ? blockedCreation('creationDisabled', t('managedMachines.creation.disabledTitle'))
        : !accountSettings.settings || !props.presetOnly && accountSettings.settings.managedMachineCreationEnabled !== true
            ? blockedCreation('settingsUnavailable', t(accountSettings.error ? 'common.unavailable' : 'common.loading'))
        : draft?.check?.available === false ? blockedCreation('checkRefused', draft.check.status
            ? localized(catalogProvisioner.contribution.pluginId, draft.check.status) : t('managedMachines.providers.unavailable'))
        : draft?.check?.available !== true ? blockedCreation('checkPending', t('managedMachines.options.loading', { provider: title }))
        : launchRefusal ? blockedCreation('launchRefused', localized(catalogProvisioner.contribution.pluginId, launchRefusal.status))
        : refusedLaunchField ? blockedCreation('launchFieldRefused', t('managedMachines.options.fieldNotOffered', { field: refusedLaunchField.title, provider: title }))
        : error?.during === 'read' && error.reason ? blockedCreation('readFailed', error.reason)
        : missingLaunchFieldReason ? blockedCreation('launchFieldRequired', missingLaunchFieldReason)
        : !facts ? missingDimension ? blockedCreation('dimensionRequired', requiredChoice(missingDimension))
            : draft?.optionStatus === 'loading' || launchPresentationPending
                ? blockedCreation('optionsPending', t('managedMachines.options.loading', { provider: title }))
                : blockedCreation('optionsUnavailable', t('managedMachines.options.unavailable'))
        : facts.optionStatus !== 'current'
            ? blockedCreation('optionsNotCurrent', t(facts.optionStatus === 'loading' ? 'common.loading' : 'managedMachines.options.unavailable'))
        : accountAcquire && accountHost && accountHost !== 'unavailable'
            && usesUiManagedHostedSsh(accountHost.host, catalogProvisioner.descriptor)
            && draft?.enrollmentIdentity?.kind === 'dedicatedDaemonUser' && draft.enrollmentIdentity.adminAccessAtCreation === 'ask'
            ? blockedCreation('hostedSshAskUnavailable', t('managedMachines.identity.hostedSshAskUnavailable'))
        : !isManagedEnrollmentIdentityReviewed(draft?.enrollmentIdentity)
            ? blockedCreation('enrollmentIdentityRequired', t('managedMachines.identity.administratorInvalid'))
        : preset?.archivedAt !== undefined ? blockedCreation('presetArchived', t('machinePresets.archived'))
        : !setupInputsValid ? blockedCreation('setupInputsRequired', t('managedMachines.creationReview.inputsHelp'))
        : { kind: 'enabled' } as const;
    const mayCreate = creationReadiness.kind === 'enabled';
    const creationUnavailableReason = mayCreate ? null : creationReadiness.message;
    // Save consumes the validated recipe from the preset form or the reviewed launch of a one-off.
    const saveLaunch = props.presetOnly ? presetLaunch : facts?.launch;
    const saveTargetAvailable = pooledDraft ? !!draft?.controllerPoolId
        : !(teamId || preset?.owner.kind === 'team') || !!draft?.controller;
    const isolationPlacementUnavailable = props.presetFor === 'isolation' && presetLaunch !== null
        && (!catalogProvisioner || readMachineProvisionerSessionPlacementV1(catalogProvisioner.descriptor, presetLaunch.choices)?.kind !== 'controller-local');
    const maySave = !!activeBinding?.isCurrent() && !busy && (workflowFunding
        ? !!fundedWorkflowName.trim() && !!presetClient
        : !!saveLaunch && saveTargetAvailable && !isolationPlacementUnavailable && teamWritable
            && (props.presetOnly ? catalogCurrent : draft?.optionsSelectorsEdited !== true && (draft?.optionsSelectors === undefined || selectors !== null)));
    // Why Save is off, in the words Create uses; only who may write the Preset is Save's alone.
    const authoringUnavailableReason = !props.presetOnly ? null : busy ? t('common.loading')
        : !activeBinding?.isCurrent() || !catalogCurrent ? t('common.unavailable')
        : !saveTargetAvailable ? t('managedMachines.controller.requiredUnnamed')
        : isolationPlacementUnavailable ? t('machineDetailPage.isolation.add.notHere')
        : missingLaunchFieldReason ?? (!presetLaunch ? t('managedMachines.options.unavailable') : null);
    const saveUnavailableReason = maySave ? null : (props.presetOnly ? authoringUnavailableReason : creationUnavailableReason) ?? (teamWritable ? t('managedMachines.options.unavailable')
        : team.kind === 'bound' && team.state.kind === 'ready' ? t('machinePresets.memberCreateManagersOnly', { team: team.state.team.name })
        : t(team.kind === 'bound' && team.state.kind === 'unavailable' ? 'common.unavailable' : 'common.loading'));
    // Only the person's own preset, which no machine or pool of theirs creates from, can run from the Home.
    // On the creation step that is the preset "Also save as a preset" makes, where no machine of theirs creates.
    const cloudRunsAccount = !workflowPreset && (props.presetOnly ? !draft?.controller : flowSavesPreset && accountAcquire && !!props.flowHeading)
        && draft && !pooledDraft && !teamId && preset?.owner.kind !== 'team'
        ? readHomeRunnableProviderAccount(draft.provisioner.contribution, draft.credentials, hostedMode) : null;
    const savedCloudRunsAccount = preset?.launch ? readHomeRunnableProviderAccount(preset.launch.provider, preset.launch.credentials, hostedMode) : null;
    // The permission is about one provider account, so choosing another account leaves the saved one behind.
    const savedCloudRuns = cloudRunsAccount && !(savedCloudRunsAccount && sameQualifiedConnectedAccountRef(cloudRunsAccount, savedCloudRunsAccount))
        ? null : preset?.hostedProviderSecretRef ?? null;
    // The switch only remembers what the person wants; `save` gives the permission just before the preset that names it.
    const cloudRunsAsked = cloudRunsAccount && cloudRunsChoice && sameQualifiedConnectedAccountRef(cloudRunsChoice.account, cloudRunsAccount)
        ? cloudRunsChoice.wanted : null;
    const cloudRuns = cloudRunsAsked ?? savedCloudRuns !== null;
    const presetRetention = draft?.override?.retention ?? draft?.preset?.retention;
    // A preset is reusable; this creation's absolute deadline remains only in its one-off draft.
    const reusablePresetRetention = presetRetention?.kind === 'deadline' ? undefined : presetRetention;
    // An end date and a chosen administrator access belong to this computer alone; no preset can carry them.
    const beyondPreset = presetRetention?.kind === 'deadline' || draft?.enrollmentIdentity?.kind === 'dedicatedDaemonUser'
        && draft.enrollmentIdentity.adminAccessAtCreation !== MANAGED_SERVER_ENROLLMENT_IDENTITY_V1.adminAccessAtCreation;
    // Saved with that permission, the Home creates this computer from the preset and starts it again by itself.
    const mayCreateFromSavedPreset = !props.presetOnly && !!cloudRunsAccount && cloudRuns && hostedMode === 'plain';
    const createsFromSavedPreset = mayCreateFromSavedPreset && !beyondPreset;
    // Turning Keep an image ready on is asking for one: the saved preset's own page starts and shows that build.
    const wantsImage = draft?.preparation?.enabled === true && preset?.preparation?.enabled !== true;
    const completedSave = (value: PresetMutationResultV1) => {
        if (!activeBinding?.isCurrent()) return;
        setBusy(false);
        if (value.kind === 'saved') {
            const savedPreset = { id: value.preset.id, name: value.preset.name, serverId: activeBinding.serverId };
            setError(null);
            if (workflowPreset) return;
            if (continuation) {
                continuation.onReturn(savedPreset);
                return;
            }
            if (props.presetOnly && preset?.id === value.preset.id) adoptPreset(value.preset);
            setSaved(savedPreset);
            if (props.presetOnly && props.onPresetSaved) props.onPresetSaved(savedPreset);
            else if (props.presetOnly) router.replace(`/settings/machines/presets/${encodeURIComponent(value.preset.id)}?serverId=${encodeURIComponent(activeBinding.serverId)}${wantsImage ? '&buildImage=1' : ''}` as never);
        }
        else if (value.kind === 'refused' && props.presetId && isMachinePresetAccessLost(value.code)) presetQuery.withdraw(value.code);
        else failed(value.kind === 'conflict' ? 'conflict' : value.code, 'save');
    };
    const failed = (code: string, during: 'read' | 'create' | 'save', diagnosticDetail?: string,
        failure?: Pick<ManagedProvisionerFailure, 'remediation' | 'optionsRefusal'> & { details?: unknown },
        credentials?: readonly ManagedCredentialSelectionV1[], repairTarget?: ProvisionerRepairTarget) => { if (activeBinding?.isCurrent()) {
        if (props.presetId && isMachinePresetAccessLost(code)) presetQuery.withdraw(code);
        else { setBusy(false); const optionsStatus = failure?.optionsRefusal?.status;
            setError(code, during, optionsStatus && catalogProvisioner
                ? localized(catalogProvisioner.contribution.pluginId, optionsStatus)
                : during === 'save' ? describePresetSaveFailure(code, failure?.details) : failure
            ? resolveActionExecutionFailureMessage({ ...failure, ok: false, errorCode: code }, '',
                during === 'create' && (draft?.controller ?? creationPreset?.controller)
                    ? { targetUnavailableMessage: t('managedMachines.controller.requiredUnnamed') } : undefined) || undefined
            : undefined, diagnosticDetail, failure, credentials, repairTarget); }
    } };
    const repair = async (action: NonNullable<ManagedPrerequisiteV1['repairAction']>, target: ProvisionerRepairTarget) => {
        const isCurrent = () => isRepairTargetCurrent(target);
        if (!isCurrent() || busy) return;
        const abort = new AbortController(); mutationAbort.current = abort;
        setBusy(true); setRepairFailure(null);
        try {
            const outcome = await presentation.repair(action, target.binding, abort.signal, isCurrent);
            if (abort.signal.aborted || !target.binding.isCurrent()) return;
            setBusy(false);
            if (!isCurrent()) return;
            if (outcome.ok) retry(); else setRepairFailure({ target, outcome });
        } catch { if (!abort.signal.aborted && target.binding.isCurrent()) {
            setBusy(false);
            if (isCurrent()) setRepairFailure({ target, outcome: createPluginSurfaceActionFailure('unavailable', 'unavailable') });
        } }
    };
    // A provider that can't stop it doesn't offer that, and what isn't offered is never saved.
    const runEndEffects = offeredWorkflowRunEndEffects(workflowFunding ? 'home' : retentionCapabilities?.supportedIntents ?? []);
    const runEndEffect = runEndEffects.includes(workflowEffect) ? workflowEffect : runEndEffects[0]!;
    const save = async (then?: (saved: OpenedManagedMachinePresetV1) => void) => {
        if (!catalog.homeId || !activeBinding?.isCurrent() || !presetClient || !maySave) return;
        if (workflowFunding && workflowPreset) {
            await submitDraft({ name: fundedWorkflowName.trim(), funding: workflowFunding, workflowRunEndEffect: runEndEffect }, workflowPreset.onSaved);
            return;
        }
        if (!saveLaunch) return;
        let cloudRunsPin = cloudRuns ? savedCloudRuns : null;
        if (cloudRunsAsked && cloudRunsAccount) {
            setBusy(then ? 'creating' : true); setError(null); setCloudRunsFailure(null);
            const abort = new AbortController(); mutationAbort.current = abort;
            // A Save tried again finds the key the last one made, so there is never a second.
            const allowed = await allowMachinePresetCloudRuns({ lifetime: activeBinding, account: cloudRunsAccount, accountName: cloudRunsAccountName,
                keep: savedCloudRuns, shouldContinue: () => !abort.signal.aborted });
            if (abort.signal.aborted || !activeBinding.isCurrent()) return;
            if (!allowed.pin) { setBusy(false); setCloudRunsFailure(allowed.failure); return; }
            cloudRunsPin = allowed.pin;
        }
        // Preserve the saved launch name on a choices-only edit. The explicit Rename control still updates both names.
        const base = props.presetOnly ? preset : null;
        const existingLaunchName = base?.name === saveLaunch.name ? base.launch?.name : undefined;
        const saveDraft: MachinePresetEditDraft = { name: saveLaunch.name, setup: draft?.setup, ...(workflowPreset
                ? { workflowRunEndEffect: runEndEffect } : { preparation: draft?.preparation }),
            ...((props.presetOnly || cloudRunsAccount) && cloudRunsPin ? { hostedProviderSecretRef: cloudRunsPin } : {}),
            creation: { launch: existingLaunchName === undefined ? saveLaunch : { ...saveLaunch, name: existingLaunchName },
                ...(draft?.controllerPoolId ? { controllerPoolId: draft.controllerPoolId }
                : { controller: props.presetOnly ? draft?.controller : facts?.controller }),
                ...(reusablePresetRetention ? { retention: reusablePresetRetention } : {}),
                ...((draft?.override?.wakeOnAcceptedMessage ?? draft?.preset?.wakeOnAcceptedMessage) !== undefined
                    ? { wakeOnAcceptedMessage: draft?.override?.wakeOnAcceptedMessage ?? draft?.preset?.wakeOnAcceptedMessage } : {}),
                ...(limit ? { simultaneousLimit: { maximum: limit } } : {}) } };
        await submitDraft(saveDraft, workflowPreset?.onSaved ?? then);
    };
    // The one Save: the edited draft goes to the existing Preset CRUD owner (update of this preset, or a new one).
    const submitDraft = async (saveDraft: MachinePresetEditDraft, then?: (saved: OpenedManagedMachinePresetV1) => void) => {
        if (!catalog.homeId || !activeBinding?.isCurrent() || !presetClient) return;
        setBusy(then ? 'creating' : true); setError(null);
        const abort = new AbortController(); mutationAbort.current = abort;
        const completed = (value: PresetMutationResultV1) => {
            if (abort.signal.aborted) return;
            completedSave(value);
            if (value.kind === 'saved' && then && activeBinding.isCurrent()) then(value.preset);
        };
        const saveFailed = (code: string, failure?: { details?: unknown }, diagnosticDetail?: string) => {
            if (abort.signal.aborted) return;
            const provisionerFailure = projectManagedProvisionerFailure(code, failure?.details);
            failed(code, 'save', diagnosticDetail, { ...provisionerFailure, details: failure?.details },
                saveDraft.creation?.launch.credentials, repairTarget);
        };
        const callbacks: MachinePresetCollectionOptions<PresetMutationResultV1> = {
            signal: abort.signal, onApprovalPending, onApprovalSucceeded: completed,
            onApprovalFailed: saveFailed,
        };
        try {
        const base = props.presetOnly ? preset : null;
        // The update replaces authored content. Both editors keep the hidden fields from the revision being saved.
        const retained = base ?? (draft?.preset && preset?.id === draft.preset.id ? preset : null);
        const savedDraft = { projectFiles: retained?.projectFiles, credentialBroker: retained?.credentialBroker, funding: base?.funding, ...saveDraft };
        const currentPreset = base && continuationRevision.current !== undefined ? { ...base, revision: continuationRevision.current } : base;
        // This editor doesn't show the policy of a cloud computer the Home pays for, so its update names only the content.
        const result = setupOnlyEdit && currentPreset?.funding?.kind === 'home' && !currentPreset.launch
            ? await presetClient.execute('machines.presets.update', {
                homeId: catalog.homeId, id: currentPreset.id, expectedRevision: currentPreset.revision,
                patch: { privateContent: machinePresetEditDraftContent(savedDraft).privateContent },
            }, { ...callbacks, preset: currentPreset })
            : await presetClient.saveDraft({ draft: savedDraft, ...(currentPreset ? { preset: currentPreset }
                : then && flowSavedPreset.current ? { preset: flowSavedPreset.current }
                    : { id: randomUUID(), owner: !workflowPreset && teamId ? { kind: 'team' as const, teamId }
                        : { kind: 'account' as const, accountId: activeBinding.accountId } }) }, callbacks);
        if (result.kind === 'succeeded') completed(result.value);
        else if (result.kind === 'failed') saveFailed(result.code, result.failure, result.diagnosticDetail);
        } catch { if (!abort.signal.aborted) failed('unavailable', 'save'); }
    };
    const maySaveSetupOnly = !!setupOnlyDraft?.name.trim() && (createsSetupOnly || !!preset && preset.archivedAt === undefined) && !!presetClient
        && teamWritable && !!activeBinding?.isCurrent() && !busy;
    const completeCreation = (managedId: string) => {
        if (!activeBinding?.isCurrent()) return;
        if (props.onCreated) props.onCreated({ serverId: activeBinding.serverId, managedId });
        else {
            router.replace(`/settings/machines/managed/${encodeURIComponent(managedId)}?serverId=${encodeURIComponent(activeBinding.serverId)}&arrival=1` as never);
            props.onMachineOpened?.();
        }
    };
    const continueCreation = async (selected: ManagedMachineSelectionDraft,
        value: ManagedMachineActionOutputV1<'machines.managed.acquire'>, abort: AbortController) => {
        if (!activeBinding?.isCurrent() || abort.signal.aborted) return;
        if (value.operation) {
            // The admitted continuation belongs to the Account, beyond this page's visibility or lifetime.
            const lifetime = readServerAccountScopeOwnerLifetime(activeBinding);
            if (mutationAbort.current === abort) mutationAbort.current = null;
            const retirement = lifetime.onRetire(() => abort.abort());
            // The record exists, so its own page opens now: it shows the stages, a failure with its repair, and Cancel.
            completeCreation(value.managedId);
            try {
                await runManagedMachineCreation({ draft: selected,
                    acquisition: { requestId: randomUUID(), selection: selected.selection, managedId: value.managedId, operation: value.operation },
                    scope: { serverId: activeBinding.serverId, accountId: activeBinding.accountId },
                    signal: abort.signal, isCurrent: () => lifetime.isCurrent(), onApprovalPending,
                    onAcquisitionChange: () => {}, onProgress: () => {} });
            } finally { retirement.dispose(); }
        } else completeCreation(value.managedId);
    };
    // A correlated waiting admission opens its managed row; it is not a completed native Action.
    const admitted = (receipt: ExternalActionManagedAdmissionReceiptV1) => completeCreation(receipt.managedId);
    const reviewedAcquireInput = async () => {
        if (!effectiveDraft || !facts || !catalog.homeId || !mayCreate || !activeBinding?.isCurrent() || !catalog.client) return;
        const acquireDraft = creationPreset
            ? resolveManagedConfiguratorAcquireDraft(effectiveDraft, creationPreset.launch, facts.launch) : effectiveDraft;
        if (acquireDraft.preset) {
            if (!creationPreset || !presetClient || !effectiveDraft.enrollmentIdentity) return;
            try {
                const prepared = await presetClient.prepareAcquireOverride(creationPreset, {
                    enrollmentIdentity: effectiveDraft.enrollmentIdentity, launchName: effectiveDraft.name });
                if (!activeBinding.isCurrent()) return;
                if (prepared.kind !== 'ready') { failed(prepared.code, 'create'); return; }
                // An unassigned Preset may read its choices through a computer without acquiring through it.
                const placement = creationPreset.controller ? acquireDraft : { ...acquireDraft, controller: undefined };
                return managedConfiguratorAcquireInput(placement, catalog.homeId, prepared.override);
            } catch { if (activeBinding.isCurrent()) failed('unavailable', 'create'); return; }
        }
        return managedConfiguratorAcquireInput(acquireDraft, catalog.homeId);
    };
    const reviewedSelection = (input: ManagedAcquireInputV1) => {
        if (!facts) return null;
        return createManagedMachineSelectionDraft({ selection: input.selection,
            receipt: input.selection.kind === 'preset'
                ? { ...facts, controller: resolveManagedAcquireReviewV1(input).controller }
                : 'reviewedFacts' in input && input.reviewedFacts ? input.reviewedFacts : facts,
            enrollmentIdentity: effectiveDraft?.enrollmentIdentity, archiveEffect: reviewedArchiveEffect,
            ...(input.selection.kind === 'preset' && creationPreset ? {
                ...('presetContentOverride' in input && input.presetContentOverride ? { presetContentOverride: input.presetContentOverride } : {}),
                presetOrigin: managedMachinePresetOrigin(creationPreset) } : {}) });
    };
    const changePrewarm = (value: boolean) => { presetEdited.current = true; setPrewarm(value); };
    const canPrewarm = props.allowPrewarm === true && !props.presetOnly && !props.createOnUse;
    const commitUse = async () => {
        const input = await reviewedAcquireInput();
        const selected = input && reviewedSelection(input);
        if (!selected || !activeBinding?.isCurrent()) return;
        if (props.createOnUse) props.onUse?.(selected, { create: true });
        else if (canPrewarm && prewarm && !(selected.selection.kind === 'one-off' && selected.selection.attachWorkspace)) {
            props.onUse?.(selected, { prewarmAccountId: activeBinding.accountId });
        } else if (props.startsSession) props.onUse?.(selected, { send: true });
        else props.onUse?.(selected);
    };
    const create = async () => {
        const input = await reviewedAcquireInput();
        if (!input || !activeBinding?.isCurrent() || !catalog.client) return;
        setBusy('creating'); setError(null);
        const abort = new AbortController(); mutationAbort.current = abort;
        const selected = reviewedSelection(input);
        if (!selected) return;
        const created = (value: ManagedMachineActionOutputV1<'machines.managed.acquire'>) => continueCreation(selected, value, abort);
        const failureTarget = catalogProvisioner ? { binding: activeBinding, occurrenceId: catalogProvisioner.occurrenceId,
            controller: resolveManagedAcquireReviewV1(input).controller } : undefined;
        try {
        const result = await catalog.client.execute('machines.managed.acquire', input, { signal: abort.signal,
            ...(input.selection.kind === 'preset' && creationPreset ? { managedPresetOrigin: managedMachinePresetOrigin(creationPreset) } : {}),
            onApprovalPending, onApprovalSucceeded: created, onApprovalAdmitted: admitted,
            onApprovalFailed: (code, failure) => failed(code, 'create', describeManagedActionFailureDiagnostic(code, failure?.details, failure?.requestId, failure?.failureCause), projectManagedProvisionerFailure(code, failure?.details, failure?.requestId, failure?.failureCause), facts?.launch.credentials, failureTarget) });
        if (!abort.signal.aborted) { if (result.kind === 'succeeded') await created(result.value); else if (result.kind === 'admitted') admitted(result.receipt); else if (result.kind === 'failed')
            failed(result.code, 'create', describeManagedActionFailureDiagnostic(result.code, result.details, result.requestId, result.failureCause), result, facts?.launch.credentials, failureTarget); }
        } catch { if (!abort.signal.aborted) failed('unavailable', 'create'); }
    };
    /** Creates from exactly this saved revision, for every way out of the step. */
    const createFromPreset = async (origin: NonNullable<typeof creationPreset>, name: string, abort: AbortController) => {
        if (!presetClient || !activeBinding) return;
        const prepared = await presetClient.prepareAcquireOverride(origin, { launchName: name }, abort.signal);
        if (!activeBinding.isCurrent() || abort.signal.aborted) return;
        if (prepared.kind !== 'ready') { failed(prepared.code, 'create'); return; }
        const selected = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
            selection: { kind: 'preset', homeId: origin.homeId, id: origin.id, revision: origin.revision },
            presetContentOverride: prepared.override,
            presetOrigin: { ...managedMachinePresetOrigin(origin), name } });
        if (props.onUse) {
            if (props.createOnUse) props.onUse(selected, { create: true });
            else if (canPrewarm && prewarm) props.onUse(selected, { prewarmAccountId: activeBinding.accountId });
            else if (props.startsSession) props.onUse(selected, { send: true });
            else props.onUse(selected);
        } else {
            const created = (value: ManagedMachineActionOutputV1<'machines.managed.acquire'>) => continueCreation(selected, value, abort);
            const input = buildManagedMachineAcquireInput(selected);
            if (!input) return;
            const result = await catalog.client?.execute('machines.managed.acquire', input, { signal: abort.signal,
                onApprovalPending, managedPresetOrigin: selected.presetOrigin, onApprovalSucceeded: created, onApprovalAdmitted: admitted,
                onApprovalFailed: (code, failure) => failed(code, 'create', describeManagedActionFailureDiagnostic(code, failure?.details, failure?.requestId, failure?.failureCause), projectManagedProvisionerFailure(code, failure?.details, failure?.requestId, failure?.failureCause)) });
            if (result?.kind === 'succeeded') await created(result.value);
            else if (result?.kind === 'admitted') admitted(result.receipt);
            else if (result?.kind === 'failed') failed(result.code, 'create', describeManagedActionFailureDiagnostic(result.code, result.details, result.requestId, result.failureCause), result);
        }
    };
    /** The step's one primary; "Also save as a preset" rides along with it: saved first, then used. */
    const start = () => {
        const begin = () => { if (props.onUse) void commitUse(); else void create(); };
        if (!flowSavesPreset) { begin(); return; }
        void save(savedPreset => {
            flowSavedPreset.current = savedPreset;
            if (!createsFromSavedPreset || !hasOpenedManagedMachinePresetCreationV1(savedPreset)) { begin(); return; }
            setBusy('creating');
            const abort = new AbortController(); mutationAbort.current = abort;
            void createFromPreset(savedPreset, savedPreset.name, abort)
                .catch(() => { if (!abort.signal.aborted) failed('unavailable', 'create'); })
                .finally(() => { if (!abort.signal.aborted && activeBinding?.isCurrent()) setBusy(false); });
        });
    };
    const rename = async () => {
        if (!draft || !activeBinding?.isCurrent()) return;
        const name = await Modal.prompt(t('managedMachines.receipt.rename'), undefined, { defaultValue: draft.name });
        if (name?.trim() && name.trim() !== draft.name && activeBinding.isCurrent()) editDraft(current => current ? { ...current, name: name.trim() } : current);
    };
    const billedAccountPresentation = credentialPresentations['credential:0'];
    const billedAccount = billedAccountPresentation?.serviceFallback ? undefined : billedAccountPresentation?.primaryLabel;
    // What the person calls the account the Home would use.
    const cloudRunsAccountName = (props.presetOnly && cloudRunsAccount
        ? credentialPresentations[`credential-choice:${actionInputOptionValueKey(cloudRunsAccount)}`]?.primaryLabel : billedAccount) ?? title;
    const useTokenForCloudRuns = () => {
        const credential = draft?.credentials?.find(entry => cloudRunsAccount && 'account' in entry && sameQualifiedConnectedAccountRef(entry.account, cloudRunsAccount));
        if (credential) void openAccountSetup(credential.purpose.purpose, ['token']);
    };
    const cloudRunsAtSave = { wanted: cloudRuns, failed: cloudRunsFailure, onChange: (wanted: boolean) => {
        setCloudRunsFailure(null);
        if (cloudRunsAccount) {
            presetEdited.current = true;
            setCloudRunsChoice({ account: cloudRunsAccount, wanted });
        }
    } };
    // A local machine's receipt already says where it runs and that nobody bills it.
    // A flow step's footer note is one quiet line (lab o-2 "Vercel bills fathom directly"); the receipt keeps the sentence.
    const billingFootnote = billing?.location === 'cloud' && billedAccountPresentation
        ? billedAccount
            ? props.flowHeading ? t('managedOneOff.billsNote', { provider: title, account: billedAccount })
                : t('managedMachines.receipt.cloudFootnote', { provider: title, account: billedAccount })
            : t('managedOneOff.accountBillingNote', { provider: title })
        : null;
    // A hand-off into the editor goes back the way it came; leaving writes nothing.
    const cancelContinuation = continuation ? () => continuation.onReturn() : props.onCancel;
    const continuationCancel: ManagedReceiptModel['secondary'] = cancelContinuation ? [{ label: t(props.flowHeading ? 'common.back' : 'common.cancel'), onPress: cancelContinuation,
        disabled: busy, testID: 'managed-config.continuation-cancel', tone: 'text' }] : undefined;
    // Somebody else's Preset runs their setup in this person's name: the receipt's Create opens one review of it, and that
    // review's confirm is the Create. The person's own Preset creates at once; the page itself says what it does.
    const setupFacts = !props.presetOnly && draft?.preset ? describeMachineSetup(draft.setup) : [];
    const reviewsSetup = setupFacts.length > 0 && !ownPreset;
    // A flow step and a phone keep the receipt out of sight, so its setup facts stand under the fields there.
    const ownSetupNote = setupFacts.length > 0 && ownPreset && (compact || props.flowHeading)
        ? [...setupFacts.map(fact => `${fact.label}: ${fact.value}`),
            ...(draft?.enrollmentIdentity?.kind === 'dedicatedDaemonUser'
                ? [`${t('machinePresets.setup.review.administrator')}: ${t(`managedMachines.identity.${draft.enrollmentIdentity.adminAccessAtCreation}`)}`] : []),
            ...(accountSignInLine ? [accountSignInLine] : [])].join(' · ') : null;
    const openCreationReview = () => {
        if (!draft?.preset || !draft.setup) return;
        const identity = draft.enrollmentIdentity;
        const cost = receipt.cost && receipt.cost.kind !== 'unpriced' ? presentManagedCost(receipt.cost) : null;
        showManagedCreationReview({ name: draft.name, setup: draft.setup, scope: activeBinding?.scope ?? null,
            projection: setupProjection, onEditSetup: editSetupInputs,
            preset: { name: draft.preset.name ?? title, revision: draft.preset.revision },
            server: { title, spec: [summarySpec, cost ? `${cost.value}${cost.unit}` : null].filter(Boolean).join(' · '), mark: receiptMark },
            administrator: identity?.kind === 'dedicatedDaemonUser' ? t(`managedMachines.identity.${identity.adminAccessAtCreation}`) : undefined,
            accountSignIn: accountSignInLine ?? undefined,
            confirmLabel: [t('managedMachines.creationReview.confirm'), cost ? `${cost.value}${cost.unit}` : null].filter(Boolean).join(' · '),
            onConfirm: () => { if (props.onUse) void commitUse(); else void create(); } });
    };
    // A preset describes every machine made from it, not one about to exist.
    const receiptCaption = props.presetOnly ? t('machinePresets.receiptCaption') : undefined;
    const draftCost = resolveManagedConfigurationCost({ billing: readDeclaredManagedBilling(presentation.descriptor, fieldInput, billing), provider: title });
    const flowFailureSubtitle = !flowFailure || creationOutcomeUnknown ? undefined
        : t(flowFailure.during === 'create' && draftCost.kind !== 'local' ? 'managedOneOff.nothingCreatedOrBilled' : 'managedOneOff.nothingCreatedYet');
    const flowSubtitle = flowFailureSubtitle ?? (scheduled && preset && !finiteOnly ? describeScheduledPresetRule(preset, retentionCapabilities?.supportedIntents) : undefined);
    React.useLayoutEffect(() => {
        if (flowHeading && title) flowHeading(flowFailureTitle ?? flowTitle, flowSubtitle);
    }, [flowHeading, flowTitle, flowFailureTitle, flowSubtitle, title]);
    // A flow step's one primary names the result (lab o-2 "Start in Vercel sandbox").
    const leftToItsPerson = isLeftToItsPerson({ managed: !accountAcquire, homeLooksAfter: homeCreates || createsFromSavedPreset, finiteOnly });
    const flowPrimaryLabel = !managedFlowIsForSession(props)
        // From Settings there is no Session to start in: Start names the machine (REREVIEW-E-1208 #5).
        ? t('managedOneOff.startPrimaryMachine', { kind: presentation.kindTitle ?? '' })
        : presentation.kindTitle ? t('managedOneOff.startPrimary', { provider: title, kind: presentation.kindTitle }) : t('managedOneOff.startPrimaryOn', { provider: title });
    const keepInherited = !draft?.override && (!props.presetOnly || !draft?.preset?.retention && draft?.preset?.wakeOnAcceptedMessage === undefined);
    // With cloud runs on, the Home makes this preset's computers and keeps them by its own rule.
    const keepAs = <T extends NonNullable<typeof defaultPolicy | typeof facts>>(policy: T, inherited: boolean): T => (flowSavesPreset ? createsFromSavedPreset : cloudRuns)
        ? { ...policy, retention: resolveHomeMadeMachineRetentionV1(inherited ? undefined : policy.retention, preset?.stopWhenQuiet) } : policy;
    const receiptAtHome = homeManages || homeCreates || cloudRunsStartAccount !== null || (flowSavesPreset && createsFromSavedPreset);
    const endBilling = { ...(receiptFacts?.billing ?? billing ?? { location: 'unknown' as const, stoppedBilling: 'unknown' as const }), provider: title };
    const receipt: ManagedReceiptModel = {
        ...(receiptFacts ? buildManagedConfigurationReceipt({ caption: receiptCaption, launch: receiptFacts.launch, reviewedFacts: receiptFacts, providerTitle: title, controllerName: receiptAtHome ? homeName : delegatedPreset || pooledDraft ? controllerName : knownControllerName, homeName, mark: receiptMark, localized,
            ...(draft?.preset && presentation.descriptor ? { savedLaunchPresentation: {
                schema: presentation.descriptor.launchSchema, inputHints: optionPresentation.hints } } : {}),
            ...(pooledDraft ? { pooledController: { sentenceName: controllerSentence } } : {}),
            ...(managedByAccount && !receiptController && !receiptAtHome ? { managedBy: 'account' as const } : {}), agentSignIn,
            credentialPresentations, keepEditedBelow: Boolean(keepPolicy && defaultPolicy),
            enrollmentIdentity: props.presetOnly ? undefined : draft?.enrollmentIdentity })
            // Before choices exist the receipt still tells the truth: a local VM bills nobody, and an unnamed draft
            // names its kind under the provider rather than repeating the provider twice.
            : creationPreset && presentation.descriptor ? buildManagedConfigurationReceipt({
                caption: receiptCaption, launch: creationPreset.launch, providerTitle: title, declaredBilling: readDeclaredManagedBilling(presentation.descriptor, creationPreset.launch.choices),
                savedLaunchPresentation: presentation.savedLaunchPresentation,
                controllerName: receiptAtHome ? homeName : controllerName, homeName, mark: receiptMark, localized,
                credentialPresentations, preset: { id: creationPreset.id, revision: creationPreset.revision, name: creationPreset.name },
            })
            : { caption: receiptCaption ?? t('managedMachines.receipt.yourNewMachine'), mark: receiptMark, name: draft?.name ?? title,
                spec: (draft?.name ?? title) === title ? presentation.kindTitle ?? '' : title, facts: managedAgentSignInReceiptFacts(agentSignIn),
                cost: draftCost.kind === 'local'
                    ? { ...draftCost, computer: pooledDraft ? controllerSentence : controllerName, meters: [] }
                    : draftCost }),
        onRename: () => { void rename(); },
        keep: keepPolicy && defaultPolicy ? { policy: keepAs(keepPolicy, keepInherited), defaultPolicy: keepAs(defaultPolicy, true), inherited: keepInherited,
            finiteOnly, deadline: !props.presetOnly,
            ...(finiteOnly && draft && provisioner ? { nativeDuration: {
                value: managedConfiguratorDimensionSelection(draft).duration ?? draft.selected?.nativeFacts?.duration?.id ?? null,
                choices: managedConfiguratorDimensionChoices(draft, 'duration').flatMap(({ choice, selectable }) => {
                    const duration = choice.nativeFacts?.duration;
                    return duration ? [{ id: choice.id, title: localized(provisioner.contribution.pluginId, choice.title),
                        unavailableReason: !selectable || busy || !!preset && !props.presetOnly ? t('managedMachines.options.unavailable') : undefined }] : [];
                }),
                onChange: id => editDraft(current => current ? chooseDimension(current, 'duration', id) : current),
                ...(provisioner.descriptor.nativeDurationInput ? { editor: nativeDurationField ? <ManagedNativeDurationField testID={`managed-config.field:${nativeDurationField.path}`}
                    value={readInputPath(fieldInput, nativeDurationField.path)} unit={provisioner.descriptor.nativeDurationInput.unit}
                    required={nativeDurationField.required}
                    label={localized(provisioner.contribution.pluginId, nativeDurationField.title)}
                    description={nativeDurationField.description ? localized(provisioner.contribution.pluginId, nativeDurationField.description) : undefined}
                    disabled={!catalogProvisioner || !catalogPlacementAvailable || busy || !!preset && !props.presetOnly || nativeDurationField.disabled === true}
                    onChange={value => editDraft(current => current ? authorLaunch(current, writeInputPath(fieldInput, nativeDurationField.path, value)) : current)} />
                    : <SurfaceStateCard kind="unavailable" size="line" title={t('managedMachines.options.unavailable')} /> } : {}),
            } } : {}),
            ...(nativeExpiry ? { nativeExpiry: t('managedRetention.nativeExpiry', { provider: title,
                time: nativeExpiry.kind === 'deadline' ? formatAsOfTime(nativeExpiry.at) : formatRetentionDuration(nativeExpiry.afterMs) }) } : {}),
            effects: retentionCapabilities && offeredRetentionEffects(retentionCapabilities.supportedIntents, leftToItsPerson),
            leftToItsPerson,
            ...(props.creationScope !== 'schedule' && archiveEffects.length ? { archive: { effect: reviewedArchiveEffect, effects: archiveEffects, scope: props.creationScope ?? 'session', onChange: effect => { presetEdited.current = true; setArchiveEffect(effect); } } } : {}),
            canWake: retentionCapabilities !== undefined && isMachineRetainedWakeEligibleV1({ kind: 'until-delete' }, retentionCapabilities),
            costs: describeKeepCosts(receiptFacts?.prices),
            consequence: retention => describeRetentionConsequence(retention, {
                ...endBilling, leftToItsPerson, workspaceComputer: describeRetainedWorkspaceComputer(
                    { controller: receiptController }, retentionCapabilities, () => knownControllerName),
            }),
            onChange: policy => editDraft(current => current ? { ...current, override: policy } : current),
            onReset: () => editDraft(current => current ? { ...current, override: undefined,
                preset: props.presetOnly && current.preset ? { id: current.preset.id, revision: current.preset.revision, name: current.preset.name } : current.preset } : current), disabled: !catalogPlacementAvailable || !catalogProvisioner || busy } : undefined,
        // After a refusal a flow step's one primary is the way on (lab o-fail "Try again"): a read reads again, a refused
        // Start starts again; its note says what the refusal left undone.
        primary: flowFailure ? { label: errorRecovery?.label ?? t('managedMachines.actions.tryAgain'),
            onPress: errorRecovery?.onPress ?? start,
            disabled: !errorRecovery && (!mayCreate || flowSavesPreset && !maySave), loading: busy,
            testID: 'managed-config.flow.try-again',
            // A refused read sent nothing; only a refused Start leaves a message unsent.
            ...(props.startsSession && flowFailure.during !== 'read' ? { footnote: t('managedOneOff.messageNotSent') } : {}) }
        : { label: workflowPreset ? t('common.use') : reviewsSetup ? t('managedMachines.receipt.reviewAndCreate')
            : props.flowHeading && !props.presetOnly ? flowPrimaryLabel
            : props.presetOnly ? t('common.save') : props.onUse && !props.createOnUse ? props.startsSession && !(canPrewarm && prewarm) ? t('managedMachines.receipt.createAndStart') : t('common.use') : provisioner?.descriptor.kindTitle
            ? t('managedMachines.receipt.createKind', { kind: localized(provisioner.contribution.pluginId, provisioner.descriptor.kindTitle) }) : t('managedMachines.add.create'),
            onPress: () => { if (props.presetOnly) void save(); else if (reviewsSetup) openCreationReview(); else start(); },
            // Ticked, "Also save as a preset" is part of what Start does: Start waits until the preset can be saved too.
            disabled: props.presetOnly ? !maySave : !mayCreate || flowSavesPreset && !maySave, loading: busy, testID: workflowPreset || props.onUse && !props.createOnUse && !props.presetOnly ? 'managed-config.use' : 'managed-config.create',
            // Why the action is off, or who bills, under the action that starts the billing.
            ...(props.presetOnly ? saveUnavailableReason ? { footnote: saveUnavailableReason } : {}
                // The step itself says it needs one of your machines; the footer doesn't say it again.
                : asksForMachine ? {}
                : !creationUnavailableReason && flowSavesPreset && saveUnavailableReason ? { footnote: saveUnavailableReason }
                : creationUnavailableReason ?? (billingFootnote || accountSignInLine)
                    ? { footnote: creationUnavailableReason ?? [billingFootnote, props.flowHeading ? null : accountSignInLine].filter(Boolean).join(' ') } : {}) },
        // A flow step saves its preset through the body's checkbox, not a second footer action.
        secondary: !props.presetOnly && !props.flowHeading ? [...(continuationCancel ?? []), { label: t('managedMachines.receipt.saveAsPreset'), onPress: () => { void save(); }, disabled: !maySave, testID: 'managed-config.save-preset', tone: 'text' }]
            // The owner's way forward from its refusal, beside Back: the account's own repair,
            // else the provider's page ("Open Vercel").
            : flowFailure?.repairAccount && flowFailure.repairTarget && isRepairTargetCurrent(flowFailure.repairTarget)
                ? [...(continuationCancel ?? []), { label: t('managedMachines.add.action.setUp'), tone: 'bordered' as const,
                    testID: 'managed-config.account-repair', onPress: () => openRepairAccount?.() }]
            : failureUrl ? [...(continuationCancel ?? []), { label: t('managedOneOff.openProvider', { provider: title }), tone: 'bordered' as const,
                testID: 'managed-config.flow.open-provider', onPress: () => { fireAndForget(openExternalUrl(failureUrl), { tag: 'ManagedMachineConfigurationView.openProvider' }); } }]
            : continuationCancel,
        secondaryNote: !props.presetOnly && presetRetention?.kind === 'deadline' ? t('machinePresets.deadlineOmitted') : undefined,
    };

    const creationDisabledNotice = accountSettings.settings?.managedMachineCreationEnabled === false && !props.presetOnly
        ? <ManagedCreationDisabledBanner testID="managed-config.creation-disabled" /> : null;
    const summaryPrice = receipt.cost?.kind === 'price' ? receipt.cost.prices[0] : undefined;
    const selectedTitle = draft?.selected ? localized(provisioner?.contribution.pluginId ?? '', draft.selected.title) : title;
    const summaryLabel = summaryPrice?.label ? localized(provisioner?.contribution.pluginId ?? '', summaryPrice.label) : null;
    // The bar names the rate it shows, then the same size, place and Keep rule as the receipt.
    // A preset's selected title is its own name, which the receipt already shows as the machine's: never the spec.
    const summaryTitle = draft?.preset ? null : selectedTitle;
    const summaryFacts = receiptFacts ? describeManagedConfigurationSummary(keepAs(receiptFacts, keepInherited),
        value => localized(receiptFacts.launch.provider.pluginId, value),
        { title: summaryTitle, ...(finiteOnly ? { nativeEnd: receipt.keep?.nativeExpiry ?? null } : {}) }) : summaryTitle;
    const summarySpec = [summaryLabel, summaryFacts].filter(Boolean).join(' · ');
    if (props.presetId && (teamDenied || presetQuery.state.error && isMachinePresetAccessLost(presetQuery.state.error)))
        return <SurfaceStateCard kind="denied" title={t('machinePresets.accessLost')} testID="managed-config.error"
            action={{ label: t('managedMachines.actions.tryAgain'), onPress: retry }} />;
    // Before the provisioner is known the page keeps its own header (and with it the one way back), so the
    // state reads as this page's state rather than a loose section under the host's floating Back.
    // A saved preset must load before its provisioner catalog is enabled; that disabled catalog is not a refusal.
    const loadingCatalog = !!props.presetId && presetQuery.state.loading || catalog.placementPending || catalog.loading || controllerAwaitsMachineList;
    // One failure line for the page, shared by the setup-only and creation forms.
    const refusalTarget = error?.repairTarget;
    const currentRefusal = refusalTarget && isRepairTargetCurrent(refusalTarget) ? error : null;
    const repairAccount = currentRefusal?.repairAccount;
    // The shared Connect sheet repairs the exact account using the owner's typed cause; a route pushed under this
    // modal page opened out of sight
    // (DESIGN-ACCEPT-OWNED-1202 §3 Vercel c). The refused read is retried once the account settles.
    const openRepairAccount = repairAccount && refusalTarget ? () => {
        if (!isRepairTargetCurrent(refusalTarget)
            || !areServerAccountScopesEqual(refusalTarget.binding.scope, captureActiveServerAccountScopeLifetime()?.scope)) return;
        void presentConnectSheet({ intent: 'reconnect', service: repairAccount.service, account: repairAccount,
            failureCode: currentRefusal?.code, scope: refusalTarget.binding.scope }).then((result) => {
            if (result.kind !== 'dismissed' && isRepairTargetCurrent(refusalTarget)) retry();
        });
    } : undefined;
    const repairRows = (prerequisites: readonly ManagedPrerequisiteV1[], target?: ProvisionerRepairTarget, openAccount?: () => void) => {
        const rows: { id: string; title: string; subtitle?: string; onPress?: () => void; disabled?: boolean }[] = [
            ...(openAccount ? [{ id: 'managed-config.account-repair', title: t('managedMachines.add.action.setUp'), onPress: openAccount }] : []),
            ...prerequisites.filter(prerequisite => prerequisite.status !== 'available' && (prerequisite.repairAction || prerequisite.status === 'unknown'))
                .map(prerequisite => {
                    const id = typeof prerequisite.requirement.id === 'string' ? prerequisite.requirement.id
                        : buildQualifiedPluginContributionKey(prerequisite.requirement.id);
                    const action = prerequisite.repairAction;
                    return { id: `managed-config.repair:${prerequisite.requirement.kind}:${id}`,
                        title: action ? t('managedMachines.add.action.setUp') : id,
                        subtitle: prerequisite.reason ?? (prerequisite.status === 'unknown' ? t('machinePools.notVerified') : id),
                        disabled: !!action && !target,
                        onPress: action && target ? () => { void repair(action, target); } : undefined };
                }),
        ];
        return rows.map(row => <Item key={row.id} testID={row.id} title={row.title}
            subtitle={row.subtitle} mode={row.onPress ? undefined : 'info'} showChevron={!!row.onPress}
            disabled={row.disabled || !!row.onPress && busy} onPress={row.onPress} />);
    };
    const failurePrerequisites = currentRefusal?.optionsRefusal?.prerequisites ?? [];
    // The operation that failed, in its own words; the owner's typed cause, when it gives one, says why.
    const errorOperation = error ? error.code === 'conflict' ? t('machinePresets.conflict')
        : error.code === 'machine_setup_conflict' ? t('machinePresets.setup.itemConflict')
        : error.during === 'create' ? describeManagedCreationFailureCode({ code: error.code }) ?? t('managedMachines.options.createFailed')
        : error.during === 'save' ? t('managedMachines.options.saveFailed') : t('managedMachines.options.error') : '';
    const addressMissing = error?.code === 'home_sign_in_address_missing';
    const errorTitle = addressMissing ? t('managedMachines.creation.homeSignInAddressMissing') : error?.reason ?? errorOperation;
    const changedPresetNotice = presetTransition === 'conflict' ? <SurfaceStateCard kind="warning" size="line"
        testID="managed-config.preset-changed" title={t('machinePresets.conflict')}
        action={{ label: t('common.refresh'), onPress: refreshPreset, disabled: busy }} /> : null;
    const errorContent = <>{changedPresetNotice}
        {error && !(poolUnavailableAtReview && error.during === 'read') && !(changedPresetNotice && error.code === 'conflict') ? <>
        {/* A read retries its read; a refused Create or Save is retried from the receipt's own action, which stays in view.
            A flow step says it as the cause block under its fields (lab o-fail): the owner's cause over what is kept, its
            way on in the footer (the sheet's title already says what failed). */}
        <SurfaceStateCard kind="error" size="line" {...flowFailure
            ? { lineLayout: 'cause' as const, title: errorTitle,
                reason: props.startsSession ? t('managedOneOff.messageKept') : undefined }
            : { title: errorTitle, ...(errorRecovery ? { action: errorRecovery } : {}) }}
            diagnosticCode={error.code === 'conflict' || error.code === 'machine_setup_conflict' ? undefined : error.code} diagnosticDetail={error.diagnosticDetail} testID="managed-config.error" />
        {addressMissing ? <SectionContentRow continuesRow><HomeSignInAddressSetup scope={activeBinding?.scope} /></SectionContentRow> : null}
        {repairRows(failurePrerequisites, refusalTarget, flowFailure ? undefined : openRepairAccount)}
        </> : null}
    </>;
    const errorNotice = changedPresetNotice || error && !(poolUnavailableAtReview && error.during === 'read')
        ? <ItemGroup>{errorContent}</ItemGroup> : null;
    const prewarmControl = (ready: boolean) => canPrewarm ? <ItemGroup>
        <Item title={t('managedMachines.prewarm.title')} subtitle={t('managedMachines.prewarm.description', { provider: title })}
            subtitleLines={0} showChevron={false}
            rightElement={<Switch testID="managed-config.prewarm" accessibilityLabel={t('managedMachines.prewarm.title')}
                value={prewarm} onValueChange={changePrewarm} disabled={!ready} />} />
    </ItemGroup> : null;
    if (reviewsSavedPreset && creationPreset && presetQuery.sameScope) {
        const name = delegatedName ?? creationPreset.name;
        const maySubmit = !busy && !!activeBinding?.isCurrent() && creationPreset.archivedAt === undefined && !presetQuery.state.error && !placementUnavailable;
        const submit = async (cloudRunsPin?: HostedWorkerSecretPinV1) => {
            if (!maySubmit || !activeBinding || !presetClient || !catalog.homeId) return;
            setBusy(true); setError(null);
            const abort = new AbortController(); mutationAbort.current = abort;
            try {
                if (cloudRunsPin) {
                    const saved = async (value: PresetMutationResultV1) => {
                        if (value.kind === 'saved' && hasOpenedManagedMachinePresetCreationV1(value.preset)) await createFromPreset(value.preset, name, abort);
                        else failed(value.kind === 'refused' ? value.code : value.kind === 'conflict' ? 'conflict' : 'managed_response_invalid', 'save');
                    };
                    const result = await presetClient.saveDraft({ preset: creationPreset,
                        draft: { ...machinePresetCopyDraft(creationPreset, creationPreset.name), hostedProviderSecretRef: cloudRunsPin } },
                        { signal: abort.signal, onApprovalPending, onApprovalSucceeded: saved, onApprovalFailed: (code, failure) => failed(code, 'save', undefined, failure) });
                    if (result.kind === 'succeeded') await saved(result.value);
                    else if (result.kind === 'failed') failed(result.code, 'save', result.diagnosticDetail, result.failure);
                } else await createFromPreset(creationPreset, name, abort);
            } catch { if (!abort.signal.aborted) failed('unavailable', 'create'); }
            finally { if (!abort.signal.aborted && activeBinding.isCurrent()) setBusy(false); }
        };
        const savedReview = (start: Readonly<{ label: string; footnote: string; onPress: () => void; disabled?: boolean; loading?: boolean; failure?: React.ReactNode }>) => {
        const delegatedReceipt: ManagedReceiptModel = {
            ...buildManagedConfigurationReceipt({ launch: { ...creationPreset.launch, name }, providerTitle: title,
                controllerName: receiptAtHome ? homeName : creationPreset.controllerDisplayName ?? controllerName, homeName, mark: receiptMark, localized,
                declaredBilling: readDeclaredManagedBilling(presentation.descriptor, creationPreset.launch.choices),
                savedLaunchPresentation: presentation.savedLaunchPresentation,
                credentialPresentations,
                ...(pooledDraft ? { pooledController: { sentenceName: controllerSentence } } : {}),
                preset: { id: creationPreset.id, revision: creationPreset.revision, name: creationPreset.name } }),
            ...(creationPreset.setup ? { setup: creationPreset.setup } : {}),
            onRename: () => { void Modal.prompt(t('managedMachines.receipt.rename'), undefined, { defaultValue: name })
                .then(value => {
                    if (value?.trim() && activeBinding?.isCurrent()) {
                        presetEdited.current = true;
                        setDelegatedName(value.trim());
                    }
                }); },
            primary: { label: start.label,
                onPress: () => {
                    if (creationPreset.setup && describeMachineSetup(creationPreset.setup).length > 0
                        && !(ownPreset && readMachineSetupRecipeInputState(creationPreset.setup, setupProjection).valid)) {
                        showManagedCreationReview({ name, setup: creationPreset.setup, scope: activeBinding?.scope ?? null,
                            projection: setupProjection, onEditSetup: () => router.push(`/settings/machines/presets/${encodeURIComponent(creationPreset.id)}?serverId=${encodeURIComponent(props.serverId)}&edit=true` as never),
                            preset: { name: creationPreset.name, revision: creationPreset.revision },
                            server: { title, spec: creationPreset.name, mark: receiptMark }, accountSignIn: signInConsequence,
                            confirmLabel: t('managedMachines.creationReview.confirm'), onConfirm: start.onPress });
                    } else start.onPress();
                }, disabled: !maySubmit || start.disabled === true, footnote: start.footnote,
                loading: busy || start.loading === true, testID: props.onUse && !props.createOnUse ? 'managed-config.use' : 'managed-config.create' },
        };
        return <ManagedMachineConfigurator title={title} mark={receiptMark} compact={compact} testID="managed-config" receiptIsBody
            sheetFooter={props.sheetFooter} flowStep={!!props.flowHeading} receipt={delegatedReceipt} summary={{ value: '', unit: '', spec: creationPreset.name }}>
            {prewarmControl(maySubmit)}
            {start.failure}
            {errorNotice}
        </ManagedMachineConfigurator>;
        };
        if (cloudRunsStartAccount && activeBinding) return <MachinePresetCloudRunsStart lifetime={activeBinding} account={cloudRunsStartAccount}
            accountName={title} onAllowed={pin => { void submit(pin); }}>
            {step => savedReview({ label: step.label, footnote: `${step.help} ${signInConsequence}`, onPress: step.allow, disabled: step.disabled, loading: step.saving, failure: step.failure })}
        </MachinePresetCloudRunsStart>;
        return savedReview({ label: props.flowHeading ? flowPrimaryLabel : props.onUse && !props.createOnUse ? t('common.use') : t('managedMachines.add.create'), onPress: () => { void submit(); },
            // A preset Create always signs the new machine into the person's account (readManagedAcquireAccountSignInReviewV1).
            footnote: placementUnavailable ?? signInConsequence });
    }
    if (setupOnlyEdit) {
        // What it sets up and its name; it never reads a provider catalog, and Save keeps it setup-only.
        const renameSetupOnly = async () => {
            if (!setupOnlyDraft || !activeBinding?.isCurrent()) return;
            const name = await Modal.prompt(t('managedMachines.receipt.rename'), undefined, { defaultValue: setupOnlyDraft.name });
            if (name?.trim() && name.trim() !== setupOnlyDraft.name && activeBinding.isCurrent()) {
                presetEdited.current = true;
                setSetupOnlyDraft(current => current ? { ...current, name: name.trim() } : current);
            }
        };
        const name = setupOnlyDraft?.name || preset?.name || t('machinePresets.title');
        const setupMark = preset ? (size: number) => <ManagedPresetMark serverId={props.serverId} preset={preset} size={size} /> : () => null;
        return <ManagedMachineConfigurator title={name} description={t('machinePresets.setupOnlyEditNote')}
            mark={setupMark(MANAGED_PROVISIONER_MARK_SIZE.header)} compact={compact} testID="managed-config"
            summary={{ value: '', unit: '', spec: name }}
            receipt={{ caption: t('machinePresets.setup.title'), name, mark: setupMark(MANAGED_PROVISIONER_MARK_SIZE.receipt),
                spec: '', facts: [], cost: null, ...(setupOnlyDraft?.setup ? { setup: setupOnlyDraft.setup } : {}),
                ...(setupOnlyDraft ? { onRename: () => { void renameSetupOnly(); } } : {}),
                primary: { label: t('common.save'), testID: 'managed-config.create', loading: busy, disabled: !maySaveSetupOnly,
                    onPress: () => { if (setupOnlyDraft && maySaveSetupOnly) void submitDraft(setupOnlyDraft); } },
                secondary: continuationCancel }}>
            {approval.approvalId ? <ManagedConfigurationApprovalNotice approvalId={approval.approvalId} serverId={props.serverId} /> : null}
            {errorNotice}
            {setupOnlyDraft ? <MachineSetupSection testID="managed-config.setup" setup={setupOnlyDraft.setup} name={setupOnlyDraft.name}
                editable={!busy && teamWritable} scope={activeBinding?.scope ?? null}
                onChange={setup => {
                    presetEdited.current = true;
                    setSetupOnlyDraft(current => current ? { ...current, setup } : current);
                }} />
                : error ? null : <ItemGroup surface="none"><SurfaceStateCard kind="loading" size="line" title={t('machinePresets.loading')}
                    testID="managed-config.preset-loading" /></ItemGroup>}
        </ManagedMachineConfigurator>;
    }
    if (workflowFunding && workflowPreset) {
        const name = fundedWorkflowName;
        return <ManagedMachineConfigurator title={name} mark={null} compact={compact} testID="managed-config" sheetFooter={props.sheetFooter}
            flowStep={!!props.flowHeading} receiptIsBody summary={{ value: '', unit: '', spec: '' }}
            receipt={{ caption: '', name: t('cloudComputers.title'), mark: <CloudComputerMark size={MANAGED_PROVISIONER_MARK_SIZE.receipt} />,
                spec: cloudComputerSizeText(workflowFunding.size), facts: describeCloudComputerHours(workflowFunding, fundedOffer, fundedHoursHeld), cost: null, primary: { label: t('common.use'), testID: 'managed-config.use',
                disabled: !maySave, loading: busy, onPress: () => { void save(); } } }}>
            <ManagedFlowNameField value={name} onChange={setFundedWorkflowName} disabled={busy} />
            {workflowPreset.renderEndEffect?.({ value: runEndEffect, onChange: setWorkflowEffect, disabled: busy, effects: runEndEffects,
                stopMeans: describeStopDeletion(undefined, { deleteAt: null }) ?? '', costs: true })}
            <ManagedFlowFactLine testID="managed-config.operator" text={cloudComputerDisclosure({ home: homeName, encrypted: false, place: 'picker', several: true })} />
            {approval.approvalId ? <ManagedConfigurationApprovalNotice approvalId={approval.approvalId} serverId={props.serverId} /> : null}
            {errorNotice}
        </ManagedMachineConfigurator>;
    }
    if (!presetQuery.sameScope || !provisioner) {
        // A read that failed names the controller it could not read and offers Retry, as Add does; on a phone the
        // header folds the chip into its overflow, so the scope leads as its own row and the way to another machine stays in view.
        const unreadableController = !loadingCatalog && catalog.error ? knownControllerName : undefined;
        // A refused delegated review (a pool with no machine, an unavailable controller) is this page's read failure too.
        const readError = presetQuery.state.error ?? catalog.error ?? (error?.during === 'read' ? error.code : undefined);
        const unopened = describeManagedPresetUnopened(presetQuery.state.error);
        const unopenedSettings = unopened?.settings;
        // The selection review's host already supplies the New machine heading.
        const hasReviewHeader = props.onUse !== undefined && !props.createOnUse;
        return <ItemList pageColumn="wide">
            {hasReviewHeader ? null : <PageHeader title={props.presetOnly ? t('machinePresets.title') : t('managedMachines.picker.newMachine')} actions={compact ? undefined : pageChip}
                cancelAction={cancelContinuation ? { title: t('common.cancel'), onPress: cancelContinuation, disabled: busy,
                    testID: 'managed-config.continuation-cancel' } : undefined} />}
            {creationDisabledNotice}
            {presetQuery.sameScope && changedPresetNotice ? <ItemGroup>{changedPresetNotice}</ItemGroup> : null}
            {(compact || hasReviewHeader) && pageChip ? <ManagedScopeRow testID="managed-config.scope" chip={pageChip} /> : null}
            <ItemGroup surface="none">
                <SurfaceStateCard kind={unopened ? 'unavailable' : loadingCatalog ? 'loading' : readError ? 'error' : 'empty'} size="line"
                    title={unopened?.title ?? (presetQuery.state.error && !loadingCatalog ? t('machinePresets.loadFailed')
                        : unreadableController ? t('managedMachines.add.controllerUnreadable', { controller: unreadableController })
                        : loadingCatalog ? t('managedMachines.providers.loading') : readError ? describeManagedProvisionerFailure(readError) : t('managedMachines.providers.unavailable'))}
                    reason={unopened?.reason} diagnosticCode={unopened ? undefined : readError} testID="managed-config.catalog"
                    {...(unopenedSettings ? { action: { label: unopenedSettings.label,
                        onPress: () => router.push(`${unopenedSettings.route}?serverId=${encodeURIComponent(props.serverId)}` as never) } }
                        : readError && !loadingCatalog && !unopened ? { action: { label: t('common.retry'),
                        onPress: presetQuery.state.error ? retry : catalog.refresh } } : {})} />
            </ItemGroup>
        </ItemList>;
    }
    // A refusal the provider pins to a field the form shows is said there and as Create's reason; the launch it
    // replaced is not drawn again as a generic "no longer available" choice.
    // A value the declared form refuses is the same kind of refusal: the footer names its field once (REREVIEW-C-1207 #2).
    const refusalOnField = !!launchRefusal?.fieldPath && launchFields.some(field => field.path === launchRefusal.fieldPath)
        || refusedLaunchField !== undefined;
    const controllerReadUnavailable = error?.during === 'read' && error.code === 'controller_unavailable';
    const choicesBlocked = poolUnavailableAtReview || controllerReadUnavailable;
    const retainedChoice = !choicesBlocked && facts?.optionStatus === 'unavailable' && !refusalOnField ? draft?.selected : undefined;
    const repairs = failurePrerequisites.length || draft?.provisioner !== catalogProvisioner ? [] : repairRows(
        readMachineProvisionerPrerequisitesV1(draft?.check, draft?.optionStatus === 'current' ? draft.options : undefined), repairTarget);
    // Nothing to choose from yet is not "no choices" while the launch still waits on a required field: the field says what it needs.
    const awaitsRequiredInput = !!missingLaunchField;
    // A failed read leaves nothing to fill a blank required field from: the failure takes the fields' place, not a column of empty boxes.
    const readFailed = error?.during === 'read';
    // A conditional purpose needs its launch selectors before an account: choosing a native variant can waive it.
    // Mandatory-account providers still lead with Connect; native reads keep using the shared requiredness decision.
    const awaitsAccount = !props.presetOnly && !draft?.preset && !!credentialPurposes?.length && !credentialsReady
        && !credentialPurposes.some(({ purpose }) => readMachineProvisionerCredentialPurposeSelectorPathsV1(
            provisioner.descriptor, purpose.purpose).length > 0);
    // A preset's launch is fixed here (only its editor changes it): its choices read as the chosen rows, not as locked fields.
    const presetLocked = !!preset && !props.presetOnly;
    // While its choices load it shows nothing the answer would then take over.
    const showLaunchFields = !choicesBlocked && launchFields.length > 0 && !awaitsAccount && !(readFailed && awaitsRequiredInput && !props.presetOnly)
        && !(props.presetOnly && presetReads && credentialsReady && !draft?.options && draft?.optionStatus === 'loading')
        && !(presetLocked && !draft?.options);
    // A free-form host (Cua, Lima) sizes itself from its form: at most one size row comes back, echoing what was asked.
    // The form is then the one Size choice; the fields that row assigns move into Size and no echo table is drawn.
    // A preset's sole size reads as that row (CPU, memory and disk in their units), like its image and place.
    // An answer that drew no choices (a read still running, or a launch a blank or refused field left unparsed) says
    // nothing about where the fields stand: they keep the last answer's places, so no field moves while the person
    // types (REREVIEW-C-1207 #1). Before any answer has drawn its choices there is nothing to keep.
    const placementKey = draft ? buildQualifiedPluginContributionKey(draft.provisioner.contribution) : '';
    const answeredDimensions = draft?.options?.dimensions;
    if (answeredDimensions && (draft?.options?.base || (['size', 'image', 'location'] as const).some(dimension => answeredDimensions[dimension].length > 0))) {
        if (placementAnswer.current?.dimensions !== answeredDimensions) placementAnswer.current = { key: placementKey, dimensions: answeredDimensions };
    }
    const placementDimensions = placementAnswer.current?.key === placementKey ? placementAnswer.current.dimensions : answeredDimensions;
    const sizeAssigned = new Set(placementDimensions?.size.flatMap(row => row.assignments.map(assignment => assignment.path)) ?? []);
    // One row that assigns a form field exactly echoes what the form asked (a free-form host's image or place).
    const echoesField = (rows: readonly Readonly<{ assignments: readonly Readonly<{ path: string }>[] }>[], path: string) =>
        rows.length === 1 && rows[0]!.assignments.some(assignment => assignment.path === path);
    // The fields that row assigns, and their siblings in the same input object (an optional disk the row only assigns
    // once given): the size is that object.
    const parentPath = (path: string) => path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : null;
    const sizeObjects = new Set([...sizeAssigned].map(parentPath).filter((path): path is string => path !== null));
    const sizeFields = draft && (placementDimensions?.size.length ?? 0) <= 1
        && !(presetLocked && draft.options?.dimensions.size[0]?.nativeFacts?.size)
        ? launchFields.filter(field => sizeAssigned.has(field.path)
        || sizeObjects.has(parentPath(field.path) ?? '')) : [];
    // Only a form that authors the native size replaces its choice table.
    const formSized = sizeFields.length > 0;
    // A field a choice section decides (every row of its image, place, network or size table assigns it) is that
    // section's choice: the form doesn't repeat it as a raw provider field.
    const choiceDimensions: readonly ('size' | 'image' | 'location' | 'network')[] = formSized
        ? ['image', 'location', 'network'] : ['size', 'image', 'location', 'network'];
    const choiceRows = choiceDimensions.map(dimension => draft?.options?.dimensions[dimension] ?? []);
    const formFields = launchFields.filter(field => !sizeFields.includes(field)
        && !choiceRows.some(rows => {
            if (rows.length === 0) return false;
            const values = rows.map(row => {
                const assignment = row.assignments.find(candidate => managedConfiguratorChoiceOwnsField(candidate.path, field.path));
                return assignment?.path === field.path ? assignment.value : assignment
                    ? readInputPath(assignment.value, field.path.slice(assignment.path.length + 1)) : undefined;
            });
            // A root assignment supplies only its own operands. While the launch is editable, keep a declared variant
            // selector when its alternatives include a representation these rows cannot choose (a prepared native image),
            // and a free-form field one row only echoes back (Vercel's image): the rows
            // cannot choose its values. A preset's fixed launch reads as its chosen rows alone.
            return values.every(value => value !== undefined) && (presetLocked || !(field.widget === 'select'
                && field.options?.some(option => !values.some(value => pluginJsonValuesEqual(value, option.value))))
                && !(echoesField(rows, field.path) && field.widget !== 'select' && field.widget !== 'multiselect'));
        }))
        .map(field => launchRefusal?.fieldPath === field.path
            ? { ...field, description: localized(provisioner.contribution.pluginId, launchRefusal.status) } : field);
    const launchEditable = !!catalogProvisioner && catalogPlacementAvailable && !busy && (!preset || props.presetOnly === true);
    const advancedKey = draft ? buildQualifiedPluginContributionKey(draft.provisioner.contribution) : '';
    // Decided on the provider's first answer; until then every field stays in view.
    if (draft && draft.optionStatus !== 'loading' && formFields.length > 0 && advancedPaths.current?.key !== advancedKey) {
        advancedPaths.current = { key: advancedKey, paths: new Set(formFields.filter(field => !field.required
            || !isBlankInput(readInputPath(fieldInput, field.path))).map(field => field.path)) };
    }
    const advancedSet = advancedPaths.current?.key === advancedKey ? advancedPaths.current.paths : null;
    // Only once the size is chosen elsewhere (its own form section or a size table) are the rest details; a provider
    // whose form is its only choice keeps it in view. A preset's launch reads as its chosen rows, and the editor
    // keeps every field in view.
    const sizeChosenElsewhere = sizeFields.length > 0 || (placementDimensions?.size.length ?? 0) > 1;
    // A form led by one blank required field (a container's image) asks that first: what the provider defaulted is detail.
    // A provider with several required fields, or one editing a filled-in form, keeps them in view.
    const ledByRequiredField = advancedSet !== null && formFields.filter(field => field.required && !advancedSet.has(field.path)).length === 1;
    // A flow step (lab o-2) edits an echoed image or place in its choice's place, as a form-sized host's size
    // fields stand for Size: one editor per choice, never a one-row menu above and the raw field again under More.
    const flowStep = !!props.flowHeading && !props.presetOnly;
    const echoedFields = (dimension: 'image' | 'location') => flowStep && !presetLocked
        ? formFields.filter(field => echoesField(placementDimensions?.[dimension] ?? [], field.path)) : [];
    const imageEcho = echoedFields('image');
    const locationEcho = echoedFields('location');
    const echoed = (field: (typeof formFields)[number]) => imageEcho.includes(field) || locationEcho.includes(field);
    const advancedFields = advancedSet && !presetLocked && (sizeChosenElsewhere && !props.presetOnly || ledByRequiredField)
        ? formFields.filter(field => advancedSet.has(field.path) && !echoed(field)) : [];
    const primaryFields = formFields.filter(field => !advancedFields.includes(field) && !echoed(field));
    // An error, or a required field emptied since, is never hidden in a closed disclosure.
    const advancedNeedsYou = advancedFields.some(field => field.path === launchRefusal?.fieldPath
        || field.path === missingLaunchField?.path);
    // Closed, it says what it holds: the short choices (architecture, driver), not paths.
    const advancedSummary = advancedFields.flatMap(field => {
        const value = readInputPath(fieldInput, field.path);
        const label = field.options?.find(option => option.value === value)?.label;
        return typeof label === 'string' && label ? [label] : [];
    }).join(' · ');
    // The form sits in its section's sheet with the row insets every other row there has.
    const launchForm = (fields: typeof launchFields, invalidNotice: boolean) => <>
        <SectionContentRow>
            <ActionInputFields fields={fields} input={fieldInput} editable={launchEditable}
                busy={busy} resolveFieldOptions={fieldOptions.resolveOptions} resolveFieldTestID={field => `managed-config.field:${field.path}`}
                resolveFieldIssue={field => props.presetOnly && field.path === missingLaunchField?.path
                    ? missingLaunchFieldReason ?? undefined : undefined}
                onPatch={patch => editDraft(current => current ? authorLaunch(current, { ...fieldInput, ...patch }) : current)} />
        </SectionContentRow>
        {invalidNotice && (props.presetOnly ? presetLaunch === null : selectors === null) && !awaitsRequiredInput ? <SurfaceStateCard kind="warning" size="line" title={t('managedMachines.options.unavailable')} diagnosticCode="invalid_parameters" /> : null}
    </>;
    // A failed check is the cause: its own words say why and what to do ("Not installed · get it from …"), ahead of the option
    // reads that fail because of it. The generic line only fills the gap when the check named nothing.
    // A refusal the page's failure line already names, with its repair, is not said a second time here
    // (DESIGN-ACCEPT-OWNED-1202 §3: "Choose a Vercel project" three times).
    const checkRefusalShown = currentRefusal?.repairAccount !== undefined && currentRefusal.code === draft?.check?.code;
    const choiceState = props.presetOnly && !(presetReads && credentialsReady) || !draft || choicesBlocked ? null
        : launchFormUnreadable ? <SurfaceStateCard kind="warning" size="line" testID="managed-config.form-unavailable"
            title={t('managedMachines.options.error')}
            action={{ label: t('common.retry'), onPress: retry, testID: 'managed-config.form-unavailable:action' }} />
        : draft.check?.available === false ? checkRefusalShown ? null : <SurfaceStateCard kind="warning" size="line" testID="managed-config.unavailable" title={t('managedMachines.providers.unavailable')}
            diagnosticCode={draft.check.nativeCause ? describeManagedNativeFailureDiagnostic(draft.check.code ?? 'provider_unavailable', draft.check.nativeCause) : undefined}
            reason={draft.check.status ? localized(provisioner.contribution.pluginId, draft.check.status) : undefined} />
        : facts?.optionStatus === 'unavailable' && !refusalOnField && error?.during !== 'read' ? <SurfaceStateCard kind="warning" size="line" title={t('managedMachines.options.unavailable')} />
        // A re-read keeps the last answer in place: only a first read shows that choices are being checked.
        // Until the launch form is known, which choices it holds is unknown too: the checking line stands for both.
        // Nothing is being checked while the machine to ask through is still to be chosen: the footer says to choose it.
        : draft.optionStatus === 'loading' && !draft.options && !requiresControllerSelection || launchPresentationPending ? <SurfaceStateCard kind="loading" size="line" title={t('managedMachines.options.loading', { provider: title })} />
        : draft.optionStatus === 'current' && !draft.options?.base && !Object.values(draft.options?.dimensions ?? {}).some(rows => rows.length)
            // A reviewed preset fixes its choices: an empty live catalog says nothing about it.
            ? (awaitsRequiredInput || delegatedPreset ? null : <SurfaceStateCard kind="empty" size="line" title={t('managedMachines.options.empty', { provider: title })} />)
        : null;
    const kindTitle = presentation.kindTitle;
    // Copy that names a size, a place or a cost only appears where the provider offers them; a container is just what it runs.
    const hasDimensionChoices = sizeFields.length > 0 || (['size', 'location', 'network'] as const).some(dimension => (draft?.options?.dimensions[dimension].length ?? 0) > 0);
    // A preset's editor is titled with the preset's own name (lab p/editor); its mark still says which provider.
    const pageTitle = props.presetOnly ? draft?.name || title
        : !kindTitle ? title : t('managedMachines.config.newKind', { provider: title, kind: kindTitle });
    // Unpriced, the bar's value stays short; the sentence belongs to the receipt. No price yet is no value, not a placeholder.
    const summaryCost = receipt.cost && receipt.cost.kind !== 'unpriced' ? presentManagedCost(receipt.cost) : null;
    const summaryValue = summaryCost?.value ?? '';
    // A saved preset's editor says edits reach only new machines; a new draft says what a preset is for, and inside
    // Add a sandbox, what this one decides there (what new sandboxes of this kind start from).
    const patchCredentials = (patch: Record<string, unknown>) => {
        if (!catalogProvisioner || !catalogPlacementAvailable || busy || preset && !props.presetOnly) return;
        const input = { ...credentialInput, ...patch };
        const selections = (credentialPurposes ?? []).flatMap(({ purpose }, index) => {
            const parsed = ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(input[String(index)]);
            return parsed.success ? [createManagedCredentialSelectionV1(purpose, parsed.data)] : [];
        });
        editDraft(current => current ? setManagedConfiguratorCredentials(current,
            managedConfiguratorCredentialSelections({ credentials: selections }, catalogProvisioner)) : current);
    };
    const patchLaunch = (patch: Record<string, unknown>) => editDraft(current => current
        ? setManagedConfiguratorOptionsSelectors(current, { ...fieldInput, ...patch }) : current);
    // A flow step (lab machine-pick-1204 o-2): only what has no default, as field pairs on the sheet; what has a default
    // waits behind More settings; keeping it as a preset rides along with the one primary.
    const flowLaunchField = (field: (typeof launchFields)[number], wide = false) => {
        const duration = !finiteOnly && provisioner.descriptor.nativeDurationInput?.path === field.path
            ? provisioner.descriptor.nativeDurationInput : undefined;
        const cell = duration ? <ManagedNativeDurationField key={`launch:${field.path}`} testID="managed-config.flow.duration"
            value={readInputPath(fieldInput, field.path)} unit={duration.unit}
            required={field.required}
            description={field.description ? localized(provisioner.contribution.pluginId, field.description) : undefined}
            disabled={!launchEditable || busy || field.disabled === true}
            onChange={value => patchLaunch(writeInputPath(fieldInput, field.path, value))} />
            : <ActionInputFields key={`launch:${field.path}`} fields={[field]} frame={props.flowHeading ? 'field' : undefined}
                input={fieldInput} editable={launchEditable} busy={busy} resolveFieldOptions={fieldOptions.resolveOptions}
                resolveFieldTestID={candidate => `managed-config.field:${candidate.path}`} onPatch={patchLaunch} />;
        return field.description || wide ? <ManagedFlowWideField key={`launch:${field.path}`}>{cell}</ManagedFlowWideField> : cell;
    };
    const startFromSection = props.startFrom && displayedStartFromPresets ? <ManagedStartFromSection testID="managed-config.start-from"
        presets={displayedStartFromPresets}
        selectedId={props.presetId ?? null} disabled={busy} onChange={props.startFrom.onChange} /> : null;
    const flowStepBody = asksForMachine
        // None of your machines can run it: the page or step is that one field, saying so and leading to Connect a machine.
        // A page keeps its saved presets: one that its Team starts needs no machine of yours.
        ? props.flowHeading ? <ManagedFlowNeedsMachine provider={title} onConnect={connectMachine} /> : <>
            {startFromSection}
            <ItemGroup surface="none"><SectionContentRow>
                <ManagedFlowNeedsMachine provider={title} onConnect={connectMachine} />
            </SectionContentRow></ItemGroup>
        </>
        : props.flowHeading && draft && !props.presetOnly ? (() => {
        const credentialEditable = !!catalogProvisioner && catalogPlacementAvailable && !busy && !preset;
        const purposeAt = (field: Readonly<{ path: string }>) => credentialPurposes?.[Number(field.path)]?.purpose.purpose;
        const serviceMark = (purpose: string | undefined) => {
            const service = purpose ? purposeService(purpose) : undefined;
            return service ? <ConnectedServiceMark legacyServiceId={null} service={service} size="inline" /> : undefined;
        };
        // The Account is a field whose menu is the connected accounts, with Add at its end (lab o-2acc). Each row is the
        // connect sheet's saved-account row: the service mark, what it is used for or that it needs signing in again,
        // its state at the end; Account-backed provisioners reuse the Connect sheet's service description.
        const accountState = (value: unknown) => {
            const ref = typeof value === 'object' && value !== null && 'accountId' in value ? value as QualifiedConnectedAccountRef : null;
            const entry = ref ? credentialAccounts.accounts.find(account => sameQualifiedConnectedAccountRef(account.ref, ref)) : undefined;
            const status = parseDisplayableCredentialHealthStatus(entry?.status);
            return status === null ? null : { signedOut: isConnectedAccountSignedOut(status) };
        };
        const accountNote = (field: Readonly<{ path: string }>) => {
            const purpose = purposeAt(field);
            const selection = credentialSelections.find(candidate => candidate.purpose.purpose === purpose);
            const service = selection && 'account' in selection ? selection.account.service : undefined;
            const descriptor = service && declaredAcquireTarget === 'account'
                ? presentation.projection.connectedAccountDescriptorsById?.[buildQualifiedPluginContributionKey(service)]?.definition
                : undefined;
            const description = service && descriptor?.description
                ? presentation.localized(service.pluginId, descriptor.description)
                : '';
            if (description) return { testID: 'managed-config.flow.account-key', icon: 'lock' as const, text: description };
            if (!accountAcquire && !pooledDraft) return {
                testID: 'managed-config.flow.account-key',
                icon: 'credit-card' as const,
                text: t('managedOneOff.accountBillingNote', { provider: title }),
            };
            return undefined;
        };
        const accountCells = !credentialPurposes?.length || !credentialFields.length ? [] : credentialFields.map(field =>
            <ActionInputFields key={`credential:${field.path}`} frame="field" presentMarkedOptions fields={[{ ...field, title: credentialPurposes.length > 1 ? field.title : t('managedMachines.config.account'),
                options: field.options?.map(option => {
                    const state = accountState(option.value);
                    const name = credentialPresentations[`credential-choice:${actionInputOptionValueKey(option.value)}`];
                    return state ? { ...option, description: describeConnectSheetSavedAccount({ signedOut: state.signedOut,
                        identityLabel: name?.identityLabel, usedByCount: 0 }) } : option;
                }) }]}
                resolveOptionStatus={(_field, option) => {
                    const state = accountState(option.value);
                    return !state ? undefined : state.signedOut
                        ? { label: t('connectedServicesSettings.signedOut'), tone: 'warning' } : { label: t('connectedServicesSetup.savedConnected') };
                }}
                resolveChoiceFooter={accountNote}
                input={credentialInput} editable={credentialEditable} busy={busy} resolveFieldOptions={credentialFieldOptions}
                resolveFieldTestID={candidate => `managed-config.credential:${purposeAt(candidate)}`}
                resolveOptionMark={candidate => serviceMark(purposeAt(candidate))}
                resolveChoiceAction={candidate => {
                    const purpose = purposeAt(candidate);
                    return purpose && credentialEditable ? { label: t('managedOneOff.addAccount', { service: title }),
                        run: () => { void openAccountSetup(purpose); } } : undefined;
                }}
                getChipAccessibilityLabel={({ option }) => credentialPresentations[`credential-choice:${actionInputOptionValueKey(option.value)}`]?.accessibilityLabel}
                onPatch={patchCredentials} />);
        // No account yet: the Account field takes its line, says what it needs first and leads there (lab o-2none).
        // One card per sign-in: a kind that draws on several accounts (Cua's cloud and login) names which each one is.
        const connectCells = !credentialPurposes?.length ? [] : credentialPurposes.filter(({ options }) => options.length === 0).map(({ purpose }) =>
            <ManagedFlowConnectAccount key={qualifiedPurposeKey(purpose)}
                testID={`managed-config.connect:${purpose.purpose}`}
                provider={credentialPurposes.length > 1 ? purposeAccountTitle(purpose.purpose) ?? title : title}
                accountKind={credentialPurposes.length > 1} mark={serviceMark(purpose.purpose)}
                disabled={!credentialEditable} onConnect={() => { void openAccountSetup(purpose.purpose); }} />);
        // Connecting from a browser can need a Machine first; the claim that none is needed waits for an account that is connected.
        const signInNeedsMachine = awaitsAccount && accountHost !== null && accountHost !== 'unavailable'
            && credentialPurposes?.some(({ purpose }) => {
                const service = purposeService(purpose.purpose);
                return !!service && connectedAccountSignInNeedsMachine(presentation.projection.connectedAccountDescriptorsById
                    ?.[buildQualifiedPluginContributionKey(service)]?.definition.authentication, accountHost.host === 'browser');
            }) === true;
        // With no account yet the form's choices keep their places, each closed until the account answers (lab o-2none).
        // A field that needs a sentence of its own (Vercel's snapshot retention) is a detail for once there are values.
        const waitingCells = awaitsAccount && !choicesBlocked ? launchFields.filter(field => field.required && !field.description).map(field =>
            <ActionInputFields key={`launch:${field.path}`} fields={[field]} frame="field" input={fieldInput} editable={false}
                resolveFieldOptions={fieldOptions.resolveOptions} resolveFieldTestID={candidate => `managed-config.field:${candidate.path}`}
                resolveFieldWaitsOn={credentialFields.length ? awaitsAccountChoiceReading : awaitsAccountReading} onPatch={patchLaunch} />) : [];
        const before = [...accountCells, ...(showLaunchFields ? primaryFields.map(field => flowLaunchField(field)) : waitingCells)];
        const sizeCells = formSized && showLaunchFields ? sizeFields.map(field => flowLaunchField(field)) : [];
        // An image is a long path an input can't shorten: on a phone it takes the line instead of being cut mid-word
        // (REREVIEW-C-1207 #11, "vercel/sandbox/univer").
        const imageCells = showLaunchFields ? imageEcho.map(field => flowLaunchField(field, compact)) : [];
        const locationCells = showLaunchFields ? locationEcho.map(field => flowLaunchField(field)) : [];
        // A provider that needs a machine to create and wake it names that machine; one this app creates needs none,
        // and neither does a preset the Home manages.
        const after = scope.selection && !accountAcquire && !pooledDraft && !(presetLocked && isHomeManagedPreset(preset)) ? [<ManagedFlowManagedFrom key="managed-from" serverId={props.serverId}
            selection={scope.selection} controllerMachineId={controller?.machineId}
            disabled={busy} />] : [];
        // Closed, it names what it holds in a few words (lab o-2 "name, network, start before Send"); the provider's
        // own advanced fields are read when it opens.
        // How Happier runs there and who agents sign in as: plain facts, label over value (lab o-2more).
        const identityDeclared = draft.enrollmentIdentityDefaulted ? managedConfiguratorEnrollmentDefault(draft) : undefined;
        const identityFact = draft.enrollmentIdentity ? describeManagedEnrollmentIdentityFact(draft.enrollmentIdentity, identityDeclared) : null;
        const agentFacts = managedAgentSignInReceiptFacts(agentSignIn).flatMap(fact => fact.value === null ? []
            : [{ key: fact.id, label: fact.label, value: fact.value, testID: `managed-config.flow.fact:${fact.id}` }]);
        const keep = scheduled ? undefined : receipt.keep;
        const moreParts = [t('managedOneOff.moreName'), keep ? t('managedOneOff.moreKeep') : null,
            canPrewarm ? t('managedOneOff.morePrewarm') : null].filter((part): part is string => !!part);
        // A lone "name" reads like a stray label: the hint names what it holds only when that is more than the name.
        const moreHint = moreParts.length > 1 ? moreParts.join(', ') : undefined;
        // A failed read left nothing to choose: More settings and a preset would configure nothing (lab o-fail).
        const nothingToConfigure = flowFailure?.during === 'read' && !showLaunchFields;
        return <>
            {connectCells}
            {retainedChoice ? <Item testID="managed-config.retained-choice" mode="info" title={localized(provisioner.contribution.pluginId, retainedChoice.title)}
                subtitle={t('managedMachines.options.unavailable')} selected showChevron={false} /> : null}
            {choiceState}
            {repairFailure && isRepairTargetCurrent(repairFailure.target) ? <ManagedProvisionerRepairFailureNotice failure={repairFailure.outcome} testID="managed-config.repairFailure" /> : null}
            {repairs}
            {!choicesBlocked && !launchPresentationPending ? <ManagedConfiguratorNativeChoices serverId={props.serverId} draft={draft} localized={localized} compact={compact} computer={controllerSentence}
                disabled={!catalogProvisioner || !catalogController && !accountAcquire || busy || !!preset}
                billing={selectedCapabilities!.billing} incomplete={!!missingLaunchField}
                formSize={formSized ? {} : undefined} fields={{ before, size: sizeCells, image: imageCells, location: locationCells, after }}
                onChange={(dimension, id) => editDraft(current => current ? chooseDimension(current, dimension, id) : current)} />
                : <ManagedFlowFields cells={[...before, ...imageCells, ...locationCells, ...after]} />}
            {accountAcquire && !signInNeedsMachine ? <ManagedFlowFactLine testID="managed-config.flow.no-controller" text={createsFromSavedPreset
                ? t('managedOneOff.noMachineNeededHome', { home: resolveHomeSentenceLabel(getServerProfileById(props.serverId), props.serverId), provider: title }) : billedAccount
                ? t('managedOneOff.noMachineNeeded', { account: billedAccount, provider: title })
                : t('managedOneOff.noMachineNeededYours', { provider: title })} /> : null}
            {leftToItsPerson && !signInNeedsMachine ? <ManagedFlowFactLine testID="managed-config.flow.starts-from-your-devices"
                text={`${t((keepPolicy ?? defaultPolicy)?.retention.kind === 'until-delete' ? 'managedOneOff.neverStoppedForYou' : 'managedOneOff.neverDeletedForYou')} ${t('managedOneOff.restartsFromYourDevices')}`} /> : null}
            {nothingToConfigure ? null : <>
            <ManagedFlowMoreSettings testID="managed-config.flow.more" hint={moreHint} open={flowMoreOpen || advancedNeedsYou} onToggle={setFlowMoreOpen}>
                <View style={flowStyles.fields}>
                {/* The step's own grammar (lab o-2more): fields in pairs, switches as lines, facts label over value. */}
                <ManagedFlowFields cells={[<ManagedFlowNameField key="name" value={draft.name} disabled={busy}
                    onChange={name => editDraft(current => current ? { ...current, name } : current)} />,
                    keep ? <ManagedMachineKeepControl key="keep" {...keep} presentation="flow" testID="managed-config.flow.keep" /> : null,
                    ...advancedFields.map(field => flowLaunchField(field))]} />
                {keep ? <ManagedMachineKeepWake {...keep} presentation="flow" testID="managed-config.flow.keep" /> : null}
                {canPrewarm ? <ManagedFlowSwitchLine testID="managed-config.prewarm" label={t('managedMachines.prewarm.title')}
                    description={t('managedMachines.prewarm.description', { provider: title })} value={prewarm} onChange={changePrewarm} disabled={!mayCreate} /> : null}
                </View>
                {identityFact ? <FactStrip layout="columns" testID="managed-config.flow.facts"
                    facts={[{ key: 'identity', testID: 'managed-config.identity.runs-as', ...identityFact }, ...agentFacts]} />
                    : <>
                        {draft.enrollmentIdentity ? <ManagedEnrollmentIdentitySection testID="managed-config"
                            identity={draft.enrollmentIdentity} computer={controllerSentence} disabled={busy}
                            declared={identityDeclared}
                            onChange={next => editDraft(current => current ? { ...current, enrollmentIdentity: next } : current)} /> : null}
                        {agentFacts.length ? <FactStrip layout="columns" testID="managed-config.flow.facts" facts={agentFacts} /> : null}
                    </>}
            </ManagedFlowMoreSettings>
            {/* Checked, the hint names the preset it saves, under the name the step gives the machine (lab o-2more). */}
            {props.presetId ? null : <ManagedFlowCheckbox testID="managed-config.flow.save-preset" label={t('managedOneOff.savePreset')}
                hint={flowSavesPreset && draft.name.trim() ? t('managedOneOff.savePresetHintChecked', { name: draft.name.trim() }) : t('managedOneOff.savePresetHint')}
                checked={flowSavesPreset} onChange={setFlowSavesPreset} disabled={busy} />}
            {cloudRunsAccount && activeBinding ? <MachinePresetCloudRunsSection testID="managed-config.cloudRuns" presentation="flow" lifetime={activeBinding}
                account={cloudRunsAccount} value={cloudRunsAsked === null ? savedCloudRuns : null} disabled={busy} accountName={cloudRunsAccountName} atSave={cloudRunsAtSave} onUseToken={useTokenForCloudRuns} /> : null}
            {mayCreateFromSavedPreset && beyondPreset ? <ManagedFlowFactLine testID="managed-config.flow.without-preset"
                text={t('managedOneOff.createdWithoutPreset')} /> : null}
            </>}
            {ownSetupNote ? <ManagedFlowFactLine testID="managed-config.own-setup" text={ownSetupNote} /> : null}
            {/* A failure stands under the fields, above the footer, on the step's own edge (lab o-fail); the footer keeps its actions. */}
            {errorContent}
        </>;
    })() : null;
    return <ManagedMachineConfigurator title={pageTitle} description={props.presetOnly ? (props.presetId ? t('machinePresets.futureOnly')
        : props.presetFor === 'isolation' ? t('machineDetailPage.isolation.add.newPresetDetail', { provider: title }) : t('machinePresets.empty'))
        // A preset fixes the launch: the page says whose choices these are instead of asking to pick them.
        : presetLocked && preset ? t('managedMachines.config.presetDescription', { preset: preset.name })
        : compact ? undefined : t(hasDimensionChoices ? 'managedMachines.config.description' : 'managedMachines.config.descriptionForm')} mark={mark}
        actions={props.flowHeading ? undefined : pageChip}
        blocker={needsApp ? { kind: 'needsApp', title: t('managedMachines.add.status.needsApp'),
            reason: t('managedMachines.add.handoff.body', { provider: title }),
            action: { label: t('managedMachines.add.action.getTheApp'), onPress: () => showManagedGetTheAppModal(title) } } : undefined}
        compact={compact} testID="managed-config" receipt={receipt} sheetFooter={props.sheetFooter} flowStep={!!props.flowHeading} summary={{ value: summaryValue,
            unit: summaryCost?.unit ?? '',
            spec: (props.presetOnly ? saveUnavailableReason : creationUnavailableReason) ?? summarySpec }}>
        {approval.approvalId ? <ManagedConfigurationApprovalNotice approvalId={approval.approvalId} serverId={props.serverId} /> : null}
        {creationDisabledNotice}
        {!setupInputsValid ? <SurfaceStateCard testID="managed-config.recipe-inputs" kind="warning" size="line"
            title={t('machinePresets.setup.recipeInputsInvalid')} reason={t('managedMachines.creationReview.inputsHelp')}
            action={{ label: t('machinePresets.editSetup'), onPress: editSetupInputs }} /> : null}
        {/* The reason Create is off, as the preset's own page gives it. */}
        {!props.presetOnly && preset?.archivedAt !== undefined ? <AttentionBanner testID="managed-config.preset-archived" tone="neutral" title={t('machinePresets.archived')} /> : null}
        {/* A failure leads the form column, where the choices would be: below a long page it would sit out of sight on a phone.
            A flow step says it under its fields instead (lab o-fail). */}
        {asksForMachine ? changedPresetNotice : flowStepBody ? null : errorNotice}
        {props.startFromPending ? <ItemGroup surface="none"><SurfaceStateCard kind="loading" size="line" testID="managed-config.start-from-pending"
            title={t('managedMachines.options.loading', { provider: title })} /></ItemGroup> : flowStepBody ?? <>
        {startFromSection}
        {draft && credentialPurposes?.length ? <ItemGroup title={t('managedMachines.receipt.account')}
            description={!requiredCredentialPurposes?.length ? t('common.optional') : credentialsReady ? undefined
                : credentialReason}>
            {/* At the rows' inset, as the launch fields are: a field flush with the sheet's edge reads as outside it. */}
            {credentialFields.length ? <SectionContentRow><ActionInputFields fields={credentialFields} input={credentialInput}
                editable={!!catalogProvisioner && catalogPlacementAvailable && !busy && (!preset || props.presetOnly === true)} busy={busy}
                resolveFieldOptions={credentialFieldOptions} resolveFieldTestID={field => `managed-config.credential:${credentialPurposes?.[Number(field.path)]?.purpose.purpose}`}
                getChipAccessibilityLabel={({ option }) => credentialPresentations[`credential-choice:${actionInputOptionValueKey(option.value)}`]?.accessibilityLabel}
                onPatch={patchCredentials} /></SectionContentRow> : null}
            {/* A preset may be saved without an account; the section still leads to the first one it asks for. */}
            {(!props.presetOnly || !credentialFields.length) && credentialPurposes?.map(({ purpose }) => <Item key={qualifiedPurposeKey(purpose)}
                // With an account chosen above, this opens the same sheet to pick or add another one: never "Reconnect"
                // beside an account that was just connected (DESIGN-ACCEPT-OWNED-1202 §3 Vercel c).
                testID={`managed-config.connect:${purpose.purpose}`} title={t(credentialSelections.some(entry =>
                    'account' in entry && qualifiedPurposeKey(entry.purpose) === qualifiedPurposeKey(purpose)) ? 'connectedServicesPool.useAnotherAccount' : 'managedMachines.add.action.connect')}
                subtitle={purposeAccountTitle(purpose.purpose)}
                // It opens the Connect sheet: the service's own mark, or Connect's plug while the service is not named.
                icon={purposeService(purpose.purpose) ? <ConnectedServiceMark legacyServiceId={null}
                    service={purposeService(purpose.purpose)!} size="card" /> : <Icon name="plug" />}
                disabled={!catalogPlacementAvailable || !catalogProvisioner || busy || !!preset && !props.presetOnly}
                onPress={() => { void openAccountSetup(purpose.purpose); }} />)}
        </ItemGroup> : null}
        {draft && showLaunchFields && primaryFields.length ? <ItemGroup title={t(hasDimensionChoices ? 'managedMachines.detail.launchTitle' : 'managedMachines.config.launchForm')}>
            {launchForm(primaryFields, true)}
        </ItemGroup> : null}
        {draft && (retainedChoice || choiceState || repairs.length || repairFailure) ? <ItemGroup title={retainedChoice ? t('managedMachines.config.otherChoices') : undefined}>
            {retainedChoice ? <Item testID="managed-config.retained-choice" mode="info" title={localized(provisioner.contribution.pluginId, retainedChoice.title)}
                subtitle={t('managedMachines.options.unavailable')} selected showChevron={false} /> : null}
            {choiceState}
            {repairFailure && isRepairTargetCurrent(repairFailure.target) ? <ManagedProvisionerRepairFailureNotice failure={repairFailure.outcome} testID="managed-config.repairFailure" /> : null}
            {repairs}
        </ItemGroup> : null}
        {/* Drawn once the form is known: before that a form-sized host's one size echo would show and then be replaced. */}
        {draft && (!props.presetOnly || presetReads && draft.options) && !choicesBlocked && !launchPresentationPending ? <ManagedConfiguratorNativeChoices serverId={props.serverId} draft={draft} localized={localized} compact={compact} computer={controllerSentence} disabled={!catalogProvisioner || !catalogController && !accountAcquire && !presetReads || busy || !!preset && !props.presetOnly}
            billing={selectedCapabilities!.billing}
            incomplete={!!missingLaunchField}
            formSize={formSized ? { editor: showLaunchFields && sizeFields.length ? launchForm(sizeFields, formFields.length === 0) : undefined } : undefined}
            onChange={(dimension, id) => editDraft(current => current ? chooseDimension(current, dimension, id) : current)} /> : null}
        {draft && showLaunchFields && advancedFields.length ? <ItemGroup header="none">
            <ExpandableItem testID="managed-config.advanced" expanded={advancedOpen || advancedNeedsYou}
                onExpandedChange={setAdvancedOpen} showDivider={false}
                header={({ headerProps }) => <Item {...(headerProps as Readonly<Record<string, unknown>>)}
                    testID="managed-config.advanced.header" title={t('managedMachines.config.advanced')} subtitle={advancedSummary || undefined} />}>
                {advancedOpen || advancedNeedsYou ? launchForm(advancedFields, primaryFields.length === 0) : null}
            </ExpandableItem>
        </ItemGroup> : null}
        {/* How Happier runs on the machine it creates: reviewed after the choices the page leads with, edited only through the draft. */}
        {draft && !props.presetOnly && draft.enrollmentIdentity ? <ManagedEnrollmentIdentitySection testID="managed-config"
            identity={draft.enrollmentIdentity} computer={controllerSentence} disabled={busy}
            declared={draft.enrollmentIdentityDefaulted ? managedConfiguratorEnrollmentDefault(draft) : undefined}
            onChange={next => editDraft(current => current ? { ...current, enrollmentIdentity: next } : current)} /> : null}
        {/* Who can use it comes right after what it is: for a Team admin it's the next decision (lab m-presets). */}
        {draft && props.presetOnly && !workflowPreset && props.presetFor !== 'isolation' ? <ItemGroup title={t('machinePresets.audience')}>
            <ManagedFieldRow testID="managed-config.audience" row={{ title: t('machinePresets.canUse'),
                choices: [{ id: '', title: t('machinePresets.ownerPersonal') },
                    ...teams.rows.filter(row => row.team.capabilities.manageSettings).map(row => ({ id: row.team.id, title: row.team.name })),
                    ...(teams.hasMore ? [{ id: MORE_TEAMS, title: t('machinePresets.moreTeams') }] : [])],
                value: teamId, disabled: !!preset || busy || teams.stale,
                onChange: id => {
                    if (id === MORE_TEAMS) { teams.loadMore(); return; }
                    presetEdited.current = true;
                    setTeamId(id);
                    // A Team preset needs a machine: it takes the one the section then shows.
                    if (id && homeManages) editDraft(current => current ? { ...current, controller: scope.controller } : current);
                } }} />
        </ItemGroup> : null}
        {draft && props.presetOnly && !accountAcquire ? <ManagedPresetControllerSection serverId={props.serverId} controllerPoolId={draft.controllerPoolId}
            allowPool={pooledDraft || provisioner?.acquireExecutionTarget === 'daemon'}
            disabled={busy || !teamWritable} exactController={scope.chip}
            {...(offersHome ? { home: { name: homeName, controller: draft.controller,
                onChange: controller => editDraft(current => current ? { ...current, controller: controller ?? undefined, controllerPoolId: undefined } : current) } } : {})}
            onChange={controllerPoolId => editDraft(current => current ? {
                ...current, controllerPoolId, controller: controllerPoolId === undefined ? scope.controller : undefined,
            } : current)} /> : null}
        {/* Setup belongs to a preset revision; a one-off Create never runs it, so only the preset editor offers it. */}
        {draft && props.presetOnly ? <MachineSetupSection testID="managed-config.setup" setup={draft.setup} name={draft.name}
            editable={!!catalogProvisioner && catalogPlacementAvailable && !busy} scope={activeBinding?.scope ?? null}
            onChange={setup => editDraft(current => current ? { ...current, setup } : current)} /> : null}
        {workflowPreset?.renderEndEffect?.({ value: runEndEffect, onChange: setWorkflowEffect, disabled: busy, effects: runEndEffects,
            stopMeans: describeArchiveChoiceConsequence('stop', endBilling), costs: endBilling.location !== 'local' })}
        {/* The saved preset's Prepare ahead section; a provider charge is said only where the receipt bills (L12 A-1). */}
        {draft && props.presetOnly && !workflowPreset && catalogProvisioner?.descriptor.preparation ? <ItemGroup testID="managed-config.prepare"
            title={t('machinePresets.prepareSection')}
            description={t(receipt.cost?.kind === 'local' ? 'machinePresets.prepareSectionHelpLocal' : 'machinePresets.prepareSectionHelp')}>
            <Item testID="managed-config.prepare.row" title={t('machinePresets.prepareKeep')} subtitle={isLimaPreparedDefaultV1(catalogProvisioner.contribution)
                    ? t('machinePresets.prepareLimaKeepHelp') : t('machinePresets.prepareKeepHelp')}
                subtitleLines={0} showChevron={false}
                rightElement={<Switch testID="managed-config.prepare.switch" accessibilityLabel={t('machinePresets.prepareKeep')}
                    value={readManagedMachinePresetPreparationPreferenceV1(catalogProvisioner.contribution, draft.preparation, catalogProvisioner.descriptor.preparation)?.enabled === true} disabled={busy || !teamWritable}
                    onValueChange={enabled => editDraft(current => current ? { ...current, preparation: { ...current.preparation, enabled } } : current)} />} />
        </ItemGroup> : null}
        {cloudRunsAccount && activeBinding ? <MachinePresetCloudRunsSection testID="managed-config.cloudRuns" lifetime={activeBinding}
            account={cloudRunsAccount} value={cloudRunsAsked === null ? savedCloudRuns : null} disabled={busy} accountName={cloudRunsAccountName} atSave={cloudRunsAtSave} onUseToken={useTokenForCloudRuns} /> : null}
        {draft && props.presetOnly && props.presetFor !== 'isolation' ? <ItemGroup title={t('machinePresets.runningAtOnce')} description={receipt.cost?.kind === 'local' ? undefined : t('machinePresets.limitHelp')}>
            <ManagedFieldRow testID="managed-config.limit" row={managedPresetLimitRow({ limit, disabled: busy,
                onChange: next => {
                    if (activeBinding?.isCurrent()) {
                        presetEdited.current = true;
                        setLimit(next);
                    }
                } })} />
        </ItemGroup> : null}
        {prewarmControl(mayCreate)}
        {ownSetupNote ? <ItemGroup surface="none"><SectionContentRow><ManagedFlowFactLine testID="managed-config.own-setup" text={ownSetupNote} /></SectionContentRow></ItemGroup> : null}
        {saved && !props.presetOnly ? <SurfaceStateCard testID="managed-config.saved" kind="success" size="line" title={t('machinePresets.saved', { name: saved.name })}
            action={{ label: t('machinePresets.openPreset'), onPress: () => router.push(`/settings/machines/presets/${encodeURIComponent(saved.id)}?serverId=${encodeURIComponent(saved.serverId)}` as never) }} /> : null}
        </>}
    </ManagedMachineConfigurator>;
}

/** The labelled dimensions consume the shared selection projection through the draft owner. */
function ManagedConfiguratorNativeChoices(props: Readonly<{
    serverId: string;
    draft: ManagedConfiguratorDraft;
    billing: ManagedConfiguratorDraft['provisioner']['descriptor']['billing'];
    localized: ReturnType<typeof useManagedProvisionerPresentation>['localized'];
    compact: boolean; disabled: boolean;
    /** Pending form metadata or a blank required field is not a refusal of a native choice. */
    incomplete: boolean;
    /** The computer a local VM shares, named in its size section. */
    computer: string;
    /**
     * The host sizes itself from its own form. With an `editor` (the fields its size row assigns) that form is
     * the Size section's one control; without one the form above already holds it. Either way no echo table.
     */
    formSize?: Readonly<{ editor?: React.ReactNode }>;
    /**
     * A flow step (lab o-2): every choice is a field, laid out in pairs after `before` (Account, the launch fields) and
     * before `after` (Managed from). `size` is the form-sized host's own size fields, standing for the Size choice;
     * `image` and `location` are the form fields a one-row echo stands for, drawn in place of that choice.
     */
    fields?: Readonly<{ before: readonly React.ReactNode[]; size: readonly React.ReactNode[]; after: readonly React.ReactNode[];
        image?: readonly React.ReactNode[]; location?: readonly React.ReactNode[] }>;
    onChange: (dimension: 'size' | 'image' | 'location' | 'network', id: string) => void;
}>) {
    const { draft, billing } = props;
    const pluginId = draft.provisioner.contribution.pluginId;
    const selected = managedConfiguratorDimensionSelection(draft);
    // While a read is running, the last answer stands: a row is only gone once a settled read lacks it.
    const settled = draft.optionStatus !== 'loading';
    // A choice says why it can't be picked: never offered here (this computer can't run it, or the provider
    // doesn't offer it), or only not with the other picks. A locked choice (a preset's, or while Create runs) is
    // still the chosen one: being fixed is not being gone.
    const notHere = billing.location === 'local'
        ? t('managedMachines.options.unavailableOn', { computer: props.computer })
        : t('managedMachines.options.notOffered', { provider: props.localized(pluginId, draft.provisioner.descriptor.title) });
    const unavailable = (available: boolean, selectable: boolean, invalidLaunch: boolean | undefined,
        reason: ReturnType<typeof managedConfiguratorDimensionChoices>[number]['unavailableReason']) => {
        if (available || !settled || props.incomplete && invalidLaunch && !reason) return undefined;
        if (reason) return reason.fieldPath ? undefined : props.localized(pluginId, reason.status);
        return selectable ? t('managedMachines.options.unavailableWithChoices') : notHere;
    };
    const sizeChoices = managedConfiguratorDimensionChoices(draft, 'size');
    const sizes = sizeChoices.flatMap(({ choice, available, selectable, invalidLaunch, unavailableReason, recommendedMemoryBytes }) => {
        const size = choice.nativeFacts?.size;
        if (!size) return [];
        const hourly = choice.prices?.find(price => price.unit === 'hour');
        const monthly = choice.prices?.find(price => price.unit === 'month');
        return [{ id: choice.id, name: props.localized(pluginId, choice.title), cpu: size.cpuCores === undefined ? '' : String(size.cpuCores),
            memory: size.memoryBytes === undefined ? '' : formatManagedSizeBytes(size.memoryBytes), disk: size.diskBytes === undefined ? '' : formatManagedSizeBytes(size.diskBytes),
            spec: props.localized(pluginId, size.title), ...(hourly ? { hourly: formatProviderAmount(hourly) } : {}),
            ...(monthly ? { monthly: formatProviderAmount(monthly) } : {}),
            headroom: billing.location === 'local' ? describeLocalHeadroom(size, draft.check?.localResources) : undefined,
            warning: recommendedMemoryBytes === undefined ? undefined : t('managedMachines.config.lowMemoryWarning', {
                memory: formatManagedSizeBytes(recommendedMemoryBytes),
            }),
            unavailableReason: unavailable(available, selectable, invalidLaunch, unavailableReason), selectable: selectable && !props.disabled }];
    });
    const imageChoices = managedConfiguratorDimensionChoices(draft, 'image');
    const previews = useManagedImagePreviews({ serverId: props.serverId, controllerMachineId: draft.controller?.machineId ?? null,
        pluginId, occurrenceId: draft.provisioner.occurrenceId,
        requests: imageChoices.flatMap(({ choice }) => {
            const image = choice.nativeFacts?.image;
            return image?.preview ? [{ imageId: image.id, resource: image.preview.resource }] : [];
        }) });
    const images = imageChoices.flatMap(({ choice, available, selectable, invalidLaunch, unavailableReason }) => {
        const image = choice.nativeFacts?.image;
        const preview = image ? previews.get(image.id) : undefined;
        return image ? [{ id: choice.id, name: props.localized(pluginId, choice.title),
            ...(preview ? { preview: <ManagedImagePreview source={preview}
                accessibilityLabel={image.preview?.accessibilityLabel ? props.localized(pluginId, image.preview.accessibilityLabel) : undefined} /> } : {}),
            description: unavailable(available, selectable, invalidLaunch, unavailableReason) ?? (image.description ? props.localized(pluginId, image.description) : ''), unavailableReason: unavailable(available, selectable, invalidLaunch, unavailableReason),
            selectable: selectable && !props.disabled }] : [];
    });
    const locations = managedConfiguratorDimensionChoices(draft, 'location').flatMap(({ choice, available, selectable, invalidLaunch, unavailableReason }) => {
        const location = choice.nativeFacts?.location;
        // The country comes only from the provider's own ISO code, named in the reader's language.
        return location ? [{ id: choice.id, city: props.localized(pluginId, choice.title), countryCode: location.countryCode,
            country: countryName(location.countryCode, getPreferredLanguage()), unavailableReason: unavailable(available, selectable, invalidLaunch, unavailableReason), selectable: selectable && !props.disabled }] : [];
    });
    const networks = managedConfiguratorDimensionChoices(draft, 'network').flatMap(({ choice, available, selectable, invalidLaunch, unavailableReason }) => {
        const network = choice.nativeFacts?.network;
        return network ? [{ id: choice.id, name: props.localized(pluginId, choice.title), unavailableReason: unavailable(available, selectable, invalidLaunch, unavailableReason),
            selectable: selectable && !props.disabled }] : [];
    });
    const firstPrice = sizeChoices.flatMap(({ choice }) => choice.prices ?? [])[0];
    // The section says where the prices come from and when they bill, or, locally, whose share it is.
    const sizeDescription = billing.location === 'local' ? t('managedMachines.config.localSizeDescription', { computer: props.computer })
        // A price's `source` is the provider's evidence reference (an API URL), not a name to show.
        // Without a price the receipt already says it is unavailable and who bills: the section says only when it bills.
        : [firstPrice ? t('managedMachines.config.pricesChecked', { provider: props.localized(pluginId, draft.provisioner.descriptor.title),
            time: formatAsOfTime(firstPrice.observedAt) }) : null,
            billing.stoppedBilling === 'billed' ? t('managedMachines.config.billedWhileExists')
                : billing.stoppedBilling === 'not-billed' ? t('managedMachines.config.billedWhileRunning')
                    : t('managedRetention.consequence.stopUnknown', { provider: props.localized(pluginId, draft.provisioner.descriptor.title) })]
            .filter((part): part is string => part !== null).join(' ') || undefined;
    // The echoed size can still be refused (a value the provider can't run): its reason stays under the form.
    const formSizeRefusal = !props.disabled && sizes.length === 1 ? sizes[0]!.unavailableReason : undefined;
    const formSizeWarning = sizes.length === 1 ? sizes[0]!.warning : undefined;
    const sizeSection = props.formSize ? (props.formSize.editor ? <ItemGroup testID="managed-config.size" title={t('managedMachines.config.size')} description={sizeDescription}>
        {props.formSize.editor}
        {formSizeRefusal ? <SurfaceStateCard kind="warning" size="line" title={formSizeRefusal} testID="managed-config.size-refused" /> : null}
        {formSizeWarning ? <SurfaceStateCard kind="warning" size="line" title={formSizeWarning} testID="managed-config.size-warning" /> : null}
    </ItemGroup> : null)
        : sizes.length ? <ItemGroup title={t('managedMachines.config.size')} description={sizeDescription}><ManagedSizeTable sizes={sizes} value={selected.size ?? null}
        headroomTitle={billing.location === 'local' ? t('managedMachines.config.headroom', { computer: props.computer }) : undefined}
        onChange={id => props.onChange('size', id)} compact={props.compact} testID="managed-config.sizes" /></ItemGroup> : null;
    const imageSection = images.length ? <ItemGroup title={t('managedMachines.config.image')} description={t('managedMachines.config.imageDescription')}>
        <ManagedImageTiles images={images} value={selected.image ?? null} onChange={id => props.onChange('image', id)} testID="managed-config.images" /></ItemGroup> : null;
    // A local VM is chosen by what it runs (macOS or a Linux desktop) before its share of this computer;
    // a cloud machine by its size first (lab m-config L vs A).
    const local = billing.location === 'local';
    if (props.fields) {
        const chosenSize = sizes.find(size => size.id === selected.size);
        const sizeCells = props.formSize ? props.fields.size : sizes.length ? [<ManagedFlowChoice key="size" testID="managed-config.flow.size"
            label={t('managedMachines.config.size')} value={selected.size ?? undefined} disabled={props.disabled}
            fact={chosenSize?.spec && chosenSize.spec !== chosenSize.name ? chosenSize.spec : undefined}
            options={sizes.map(size => ({ value: size.id, label: size.name, disabled: !size.selectable,
                description: [size.spec !== size.name ? size.spec : null, size.hourly ?? size.monthly ?? null, size.unavailableReason ?? null]
                    .filter((part): part is string => !!part).join(' · ') || undefined }))}
            onChange={id => props.onChange('size', id)} />] : [];
        const imageCells = props.fields.image?.length ? props.fields.image : images.length ? [<ManagedFlowChoice key="image" testID="managed-config.flow.image" label={t('managedMachines.config.image')}
            value={selected.image ?? undefined} disabled={props.disabled}
            options={images.map(image => ({ value: image.id, label: image.name, description: image.description || undefined, disabled: !image.selectable }))}
            onChange={id => props.onChange('image', id)} />] : [];
        const locationCells = props.fields.location?.length ? props.fields.location : locations.length ? [<ManagedFlowChoice key="location" testID="managed-config.flow.location" label={t('managedMachines.config.location')}
            value={selected.location ?? undefined} disabled={props.disabled} glyph="globe"
            options={locations.map(location => ({ value: location.id, label: location.city, description: location.unavailableReason ?? location.country, disabled: !location.selectable }))}
            onChange={id => props.onChange('location', id)} />] : [];
        const networkCells = networks.length > 1 ? [<ManagedFlowChoice key="network" testID="managed-config.flow.network" label={t('managedMachines.config.network')}
            value={selected.network ?? undefined} disabled={props.disabled}
            options={networks.map(network => ({ value: network.id, label: network.name, description: network.unavailableReason, disabled: !network.selectable }))}
            onChange={id => props.onChange('network', id)} />] : [];
        return <>
            <ManagedFlowFields cells={[...props.fields.before, ...(local ? [...imageCells, ...sizeCells] : [...sizeCells, ...imageCells]),
                ...locationCells, ...networkCells, ...props.fields.after]} />
            {formSizeRefusal ? <SurfaceStateCard kind="warning" size="line" title={formSizeRefusal} testID="managed-config.size-refused" /> : null}
            {formSizeWarning ? <SurfaceStateCard kind="warning" size="line" title={formSizeWarning} testID="managed-config.size-warning" /> : null}
        </>;
    }
    return <>
        {local ? imageSection : sizeSection}
        {local ? sizeSection : imageSection}
        {locations.length ? <ManagedLocationGroup locations={locations} value={selected.location ?? null} title={t('managedMachines.config.location')}
            description={local ? t('managedMachines.config.localLocationDescription', { computer: props.computer }) : t('managedMachines.config.locationDescription')}
            onChange={id => props.onChange('location', id)} testID="managed-config.locations" /> : null}
        {networks.length > 1 ? <ManagedNetworkGroup networks={networks} value={selected.network ?? null} title={t('managedMachines.config.network')}
            description={t('managedMachines.config.networkDescription')} onChange={id => props.onChange('network', id)} testID="managed-config.networks" /> : null}
    </>;
}

/**
 * A flow step's fields: two short ones share a line (`HappierFieldRow`); an odd one, or a field that explains itself
 * ({@link ManagedFlowWideField}), takes the line (lab o-2 / o-2more).
 */
function ManagedFlowFields(props: Readonly<{ cells: readonly React.ReactNode[] }>) {
    const cells = props.cells.filter(cell => cell !== null && cell !== undefined && cell !== false);
    const rows: React.ReactNode[] = [];
    let pending: React.ReactNode = null;
    // A field with no partner takes the whole line, its box spanning it, rather than a desktop select's width
    // (REREVIEW-E-1208 #9).
    const line = (cell: React.ReactNode) => <View key={rows.length}>
        <HappierPageRowFieldLayoutContext.Provider value={FLOW_LINE_FIELD_LAYOUT}>{cell}</HappierPageRowFieldLayoutContext.Provider>
    </View>;
    const flush = () => { if (pending !== null) rows.push(line(pending)); pending = null; };
    for (const cell of cells) {
        if (React.isValidElement(cell) && cell.type === ManagedFlowWideField) { flush(); rows.push(line(cell)); }
        else if (pending === null) pending = cell;
        else { rows.push(<HappierFieldRow key={rows.length}>{[pending, cell]}</HappierFieldRow>); pending = null; }
    }
    flush();
    return rows.length ? <View style={flowStyles.fields}>{rows}</View> : null;
}

/** A flow field that has a line to itself: its box spans the line, as a stacked field's does. */
const FLOW_LINE_FIELD_LAYOUT: HappierPageRowFieldLayout = Object.freeze({ maxWidthPx: null, stacked: true });

/** A field with a description to read before its box: it takes its own line rather than half of one. */
function ManagedFlowWideField(props: Readonly<{ children: React.ReactNode }>) {
    return <>{props.children}</>;
}

function ManagedFlowField(props: Readonly<{ label: string; testID?: string; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return <HappierField label={props.label} theme={pluginTheme} testID={props.testID}>{props.children}</HappierField>;
}

/** A provider choice (size, image, place) as a field that opens its menu; the chosen row's spec is the field's fact. */
function ManagedFlowChoice(props: Readonly<{
    label: string; testID: string; value: string | undefined; disabled?: boolean; fact?: string;
    glyph?: React.ComponentProps<typeof Icon>['name'];
    options: readonly Readonly<{ value: string; label: string; description?: string; disabled?: boolean }>[];
    onChange: (id: string) => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return <HappierField label={props.label} theme={pluginTheme} testID={props.testID}>
        <HappierChoiceField label={props.label} theme={pluginTheme} value={props.value} options={props.options} disabled={props.disabled}
            {...(props.fact ? { fact: { text: props.fact } } : {})}
            {...(props.glyph ? { leading: <Icon name={props.glyph} size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> } : {})}
            onChange={value => { if (typeof value === 'string') props.onChange(value); }} />
    </HappierField>;
}

/** No account yet: the Account field says what it needs and leads there (lab o-2none). */
function ManagedFlowConnectAccount(props: Readonly<{
    provider: string; mark?: React.ReactNode; disabled: boolean; onConnect: () => void; testID: string;
    /** `provider` names one of several accounts the kind draws on, not the kind itself. */
    accountKind?: boolean;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return <ManagedFlowField label={props.accountKind ? props.provider : t('managedMachines.config.account')}>
        <HappierInlineStateRow theme={pluginTheme} placement="card" testID={props.testID} leading={props.mark}
            title={t('managedOneOff.connectFirst', { provider: props.provider })}
            subtitle={props.accountKind ? t('managedOneOff.connectFirstAccountHint') : t('managedOneOff.connectFirstHint', { provider: props.provider })}
            action={{ label: t('managedOneOff.connectProvider', { provider: props.provider }), onPress: props.onConnect,
                disabled: props.disabled, variant: 'primary' }} />
    </ManagedFlowField>;
}

/**
 * "Managed from" when none of your machines can run the kind: the field says so in the Account field's card (lab
 * o-2none's grammar) and its one action is Connect a machine (REREVIEW-E-1208 #3).
 */
function ManagedFlowNeedsMachine(props: Readonly<{ provider: string; onConnect: () => void }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return <ManagedFlowField label={t('managedMachines.config.managedFrom')}>
        <HappierInlineStateRow theme={pluginTheme} placement="card" testID="managed-config.flow.needs-machine"
            leading={<Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            title={t('managedOneOff.needsMachine', { provider: props.provider })}
            subtitle={t('managedOneOff.needsMachineReason')}
            action={{ label: t('managedOneOff.connectMachine'), onPress: props.onConnect, variant: 'primary' }} />
    </ManagedFlowField>;
}

/** One quiet fact under the fields (lab o-2 "No machine needed: …"). */
function ManagedFlowFactLine(props: Readonly<{ text: string; testID: string; glyph?: 'info' | 'lock' }>) {
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={flowStyles.fact}>
        <Icon name={props.glyph ?? 'info'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        <Text variant="meta" style={[flowStyles.factText, { color: theme.colors.text.secondary }]}>{props.text}</Text>
    </View>;
}

/** What has a default, one press away: the caret, "More settings" and what it holds while closed (lab o-2 / o-2more). */
function ManagedFlowMoreSettings(props: Readonly<{ hint?: string; open: boolean; onToggle: (open: boolean) => void; testID: string; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const compact = useViewportClass() === 'compact';
    useGiveBackModalCardHeightOnClose(props.open);
    return <View>
        <HappierPressable testID={props.testID} accessibilityRole="button" expanded={props.open}
            accessibilityLabel={t('managedOneOff.moreSettings')} onPress={() => props.onToggle(!props.open)} style={flowStyles.more}>
            <Icon name={props.open ? 'caret-down' : 'caret-right'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
            <Text variant="label" style={[flowStyles.moreTitle, { color: theme.colors.text.primary }]}>{t('managedOneOff.moreSettings')}</Text>
            {!props.open && !compact && props.hint ? <Text variant="meta" numberOfLines={1} style={[flowStyles.hint, { color: theme.colors.text.tertiary }]}>{props.hint}</Text> : null}
        </HappierPressable>
        {props.open ? <View testID={`${props.testID}.body`} style={flowStyles.moreBody}>{props.children}</View> : null}
    </View>;
}

/** The machine's name: a labelled field like every other one on the step (lab o-2more). */
function ManagedFlowNameField(props: Readonly<{ value: string; disabled: boolean; onChange: (name: string) => void }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return <ManagedFlowField label={t('managedOneOff.name')}>
        <HappierTextField label={t('managedOneOff.name')} value={props.value} disabled={props.disabled} monospace theme={pluginTheme}
            autoCapitalize="none" autoCorrect={false} testID="managed-config.flow.name" onChangeText={props.onChange} />
    </ManagedFlowField>;
}

/** "Also save as a preset": a fact the person sets, with what it gives them (lab o-2). */
function ManagedFlowCheckbox(props: Readonly<{ label: string; hint: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void; testID: string }>) {
    const compact = useViewportClass() === 'compact';
    return <View style={flowStyles.checkbox}>
        <CorePluginUiPresentationScope>
            {/* The hint is the control's own: it turns off with the box instead of outweighing it. */}
            <Checkbox testID={props.testID} label={props.label} hint={compact ? undefined : props.hint} checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
        </CorePluginUiPresentationScope>
    </View>;
}

/**
 * "Managed from" (lab o-2mf): Deploy's "Looked after by" field, naming which of the person's machines creates and wakes it.
 */
/** The machine-kind glyph in the plugin UI's icon tokens: a server is the token's `server`. */
const LOOKED_AFTER_BY_MACHINE_GLYPH = { laptop: 'laptop', 'hard-drives': 'server', desktop: 'desktop' } as const;
const readMachinePlatforms = (machines: readonly Machine[]) => JSON.stringify(Object.fromEntries(machines.map(machine =>
    [machine.id, typeof machine.metadata?.platform === 'string' ? machine.metadata.platform : null])));

function ManagedFlowManagedFrom(props: Readonly<{
    serverId: string;
    selection: NonNullable<ReturnType<typeof useManagedControllerScope>['selection']>;
    controllerMachineId: string | undefined;
    disabled: boolean;
}>) {
    // Each machine wears its kind (this computer, a server, another computer) from the one machine-kind glyph owner.
    const platforms = useMachineListForServerSelection(props.serverId, readMachinePlatforms);
    const thisComputer = useThisComputerMachineId();
    const machines = React.useMemo(() => {
        const platformById = JSON.parse(platforms) as Record<string, string | null>;
        return props.selection.candidates.map(candidate => ({ id: candidate.target.machineId,
            name: candidate.displayName, online: candidate.availability === 'online',
            glyph: LOOKED_AFTER_BY_MACHINE_GLYPH[resolveMachineKindGlyph({ isThisComputer: candidate.target.machineId === thisComputer,
                platform: platformById[candidate.target.machineId] ?? null })] }));
    }, [platforms, props.selection.candidates, thisComputer]);
    return <CorePluginUiPresentationScope>
        <LookedAfterByField label={t('managedMachines.config.managedFrom')} testID="managed-config.flow.managed-from"
            offer={ALWAYS_ON_OFFER_UNAVAILABLE} machines={machines} canControlPower purpose="oneOffMachine" disabled={props.disabled}
            value={{ kind: 'machine', machineId: props.controllerMachineId ?? '' }}
            onChange={choice => {
                if (choice.kind !== 'machine') return;
                const candidate = props.selection.candidates.find(entry => entry.target.machineId === choice.machineId);
                if (candidate) props.selection.selectTarget(candidate.target);
            }} />
    </CorePluginUiPresentationScope>;
}

const flowStyles = StyleSheet.create(theme => ({
    fields: { gap: HAPPIER_FIELD_ROW_METRICS.rowGapPx },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    factText: { flexShrink: 1 },
    more: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    moreTitle: { flexShrink: 0 },
    hint: { flexShrink: 1, minWidth: 0 },
    moreBody: { gap: theme.space.s20, marginTop: theme.space.s12 },
    checkbox: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));

function ManagedConfigurationApprovalNotice(props: Readonly<{ approvalId: string; serverId: string }>) {
    const router = useRouter();
    const openApproval = () => router.push(`/inbox/approvals/${encodeURIComponent(props.approvalId)}?serverId=${encodeURIComponent(props.serverId)}` as never);
    useCurrentUiContextLocalCommands([{ key: 'managed-config.approval', title: t('approvals.details'), invoke: openApproval }]);
    return <AttentionBanner testID="managed-config.approval" title={t('approvals.title')} description={t('approvals.status.open')}
        action={{ label: t('approvals.details'), onPress: openApproval }} />;
}
