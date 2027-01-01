import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import type { DeploymentTargetLinkProvisionedResultV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { HostedDeploymentBrokerEntryV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { DeploymentTargetClaimV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentExecutionFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION } from '@happier-dev/protocol/deployments/resolvePublishTargetRecommendation';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1, readCreatedPlatformResourceName, resolvePublishTargetRecommendation, selectDeploymentRuntimeTargetLinkV1, type PublishTargetRecommendationInput } from '@happier-dev/deployments';
import { isSyncedCoreMachineRoleActive } from '@/sync/domains/machines/roles/machineRoles';
import { deploymentRecommendationDescription, deploymentRecommendationReason } from './deploymentRecommendationDescription';
import { projectDeploymentConfigurePreflightV1 } from './deploymentPreflightWarnings';
import * as React from 'react';
import { MachineCreationContinuation, type MachineCreationContinuationDraft } from '@/components/machines/add/MachineCreationContinuation';
import { presentMachineAddSheet } from '@/components/machines/add/presentMachineAddSheet';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ActionConfirmationReviewFacts } from '@/components/approvals/ActionConfirmationReview';
import { DeploymentCreationReviewFacts, type DeploymentCreationReviewPlan } from '@/components/approvals/ApprovalReviewFacts';
import { useInStepActionConfirmation } from '@/components/approvals/useInStepActionConfirmation';
import { describeDeploymentMachineReviewItems, readDeploymentReviewApproval, readDeploymentReviewRailpackSetupMachineId,
  readDeploymentReviewUnsetVariables } from '@/components/approvals/DeploymentReviewApprovalFacts';
import { Modal } from '@/modal';
import { ModalRoutePresentationContext } from '@/modal/context/ModalRoutePresentationContext';
import type { DeploymentEnvironmentTabV1 } from '@happier-dev/deployments';
import { DeploymentPartialProgress } from './DeploymentPartialProgress';
import { isSameDeploymentName } from './DeploymentEnvironmentCollection';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { DeploymentProjectChoiceGroups, type DeploymentProjectChoiceModel } from './DeploymentProjectChoice';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentCopyChoicesV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentCopyV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { DeploymentTemplateV1 } from '@happier-dev/protocol/registries';
import { environmentSecretBindingIdentityV1, projectEnvironmentSecretBindingIdentityV1, readDeploymentImageRegistryHostV1, type DeploymentNewProjectV1, type DeploymentTemplateRefV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { randomUUID } from '@/platform/randomUUID';
import { Platform, View } from 'react-native';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { createHappierNodeOutlet, HappierDecisionBlock, HappierField, HappierFieldRow, HappierInlineStateRow, HappierNodeOutletView, HappierPressable, HappierRadioChoiceList, HappierSectionRule, HappierToggle, type HappierNodeOutlet, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { useConnectedAccountTargetLabel } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { FieldLayout, FieldValue } from '@/components/ui/lists/FieldRow';
import { formatContentDigestPrefix } from '@/utils/formatContentDigestPrefix';
import { ProjectRefSelect } from '@/components/projects/ProjectRefSelect';
import { rememberDeployTargetLastUsed, useDeployTargetLastUsed } from '@/sync/domains/state/deployTargetUiState';
import { DeployMachineGlyph, DeployPlatformAccountValue, DeployWherePlatformFooter, useDeployWhereAccountLines, type DeployWhereChosenAccount } from './DeployWherePlaceFooter';
import { DeploymentSourceMethodChoice } from './DeploymentSourceMethodChoice';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';
import { DeploymentFirstDeployCard, deploymentFirstDeployFooter, type DeploymentFirstDeployFramedHead, type DeploymentFirstDeployPhase } from './DeploymentFirstDeployCard';
import { readDeployReviewNews, type DeployReviewFact } from './deploymentSetupDeployReview';
import { useEnvironmentRecord } from './useEnvironmentName';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { projectSourceRepositoryFacts } from '@/components/projects/sources/projectSourceRepositoryFacts';
import { persistPastedRepositorySource } from '@/components/projects/sources/persistPastedRepositorySource';
import { readProjectSourcesCatalog } from '@/components/projects/sources/projectSourcesCatalog';
import { useProjectSource, useProjectSourceActionExecute } from '@/components/projects/sources/useProjectSources';
import { readProjectSourceRepositoryIdentityV1, type ProjectSourceRepositorySelectorV1, type ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { PLUGINS_APP_ROUTE } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';
import { buildDeploymentEnvironmentHref, SERVICES_ROUTE } from './deploymentNavigation';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { AttentionBanner, type AttentionBannerAction } from '@/components/ui/lists/AttentionBanner';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { DeploymentNativeBackupCapturePicker } from './DeploymentNativeBackupCapturePicker';
import { DeploymentCopyRestoreContinuation } from './DeploymentCopyRestoreContinuation';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem, type SegmentedChoiceOption } from '@/components/ui/lists/SegmentedChoiceItem';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { inlineAddDraftKey, INLINE_ADD_SUGGESTED_NAME, openInlineAddDraft } from './inlineAddDraft';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { type DeploymentCopyBackupRequest, deploymentCopyLatestBackupServices, deploymentCopyRestoreDatabases } from './deploymentRestore';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { useMachineListForServer } from '@/sync/store/hooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useActiveHomeAlwaysOnOffer, useAlwaysOnLookAfter } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { DisclosureLine, RequesterDisclosureLine } from '@/components/machines/managed/RequesterDisclosure';
import { useMachinePowerProvider } from '@/components/settings/machines/managed/machinePowerProvider';
import { LookedAfterByField } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { describeMachinePresenceLine } from '@/utils/sessions/machinePresenceLine';
import { resolveMachinePresence } from '@/sync/domains/machines/reachability/machinePresence';
import { resolveMachineShareRefusalCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { presentSavedSecretReferencePicker } from '@/components/ui/forms/valueRefs/presentSavedSecretReferencePicker';
import type { SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DeploymentImageResolutionFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { deploymentActionRefusalRemedy, deploymentDefinitionLabel, hostedDeploymentReview, privateDeploymentReview, readHostedDeploymentTarget, readDeploymentRefusalRecovery } from './deploymentPresentation';
import { DeploymentMachinesEmpty } from './DeploymentMachinesEmpty';
import { DeploymentSharedMachineStop, useSharedMachineStops } from './DeploymentSharedMachineStop';
import type { DeploymentNewDefinitionKind } from './deploymentNavigation';
import { openDeploymentFolderWorkspace, openDeploymentSourceCheckoutAfterRefusal, prepareDeploymentSourceCheckout } from './prepareDeploymentSourceCheckout';
import { DEFAULT_COMPOSE_PATH, readMissingComposeFileText } from './deploymentRailpackRecovery';
import { findWizardEnvironment, readWizardEnvironment, type WizardEnvironmentMatch } from './findWizardEnvironment';
import { readLoadedProjectEnvironmentCollection } from './useDeploymentProject';
import type { DeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { leafFolderName } from '@/utils/path/pathUtils';
import { useDeploymentFolderCompose } from './useDeploymentFolderCompose';
import { DeploymentPreparationEntry, useRecognizedApplications } from './DeploymentPreparation';
import type { RecognizedRepositoryRead } from './DeploymentPreparationRecognized';
import { useOwnSourceCheckout } from './DeploymentSourceCheckoutRow';
import { DeploymentRailpackFields, EMPTY_RAILPACK_FIELDS, readDeploymentRailpackDraft, resolveDeploymentRailpackHints, useOpenDeploymentRailpackSetup,
  type DeploymentRailpackFieldKey, type DeploymentRailpackPreparation } from './DeploymentRailpackFields';
import { DeploymentManagedDataProvisionEditor, type ManagedDataProvisionDraft } from './DeploymentManagedData';

import { createDeploymentActions } from './deploymentActions';
import { DeploymentDeployerFields } from './DeploymentDeployerFields';
import { DeploymentTemplateDomainRows, projectDeploymentTemplateDomainChoices } from './DeploymentTemplateDomainRows';
import { DeploymentTemplateChoices, missingDeploymentTemplateVariable, type DeploymentTemplateChoicesValue } from './DeploymentTemplateChoices';
import { useDeployHostReadiness } from './EnvironmentMachineChoice';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { MachineSetupPlanReview, describeMachineSetupPlanFailure, describeMachineSetupReviewUnavailable } from '@/components/settings/machines/managed/MachineSetupPlanReview';
import { MachineSetupRecipeInputs } from '@/components/settings/machines/managed/MachineSetupRecipeInputs';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { DeploymentPlatformInspectState } from './DeploymentPlatformInspectState';
import { DeploymentPlatformTargetEditor, showDeploymentPlatformTargetSheet, useDeploymentPlatformTargets } from './DeploymentPlatformTargetSheet';
import { canSendHostedDeploymentVariables, deploymentNeedsMachine, privateDeploymentCheckUnavailable, useDeploymentCustody } from './useDeploymentCustody';
import { DeploymentWhereFooter, DeploymentAccountPlanCost, DeploymentOwnMachineCost, DeploymentTargetPlans, DeploymentTargetPlansForAccount } from './DeploymentTargetPlans';
import { ContainedPageScopeProvider, FieldCardRowsContext, useContainedPageGutterPx } from '@/components/ui/lists/listPresentation';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX } from '@/components/ui/lists/itemGroupSpacing';
import { describeDeploymentPlatformRefusal } from './deploymentPlatformRefusal';
import { buildPlatformTargetCreateLinkInput, buildPlatformTargetLinkInput, sendSavedPlatformVariables, describePreparedPlatformSetup, readPreparedPlatformAccount, readPreparedPlatformResourceName,
  readPlatformResourceName, readPreparedPlatformHostedCredential, readPreparedPlatformSourceMethod, type DeploymentHostedCredentialPin,
  type DeploymentPlatformTarget, type PreparedPlatformTargetLink } from './platformTargetLink';
import type { readDeploymentPlatformTargets } from './platformTargetLink';
import {
  DeploymentRetentionChoice,
  deploymentManagedRetention,
  type DeploymentRetentionChoiceValue,
} from './DeploymentRetentionChoice';
import {
  readDeploymentActionError,
  readDeploymentActionResult,
  readDeploymentRefusal,
  runDeploymentAction,
  deploymentPartialRecoveryTab,
  type DeploymentActionOutcome,
} from './deploymentActionOutcome';

type Actions = ReturnType<typeof createDeploymentActions>;
const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const PLATFORM_ACCOUNT_PROFILE_SCOPE: StorageSubscriptionScope = Object.freeze({
  profile: Object.freeze(['id', 'connectedAccountsV4']),
});
type CreatePreparation = Awaited<ReturnType<Actions['prepareCreate']>>;
type PreparedCreate = Pick<CreatePreparation, 'run'> & { review: NonNullable<CreatePreparation['review']>; createsProject: boolean };
type CopyCompletion = Pick<Extract<Awaited<ReturnType<CreatePreparation['run']>>, { ok: true }>, 'pageFilesKeptFromSource'>;
type SavedEnvironment = Readonly<{ environmentId: string; projectSourceId?: string; revision: number } & CopyCompletion>;
type PlatformLinkInput = Parameters<Actions['link']>[0];
type PlatformLinkRetry = Readonly<{ saved: SavedEnvironment; input: PlatformLinkInput }>;
/** A Discard of the Environment the ask's press saved; Try again sends the same request, so a lost answer is not a second one. */
type SavedDiscard = Readonly<{ saved: SavedEnvironment; createdProject: boolean; requestKey: string }>;
/** What Setup authors into an Environment; the saved one keeps its name and its place. */
type AuthoredEnvironment = Readonly<Pick<Parameters<Actions['updateEnvironment']>[1],
  'definition' | 'buildMachineId' | 'protection' | 'deployerMode' | 'deployerPrincipals'>>;
/**
 * The Environment this draft's press saved and what it was saved from. After a failed first deploy, Back returns to Setup
 * on this one: the next press changes it and deploys it again, never a second one (finding 87).
 */
type SavedDraft = Readonly<{ saved: SavedEnvironment & Readonly<{ projectSourceId: string }>; createdProject: boolean;
  authored: AuthoredEnvironment;
  /** Its place, once linked, and the platform choice it was linked with. */
  link: Readonly<{ id: string; revision?: number; provider: PreparedPlatformTargetLink | null;
    hostedBrokerEntry?: HostedDeploymentBrokerEntryV1; targetClaim?: DeploymentTargetClaimV1 }> | null;
  /** A deploy of it has a receipt, so the next one's card tells the two apart. */
  attempted?: true;
  registrySignIn?: Readonly<{ host: string; selection: SharedSavedSecretReferenceSelectionV1 }> }>;
type RegistrySignInRetry = Readonly<{
  draft: SavedDraft & { link: NonNullable<SavedDraft['link']> };
  host: string;
  selection: SharedSavedSecretReferenceSelectionV1;
}>;
type DraftOutcome = DeploymentActionOutcome & Readonly<{
  retryLink?: PlatformLinkRetry; discard?: SavedDiscard;
  registryWriteFailure?: Extract<DeploymentActionOutcome, { kind: 'refused' }>;
}>;

function refusedPlatformLink(outcome: Extract<DeploymentActionOutcome, { kind: 'refused' }>, saved: SavedEnvironment,
  recovery?: DeploymentTargetLinkProvisionedResultV1['recovery'], attemptedLink?: PlatformLinkInput): DraftOutcome {
  // These refusals can occur before Create. Keep the saved Environment and exact Link intent for a deliberate retry.
  const retryableRead = outcome.code === 'railway_options_unavailable' || outcome.code === 'needsGitAccess';
  const retryLink = !recovery && attemptedLink && retryableRead && outcome.failure?.effectAttempted === false
    ? { saved, input: attemptedLink } : undefined;
  return { ...outcome, progress: {
    kind: 'partial', ...saved,
    phase: 'target', savedSecrets: [], errorCode: outcome.code,
    ...(recovery ? { continuation: { actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, input: recovery } } : {}),
  }, retryLink };
}

/**
 * A Deploy refusal carrying its admitted receipt stays in the handoff so the receipt can show what happened.
 * The handoff can report a lost answer before History arrives only when the dispatched Action reported uncertainty.
 */
function readDeployHandoff(outcome: DeploymentActionOutcome, dispatched: boolean):
  Readonly<{ deploymentId: string; answerLost?: never } | { deploymentId?: never; answerLost: true }> | null {
  if (outcome.kind === 'receipt') return { deploymentId: outcome.deploymentId };
  if (outcome.kind !== 'refused') return null;
  const details = DeploymentExecutionFailureDetailsV1Schema.safeParse(outcome.failure?.details);
  if (details.success) return { deploymentId: details.data.deploymentId };
  return dispatched && isActionOutcomeUnknownErrorCodeV1(outcome.code) ? { answerLost: true } : null;
}

/** Deploy refused after Create made the Environment: what exists stays, and the Environment's own Deploy continues. */
function refusedDeploy(outcome: Extract<DeploymentActionOutcome, { kind: 'refused' }>, saved: SavedEnvironment): DeploymentActionOutcome {
  return { ...outcome, progress: outcome.progress ?? {
    kind: 'partial', ...saved,
    phase: 'deploy', savedSecrets: [], errorCode: outcome.code,
  } };
}

/**
 * Deploy an app's one press, after Create: the Environment it just made deploys through the Deploy Action, with the
 * Source checkout prepared exactly as the Environment's own Deploy prepares it (from the facts the draft created it with).
 */
async function deployCreatedEnvironment(input: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  deploy: Actions['deploy'];
  resolveSource: () => Promise<ProjectSourceV1 | null>;
  environmentId: string;
  targetLinkId: string;
  /** The repository ref it deploys; null for a definition that carries its own (Compose, image, folder, catalog app). */
  ref: string | null;
  controllerMachineId: string | null;
  /** The broker credential identifies the provider Git integration without a Machine. */
  hostedCredential?: DeploymentHostedCredentialPin;
  hostedBrokerEntry?: HostedDeploymentBrokerEntryV1;
  hostedRequest?: NonNullable<ReturnType<typeof readHostedDeploymentTarget>>;
  hostedProvider?: Extract<PreparedPlatformTargetLink, { kind: 'existing' }>['provider'];
  hostedTarget?: Pick<DeploymentPlatformTarget, 'pluginId' | 'targetKind' | 'targetId'> | null;
  environmentRevision: number;
  projectSource?: ProjectSourceV1 | null;
  projectSourceId?: string;
  targetLinkRevision?: number;
  platform: boolean;
  sourceMethod: DeploymentSourceMethodV1 | undefined;
  confirmCheckout: Parameters<typeof openDeploymentSourceCheckoutAfterRefusal>[3];
  /** The step's own confirmation host: Deploy's carried review opens in Setup, never as a dialog over it (R5 E1). */
  confirm: NonNullable<Parameters<Actions['deploy']>[2]>;
  onDispatch: () => void;
}>): Promise<DeploymentActionOutcome> {
  const hostedCredential = input.hostedRequest?.hostedCredential ?? input.hostedCredential;
  if (input.controllerMachineId === null && hostedCredential) {
    return runDeploymentAction(async () => {
      const source = input.projectSource ?? (!input.hostedRequest && input.hostedBrokerEntry ? await input.resolveSource() : null);
      input.onDispatch();
      const branch = input.ref ?? undefined;
      return input.deploy({ environmentId: input.environmentId, targetLinkId: input.targetLinkId, hostedCredential,
        ...(branch !== undefined ? { branch } : {}),
        ...(input.hostedRequest ?? {
          ...(input.hostedBrokerEntry ? { hostedBrokerEntry: input.hostedBrokerEntry } : {}),
          ...privateDeploymentReview({ projectSourceId: input.projectSourceId, environmentId: input.environmentId,
            targetLinkId: input.targetLinkId, expectedTargetLinkRevision: input.targetLinkRevision,
            hostedCredential, provider: input.hostedProvider }, { operation: 'vercel.deploy', branch }),
          ...hostedDeploymentReview({ hostedCredential, claim: input.hostedProvider, target: input.hostedTarget,
            source, environmentRevision: input.environmentRevision, targetLinkRevision: input.targetLinkRevision }),
        }),
      }, undefined, input.confirm);
    }, DEPLOYMENT_DEPLOY_ACTION_ID_V1);
  }
  try {
    await prepareDeploymentSourceCheckout(input.lifetime, {
      content: { definition: input.ref === null ? { kind: 'stored' } : { kind: 'repository', ref: input.ref } },
      environment: { controllerMachineId: input.controllerMachineId, runtimeTargetLinkId: input.targetLinkId },
      targetLinks: [{ targetLink: { id: input.targetLinkId, source: { kind: input.platform ? 'plugin' : 'host' } },
        content: input.sourceMethod ? { sourceMethod: input.sourceMethod } : null }],
    }, input.resolveSource, input.sourceMethod, input.confirmCheckout);
  } catch (error) {
    return readDeploymentActionError(error);
  }
  const deploy = () => {
    input.onDispatch();
    return input.deploy({ environmentId: input.environmentId, targetLinkId: input.targetLinkId,
      ...(input.sourceMethod ? { sourceMethod: input.sourceMethod } : {}) }, undefined, input.confirm);
  };
  const first = await runDeploymentAction(deploy, DEPLOYMENT_DEPLOY_ACTION_ID_V1);
  if (first.kind !== 'refused' || !first.failure || input.controllerMachineId === null) return first;
  try {
    const opened = await openDeploymentSourceCheckoutAfterRefusal(input.lifetime, first.failure, input.controllerMachineId,
      input.confirmCheckout);
    return opened ? await runDeploymentAction(deploy, DEPLOYMENT_DEPLOY_ACTION_ID_V1) : first;
  } catch (error) {
    return isActionApprovalDeclinedErrorCode((error as { code?: unknown } | null)?.code) ? first : readDeploymentActionError(error);
  }
}

/**
 * The inline ask's one line (SEC-BATCH-7 L1/L2): each fact Setup did not show, in the person's words, consequences first
 * and the provider's own notice last. A lone notice reads "<platform> · <notice>"; only a review with nothing this
 * reader can name says to check the details.
 */
/** An image pin's short form: its sha256 digest cut to 12 characters (the digest a person compares), the rest kept. */
function shortImagePin(pin: string): string {
  return pin.replace(/sha256:([0-9a-f]{12})[0-9a-f]{20,}/u, 'sha256:$1…');
}

/**
 * A name the Project's loaded Environments do not have yet (no request): Production, else Staging, Staging 2 and on. A
 * catalog app added to a Project that already runs something is not another stage of it, so it goes by its own name. A
 * copy is named after its source.
 */
function suggestEnvironmentName(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | null, catalogTitle: string | null, copyName?: string): string {
  const existing = (projectSourceId ? readLoadedProjectEnvironmentCollection(lifetime, projectSourceId)?.items ?? [] : [])
    .filter(({ environment }) => environment.projectSourceId === projectSourceId && environment.deletedAtMs === undefined
      && environment.purpose === 'standard');
  const isFree = (name: string) => !existing.some(({ title }) => title !== undefined && isSameDeploymentName(title, name));
  const production = t('newApp.deploy.defaultEnvironmentName');
  if (!copyName && !(existing.length > 0 && catalogTitle) && isFree(production) && !existing.some(({ environment }) => environment.protection === 'production')) return production;
  const second = copyName ?? (existing.length > 0 && catalogTitle ? catalogTitle : t('newApp.deploy.secondEnvironmentName'));
  let name = second;
  for (let count = 2; !isFree(name); count += 1) name = `${second} ${count}`;
  return name;
}

function describeDeployAsk(facts: readonly DeployReviewFact[], context: Readonly<{
  platform: string | null; account: string | null; branch: string | null; machineName: (machineId: string) => string;
  /** The Machine it runs on, for a Machine review's lead ("What starts on vps-ams, and what needs your OK", f-d11). */
  machine: string | null;
}>): Readonly<{ title: string; reason: string | null }> {
  const named = facts.flatMap((fact): string[] => {
    switch (fact.kind) {
      case 'teamCredential': return [t('newApp.deploy.askTeamCredential')];
      case 'otherMachine': return [t('newApp.deploy.askOtherMachine', { machine: fact.machineIds.map(context.machineName).join(', ') })];
      case 'controller': return [t('newApp.deploy.askController', { machine: context.machineName(fact.machineId) })];
      case 'delivery': return [t('newApp.deploy.askDelivery')];
      case 'folder': return [];
      case 'repositoryAccess': return [t('newApp.deploy.askRepositoryAccess')];
      case 'providerAccount': {
        const platform = context.platform ?? t('projects.deployments.platformLink.platform');
        return [context.account
          ? t('newApp.deploy.askAccount', { platform, account: context.account })
          : t('newApp.deploy.askAccountUnknown', { platform })];
      }
      case 'productionBranch': return [context.branch ? t('newApp.deploy.askBranch', { branch: context.branch })
        : t('newApp.deploy.askBranchUnconfirmed')];
      case 'machineReview': return [context.machine ? t('newApp.deploy.askMachineLead', { machine: context.machine })
        : t('newApp.deploy.askMachineReview')];
      case 'providerNotice': case 'other': return [];
    }
  });
  const notice = facts.find(fact => fact.kind === 'providerNotice')?.notice ?? null;
  if (named.length === 0) {
    if (facts.some(fact => fact.kind === 'folder')) return { title: '', reason: notice };
    return notice ? { title: context.platform ?? t('projects.deployments.platformLink.platform'), reason: notice }
      : { title: t('newApp.deploy.askOther'), reason: null };
  }
  const rest = [...named.slice(1), ...(notice ? [notice] : [])];
  return { title: named[0]!, reason: rest.length > 0 ? rest.join(' · ') : null };
}

const COMPOSE_PLACEHOLDER = 'services:\n  web:\n    image: nginx';
/** The own-server target is the catalog's own identity, so a suggested `targetId` resolves to the Machine card as is. */
const OWN_SERVER_TARGET = OWN_SERVER_DEPLOYMENT_TARGET_V1.id;
/** Opens the canonical "Connect a machine" flow sheet (`presentMachineAddSheet`) without a second connect body. */
const CONNECT_SERVER_TARGET = 'connect-server';
/** Not a choice: leads to Plugins, or reads the declared platforms again. */
const PLUGINS_TILE = 'plugins';
const RETRY_TILE = 'retry';
const LOADING_TILE = 'loading';

/** Deploy an app's steps (journey-deploy D3): this draft's own sections, split for a host that frames them. */
export type DeploymentDraftStep = 'where' | 'configure' | 'review' | 'deploying';
/** What a stepped host needs to frame the current step: its facts for the summary, and the step's one action. */
export type DeploymentDraftFrame = Readonly<{
  step: DeploymentDraftStep;
  /** What the step's disabled action waits for, for the host's footer: an answering Machine on Where, an empty field on Configure. */
  waitingFor?: string | null;
  /**
   * What the person must read before the press, said where the press is when Setup's own line may be out of view (a
   * phone): why it cannot be pressed (Name taken, already linked) or what it newly asks (R7 #2, #3).
   */
  status?: string | null;
  /** The answered Where: a platform's name (and its plugin, for its mark) or the Machine's. */
  runsOn: Readonly<{ kind: 'machine' | 'platform'; title: string | null; pluginId?: string | null;
    /** The platform's own word for what Setup's press makes new ("Worker"), once that is the answer. */
    /** Setup's heading when the press does something other than deploy to the place (adds a build trigger, R3 D1) or uses Railpack (f-d1). */
    heading?: string | null;
    /** Setup's lead line under the heading when the step carries one (e.g. Railpack build setup, f-d1). */
    lead?: string | null }> | null;
  /** The Project's repository and branch, once its Source is read. */
  source: Readonly<{ title: string; note: string | null; repository?: boolean }> | null;
  appName: string | null;
  /** Setup after Create refused: nothing was created (journey-deploy revFail). */
  refused: boolean;
  /** The press already made something (an Environment, a platform resource) whose own notice says what. */
  created: boolean;
  /** Setup is replaced by the hand-off: the route and the stop say it all, so the host draws no step heading (R4 N1). */
  handedOff: boolean;
  /**
   * What went where once handed off ("Production on vps-ams", f-e1/f-e15): the host says it as the sheet's subtitle, under
   * the title that names the app (UI-FIDELITY-R4 R4-3).
   */
  route?: string | null;
  /**
   * Once handed off, what the host says as its title and subtitle: the deploy card's run heading (lab f-e1, f-e9), or the
   * stop by its name when the deploy never reached that card (R6-LIVE N2).
   */
  runHead?: DeploymentFirstDeployFramedHead | null;
  primary: Readonly<{ title: string; disabled: boolean; loading: boolean; testID: string }>;
  /** After the press (`deploying`): the Environment's deploy card is the step; live, it names the address it went live at. */
  handoff: Readonly<{ phase: DeploymentFirstDeployPhase; address: string | null }> | null;
  /** Brings Deploy's ask into view while it asks; the host calls it once the footer that answers the ask is drawn. */
  revealAsk?: (() => void) | null;
  /** A quieter action beside the primary (the running deploy's Cancel, the live card's Open environment). */
  secondary: Readonly<{ title: string; testID: string; press: () => void; loading?: boolean; disabled?: boolean }> | null;
  press: () => void;
  back: () => void;
  /** Whether Back leads anywhere: a failed deploy's returns to Setup, and Setup on a saved Environment has nothing before it. */
  canGoBack?: boolean;
  /** Setup changes the Environment an earlier press saved ("Production is saved."): the host's footer says it. */
  savedNote?: string | null;
  /** Change on the summary's Runs on: back to Where, dropping a prepared review. */
  toWhere: () => void;
}>;
export type DeploymentDraftStepsHost = Readonly<{
  onFrame: (frame: DeploymentDraftFrame) => void;
  /** Back from Where: `kept` when the entered values may return with the same source, never for an unconfirmed Create. */
  onExit: (kept: boolean) => void;
  footerLogOutlet?: HappierNodeOutlet;
}>;

/**
 * A new Environment (lab d1 `draft`): its name, the Machine that runs it, what runs and who may deploy. It is
 * the selected draft row's detail; nothing exists until Save, and nothing is deployed until the person
 * chooses to. Save prepares the Environment through its Action and shows what the creation defaults filled in;
 * Create commits that same prepared run, and Back drops it.
 */
export const DeploymentEnvironmentDraft = React.memo(
  function DeploymentEnvironmentDraft(
    props: Readonly<{
      lifetime: ServerAccountScopeLifetime | null;
      sourceId: string | null;
      /** The build preview explicitly selected by the entry point, for Review only. */
      projectChoice?: DeploymentProjectChoiceModel;
      phone: boolean;
      actions: Pick<Actions, 'prepareCreate' | 'checkPlatformTarget' | 'inspectPlatformTarget' | 'link' | 'setBindings'> & Partial<Pick<Actions, 'deploy' | 'createHosted' | 'deleteEnvironment' | 'updateEnvironment'>> | null;
      copyFrom?: DeploymentEnvironmentDetailV1 | null;
      /** The backup pages open a copy with the newest backup already chosen. */
      copyLatestBackup?: DeploymentCopyBackupRequest;
      createProduction?: boolean;
      /** A door that names what it starts from (Store → Apps): a stored definition, in any Project. */
      definitionKind?: DeploymentNewDefinitionKind | null;
      /** The exact registry App pin and its declared inputs. */
      catalogApp?: Readonly<{ templateRef: DeploymentTemplateRefV1; title: string; template: DeploymentTemplateV1 }> | null;
      /** Where a door already chose (a suggested platform); the recommendation owner still decides what is offered. */
      initialTargetKey?: string | null;
      onApprovalRequested: (artifactId: string) => void;
      onSaved: (environmentId: string, next: Readonly<{ tab?: DeploymentEnvironmentTabV1; projectSourceId: string }>) => void;
      /** Whether this viewer can link a platform; without it the draft offers machines only. */
      platformAvailable?: boolean;
      /** Optional pre-started platform target declarations shared by the caller (e.g. overlapped with catalog resolution). */
      platforms?: ReturnType<typeof useDeploymentPlatformTargets>;
      onDiscard: () => void;
      /** The Machine the door already chose (Deploy an app here); the person's own choice still wins. */
      initialMachineId?: string | null;
      /** Pre-selected folder checkout when Publish opens from a Project without a saved Source. */
      initialFolder?: Readonly<{ machineId: string; path: string }> | null;
      /** Unseen pasted repository carried as a draft operand; persisted as a Source only on final reviewed creation (P30-R21). */
      pastedRepository?: Readonly<{ selector: ProjectSourceRepositorySelectorV1; attachProjectSourceId?: string | null }> | null;
      prepareRailpack?: DeploymentRailpackPreparation;
      /**
       * Hosted as steps (Deploy an app): Where, then Configure, then Review, each framed by the host (title, summary,
       * footer) from the published frame. The same instance walks every step, so nothing typed is lost between them.
       */
      steps?: DeploymentDraftStepsHost;
      /** Optional already-loaded Source record (avoids redundant network fetch when the caller already holds it). */
      source?: NonNullable<ReturnType<typeof useProjectSource>['source']>['source'] | null;
      /** Initial step when hosted in stepped mode (defaults to `'where'`). */
      initialStep?: 'where' | 'configure';
      /**
       * Optional slot rendered inside Setup's release section under the `Release on` connector for `SESSION6-ALWAYS-ON`
       * ("Looked after by" field/menu, token info block, and v6 billing blocks).
       */
      alwaysOnSlot?: React.ReactNode;
    }>,
  ) {
    const [savedPastedSource, setSavedPastedSource] = React.useState<ProjectSourceV1 | null>(null);
    const savedPastedSourceRef = React.useRef<ProjectSourceV1 | null>(null);
    const pendingAttachProjectRef = React.useRef<Pick<ProjectSourceV1, 'id' | 'revision'> | null>(null);
    React.useEffect(() => {
      savedPastedSourceRef.current = null;
      pendingAttachProjectRef.current = null;
      setSavedPastedSource(null);
    }, [props.pastedRepository?.selector]);
    const pastedSelector = props.pastedRepository?.selector;
    const attachProjectSourceId = props.pastedRepository?.attachProjectSourceId ?? null;
    const attachProjectRead = useProjectSource(attachProjectSourceId ? props.lifetime : null, attachProjectSourceId);
    const openingProject = attachProjectRead.source?.source ?? null;
    const pastedRepositoryIdentity = React.useMemo(() => readProjectSourceRepositoryIdentityV1(pastedSelector), [pastedSelector]);
    const matchingPastedSource = React.useMemo(() => openingProject && sameScmHostingRepositoryIdentity(
      readProjectSourceRepositoryIdentityV1(openingProject.repository), pastedRepositoryIdentity,
    ) ? openingProject : null, [openingProject, pastedRepositoryIdentity]);
    const providedSource = props.source ?? savedPastedSource ?? matchingPastedSource;
    const projectSelection = props.projectChoice?.selection;
    const sourceId = props.projectChoice ? (projectSelection && 'projectSourceId' in projectSelection ? projectSelection.projectSourceId : null)
      : (savedPastedSource?.id ?? matchingPastedSource?.id ?? props.sourceId);
    const { theme } = useUnistyles();
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const inheritedSetupGutter = useContainedPageGutterPx();
    // A Team's Project is read even when the door brought it along: only that read says whether the person manages it.
    const sourceSettled = providedSource !== null && providedSource.owner?.kind !== 'team';
    const projectSourceRead = useProjectSource(sourceSettled ? null : props.lifetime, sourceSettled ? null : providedSource?.id ?? sourceId);
    const source = providedSource ?? projectSourceRead.source?.source ?? null;
    const effectiveRepository = source?.repository ?? pastedSelector ?? null;
    const pastedRepositoryName = props.pastedRepository
      ? props.pastedRepository.selector.repository.nameWithOwner.split('/').at(-1) ?? props.pastedRepository.selector.repository.nameWithOwner
      : null;
    const pastedProjectKey = React.useRef<Readonly<{ identity: string; requestKey: string }> | null>(null);
    const pastedEnvironmentKey = React.useRef<Readonly<{ identity: string; requestKey: string }> | null>(null);
    const withPastedCreateKey = <Input extends object,>(input: Input) => {
      if (!props.pastedRepository) return input;
      const identity = JSON.stringify([props.lifetime?.scope, input]);
      if (pastedEnvironmentKey.current?.identity !== identity) {
        pastedEnvironmentKey.current = { identity, requestKey: randomUUID() };
      }
      return { ...input, requestKey: pastedEnvironmentKey.current.requestKey };
    };
    const [pastedProjectGeneration, setPastedProjectGeneration] = React.useState(0);
    const pastedNewProject = React.useMemo(() => {
      if (!props.pastedRepository || !props.lifetime || !pastedRepositoryName) return null;
      const owner = { kind: 'account' as const, accountId: props.lifetime.scope.accountId };
      const identity = JSON.stringify([pastedRepositoryName, owner, props.pastedRepository.selector]);
      if (pastedProjectKey.current?.identity !== identity) {
        pastedProjectKey.current = { identity, requestKey: randomUUID() };
      }
      return {
        name: pastedRepositoryName,
        owner,
        requestKey: pastedProjectKey.current.requestKey,
        repository: props.pastedRepository.selector,
      } satisfies DeploymentNewProjectV1;
    }, [pastedProjectGeneration, pastedRepositoryName, props.lifetime, props.pastedRepository]);
    const executeProjectSourceAction = useProjectSourceActionExecute();
    const resolveSource = matchingPastedSource ? attachProjectRead.resolveSource : projectSourceRead.resolveSource;
    const allMachines = useMachineListForServer(
      props.lifetime?.scope.serverId ?? '', props.lifetime?.isCurrent() === true,
    );
    // A target link names each Machine's installation; a Machine without one cannot be linked.
    const machines = React.useMemo(
      () => (allMachines ?? []).filter((machine) => Boolean(machine.installationId)),
      [allMachines],
    );
    const stepped = props.steps !== undefined;
    // A stepped draft starts named and marked as production (journey-deploy cfgx); both stay one press away. A Project
    // that already has a production Environment gets a second, non-production one by default (UI-FIDELITY-R3 R3-16).
    const [typedName, setName] = React.useState<string | null>(() => props.copyFrom
      ? suggestEnvironmentName(props.lifetime ?? null, sourceId, null,
        t('projects.deployments.copy.name', { name: props.copyFrom.content?.name ?? props.copyFrom.environment.id }))
      : !stepped ? '' : null);
    // Until the person names it, the suggestion follows the Project: a door can open before its Project is known.
    const catalogTitle = props.catalogApp?.title ?? null;
    const suggestedName = React.useMemo(() => suggestEnvironmentName(props.lifetime ?? null, sourceId, catalogTitle),
      [props.lifetime, sourceId, catalogTitle]);
    const name = typedName ?? suggestedName;
    const [formStep, setFormStep] = React.useState<'where' | 'configure'>(props.initialStep ?? 'where');
    const [nameConflict, setNameConflict] = React.useState<Readonly<{
      environment: WizardEnvironmentMatch;
      place: string;
    }> | null>(null);
    // A fresh Machine's setup questions open behind Setup's one-line prerequisite (lab deploy-target-step r4/r5).
    const [hostSetupOpen, setHostSetupOpen] = React.useState(false);
    const [detailsOpen, setDetailsOpen] = React.useState(false);
    // When Deploy's carried review must ask (R7 #2): every fact Setup did not show, named in one line (SEC-BATCH-7 L1/L2);
    // Use <Environment> asks because that Environment's own settings were never on Setup.
    const [deployAsk, setDeployAsk] = React.useState<Readonly<{ facts: readonly DeployReviewFact[]; existing: boolean;
      environmentId: string; projectSourceId?: string; revision?: number; createdProject?: boolean }> | null>(null);
    const [deployAskOpen, setDeployAskOpen] = React.useState(false);
    // The already-linked stop on the place's card, said again where a phone's press is (R7 #3).
    const [placeStop, setPlaceStop] = React.useState<string | null>(null);
    // Use <Environment> (R6 D9): that Environment's record names it in the ask and its linked resource in the hand-off's
    // route, which Setup never prepared (R10 D4).
    const askRecord = useEnvironmentRecord(props.lifetime?.scope.serverId ?? null,
      deployAsk?.existing ? deployAsk.environmentId : null).value;
    const askEnvironment = { name: askRecord?.content?.name ?? null };
    const askRuntimeLinkId = askRecord?.runtimeTargetLink?.id;
    const askResource = askRuntimeLinkId ? readPlatformResourceName(askRecord?.targetLinks
      .find(row => row.targetLink.id === askRuntimeLinkId)?.content) : null;
    const [pickedDelivery, setDelivery] = React.useState<DeploymentSourceMethodV1 | null>(null);
    const [handoff, setHandoff] = React.useState<Readonly<{
      environmentId: string;
      projectSourceId: string;
      progress: DeploymentDraftFrame['handoff'];
      /** Use <Environment> redeploys an Environment that has deploys of its own (R10 D3). */
      redeploy?: true;
      /** Deploy's answer never arrived: only a recorded attempt can say what became of it. */
      answerLost?: true;
      deploymentId?: string;
    }> | null>(null);
    const [savedDraft, setSavedDraft] = React.useState<SavedDraft | null>(null);
    const [editingSaved, setEditingSaved] = React.useState(false);
    const [deployingRevised, setDeployingRevised] = React.useState(false);
    // Setup is back on the Environment an earlier press saved.
    const revising = editingSaved ? savedDraft : null;
    // The settled deploy a redeploy's hand-off card first read (the one before the press), held here so a remounted card
    // keeps it; `undefined` until that card reads History.
    const [redeployEarlierId, setRedeployEarlierId] = React.useState<string | null | undefined>(undefined);
    const redeployEarlier = React.useMemo(() => ({ id: redeployEarlierId, onRead: setRedeployEarlierId }), [redeployEarlierId]);
    const handoffPhase = handoff?.progress ?? null;
    // The hand-off card's run heading, said by the sheet's head (UI-FIDELITY-R4 R4-3); null once it serves or before it reads.
    const [runHead, setRunHead] = React.useState<DeploymentFirstDeployFramedHead | null>(null);
    const onHandoffPhase = React.useCallback((phase: DeploymentFirstDeployPhase, address: string | null) => {
      setHandoff(current => !current || (current.progress?.phase === phase && current.progress.address === address)
        ? current : { ...current, progress: { phase, address } });
    }, []);
    const [configureVisited, setConfigureVisited] = React.useState(props.initialStep === 'configure');
    const [domainHostnames, setDomainHostnames] = React.useState<Readonly<Record<string, string>>>({});
    const catalogTemplate = props.catalogApp?.template;
    const catalogDomains = catalogTemplate?.domains;
    const [templateChoices, setTemplateChoices] = React.useState<DeploymentTemplateChoicesValue>({});
    const domainChoices = React.useMemo(() => catalogDomains
      ? projectDeploymentTemplateDomainChoices(catalogDomains, domainHostnames)
      : null, [catalogDomains, domainHostnames]);
    const missingVariable = catalogTemplate
      ? missingDeploymentTemplateVariable(catalogTemplate, templateChoices, domainChoices?.bindings) : null;
    const [copyChoices, setCopyChoices] = React.useState(() => props.copyFrom ? initialCopyChoices(props.copyFrom) : null);
    const [nativeRestores, setNativeRestores] = React.useState<Readonly<Record<string, NativeRestoreChoice | undefined>>>({});
    const [choosingNative, setChoosingNative] = React.useState<string | null>(null);
    const [copyRestore, setCopyRestore] = React.useState<Readonly<{
      environmentId: string; projectSourceId: string;
    } & CopyCompletion> | null>(null);
    const nativeCopySource = React.useMemo(() => {
      const source = props.copyFrom;
      const link = source?.targetLinks.find(row => row.targetLink.id === source.environment.runtimeTargetLinkId)?.targetLink;
      if (!source?.content || !link) return null;
      return { environment: source.environment, content: source.content, runtimeTargetLink: link };
    }, [props.copyFrom]);
    const copyLifetime = props.lifetime;
    const copyProjectSourceId = nativeCopySource?.environment.projectSourceId;
    const copyActions = React.useMemo(() => copyLifetime && copyProjectSourceId
      ? createDeploymentActions(copyLifetime, copyProjectSourceId) : null, [copyLifetime, copyProjectSourceId]);
    const [provisionDrafts, setProvisionDrafts] = React.useState<Readonly<Record<string, ManagedDataProvisionDraft | null>>>({});
    const onProvisionDraftChange = React.useCallback((targetLinkId: string, draft: ManagedDataProvisionDraft | null) => {
      setProvisionDrafts(current => ({ ...current, [targetLinkId]: draft }));
    }, []);
    const [creatingMachine, setCreatingMachine] = React.useState(false);
    const [machineCreationDraft, setMachineCreationDraft] = React.useState<MachineCreationContinuationDraft | null>(null);
    const [machineId, setMachineId] = React.useState<string | null>(props.initialMachineId ?? null);
    // The person chose the Home over a Machine for a platform's deploys (see `homeDeploys`).
    const [deployFromHome, setDeployFromHome] = React.useState(false);
    const router = useRouter();
    // Provider choices are prepared in the existing platform editor; Create links that exact result.
    const ownPlatforms = useDeploymentPlatformTargets(
      props.platformAvailable === true && !props.platforms ? props.lifetime : null,
    );
    const platforms = props.platformAvailable === true && props.platforms ? props.platforms : ownPlatforms;
    const platformTargets = platforms.state.status === 'ready' ? platforms.state.targets : NO_PLATFORM_TARGETS;
    // In Where, an explicit place or Machine takes precedence over the device's last-used place.
    const [pickedTargetKey, setTargetKey] = React.useState<string | null>(
      props.initialTargetKey ?? (stepped && props.initialMachineId ? OWN_SERVER_TARGET : null),
    );
    const lastUsedTargetKey = useDeployTargetLastUsed(stepped ? props.lifetime?.scope ?? null : null);
    const [preparedPlatformProvider, setPlatformProvider] = React.useState<PreparedPlatformTargetLink | null>(null);
    // A linked Environment keeps the resource it was linked with; its editor has nothing left to ask.
    const platformProvider = revising?.link ? revising.link.provider : preparedPlatformProvider;
    const [platformWaitingFor, setPlatformWaitingFor] = React.useState<string | null>(null);
    // The platform's place waits on an answer only the person can give (not a read, not the Check a press runs).
    const [platformPlaceAsks, setPlatformPlaceAsks] = React.useState(false);
    const onPlatformWaiting = React.useCallback((waitingFor: string | null, asksPerson?: boolean) => {
      setPlatformWaitingFor(waitingFor);
      setPlatformPlaceAsks(asksPerson === true);
    }, []);
    // The platform editor's place rows, shown in the chosen Where row (and on Setup when they ask again) by an outlet, so
    // the Draft's own Where list never sits inside the editor and keeps its rows, focus and state across choices.
    const [platformPlaceSlot] = React.useState(createHappierNodeOutlet);
    // The account the mounted platform editor deploys as (its own choice), so that row's line names the same account.
    const [platformChosenAccount, setPlatformChosenAccount] = React.useState<DeployWhereChosenAccount | null>(null);
    // Once Setup shows the place (it asked again), it stays for that Setup visit (F2: a Check never takes it away).
    const [placeLatchedOnSetup, setPlaceLatchedOnSetup] = React.useState(false);
    // The sheet's own answer to "is the person making a new resource": Setup's press keeps that name while the new
    // resource's name is still being fixed (R6 D7), instead of falling back to Deploy.
    const [platformCreating, setPlatformCreating] = React.useState(false);
    // The typed path and picked build win; until then both follow what an existing read already knows about the code.
    const [typedComposePath, setComposePath] = React.useState<string | null>(null);
    const [pickedRepositoryBuild, setRepositoryBuild] = React.useState<'compose' | 'railpack' | null>(props.prepareRailpack ? 'railpack' : null);
    const [railpackBuilderId, setRailpackBuilderId] = React.useState<string | null>(null);
    const [railpackFields, setRailpackFields] = React.useState(EMPTY_RAILPACK_FIELDS);
    const openRailpackSetup = useOpenDeploymentRailpackSetup();
    const [composeDocument, setComposeDocument] = React.useState('');
    const [imageName, setImageName] = React.useState('');
    const [imagePort, setImagePort] = React.useState('');
    // A folder source: the chosen Machine's folder (absolute, as its browser returns it) and whether its .env files go too.
    const [folderSelection, setFolderSelection] = React.useState<Readonly<{ machineId: string; path: string }> | null>(
      props.initialFolder ?? null,
    );
    const [folderEnvFiles, setFolderEnvFiles] = React.useState(false);
    const [ref, setRef] = React.useState<string | null>(null);
    // A copy is a new Environment beside its source, never a second production one by default (PAGE-ACCEPT-176 R10-D12).
    // An Environment named Production is marked so; until the person sets the switch, the mark follows that name,
    // so one renamed Staging is not production (DESIGN-ACCEPT-OWNED-1202 §1).
    const [productionChoice, setProductionChoice] = React.useState<boolean | null>(props.createProduction ? true : null);
    const production = productionChoice
      ?? (!props.copyFrom && isSameDeploymentName(name, t('newApp.deploy.defaultEnvironmentName')));
    const [deployerMode, setDeployerMode] = React.useState<DeploymentEnvironmentDetailV1['environment']['deployerMode']>(
      props.copyFrom?.environment.deployerMode ?? 'managers',
    );
    const [deployerPrincipals, setDeployerPrincipals] = React.useState<readonly PrincipalRefV1[]>(
      props.copyFrom?.environment.deployerPrincipals ?? [],
    );
    const [saving, setSaving] = React.useState(false);
    const [prepared, setPrepared] = React.useState<PreparedCreate | null>(null);
    const [steppedReview, setSteppedReview] = React.useState<CreatePreparation['review']>(null);
    // The review step is also the controller's confirmation host: its carried review shows here and Create answers it.
    const stepConfirmation = useInStepActionConfirmation();
    const { answer: answerStepConfirmation, confirm: stepConfirm } = stepConfirmation;
    const stepReview = stepConfirmation.pending;
    const reviewingCheckout = isProjectWorkspaceSyncOpenActionV1(stepReview?.actionId);
    // After Create, Deploy's own review: the environment exists, so the press now only deploys.
    const reviewingDeploy = stepReview?.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1;
    // Once the press saved the Environment and its deploy asks, Setup reads back what was saved: the ask answers it,
    // and nothing on Setup can change what is about to run (UI-FIDELITY-R3 R3-6 ruling).
    // While a Discard is on its way the declined deploy reports nothing and Setup keeps reading back what was saved.
    const discardingRef = React.useRef(false);
    const [discarding, setDiscarding] = React.useState(false);
    const setupReadOnly = stepped && (reviewingDeploy || discarding);
    // Stepped fresh Compose pre-publishes its contentArtifactId in mode: 'preview', so the committed confirmation's
    // preview omits deploymentReview. Carry the preview's review into the confirmation so creation facts and live
    // port/container_name collision checks stay intact.
    // A hook: it stays above the Machine-creation early return (hooks run in the same order every render).
    const stepReviewPreview = React.useMemo(() => {
      if (!stepReview || !steppedReview || stepReview.actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) {
        return stepReview?.preview;
      }
      const record = readRecord(stepReview.preview);
      return record.deploymentReview !== undefined
        ? stepReview.preview
        : { ...record, deploymentReview: steppedReview };
    }, [stepReview, steppedReview]);
    // The page draft shows what Create saves before Create is offered: that press is the answer, not a second review.
    const createFromReview = React.useCallback<typeof stepConfirm>((request) =>
      request.actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 ? Promise.resolve(true) : stepConfirm(request), [stepConfirm]);
    const [checkoutProviderNotice, setCheckoutProviderNotice] = React.useState<string | null>(null);
    // The connected service's own name ("Cloudflare"), for Details' "Reaches Cloudflare from" (lab dt12, R5 E11).
    const serviceRegistry = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    // Stepped (Deploy an app), Setup is the person's review and its named press is the answer: the controller's
    // confirmation counts that press, unless it carries facts of its own, which open under the result before the next
    // press counts (lab deploy-target-step-1129 dt8: no Confirm step).
    const confirmFromPress = React.useCallback<typeof stepConfirm>((request) =>
      request.preview === undefined || request.preview === null ? Promise.resolve(true) : stepConfirm(request), [stepConfirm]);
    const [refusal, setRefusal] =
      React.useState<DraftOutcome | null>(null);
    const refusedVariable = refusal?.kind === 'refused' && refusal.code === 'template_variable_required'
      ? readRecord(refusal.failure?.details).key : undefined;
    const refusedVariableKey = typeof refusedVariable === 'string' ? refusedVariable : undefined;
    const refusedDomainKey = catalogTemplate?.variables.find(variable => variable.key === refusedVariableKey)?.valueFrom?.domainKey;
    const partial = refusal?.kind === 'refused' ? refusal.progress : undefined;
    const partialEnvironment = partial?.environmentId !== undefined;
    const linkRecovery = partial?.continuation?.actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1
      ? partial.continuation.input : undefined;
    const dataLinkRecovery = linkRecovery?.role === 'data' ? linkRecovery : undefined;
    const dataAdoption = partial?.dataAdoption;
    // A refused Discard is about an Environment that is known to exist, whatever its answer: never an unconfirmed Create.
    const refusedDiscard = refusal?.kind === 'refused' ? refusal.discard ?? null : null;
    const createOutcomeUnknown = refusal?.kind === 'refused' && refusedDiscard === null && partial?.phase !== 'repository'
      && !dataLinkRecovery && !dataAdoption && isActionOutcomeUnknownErrorCodeV1(refusal.code);
    // A retained dialog that steps aside for another destination comes back on Back or on its entry with the person's
    // writing (docs/app-shell-panes.md), never with an unconfirmed Create: that attempt and its spent invocation go,
    // so the next open reviews and creates again (PAGE-ACCEPT-176 R20-D8).
    const presentationSuspended = React.useContext(ModalRoutePresentationContext)?.suspended === true;
    React.useEffect(() => {
      if (!presentationSuspended || !createOutcomeUnknown) return;
      setRefusal(null);
      setPrepared(null);
    }, [presentationSuspended, createOutcomeUnknown]);
    const recoveryEnvironmentId = partial?.environmentId;
    const recoveryProjectSourceId = partial?.projectSourceId ?? sourceId;
    const createdResourceName = readCreatedPlatformResourceName(linkRecovery?.provider);
    const recoveryReceipt = partial?.deployment;
    const recoveryDeploymentId = recoveryReceipt && 'deploymentId' in recoveryReceipt ? recoveryReceipt.deploymentId : undefined;
    const checkCreatedEnvironment = () => {
      const href = props.lifetime && recoveryProjectSourceId && recoveryEnvironmentId
        ? buildDeploymentEnvironmentHref({ serverId: props.lifetime.scope.serverId, projectSourceId: recoveryProjectSourceId,
            environmentId: recoveryEnvironmentId, ...(recoveryDeploymentId ? { deploymentId: recoveryDeploymentId } : {}) })
        : props.lifetime ? `${SERVICES_ROUTE}?serverId=${encodeURIComponent(props.lifetime.scope.serverId)}` : SERVICES_ROUTE;
      props.onDiscard();
      router.push(href as never);
    };
    const [retention, setRetention] =
      React.useState<DeploymentRetentionChoiceValue>('alwaysOn');
    const draftTitle = useCollectionDraftTitle();
    React.useEffect(() => {
      draftTitle.publish(name);
    }, [draftTitle, name]);
    React.useEffect(() => () => draftTitle.publish(''), [draftTitle]);

    // The first Machine that answers is the likely home; the person can choose another.
    // One presence owner says whether each Machine answers: the menu shows its words, and the default uses its fact.
    const presenceNowMs = useMachinePresenceNowMs(machines);
    const presence = React.useMemo(() => new Map(machines.map(machine =>
      [machine.id, resolveMachinePresence(machine, presenceNowMs)])), [machines, presenceNowMs]);
    const answers = (machine: (typeof machines)[number]) => presence.get(machine.id) === 'online';
    const deploysHere = (machine: (typeof machines)[number]) => answers(machine) && isSyncedCoreMachineRoleActive(machine, 'deployments');
    // The person's choice wins. Otherwise a copy starts on its source's Machine and a new draft on the first one that
    // answers and accepts Deployments, their own before a shared one; with no eligible Machine nothing is chosen for the person.
    const preferredId = props.copyFrom ? copySourceMachineId(props.copyFrom) : null;
    const chosen =
      machineId !== null ? machines.find((machine) => machine.id === machineId) ?? null :
      machines.find((machine) => machine.id === preferredId && deploysHere(machine))
        ?? machines.find((machine) => !machine.isShared && deploysHere(machine)) ?? machines.find(deploysHere) ?? null;
    const chosenPresence = chosen ? presence.get(chosen.id) : undefined;
    const folderPath = folderSelection && folderSelection.machineId === chosen?.id ? folderSelection.path : null;
    const copiedDefinition = props.copyFrom?.content?.definition;
    // A copy starts on the branch its source runs, not on the repository's default.
    const defaultBranch = copiedDefinition?.kind === 'repository' ? copiedDefinition.ref
      : pastedSelector?.repository.defaultBranch ?? source?.defaultRef ?? effectiveRepository?.repository.defaultBranch ?? null;
    const branch = ref ?? defaultBranch;
    // A repository-free Project has only stored definitions; a door may also ask for one in any Project.
    const definitionKind = props.definitionKind ?? (source !== null && source.repository === undefined ? 'compose' : null);
    const storedDefinition = definitionKind !== null;
    const folderDefinition = definitionKind === 'folder' || copiedDefinition?.kind === 'folder';
    const hasCatalogApp = props.catalogApp != null;
    const definition = React.useMemo<NonNullable<PublishTargetRecommendationInput['definition']>>(() =>
      copiedDefinition
        ? (copiedDefinition.kind === 'repository' ? copiedDefinition : { kind: copiedDefinition.kind === 'folder' ? 'folder' : 'stored' })
        : (hasCatalogApp ? { from: 'catalogApp' }
        : definitionKind ? { from: definitionKind } : { kind: 'repository' }),
    [copiedDefinition, hasCatalogApp, definitionKind]);
    // Stepped there is no Review: Setup's named press creates and deploys, and what it answers (the controller's own facts,
    // a refusal, what already exists) shows on Setup under its result (lab deploy-target-step-1129 dt8).
    const draftStep: DeploymentDraftStep = stepped ? handoffPhase && !stepReview ? 'deploying' : formStep
      : stepReview || prepared || partialEnvironment || createOutcomeUnknown ? 'review' : formStep;
    const whereScope = props.lifetime?.scope;
    // The same observed root Compose fact drives Where and the Ask an agent row in both draft layouts.
    const composeRepository = draftStep !== 'review' && !props.copyFrom && !storedDefinition
      && !hasCatalogApp && source?.repository ? source : null;
    const whereProjectRefs = useProjectAccountRows(rows => areServerAccountScopesEqual(rows?.scope, whereScope)
      ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined, composeRepository !== null);
    const rootCompose = React.useMemo(() => {
      if (!composeRepository || !whereScope || !whereProjectRefs) return 'unknown';
      const facts = projectSourceRepositoryFacts(whereScope.serverId, [composeRepository], whereProjectRefs).get(composeRepository.id);
      return facts?.status === 'observed' ? facts.observation.rootFiles.compose : 'unknown';
    }, [composeRepository, whereScope, whereProjectRefs]);
    const repositoryBuild = pickedRepositoryBuild ?? (rootCompose === 'absent' && typedComposePath === null ? 'railpack' : 'compose');
    const explicitPlatformTarget = pickedTargetKey !== null && pickedTargetKey !== OWN_SERVER_TARGET && pickedTargetKey !== CONNECT_SERVER_TARGET
      ? { id: pickedTargetKey, targetClass: 'platform' as const } : undefined;
    const recommendation = resolvePublishTargetRecommendation({
      definition,
      repositoryRootCompose: rootCompose,
      targets: [{ id: OWN_SERVER_TARGET, targetClass: 'ownServer', availability: allMachines == null || chosenPresence === 'unknown' ? 'unknown'
        : chosenPresence === 'online' ? 'available' : 'unavailable',
        accepts: OWN_SERVER_DEPLOYMENT_TARGET_V1.accepts, needs: OWN_SERVER_DEPLOYMENT_TARGET_V1.needs },
        ...platformTargets.map(target => ({ id: target.key, targetClass: 'platform' as const, availability: 'unknown' as const,
          accepts: target.accepts, needs: target.needs, sources: target.sources }))],
      explicitTarget: explicitPlatformTarget,
    });
    const { offeredTargetIds } = recommendation;
    const lastUsedOffered = lastUsedTargetKey !== null && offeredTargetIds.includes(lastUsedTargetKey) ? lastUsedTargetKey : null;
    // Stepped, Where starts with nothing chosen when nothing was used before (lab dt10 where-none) and Continue waits for
    // a pick unless there's only one place. A stored Compose file, image or folder doesn't wait for repository platforms.
    const platformsPending = props.platformAvailable === true && platforms.state.status !== 'ready' && (!storedDefinition || folderDefinition);
    const soleOfferedTarget = !platformsPending && offeredTargetIds.length === 1 ? offeredTargetIds[0] ?? null : null;
    const startingTarget = lastUsedOffered ?? (stepped ? soleOfferedTarget : OWN_SERVER_TARGET);
    // "A machine you have" can't be answered by a person who has none: connecting a server is the choice that continues.
    const startsWithoutMachine = stepped && startingTarget === OWN_SERVER_TARGET && props.lifetime !== null
      && allMachines != null && machines.length === 0 && machineId === null;
    const targetKey = pickedTargetKey ?? (startsWithoutMachine ? CONNECT_SERVER_TARGET : startingTarget);
    const connectServerSelected = targetKey === CONNECT_SERVER_TARGET;
    // Where a taken name was found: another target or another Machine is another place.
    const namePlace = `${targetKey}:${machineId}`;
    const platformTarget = props.platformAvailable === true ? platformTargets.find((target) => target.key === targetKey) ?? null : null;
    const hostedNewProject = !sourceId && (!attachProjectSourceId || openingProject?.repository) ? pastedNewProject : null;
    React.useEffect(() => setPlatformProvider(null), [platformTarget?.key, source?.revision, hostedNewProject?.requestKey]);
    const offeredPlatformTargets = platformTargets.filter(target => offeredTargetIds.includes(target.key));
    // Each offered platform's row says who it would deploy as (lab f-c7–c9); a page draft has no such rows.
    const whereAccountLines = useDeployWhereAccountLines(props.lifetime ?? null, stepped ? offeredPlatformTargets : NO_PLATFORM_TARGETS,
      platformChosenAccount?.targetKey === platformTarget?.key ? platformChosenAccount : null);
    const onPlatform = explicitPlatformTarget !== undefined || platformTarget !== null;
    const folderCompose = useDeploymentFolderCompose({ serverId: props.lifetime?.scope.serverId ?? null, machineId: chosen?.id ?? null,
      folderPath: definitionKind === 'folder' && !onPlatform ? folderPath : null, folderSelection, typedPath: typedComposePath });
    const composePath = typedComposePath ?? folderCompose.foundPath ?? DEFAULT_COMPOSE_PATH;
    const nativeData = !onPlatform && nativeCopySource?.environment.projectSourceId === sourceId
      ? deploymentCopyRestoreDatabases(nativeCopySource) : [];
    const copyBackup = nativeCopySource?.content?.backup;
    const startsEmpty = !onPlatform && copyBackup && !('notNeeded' in copyBackup)
      ? [...new Set(copyBackup.sources.filter(source => source.kind === 'volume'
        || !nativeData.some(({ service }) => service === source.service)).map(source => source.service))] : [];
    const requestedBackup = props.copyLatestBackup;
    const requestedBackupServices = requestedBackup === 'latest'
      ? nativeCopySource ? deploymentCopyLatestBackupServices(nativeCopySource) : []
      : requestedBackup ? [requestedBackup.service] : [];
    const backupChoicePending = requestedBackupServices.some(service => !(service in nativeRestores));
    // The Home can also send a platform's deploys itself, with a token the person lets it read: offered on the active
    // Home for the requester's own repository Project, or a Team's they manage (what the Home admits), for the platform's
    // Git integration. A Team's deploys go only through the private Broker, so a token the Home itself keeps can't serve them.
    const { legacyBrokerOnly, hostedVariablesPlacement, signedSavedSecrets, cloudHome } = useDeploymentCustody(props.lifetime?.scope.serverId ?? '', onPlatform && Boolean(props.lifetime), props.lifetime);
    const teamOwned = (hostedNewProject ?? source)?.owner?.kind === 'team';
    const platformHomeDeployEligible = onPlatform && !folderDefinition && !props.copyFrom && !deploymentNeedsMachine(legacyBrokerOnly, platformTarget)
      && Boolean(props.actions?.createHosted)
      && (hostedNewProject !== null || (source?.repository != null && (source.owner?.kind === 'team' ? projectSourceRead.canManage
        : source.owner?.kind === 'account' && source.owner.accountId === props.lifetime?.scope.accountId)))
      && (!teamOwned || ((signedSavedSecrets || legacyBrokerOnly) && platformTarget !== null
        && requiresPrivateBrokerDeploymentCustodyV1(platformTarget.pluginId, platformTarget.targetKind)))
      && platformTarget?.sourceMethods.includes('gitIntegration') === true;
    const lookedAfterMachineId = !onPlatform && chosen ? chosen.id : null;
    const machineLookAfterDemanded = lookedAfterMachineId !== null && (!stepped || configureVisited);
    const homeOffer = useActiveHomeAlwaysOnOffer(props.lifetime?.scope.serverId ?? null, {
      enabled: platformHomeDeployEligible || machineLookAfterDemanded,
    });
    const homeDeployOffered = platformHomeDeployEligible && homeOffer.kind !== 'unavailable';
    // With no Machine that deploys, the Home is the place; otherwise a Machine deploys, as before, until the person picks the Home.
    // For a Team the Home can then read the Environment, so only the person's own choice sends it, never a missing Machine.
    const homeDeploys = homeDeployOffered && (deployFromHome || (!teamOwned && !machines.some(deploysHere)));
    // A Team's Environment is created first; its platform is checked and linked from the Environment itself.
    const linksAfterCreate = teamOwned && homeDeployOffered && (homeDeploys || chosen === null);
    const linkAfterCreateUnavailable = linksAfterCreate && homeDeploys
      ? privateDeploymentCheckUnavailable(cloudHome && !signedSavedSecrets) : null;
    React.useEffect(() => { if (linksAfterCreate) setPlatformProvider(null); }, [linksAfterCreate]);
    const projectOwner = props.projectChoice ? props.projectChoice.owner : source?.owner
      ?? (openingProject && !openingProject.repository ? openingProject.owner : pastedNewProject?.owner ?? null);
    const sharedMachineStops = useSharedMachineStops({ lifetime: props.lifetime, owner: projectOwner,
      machine: homeDeploys || revising !== null ? null : chosen });
    const platformEnvironment = React.useMemo(() => folderDefinition && chosen
      ? { ...(sourceId ? { projectSourceId: sourceId } : {}), definition, controllerMachineId: chosen.id }
      : sourceId ? { projectSourceId: sourceId, definition, repositoryBranch: branch,
      ...(homeDeploys ? { controllerMachineId: null } : chosen ? { controllerMachineId: chosen.id } : {}) }
      : homeDeploys ? hostedNewProject && { newProject: hostedNewProject, definition, repositoryBranch: branch, controllerMachineId: null }
        : chosen && pastedNewProject && { newProject: pastedNewProject, definition, repositoryBranch: branch, controllerMachineId: chosen.id },
    [sourceId, folderDefinition, definition, branch, chosen?.id, homeDeploys, hostedNewProject, pastedNewProject]);
    // "Looked after by" (lab f-d3/f-d5): the chosen Machine, or the Home's Always-On, with what that costs; its press
    // runs before Create so a refused or pending purchase creates nothing.
    const lookedAfterMachineName = lookedAfterMachineId !== null && chosen ? getMachineDisplayName(chosen, allMachines ?? []) : null;
    const lookedAfterMachineOnline = chosenPresence === 'online';
    // The chosen Machine's provider (its managed record), read only while this Home offers Always-On.
    const lookedAfterOffered = homeOffer.kind !== 'unavailable';
    const lookedAfterProvider = useMachinePowerProvider(props.lifetime?.scope.serverId ?? null,
      lookedAfterOffered ? lookedAfterMachineId : null);
    const lookedAfterMachine = React.useMemo(() => lookedAfterMachineId !== null && lookedAfterMachineName !== null
      ? { id: lookedAfterMachineId, name: lookedAfterMachineName, online: lookedAfterMachineOnline, provider: lookedAfterProvider } : null,
    [lookedAfterMachineId, lookedAfterMachineName, lookedAfterMachineOnline, lookedAfterProvider]);
    const caretakerMachines = React.useMemo(() => {
      if (lookedAfterMachineId === null) return undefined;
      const others = (allMachines ?? [])
        .filter((entry) => entry.id !== lookedAfterMachineId)
        .map((entry) => ({
          id: entry.id,
          name: getMachineDisplayName(entry, allMachines ?? []),
          online: answers(entry),
        }));
      if (others.length === 0) return undefined;
      return lookedAfterMachineName !== null
        ? [{ id: lookedAfterMachineId, name: lookedAfterMachineName, online: lookedAfterMachineOnline }, ...others]
        : others;
    }, [allMachines, answers, lookedAfterMachineId, lookedAfterMachineName, lookedAfterMachineOnline]);
    const alwaysOn = useAlwaysOnLookAfter({ serverId: props.lifetime?.scope.serverId ?? null, machine: lookedAfterMachine,
      caretakerMachines, enabled: machineLookAfterDemanded, readOnly: setupReadOnly || revising !== null,
      testID: 'project-deployments.draft' });
    const setupProviderNotice = onPlatform && platformTarget ? platformProvider?.reviewNotice : null;
    const railpack = !onPlatform && repositoryBuild === 'railpack' && !storedDefinition && !props.copyFrom && !hasCatalogApp
      && effectiveRepository != null;
    const steppedRailpack = stepped && railpack;
    const railpackBuilder = railpack ? machines.find(machine => machine.id === (railpackBuilderId ?? chosen?.id)) ?? null : null;
    const railpackDraft = readDeploymentRailpackDraft(railpackFields);
    const platformStatus = platforms.state.status;
    const platformDefinitionAccepted = targetKey !== null && (connectServerSelected || offeredTargetIds.includes(targetKey));
    // The platform editor is mounted (stepped: from the moment a platform is chosen on Where) whenever it can work.
    const platformEditorMounted = Boolean(!linksAfterCreate && !revising?.link && platformTarget && platformDefinitionAccepted && platformEnvironment && props.lifetime && props.actions);
    const selectedPlatformUnavailable = onPlatform && targetKey !== null && !platformDefinitionAccepted
      && (props.platformAvailable !== true || platformStatus === 'ready');
    // The Configure preflight owner (DEPLOY-ACTIVITY-READ-1113) decides name and port syntax, as the server will.
    const configure = projectDeploymentConfigurePreflightV1({ name, port: imagePort });
    const imagePortValid = configure.port.status === 'valid';
    const imagePortNumber = configure.port.value ?? Number.NaN;
    // A Compose Environment reads the chosen Machine's readiness once; required host settings and an explicit
    // Review precede its setup Plan. Saving can wait for it; nothing runs until Apply.
    const readHostSetup = !stepped || configureVisited;
    const host = useDeployHostReadiness(!readHostSetup || onPlatform || creatingMachine ? null : props.lifetime,
      onPlatform || creatingMachine || chosenPresence !== 'online' ? null : chosen?.id ?? null);
    const [hostApplyState, setHostApply] = React.useState<HostSetupApply | null>(null);
    const hostApply = hostApplyState?.lifetime === props.lifetime ? hostApplyState : null;
    const hostApplyPending = hostApply?.pending === true;
    const hostApplyError = hostApply?.machineId === chosen?.id ? hostApply?.error : null;
    const acceptedHostSetup = hostApply?.operationId ? hostApply : null;
    const hostSetupOperation = useActionOperation(acceptedHostSetup?.operationId
      ? { serverId: acceptedHostSetup.lifetime.scope.serverId, operationId: acceptedHostSetup.operationId } : null,
      acceptedHostSetup ? { machineId: acceptedHostSetup.machineId, actionId: HOST_SETUP_APPLY_ACTION, lifetime: acceptedHostSetup.lifetime } : undefined);
    const refreshHostReadiness = host.refresh;
    React.useEffect(() => {
      if (!acceptedHostSetup?.lifetime.isCurrent() || !hostSetupOperation || !isActionOperationTerminal(hostSetupOperation.snapshot.state)) return;
      if (hostSetupOperation.snapshot.state === 'succeeded') refreshHostReadiness(acceptedHostSetup.lifetime, acceptedHostSetup.machineId);
      setHostApply(previous => previous === acceptedHostSetup ? null : previous);
    }, [acceptedHostSetup, hostSetupOperation, refreshHostReadiness]);
    const applyHostSetup = async () => {
      const lifetime = props.lifetime;
      if (!host.prepared?.ok || !lifetime || !chosen || hostApplyPending) return;
      const request: HostSetupApply = { lifetime, machineId: chosen.id, pending: true, error: null };
      setHostApply(request);
      const settle = (next: HostSetupApply | null) => setHostApply(previous => previous === request ? next : previous);
      let result;
      try {
        result = await hostSetupExecute.confirmed(HOST_SETUP_APPLY_ACTION, host.prepared.input, { surface: 'ui',
          serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId });
      } catch {
        settle({ ...request, pending: false, error: 'managed_request_failed' });
        return;
      }
      if (!lifetime.isCurrent()) return;
      const outcome = classifyHomeActionOutcome(result);
      if (outcome.kind === 'failed') {
        settle({ ...request, pending: false, error: homeDomainFailureCode(outcome.failure) });
        return;
      }
      if (outcome.kind === 'approval_pending') {
        settle(null);
        props.onApprovalRequested(outcome.artifactId);
        return;
      }
      const output = ManagedMachineActionOutputSchemasV1[HOST_SETUP_APPLY_ACTION].safeParse(outcome.result);
      if (!output.success) { settle(null); return; }
      const operationId = output.data.operationId;
      settle({ ...request, operationId });
      openActionOperationDetail({ serverId: lifetime.scope.serverId, operationId });
    };
    const reusableBindings = copyChoices?.secrets.filter(choice => choice.kind !== 'omit' && choice.binding.purpose === 'variable')
      .map(choice => choice.binding) ?? [];
    const valid = !backupChoicePending && !sharedMachineStops &&
      configure.name.status === 'valid' && (!props.projectChoice || projectSelection != null) &&
      !domainChoices?.missingRequired && !domainChoices?.invalidKeys.size && missingVariable === null &&
      (copyChoices?.data.every(choice => choice.kind === 'createEmpty' ? provisionDrafts[choice.targetLinkId] != null
        : choice.kind !== 'reuse' || Boolean(choice.bindings?.length && choice.bindings.every(binding =>
          reusableBindings.some(eligible => environmentSecretBindingIdentityV1(eligible) === environmentSecretBindingIdentityV1(binding))))) ?? true) &&
      (chosen !== null || homeDeploys) && platformDefinitionAccepted
      && (!onPlatform || (linksAfterCreate ? linkAfterCreateUnavailable === null : platformProvider !== null)) &&
      (props.copyFrom !== undefined && props.copyFrom !== null || props.catalogApp != null || (definitionKind === 'image'
        ? imageName.trim().length > 0 && imagePortValid
        : definitionKind === 'folder'
        ? folderPath !== null && (onPlatform || composePath.trim().length > 0)
        : storedDefinition
        ? composeDocument.trim().length > 0
        : branch !== null && (onPlatform || (railpack ? railpackBuilder !== null && railpackDraft.overrides !== null : composePath.trim().length > 0))));
    const { actions, onSaved, onApprovalRequested } = props;
    const openSavedEnvironment = (environmentId: string, projectSourceId: string | null | undefined,
      tab?: DeploymentEnvironmentTabV1, pageFilesKeptFromSource?: CopyCompletion['pageFilesKeptFromSource']) => {
      if (!projectSourceId) { checkCreatedEnvironment(); return; }
      onSaved(environmentId, { projectSourceId, ...(tab ? { tab } : {}) });
      if (pageFilesKeptFromSource && props.copyFrom) {
        const environment = props.copyFrom.content?.name ?? props.copyFrom.environment.id;
        Modal.alert(t('visitorVersions.pagesKeptTitle', { environment }), t('visitorVersions.pagesKeptBody', { environment }));
      }
    };
    const recoveryRevision = partial?.revision;
    const recoveryLifetime = props.lifetime;
    const openDataAdoption = dataAdoption && recoveryEnvironmentId && recoveryRevision !== undefined && recoveryLifetime && actions
      ? async () => {
        const { showManagedDataSheet } = await import('./DeploymentDatabasePage');
        showManagedDataSheet({ initialAdoption: dataAdoption, lifetime: recoveryLifetime, actions, onApproval: onApprovalRequested,
          detail: { environment: { id: recoveryEnvironmentId, revision: recoveryRevision,
            serverId: recoveryLifetime.scope.serverId, controllerMachineId: homeDeploys ? null : chosen?.id ?? null } },
          onLinked: () => openSavedEnvironment(recoveryEnvironmentId, recoveryProjectSourceId),
        });
      } : null;
    // A copy brings its variables along; the platform gets them once it is linked.
    const copiesVariables = props.copyFrom?.content?.bindings.some(binding => binding.purpose === 'variable') === true;
    const openPlatformRecovery = linkRecovery && !dataLinkRecovery && recoveryEnvironmentId && recoveryProjectSourceId
      && recoveryRevision !== undefined && recoveryLifetime && actions ? () => {
        showDeploymentPlatformTargetSheet({
          name: name.trim(), initialRecovery: linkRecovery,
          environment: { id: recoveryEnvironmentId, revision: recoveryRevision, projectSourceId: recoveryProjectSourceId,
            definition, controllerMachineId: chosen?.id },
          ownerAccountId: recoveryLifetime.scope.accountId, lifetime: recoveryLifetime, actions, onApproval: onApprovalRequested,
          hasSavedVariables: copiesVariables,
          onLinked: ({ variablesLeft }) => openSavedEnvironment(recoveryEnvironmentId, recoveryProjectSourceId,
            variablesLeft ? 'variables' : undefined),
        });
      } : null;
    // A retention choice belongs to the Machine it was made for.
    React.useEffect(() => {
      setRetention('alwaysOn');
    }, [chosen?.id]);
    // Draft edits invalidate Create review. Deploy reviews the saved Environment and can outlive a draft refresh.
    const invalidateDraftReview = useEventCallback(() => {
      setPrepared(null);
      setSteppedReview(null);
      if (!reviewingDeploy) answerStepConfirmation(false);
    });
    React.useEffect(() => {
      invalidateDraftReview();
    }, [invalidateDraftReview, projectSelection, name, chosen?.id, branch, composePath, composeDocument, imageName, imagePort, folderPath, folderEnvFiles, storedDefinition, domainChoices, templateChoices, production, deployerMode, deployerPrincipals, retention, onPlatform, copyChoices, platformProvider, provisionDrafts, repositoryBuild, railpackFields, railpackBuilder?.id]);
    // A folder reads home-relative on its own Machine, as Open and the path browser show it.
    const folderLabel = (path: string) => formatPathRelativeToHome(path, chosen?.metadata?.homeDir ?? null);
    const pickFolder = async () => {
      if (!chosen || !props.lifetime) return;
      const machine = chosen.id;
      const path = await openMachinePathBrowserModal({ machineId: machine, serverId: props.lifetime.scope.serverId,
        title: t('newApp.deploy.folderChoose'), initialPath: folderPath ?? chosen.metadata?.homeDir ?? null,
        selectionMode: 'directory' });
      if (!path) return;
      setFolderSelection({ machineId: machine, path });
      // A new Project takes the folder's name until the person gives it their own.
      const project = props.projectChoice;
      const suggested = leafFolderName(path);
      const named = project?.newProjectName.trim();
      if (project?.newProject && suggested && (!named || named === leafFolderName(folderSelection?.path))) project.setNewProjectName(suggested);
    };
    const machineName = (machineId: string) => {
      const machine = (allMachines ?? []).find((entry) => entry.id === machineId);
      return machine ? getMachineDisplayName(machine, allMachines ?? []) : t('approvals.machineNotKnown');
    };

    const wizardAbortRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => { wizardAbortRef.current?.abort(); }, []);

    // Save is explicit creation intent; the host prepares omitted defaults and
    // retains the exact operands. Create runs that retained invocation, never a second preparation.
    const save = async (retryLink?: PlatformLinkRetry, registrySignIn?: RegistrySignInRetry) => {
      if (copyRestore) return;
      if (stepReview) {
        answerStepConfirmation(true);
        return;
      }
      if (createOutcomeUnknown) {
        checkCreatedEnvironment();
        return;
      }
      if (!retryLink && !registrySignIn && partialEnvironment && partial) {
        if (dataLinkRecovery && actions && recoveryLifetime && recoveryEnvironmentId) {
          if (saving) return;
          setSaving(true);
          try {
            const outcome = await runDeploymentAction(() => actions.link(dataLinkRecovery, { confirmed: true }));
            if (!recoveryLifetime.isCurrent()) return;
            if (outcome.kind === 'started') openSavedEnvironment(recoveryEnvironmentId, recoveryProjectSourceId);
            else if (outcome.kind === 'approval') onApprovalRequested(outcome.artifactId);
            else if (outcome.kind === 'refused') setRefusal({ ...outcome, progress: partial,
              failure: outcome.failure ?? { ok: false, errorCode: outcome.code, error: outcome.code } });
          } finally {
            if (recoveryLifetime.isCurrent()) setSaving(false);
          }
        } else if (openDataAdoption) await openDataAdoption();
        else if (openPlatformRecovery) openPlatformRecovery();
        else if (recoveryEnvironmentId) openSavedEnvironment(recoveryEnvironmentId, recoveryProjectSourceId, deploymentPartialRecoveryTab(partial));
        return;
      }
      // A platform Environment deploys from the chosen Machine, or from the Home with no Machine at all.
      const place = homeDeploys ? { kind: 'home' as const }
        : chosen?.installationId ? { kind: 'machine' as const, machine: chosen, installationId: chosen.installationId } : null;
      if (!valid || !actions || !place || saving || !props.lifetime) return;
      const controllerMachineId = place.kind === 'machine' ? place.machine.id : null;
      setSaving(true);
      // Always-On first (lab f-d3/f-d5): a plan checkout, an added server or the enrollment; nothing is created when
      // it stops, and its typed outcome is said under the field.
      if (!retryLink && !registrySignIn && !revising && !await alwaysOn.apply(props.lifetime.scope)) {
        setSaving(false);
        return;
      }
      if (!retryLink && !registrySignIn) setRefusal(null);
      setNameConflict(null);
      if (revising) setDeployAsk(null);
      let createdEnvironment: SavedEnvironment | null = registrySignIn?.draft.saved ?? retryLink?.saved ?? revising?.saved ?? null;
      const earlier = registrySignIn?.draft ?? (retryLink ? savedDraft : revising);
      let createdNewProject = earlier?.createdProject ?? prepared?.createsProject ?? false;
      let attemptedLink: PlatformLinkInput | undefined;
      let run = prepared?.run ?? null;
      let resolvedPastedSource: ProjectSourceV1 | null = savedPastedSourceRef.current;
      wizardAbortRef.current?.abort();
      const wizardAbort = new AbortController();
      wizardAbortRef.current = wizardAbort;
      // The code as Setup shows it, for a new Environment and for a change to the saved one; a catalog app and a copy
      // bring their own.
      const authorDefinition = async () => {
        if (props.copyFrom || props.catalogApp) return undefined;
        if (definitionKind === 'image') return { from: 'image' as const, image: imageName.trim(), port: imagePortNumber };
        // A folder is opened on its Machine (Open's attach) only now, on the person's press; the definition names it.
        if (definitionKind === 'folder' && folderPath !== null && place.kind === 'machine') return {
          from: 'folder' as const,
          workspaceId: await openDeploymentFolderWorkspace(props.lifetime!, { machineId: place.machine.id, path: folderPath }),
          ...(!onPlatform ? { compose: { path: composePath.trim(), profiles: [], services: [] },
            ...(folderEnvFiles ? { includeEnvFiles: true as const } : {}) } : {}),
        };
        if (storedDefinition) return { from: 'compose' as const, document: composeDocument, profiles: [], services: [] };
        const repository = { from: 'repository' as const, ref: branch! };
        return onPlatform ? repository : railpack ? { ...repository, railpack: railpackDraft.overrides! }
          : { ...repository, compose: { path: composePath.trim(), profiles: [], services: [] } };
      };
      const authorEnvironment = (definition: Awaited<ReturnType<typeof authorDefinition>>): AuthoredEnvironment => ({
        ...(definition ? { definition } : {}),
        ...(definition?.from === 'folder' && place.kind === 'machine' ? { buildMachineId: place.machine.id }
          : railpackBuilder ? { buildMachineId: railpackBuilder.id } : {}),
        protection: production ? 'production' : 'nonProduction', deployerMode, deployerPrincipals: [...deployerPrincipals],
      });
      let authored = earlier?.authored ?? null;
      try {
        if (registrySignIn) {
          const { draft, host, selection } = registrySignIn;
          const result = await actions.setBindings({ environmentId: draft.saved.environmentId,
            expectedRevision: draft.saved.revision, remove: [], set: [{ purpose: 'registry', targetLinkId: draft.link.id,
              registryOrigin: `https://${host}`, access: 'pull',
              source: { kind: 'secret', ref: selection.ref, resourceRevision: selection.resourceRevision } }],
          }, { signal: wizardAbort.signal }).catch(readDeploymentActionError);
          if (wizardAbort.signal.aborted) return;
          if (!('ok' in result) || !result.ok) {
            const outcome = 'ok' in result ? readDeploymentActionResult(result, 'refused') : result;
            if (outcome.kind === 'refused') {
              setRefusal(current => current?.kind === 'refused' ? { ...current, registryWriteFailure: outcome } : current);
            } else if (outcome.kind === 'approval') {
              onApprovalRequested(outcome.artifactId);
            }
            return;
          }
          const saved = { ...draft.saved, revision: result.revision };
          createdEnvironment = saved;
          setSavedDraft({ ...draft, saved, registrySignIn: { host, selection } });
          setRefusal(null);
        } else if (revising && !retryLink) {
          // Only what the person changed on Setup is written to the Environment the earlier press saved.
          const next = authorEnvironment(await authorDefinition());
          const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
            JSON.stringify(value) !== JSON.stringify(revising.authored[key as keyof AuthoredEnvironment]))) as AuthoredEnvironment;
          if (Object.keys(patch).length > 0) {
            if (!actions.updateEnvironment) return;
            const { environment } = await readWizardEnvironment(props.lifetime, revising.saved, { signal: wizardAbort.signal });
            const updated = await actions.updateEnvironment(environment, patch, { confirmed: true, signal: wizardAbort.signal })
              .catch((error: unknown) => readDeploymentActionError(error));
            if (!('ok' in updated) || !updated.ok) {
              const outcome = 'ok' in updated ? readDeploymentActionResult(updated, 'refused') : updated;
              setRefusal(outcome.kind === 'refused' ? refusedDeploy(outcome, revising.saved) : outcome);
              return;
            }
            const saved = { ...revising.saved, revision: updated.revision };
            createdEnvironment = saved;
            authored = { ...revising.authored, ...patch };
            setSavedDraft({ ...revising, saved, authored });
          }
        } else if (!retryLink && !run) {
          let pastedCreateTarget: Readonly<{ projectSourceId: string; expectedOwner: ProjectSourceV1['owner'] }>
            | Readonly<{ newProject: DeploymentNewProjectV1 }> | null = null;
          pendingAttachProjectRef.current = null;
          if (props.pastedRepository && place.kind === 'machine') {
            if (attachProjectSourceId) {
              const project = openingProject ?? await attachProjectRead.resolveSource();
              if (!project) {
                setRefusal({ kind: 'refused', reason: 'other', code: 'source_unavailable' });
                return;
              }
              const matches = openingProject ? matchingPastedSource !== null : sameScmHostingRepositoryIdentity(
                readProjectSourceRepositoryIdentityV1(project.repository), pastedRepositoryIdentity,
              );
              if (!project.repository) {
                pastedCreateTarget = { projectSourceId: project.id, expectedOwner: project.owner };
                pendingAttachProjectRef.current = { id: project.id, revision: project.revision };
              } else if (matches) {
                pastedCreateTarget = { projectSourceId: project.id, expectedOwner: project.owner };
                resolvedPastedSource = project;
              } else if (pastedNewProject) {
                pastedCreateTarget = { newProject: pastedNewProject };
              }
            } else if (pastedNewProject) {
              pastedCreateTarget = { newProject: pastedNewProject };
            }
          }
          const resolvedSourceId = pastedCreateTarget && 'projectSourceId' in pastedCreateTarget
            ? pastedCreateTarget.projectSourceId
            : (resolvedPastedSource?.id ?? sourceId);
          if (stepped && resolvedSourceId && !props.copyFrom) {
            const environment = await findWizardEnvironment(props.lifetime, {
              projectSourceId: resolvedSourceId, name: name.trim(), protection: production ? 'production' : 'nonProduction',
              machineId: controllerMachineId, platform: onPlatform ? platformTarget : null,
            }, { signal: wizardAbort.signal });
            if (environment) {
              setNameConflict({ environment, place: namePlace });
              return;
            }
          }
          const hostedCreate = actions.createHosted;
          const hostedPlace: Readonly<{ projectSourceId?: string; newProject?: NonNullable<typeof hostedNewProject> }> = platformEnvironment ?? {};
          const hostedProject = hostedPlace.newProject ? { newProject: hostedPlace.newProject }
            : hostedPlace.projectSourceId ? { projectSourceId: hostedPlace.projectSourceId } : null;
          if (place.kind === 'home' && hostedProject && branch && hostedCreate) {
            createdNewProject = 'newProject' in hostedProject;
            // The Home places the repository Environment with no Machine; that shape carries no Review to prepare.
            const input = { ...hostedProject, controllerMachineId: null, purpose: 'standard' as const, name: name.trim(),
              protection: production ? 'production' as const : 'nonProduction' as const, deployerMode, deployerPrincipals: [...deployerPrincipals],
              definition: { from: 'repository' as const, ref: branch },
              ...(platformTarget ? { intendedPlatform: { pluginId: platformTarget.pluginId, localId: platformTarget.targetId } } : {}) };
            authored = authorEnvironment({ from: 'repository', ref: branch });
            run = () => hostedCreate(withPastedCreateKey(input), undefined, stepped ? confirmFromPress : stepConfirm);
          } else if (place.kind === 'machine') {
          const definitionInput = await authorDefinition();
          authored = authorEnvironment(definitionInput);
          const createProjectTarget = projectSelection && 'newProject' in projectSelection ? { newProject: projectSelection.newProject }
            : projectSelection ? { projectSourceId: projectSelection.projectSourceId,
              ...(props.projectChoice?.owner ? { expectedOwner: props.projectChoice.owner } : {}) }
            : pastedCreateTarget ?? (resolvedSourceId ? { projectSourceId: resolvedSourceId,
              ...(source?.id === resolvedSourceId ? { expectedOwner: source.owner } : {}) } : {});
          createdNewProject = 'newProject' in createProjectTarget;
          const next = await actions.prepareCreate(withPastedCreateKey<Parameters<Actions['prepareCreate']>[0]>({
            ...createProjectTarget,
            name: name.trim(),
            ...(props.copyFrom && copyChoices ? { copyFrom: {
              environmentId: props.copyFrom.environment.id, expectedRevision: props.copyFrom.environment.revision,
              choices: { ...copyChoices, data: [
                ...copyChoices.data.map(choice => choice.kind === 'createEmpty'
                  ? { targetLinkId: choice.targetLinkId, kind: 'createEmpty' as const, provision: provisionDrafts[choice.targetLinkId]! } : choice),
                ...nativeData.flatMap(({ service }) => {
                  const selected = nativeRestores[service];
                  return selected ? [selected] : [];
                }),
              ] },
            }, ...(copiedDefinition?.kind === 'folder'
              // The signed preview needs the exact workspace when the host opens the saved folder.
              ? { definition: { from: 'folder' as const, workspaceId: copiedDefinition.workspaceId } }
              : copiedDefinition?.kind === 'repository' && ref !== null
                ? { definition: { from: 'repository' as const, ref } } : {}) } : { definition: props.catalogApp
              ? { from: 'catalogApp' as const, templateRef: props.catalogApp.templateRef } : definitionInput }),
            ...(domainChoices?.bindings.length ? { domainBindings: domainChoices.bindings } : {}),
            ...(templateChoices.bindings?.length ? { bindings: templateChoices.bindings } : {}),
            protection: production ? 'production' : 'nonProduction',
            purpose: 'standard',
            deployerMode,
            deployerPrincipals: [...deployerPrincipals],
            ...(authored.buildMachineId ? { buildMachineId: authored.buildMachineId } : {}),
            // A platform Environment still deploys from a Machine: the chosen one is its controller.
            ...(definitionInput?.from === 'folder' ? { controllerMachineId: place.machine.id } : {}),
            ...(onPlatform && platformTarget ? { intendedPlatform: { pluginId: platformTarget.pluginId, localId: platformTarget.targetId } } : {}),
            ...(onPlatform ? { controllerMachineId: place.machine.id } : {
              firstTargetLink: { machines: [{ machineId: place.machine.id, installationId: place.installationId }] },
              ...(alwaysOn.selectedCaretakerMachineId && alwaysOn.selectedCaretakerMachineId !== place.machine.id
                ? { healthObserverMachineId: alwaysOn.selectedCaretakerMachineId } : {}),
              ...deploymentManagedRetention(retention),
            }),
          }), undefined, stepped ? confirmFromPress : createFromReview, !stepped || !props.catalogApp);
          if (!stepped) {
            if (!next.review) throw new HappyError('invalid_action_output', false, { code: 'invalid_action_output' });
            setPrepared({ review: next.review, run: next.run, createsProject: createdNewProject });
            return;
          }
          setSteppedReview(next.review);
          run = next.run;
          }
        }
        const savedLink = registrySignIn?.draft.link ?? revising?.link;
        let runtimeTargetLinkId: string | null = savedLink?.id ?? null;
        let runtimeTargetLinkRevision: number | undefined = savedLink?.revision;
        let hostedBrokerEntry = savedLink?.hostedBrokerEntry;
        let targetClaim = savedLink?.targetClaim;
        // What the press saved, for Back after its first deploy fails; the place it chose stays the Environment's.
        const keepSavedDraft = (environment: SavedEnvironment, link: SavedDraft['link']) => {
          const { projectSourceId } = environment;
          if (!stepped || props.copyFrom || !authored || !projectSourceId) return;
          const next = authored;
          setSavedDraft(current => ({ ...current, saved: { ...environment, projectSourceId }, createdProject: createdNewProject, authored: next, link }));
          if (place.kind === 'machine') setMachineId(place.machine.id);
          if (targetKey !== null) setTargetKey(targetKey);
        };
        let continuesCopyRestore = false;
        if (!createdEnvironment) {
          if (!run) return;
          const created = await run();
          if (!created.ok) {
            setRefusal(readDeploymentActionResult(created, 'refused'));
            return;
          }
          pastedEnvironmentKey.current = null;
          const attachProject = pendingAttachProjectRef.current;
          createdEnvironment = { environmentId: created.environmentId, revision: created.revision,
            projectSourceId: created.projectSourceId ?? attachProject?.id ?? resolvedPastedSource?.id ?? sourceId ?? undefined,
            pageFilesKeptFromSource: created.pageFilesKeptFromSource };
          keepSavedDraft(createdEnvironment, created.runtimeTargetLinkId ? { id: created.runtimeTargetLinkId, provider: null } : null);
          continuesCopyRestore = Boolean(created.copyRestores?.length);
          runtimeTargetLinkId = created.runtimeTargetLinkId ?? null;
        }
        const attachProject = pendingAttachProjectRef.current;
        if (attachProject && props.pastedRepository && !resolvedPastedSource) {
          const persisted = await persistPastedRepositorySource({
            lifetime: props.lifetime,
            selector: props.pastedRepository.selector,
            project: attachProject,
          });
          if (!persisted.ok) {
            const { code } = persisted;
            setRefusal({ ...readDeploymentRefusal(code), failure: { ok: false, errorCode: code, error: code },
              progress: { kind: 'partial', ...createdEnvironment, phase: 'repository', savedSecrets: [], errorCode: code } });
            return;
          }
          resolvedPastedSource = persisted.source;
          savedPastedSourceRef.current = persisted.source;
          setSavedPastedSource(persisted.source);
          pendingAttachProjectRef.current = null;
        }
        if (continuesCopyRestore) {
          if (createdEnvironment.projectSourceId) {
            setCopyRestore({ environmentId: createdEnvironment.environmentId, projectSourceId: createdEnvironment.projectSourceId,
              pageFilesKeptFromSource: createdEnvironment.pageFilesKeptFromSource });
          } else {
            openSavedEnvironment(createdEnvironment.environmentId, createdEnvironment.projectSourceId);
          }
          return;
        }
        if (platformTarget && platformProvider && !savedLink) {
          // An existing resource links as reviewed; Create new makes it now, through the editor's own create intent.
          const environment = { id: createdEnvironment.environmentId, revision: createdEnvironment.revision };
          const linkInput = retryLink?.input ?? (platformProvider.kind === 'existing'
            ? buildPlatformTargetLinkInput({ target: platformTarget, environment, provider: platformProvider.provider })
            : await buildPlatformTargetCreateLinkInput({ serverId: props.lifetime.scope.serverId, target: platformTarget, environment,
              requestKey: platformProvider.requestKey, providerCreate: platformProvider.providerCreate }));
          if (!linkInput) {
            setRefusal(refusedPlatformLink({ kind: 'refused', reason: 'other', code: 'invalid_parameters' }, createdEnvironment));
            return;
          }
          attemptedLink = linkInput;
          const linked = await actions.link(linkInput, { confirmed: true });
          if (!linked.ok) {
            const incomplete = linked.error === 'deployment_link_incomplete' ? linked : null;
            const outcome = readDeploymentActionResult(incomplete?.failure
              ? { ...incomplete.failure, error: incomplete.error } : linked);
            if (outcome.kind === 'refused') setRefusal(refusedPlatformLink(outcome, createdEnvironment, incomplete?.recovery, attemptedLink));
            return;
          }
          attemptedLink = undefined;
          if (retryLink) setRefusal(null);
          runtimeTargetLinkId = linked.targetLinkId;
          runtimeTargetLinkRevision = 'targetLinkRevision' in linked ? linked.targetLinkRevision : undefined;
          hostedBrokerEntry = 'hostedBrokerEntry' in linked ? linked.hostedBrokerEntry : undefined;
          targetClaim = 'targetClaim' in linked ? linked.targetClaim : undefined;
          createdEnvironment = { ...createdEnvironment, revision: linked.revision };
          // Sent before the deploy below; what is left is settled in Variables first.
          const sent = copiesVariables && (place.kind === 'machine' || canSendHostedDeploymentVariables(hostedVariablesPlacement, hostedBrokerEntry))
            ? await sendSavedPlatformVariables(actions.setBindings, createdEnvironment, onApprovalRequested) : null;
          if (sent?.revision !== undefined) createdEnvironment = { ...createdEnvironment, revision: sent.revision };
          runtimeTargetLinkRevision = sent?.targetLinkRevision ?? runtimeTargetLinkRevision;
          keepSavedDraft(createdEnvironment, { id: linked.targetLinkId, provider: platformProvider,
            ...(runtimeTargetLinkRevision !== undefined ? { revision: runtimeTargetLinkRevision } : {}),
            ...(hostedBrokerEntry ? { hostedBrokerEntry } : {}),
            ...(targetClaim ? { targetClaim } : {}) });
          if (copiesVariables && !sent?.allSent) {
            openSavedEnvironment(createdEnvironment.environmentId, createdEnvironment.projectSourceId, 'variables',
              createdEnvironment.pageFilesKeptFromSource);
            return;
          }
        }
        // A Team's Environment goes on from its own page, where the platform is checked and linked (the page's own sheet);
        // closing that leaves the Environment there with the same way to link it.
        if (linksAfterCreate && place.kind === 'home' && createdEnvironment.projectSourceId) {
          openSavedEnvironment(createdEnvironment.environmentId, createdEnvironment.projectSourceId);
          showDeploymentPlatformTargetSheet({
            name: name.trim(), initialTargetKey: platformTarget?.key ?? null,
            environment: { id: createdEnvironment.environmentId, revision: createdEnvironment.revision,
              projectSourceId: createdEnvironment.projectSourceId, definition, controllerMachineId: null },
            ownerAccountId: props.lifetime.scope.accountId, lifetime: props.lifetime, actions, onApproval: onApprovalRequested,
            ...(projectOwner?.kind === 'team' ? { teamId: projectOwner.teamId } : {}),
          });
          return;
        }
        // Stepped, the same press deploys what it created, through the Deploy Action and its admission, as the
        // Environment's own Deploy does (one press, the existing Actions in sequence; no second confirmation step).
        const handoffTarget = stepped && createdEnvironment.projectSourceId
          ? { environmentId: createdEnvironment.environmentId, projectSourceId: createdEnvironment.projectSourceId,
            // Its card tells this deploy from the one that failed before it.
            ...(revising?.attempted ? { redeploy: true as const } : {}) } : null;
        if (revising?.attempted) setRedeployEarlierId(undefined);
        let dispatchedDeploy = false;
        let deployHandoff: ReturnType<typeof readDeployHandoff> = null;
        if (stepped && actions.deploy && runtimeTargetLinkId) {
          dispatchedDeploy = true;
          const sourceMethod = onPlatform ? readPreparedPlatformSourceMethod(platformProvider) : undefined;
          const deployRef = !storedDefinition && !props.catalogApp && !props.copyFrom ? branch : null;
          let sentDeploy = false;
          let reviewedProviderNotice = detailsOpen ? setupProviderNotice : null;
          const checkoutNotice = detailsOpen ? null : setupProviderNotice ?? null;
          setCheckoutProviderNotice(checkoutNotice);
          const preparedProviderAccountId = onPlatform && platformProvider
            ? platformProvider.kind === 'existing'
              ? platformProvider.provider.providerIdentity.providerAccountId
              : typeof platformProvider.providerCreate.providerAccountId === 'string'
                ? platformProvider.providerCreate.providerAccountId
                : undefined
            : undefined;
          const setupFacts = { environmentId: createdEnvironment.environmentId, targetLinkId: runtimeTargetLinkId, machineId: controllerMachineId,
            sourceMethod, ref: deployRef,
            ...(onPlatform && (platformAccount?.accountId || preparedProviderAccountId) ? {
              renderedProviderAccount: {
                ...(platformAccount?.accountId ? { credentialAccountId: platformAccount.accountId } : {}),
                ...(preparedProviderAccountId ? { providerAccountId: preparedProviderAccountId } : {}),
              },
            } : {}) };
          const createdProjectSourceId = createdEnvironment.projectSourceId;
          const createdRevision = createdEnvironment.revision;
          const deployed = await deployCreatedEnvironment({ lifetime: props.lifetime, deploy: actions.deploy,
            resolveSource: async () => {
              if (resolvedPastedSource) return resolvedPastedSource;
              if (!props.pastedRepository || !createdNewProject || !createdProjectSourceId || !props.lifetime) return resolveSource();
              const reader = readProjectSourcesCatalog(props.lifetime, executeProjectSourceAction).readSource(createdProjectSourceId);
              const resolved = await reader.settle();
              if (resolved) return resolved;
              const code = reader.controller.getSnapshot().issue ?? 'source_unavailable';
              throw new HappyError(code, false, { code });
            },
            environmentId: createdEnvironment.environmentId, targetLinkId: runtimeTargetLinkId, ref: deployRef,
            projectSourceId: createdEnvironment.projectSourceId, targetLinkRevision: runtimeTargetLinkRevision,
            environmentRevision: createdRevision, projectSource: resolvedPastedSource ?? source,
            controllerMachineId, platform: onPlatform, sourceMethod,
            ...(place.kind === 'home' ? { hostedCredential: readPreparedPlatformHostedCredential(platformProvider) ?? undefined,
              hostedBrokerEntry, hostedTarget: platformTarget, hostedProvider: platformProvider?.kind === 'existing'
                ? { ...platformProvider.provider, ...(targetClaim ? { targetClaim } : {}) } : undefined } : {}),
            // Setup is the review (R6 D4): what its press showed answers Deploy's carried review; only new facts ask.
            confirm: (request) => {
              const { actionId, input, preview } = request;
              const facts = readDeployReviewNews({ actionId, input, preview }, { ...setupFacts,
                ...(reviewedProviderNotice ? { renderedProviderNotice: reviewedProviderNotice } : {}) });
              if (facts.length === 0) return Promise.resolve(true);
              setDeployAsk({ facts, existing: false, environmentId: setupFacts.environmentId, projectSourceId: createdProjectSourceId,
                revision: createdRevision,
                createdProject: createdNewProject });
              // A Machine's inspected review (services, risks, ports) stands as the ask's items; its full record and the
              // other asks' facts wait behind Technical details (lab f-d12).
              setDeployAskOpen(false);
              return confirmFromPress(request);
            },
            onDispatch: () => {
              // The receipt answers admission. Keep Setup available for a pre-admission refusal.
              sentDeploy = true;
              if (handoffTarget) setHandoff(current => current ?? { ...handoffTarget, progress: null });
            },
            confirmCheckout: async request => {
              const accepted = await stepConfirm(request);
              if (accepted && checkoutNotice) reviewedProviderNotice = checkoutNotice;
              return accepted;
            } });
          // The admitted receipt owns the hand-off, including the cancelled Deploy result.
          deployHandoff = readDeployHandoff(deployed, sentDeploy);
          if (deployed.kind === 'approval' || (deployed.kind === 'refused' && (!handoffTarget || !deployHandoff))) {
            setHandoff(null);
            if (deployed.kind === 'approval') {
              if (stepped) setRefusal(deployed);
              else onApprovalRequested(deployed.artifactId);
            } else if (!discardingRef.current) {
              setRefusal(refusedDeploy(deployed, createdEnvironment));
            }
            return;
          }
        }
        // The place an app was deployed to is what Where offers first next time, on this device.
        if (stepped && targetKey !== null) rememberDeployTargetLastUsed(props.lifetime.scope, targetKey);
        // Stepped, the dialog stays: it hands off in place to the Environment's own deploy card (lab dt8/dt10), whose
        // live steps and address the person watches here; the Environment page is one press away, never a jump.
        if (handoffTarget && dispatchedDeploy) {
          setHandoff(current => ({ ...(current?.progress ? current : { ...handoffTarget, progress: HANDOFF_DEPLOYING }),
            ...deployHandoff }));
          return;
        }
        openSavedEnvironment(createdEnvironment.environmentId, createdEnvironment.projectSourceId, undefined,
          createdEnvironment.pageFilesKeptFromSource);
      } catch (error) {
        if (wizardAbort.signal.aborted) return;
        setHandoff(null);
        // Declining the controller's review in this step is the person's answer, not a failure.
        if (isActionApprovalDeclinedErrorCode((error as { code?: unknown } | null)?.code)) return;
        const outcome = readDeploymentActionError(error);
        const redeployEnvironment = registrySignIn ? createdEnvironment : revising?.saved;
        if (redeployEnvironment && !attemptedLink && outcome.kind === 'refused') {
          setRefusal(refusedDeploy(outcome, redeployEnvironment));
          return;
        }
        if (props.catalogApp && outcome.kind === 'refused' && outcome.code === 'template_variable_required') {
          setPrepared(null);
          setFormStep('configure');
        }
        if (outcome.kind === 'approval' && !stepped) {
          if (createdEnvironment) openSavedEnvironment(createdEnvironment.environmentId, createdEnvironment.projectSourceId, 'settings',
            createdEnvironment.pageFilesKeptFromSource);
          onApprovalRequested(outcome.artifactId);
        }
        setRefusal(createdEnvironment && outcome.kind === 'refused'
          ? refusedPlatformLink(outcome, createdEnvironment, undefined, attemptedLink) : outcome);
      } finally {
        setCheckoutProviderNotice(null);
        setSteppedReview(null);
        setSaving(false);
      }
    };

    // "Use <Environment>" (R6 D9): the chosen resource already belongs to that Environment, so its press deploys it, in this
    // dialog, instead of creating another one: the Environment's own Deploy, through the same Deploy Action and checkout
    // preparation as after Create, handing off to its deploy card here. Its carried review always asks in place.
    const deployExisting = async (existing: Readonly<{ environmentId: string; projectSourceId: string; targetLinkId: string }>) => {
      if (!actions?.deploy || !props.lifetime || !chosen || saving) return;
      setSaving(true);
      setRefusal(null);
      const handoffTarget = { environmentId: existing.environmentId, projectSourceId: existing.projectSourceId, redeploy: true as const };
      setRedeployEarlierId(undefined);
      wizardAbortRef.current?.abort();
      const wizardAbort = new AbortController();
      wizardAbortRef.current = wizardAbort;
      try {
        const detail = await readWizardEnvironment(props.lifetime, existing, { signal: wizardAbort.signal });
        if (!detail.content) throw new HappyError('deployment_content_unavailable', false, { code: 'deployment_content_unavailable' });
        const { environment, content: { definition } } = detail;
        const ref = definition.kind === 'repository' ? definition.ref : null;
        const projectSource = [source, attachProjectRead.source?.source].find(candidate => candidate?.id === existing.projectSourceId);
        const hostedRequest = readHostedDeploymentTarget({ ...detail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail) }, existing.targetLinkId,
          { operation: 'vercel.deploy', branch: ref ?? undefined }, { source: projectSource });
        let sentDeploy = false;
        const deployed = await deployCreatedEnvironment({ lifetime: props.lifetime, deploy: actions.deploy, resolveSource,
          environmentId: existing.environmentId, targetLinkId: existing.targetLinkId, ref, environmentRevision: environment.revision,
          controllerMachineId: environment.controllerMachineId, hostedRequest: hostedRequest ?? undefined,
          platform: onPlatform, sourceMethod: undefined,
          // That Environment's own ref, controller, delivery and credential were never on Setup: its review always asks in
          // place, as the after-Create review did before R6 D4 (SEC-BATCH-6 M1).
          confirm: (request) => {
            setDeployAsk({ facts: [], existing: true, environmentId: existing.environmentId });
            setDeployAskOpen(false);
            return confirmFromPress(request);
          },
          onDispatch: () => { sentDeploy = true; setHandoff(current => current ?? { ...handoffTarget, progress: null }); },
          confirmCheckout: stepConfirm });
        const deployHandoff = readDeployHandoff(deployed, sentDeploy);
        if (deployed.kind === 'approval' || (deployed.kind === 'refused' && !deployHandoff)) {
          setHandoff(null);
          if (deployed.kind === 'approval') {
            if (stepped) setRefusal(deployed);
            else onApprovalRequested(deployed.artifactId);
          } else setRefusal(refusedDeploy(deployed, { ...handoffTarget, revision: environment.revision }));
          return;
        }
        setHandoff(current => ({ ...(current?.progress ? current : { ...handoffTarget, progress: HANDOFF_DEPLOYING }),
          ...deployHandoff }));
      } catch (error) {
        if (wizardAbort.signal.aborted) return;
        setHandoff(null);
        if (isActionApprovalDeclinedErrorCode((error as { code?: unknown } | null)?.code)) return;
        setRefusal(readDeploymentActionError(error));
      } finally {
        setSaving(false);
      }
    };
    const chooseExisting = useEventCallback((existing: Readonly<{ environment: DeploymentEnvironmentRefV1; targetLinkId: string }>) => {
      // Use stands on Where's platform row; its ask is Setup's, as a press there would show it.
      if (stepped) { setConfigureVisited(true); setFormStep('configure'); }
      void deployExisting({ environmentId: existing.environment.environmentId, projectSourceId: existing.environment.projectSourceId,
        targetLinkId: existing.targetLinkId });
    });

    // Turning on a plugin happens in Plugins; a hosted flow steps aside first. A tile that goes there is an action
    // among the choices, never one of them (DESIGN-ACCEPT-2 M1, lab jdF-where).
    const openPlugins = () => {
        if (stepped) props.onDiscard();
        router.push(PLUGINS_APP_ROUTE);
    };
    const ownServerWhere = stepped && draftStep === 'where' && !props.copyFrom;
    const catalogProvidesCompose = ownServerWhere && props.catalogApp != null;
    const generatesComposeFromImage = ownServerWhere && definitionKind === 'image' && !catalogProvidesCompose;

    // The recommender's own reason (P60 R3) stands on the place it recommends, in place of that place's generic line;
    // a more specific fact about this draft (a catalog's or image's Compose, Railpack, no root Compose) still leads.
    // Unstepped, the Where section's description already says it.
    const recommendedReason = stepped ? deploymentRecommendationReason(recommendation) : null;
    const reasonFor = (id: string) => recommendedReason !== null && recommendation.target?.id === id ? recommendedReason : null;
    // The chosen platform says itself what comes after Create, where its reason doesn't lead.
    const saysLinkLater = (id: string) => linksAfterCreate && id === targetKey && reasonFor(id) === null;
    const targetTiles: Array<SelectionTile<string>> = [
      { id: OWN_SERVER_TARGET, icon: 'hard-drives', title: t('projects.deployments.platformLink.onMachine'),
        subtitle: catalogProvidesCompose ? t('newApp.deploy.whereCatalogCompose')
          : generatesComposeFromImage ? t('newApp.deploy.whereImageCompose')
          : ownServerWhere && railpack && rootCompose === 'absent' ? t('newApp.deploy.whereBuildsCode')
          : railpack ? t('projects.deployments.preparation.railpack.chooseRailpack')
          : ownServerWhere && rootCompose === 'absent' ? t('newApp.deploy.whereNoRootCompose')
          : reasonFor(OWN_SERVER_TARGET) ?? t('projects.deployments.whereDescription') },
      ...offeredPlatformTargets.map((target): SelectionTile<string> => {
        const subtitle = saysLinkLater(target.key) ? t('projects.deployments.platformLink.platformLater')
          : reasonFor(target.key) ?? target.description;
        return { id: target.key, title: target.title, mark: <PluginMark title={target.title} pluginId={target.pluginId} />,
          ...(subtitle ? { subtitle } : {}) };
      }),
      ...(selectedPlatformUnavailable && targetKey !== null ? [{ id: targetKey,
        title: t('common.unavailable'), subtitle: recommendation.target?.id ?? targetKey, disabled: true } satisfies SelectionTile<string>] : []),
      // The tiles keep their place while the read answers; each other state says itself once, with its next step.
      ...(recommendation.evidence.includes('stored_definition') ? [] : platformStatus === 'loading'
        ? [{ id: LOADING_TILE, icon: 'cube', title: t('projects.deployments.platformLink.loading'), disabled: true } satisfies SelectionTile<string>]
        : platformStatus === 'failed'
          ? [{ id: RETRY_TILE, icon: 'cube', title: t('projects.deployments.platformLink.failed'), subtitle: t('common.retry') } satisfies SelectionTile<string>]
          : platformTargets.length === 0
            ? [{ id: PLUGINS_TILE, icon: 'cube', action: openPlugins, title: t('projects.deployments.platformLink.usePlatform'),
                subtitle: t('projects.deployments.platformLink.emptyBody') } satisfies SelectionTile<string>]
            : []),
    ];
    // Stepped (lab deploy-target-step-1129 dt12): every place is the same card in two columns, platforms first, then the
    // Machine, then the places that can't run this app (disabled, with the reason), then More platforms. No badge leads:
    // each card says what the place is and, in its footer, who it deploys as; the place used last says so.
    const choiceTiles = targetTiles.filter(tile => tile.id !== PLUGINS_TILE);
    // A platform the definition can't use leaves the grid for one muted list with the one shared reason (whereM).
    const repositoryOnlyPlatforms = platformTargets.filter(target =>
      recommendation.corrections.some(correction => correction.targetId === target.key && correction.kind === 'prepare_repository'));
    // Several platforms share one reason, said for all of them (R14-D11).
    const repositoryOnlyReason = repositoryOnlyPlatforms.length === 0 ? undefined
      : deploymentActionRefusalRemedy(DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION, definition, repositoryOnlyPlatforms.length);
    const chooseTarget = (next: string | null) => {
      if (next === null || next === LOADING_TILE) return;
      if (next === RETRY_TILE) { platforms.retry(); return; }
      setTargetKey(next);
    };

    const saveTitle = dataLinkRecovery || openDataAdoption ? t('projects.deployments.managedData.connectToCopy')
        : openPlatformRecovery ? t('projects.deployments.platformLink.finishLinking')
        : createOutcomeUnknown || recoveryEnvironmentId
        ? recoveryProjectSourceId && recoveryEnvironmentId ? t('projects.deployments.openEnvironment') : t('projects.deployments.createOutcomeCheck')
        : props.copyFrom
        // On the review itself the primary says what it does, as Create does (PAGE-ACCEPT-176 R13-D8).
        ? stepReview || prepared ? t('projects.deployments.creationReview.createCopy') : t('newApp.deploy.review')
        : prepared
        ? t('projects.deployments.creationReview.create')
        : t('projects.deployments.saveEnvironment');
    const saveAction = {
      title: saveTitle,
      onPress: () => {
        void save();
      },
      disabled: stepReview ? false : discarding ? true : createOutcomeUnknown ? saving : partialEnvironment ? saving : !valid || !actions || saving,
      loading: saving && !stepReview,
      testID: 'project-deployments.draft.save',
    };

    // Where continues only on a Machine that answers (whereErr): an away one says so in its tile instead.
    // Stepped, the Machine is chosen on Setup (its picker is on the platform's card, or is the Machine target's own field),
    // so Where continues once a place is chosen; Setup waits for an answering Machine instead.
    // Stepped, a platform's account and resource are chosen in its own Where row (lab deploy-flow-final-1203 f-c7–c9):
    // Where continues once that row has what the platform needs, and the footer says what is still missing.
    const platformPlaceWaiting = stepped && onPlatform && !linksAfterCreate && platformProvider === null && platformPlaceAsks ? platformWaitingFor : null;
    // Setup on a saved Environment has no Where before it: a place it still needs is answered here.
    const placeOnSetup = draftStep === 'configure' && !linksAfterCreate && !revising?.link && (platformPlaceAsks || placeLatchedOnSetup || revising !== null);
    React.useEffect(() => { setPlaceLatchedOnSetup(placeOnSetup); }, [placeOnSetup]);
    const whereReady = connectServerSelected
      ? Boolean(props.lifetime)
      : (homeDeploys || linksAfterCreate || (chosen !== null && (stepped || answers(chosen)))) && platformDefinitionAccepted
        && platformPlaceWaiting === null;
    const setupWaitsForMachine = stepped && !homeDeploys && chosen !== null && !answers(chosen);
    // Every deploy, a platform's too, runs from an answering Machine; without one Where says so where Continue is.
    // A platform with no answering Machine at all says why and leads to adding one, in place of the footer's wait
    // line (PAGE-ACCEPT-176 R8-D6); a chosen away Machine keeps its own card's guide. Only a settled inventory can say
    // none answers: before the Home's first Machine list arrives the answer is unknown, not no.
    // The Home deploying instead needs no Machine at all.
    const platformNeedsMachine = draftStep === 'where' && onPlatform && platformDefinitionAccepted && allMachines != null
      && !homeDeployOffered && !machines.some(answers);
    const whereWaitingFor = draftStep === 'where' && !connectServerSelected && platformDefinitionAccepted && !platformNeedsMachine
      && !homeDeploys && !linksAfterCreate && (chosen === null || (!stepped && !answers(chosen))) ? t('newApp.deploy.waitMachine')
      : draftStep === 'where' ? platformPlaceWaiting : null;
    // Configure's Review waits for what the person still has to fill, first empty field first, in the footer where Where's
    // wait is said (DESIGN-ACCEPT-3): an image draft's image and port, then the new Project's name.
    const imageDraft = definitionKind === 'image' && (props.copyFrom === undefined || props.copyFrom === null) && props.catalogApp == null;
    const definitionWaitingFor =
      domainChoices?.missingRequired ? t('capabilities.store.appPage.domainRequired')
      : domainChoices?.invalidKeys.size ? t('capabilities.store.appPage.domainInvalid')
      : missingVariable !== null ? t('session.actionsDraft.validation.requiredField', { field: missingVariable })
      : imageDraft && imageName.trim().length === 0 ? t('newApp.deploy.configureNeeds.image')
      : imageDraft && !imagePortValid ? t('newApp.deploy.configureNeeds.port')
      : definitionKind === 'folder' && !props.copyFrom && folderPath === null ? t('newApp.deploy.configureNeeds.folder')
      : effectiveRepository != null && !storedDefinition && !props.copyFrom && branch === null ? t('newApp.deploy.configureNeeds.branch')
      : railpack && railpackDraft.invalidField === 'port' ? t('newApp.deploy.configureNeeds.port')
      : railpack && railpackDraft.overrides === null ? t('errors.invalidFormat')
      : null;
    const platformWaiting = linksAfterCreate
      ? !homeDeploys ? t('projects.deployments.platformLink.chooseDeploysFrom')
        : linkAfterCreateUnavailable === null ? null : t(linkAfterCreateUnavailable)
      : onPlatform && !revising?.link && platformProvider === null ? platformWaitingFor : null;
    const projectWaiting = props.projectChoice && projectSelection == null ? t('newApp.deploy.configureNeeds.project') : null;
    const configureWaitingFor = draftStep !== 'configure' ? null
      : setupWaitsForMachine && !partialEnvironment && !createOutcomeUnknown ? t('newApp.deploy.waitMachine')
      : sharedMachineStops ? t('newApp.deploy.sharedMachine.wait')
      : definitionWaitingFor ?? projectWaiting ?? platformWaiting;
    // A greyed Save says why (UI-FIDELITY-R2 F5b): the first thing still missing, in the order the page asks for it.
    const saveDisabledReason = !saveAction.disabled || saving || stepReview || partialEnvironment || createOutcomeUnknown ? null
      : configure.name.status !== 'valid' ? t('newApp.deploy.configureNeeds.name')
      : projectWaiting
      ?? (chosen === null && !homeDeploys ? platformWaiting ?? t('newApp.deploy.waitMachine') : sharedMachineStops ? t('newApp.deploy.sharedMachine.wait') : null)
      ?? definitionWaitingFor
      ?? (!props.copyFrom && props.catalogApp == null && storedDefinition && definitionKind !== 'image' && definitionKind !== 'folder'
        && composeDocument.trim().length === 0 ? t('newApp.deploy.configureNeeds.compose') : null)
      ?? platformWaiting ?? (backupChoicePending ? t('projects.deployments.settingsSections.previewEditor.nativeCapture') : null);
    const saveWithReason = saveDisabledReason ? { ...saveAction, disabledReason: saveDisabledReason } : saveAction;
    const openHandoffEnvironment = useEventCallback(() => {
      if (handoff) openSavedEnvironment(handoff.environmentId, handoff.projectSourceId);
    });
    const addHandoffAddress = useEventCallback(() => {
      if (!handoff) return;
      openInlineAddDraft(inlineAddDraftKey(props.lifetime?.scope ?? null, handoff.environmentId, 'domains'), true);
      openSavedEnvironment(handoff.environmentId, handoff.projectSourceId, 'domains');
    });
    const openConnectMachine = useEventCallback(() => {
      if (!props.lifetime) return;
      presentMachineAddSheet({
        purpose: 'machine',
        serverId: props.lifetime.scope.serverId,
        // A server is reached over SSH; the computer in front of the person is one press away.
        initialPath: 'ssh',
        onUseMachine: ({ machineId: arrivedMachineId }) => {
          setMachineId(arrivedMachineId);
          if (connectServerSelected) setTargetKey(OWN_SERVER_TARGET);
          if (stepped && draftStep === 'where') {
            setConfigureVisited(true);
            setFormStep('configure');
          }
        },
      });
    });
    // Both recovery presses use Setup's Deploy once it stands on the saved Environment.
    const deployRevised = useEventCallback(() => { setDeployingRevised(false); void save(); });
    React.useEffect(() => { if (deployingRevised) deployRevised(); }, [deployingRevised, deployRevised]);
    const pressStep = useEventCallback(() => {
      if (missingCompose && reviseSaved) { reviseSaved(true); setDeployingRevised(true); return; }
      if (draftStep === 'deploying') {
        if (handoffFooter?.primary === 'retry') {
          if (!saving && reviseSaved) { reviseSaved(false); setDeployingRevised(true); }
        } else if (handoffFooter?.primary === 'openEnvironment') openHandoffEnvironment();
        else props.onDiscard();
        return;
      }
      if (draftStep !== 'where') { void save(); return; }
      if (!whereReady) return;
      if (connectServerSelected) {
        if (!props.lifetime) return;
        openConnectMachine();
        return;
      }
      setConfigureVisited(true);
      setFormStep('configure');
    });
    const exitUnconfirmedDraft = () => { if (props.steps) props.steps.onExit(false); else props.onDiscard(); };
    // A failed or canceled first deploy leads back to Setup on the Environment it saved. A resource the platform already
    // made waits for its own link first.
    const failedSavedDeploy = draftStep === 'deploying'
      ? (handoffPhase?.phase === 'failed' || handoffPhase?.phase === 'cancelled') && handoff?.environmentId === savedDraft?.saved.environmentId
      : partialEnvironment && !linkRecovery && partial?.environmentId === savedDraft?.saved.environmentId;
    // The repository has no such Compose file: the main press builds it automatically instead, and Back has that picked
    // unless the person typed the path themselves.
    const missingCompose = stepped && savedDraft && failedSavedDeploy && !createOutcomeUnknown && refusal?.kind === 'refused'
      && savedDraft.authored.definition?.from === 'repository' && savedDraft.authored.definition.compose
      ? readMissingComposeFileText(savedDraft.authored.definition.compose.path, refusal.code, refusal.failure?.details, refusal.failure?.failureCause)
      : null;
    const reviseSaved = savedDraft !== null && failedSavedDeploy ? (
      automatic = missingCompose !== null && composePath.trim() === DEFAULT_COMPOSE_PATH) => {
      if (automatic) setRepositoryBuild('railpack');
      if (draftStep === 'deploying') setSavedDraft({ ...savedDraft, attempted: true });
      setHandoff(null);
      setRunHead(null);
      setRefusal(null);
      setEditingSaved(true);
      setConfigureVisited(true);
      setFormStep('configure');
    } : null;
    const handoffFooter = handoffPhase ? deploymentFirstDeployFooter(handoffPhase.phase, runHead?.canRetry && reviseSaved !== null) : null;
    // Open Setup on a saved Environment is the first step again; only a question it asks can be backed out of.
    const revisingSetup = stepped && revising !== null && draftStep === 'configure' && !partialEnvironment && !createOutcomeUnknown
      && !stepReview ? revising : null;
    const backStep = useEventCallback(() => {
      if (stepped && !createOutcomeUnknown && !stepReview && reviseSaved) { reviseSaved(); return; }
      if (draftStep === 'deploying' || revisingSetup) return;
      if (stepped && createOutcomeUnknown) { exitUnconfirmedDraft(); return; }
      // Back while the controller's own facts wait declines them; Setup stays as it was.
      if (stepped && stepReview) { answerStepConfirmation(false); return; }
      if (draftStep === 'configure') {
        // Another Environment's refused deploy ("Use Staging"): nothing of this draft is saved, so its choices start over.
        if (partialEnvironment && !linkRecovery && !savedDraft && !props.copyFrom) setRefusal(null);
        setFormStep('where');
        return;
      }
      if (draftStep === 'where') { props.steps?.onExit(true); return; }
      if (createOutcomeUnknown) exitUnconfirmedDraft();
      else if (partialEnvironment) props.onDiscard();
      else if (stepReview) answerStepConfirmation(false);
      else setPrepared(null);
    });
    // The press saved this Environment on a Machine before its review asked: Discard deletes it through the Environment's
    // own delete Action, so a person who backs out is not left with it (UI-FIDELITY-R3 R3-6 ruling). Back only declines.
    const deleteEnvironment = actions?.deleteEnvironment;
    const discardable = stepped && reviewingDeploy && deployAsk !== null && !deployAsk.existing && !onPlatform
      && deployAsk.revision !== undefined && deleteEnvironment !== undefined;
    const discardTitle = discardable ? t('newApp.deploy.askDiscard') : null;
    const discardSaved = useEventCallback(async (discard: SavedDiscard) => {
      if (!deleteEnvironment || discardingRef.current) return;
      const { saved } = discard;
      discardingRef.current = true;
      setDiscarding(true);
      if (stepReview) answerStepConfirmation(false);
      const result = await deleteEnvironment({
        environmentId: saved.environmentId,
        expectedRevision: saved.revision,
        requestKey: discard.requestKey,
        teardownDeploymentIds: [],
        ...(discard.createdProject ? { removeEmptyProject: true } : {}),
      }, { confirmed: true })
        .catch((error: unknown) => readDeploymentActionError(error));
      discardingRef.current = false;
      setDiscarding(false);
      if ('ok' in result && result.ok && discard.createdProject) {
        props.projectChoice?.resetNewProjectRequestKey?.();
        pastedProjectKey.current = null;
        setPastedProjectGeneration((generation) => generation + 1);
        savedPastedSourceRef.current = null;
        setSavedPastedSource(null);
      }
      // Deleted, nothing is left to say. Refused or unanswered, the Environment is still there: the refusal names it as a
      // refused Deploy does (UI-FIDELITY-R5 D5).
      const outcome = !('ok' in result) ? result : result.ok ? null : readDeploymentActionResult(result, 'refused');
      setRefusal(outcome?.kind === 'refused' ? { ...refusedDeploy(outcome, saved), discard } : outcome);
      if (!outcome) { setSavedDraft(null); setEditingSaved(false); }
    });
    const pressDiscard = useEventCallback(() => {
      const ask = deployAsk;
      if (!discardable || !ask || ask.revision === undefined) return;
      void discardSaved({ saved: { environmentId: ask.environmentId, revision: ask.revision,
        ...(ask.projectSourceId ? { projectSourceId: ask.projectSourceId } : {}) },
        createdProject: ask.createdProject === true, requestKey: randomUUID() });
    });
    const retryDiscard = useEventCallback(async () => {
      if (refusedDiscard) await discardSaved(refusedDiscard);
    });
    const toWhere = useEventCallback(() => {
      if (createOutcomeUnknown) { exitUnconfirmedDraft(); return; }
      if (stepReview) answerStepConfirmation(false);
      setPrepared(null);
      setFormStep('where');
    });
    const sourceTitle = catalogTitle ?? source?.name ?? pastedRepositoryName ?? null;
    const projectName = source?.name ?? pastedRepositoryName ?? (projectSelection && 'newProject' in projectSelection ? projectSelection.newProject.name.trim() || null : null);
    // What is deployed: a catalog app keeps its own name in whichever Project it lands.
    const appName = catalogTitle ?? projectName;
    const resultWhat = branch ?? appName ?? sourceTitle ?? '';
    // What Setup's one press does with the prepared link: its heading, press and result line say it once (R3 D1, D7).
    const platformSetup = onPlatform && !linksAfterCreate && platformTarget && !revising?.link
      ? describePreparedPlatformSetup(platformProvider, { platform: platformTarget.title, what: resultWhat, creating: platformCreating }) : null;
    // A Machine target that is not set up to host deploys cannot take this one yet: Deploy waits for its setup (R3 D9).
    const hostWaitsForSetup = stepped && !onPlatform && chosen !== null && Boolean(host.setup) && host.readiness !== 'ready';
    const conflictingEnvironment = nameConflict?.place === namePlace && isSameDeploymentName(nameConflict.environment.name, name)
      && (sourceId === null || nameConflict.environment.projectSourceId === sourceId)
      && nameConflict.environment.protection === (production ? 'production' : 'nonProduction') ? nameConflict.environment : null;
    const primary = draftStep === 'where'
      ? { title: t('common.continue'), disabled: !whereReady, loading: false, testID: 'project-deployments.draft.continue' }
      : missingCompose ? { title: t('projects.deployments.preparation.railpack.buildAutomatically'), disabled: false, loading: false,
        testID: 'project-deployments.draft.buildAutomatically' }
      : draftStep === 'configure'
        // Named by what it does: it creates what is new, then deploys (dt8 "Create Worker and deploy" / "Deploy").
        ? { title: reviewingCheckout ? t('projects.open.submit') : reviewingDeploy ? t('newApp.deploy.deployWithTheseAction')
            : createOutcomeUnknown || partialEnvironment || linksAfterCreate ? saveAction.title
            : platformSetup?.primary ?? (revising ? null : alwaysOn.chargeTitle(true)) ?? t('newApp.deploy.deploy'),
          // The same place and name already hold an Environment: pressing again only finds it again (R6 D10).
          disabled: saveAction.disabled || (stepped && conflictingEnvironment !== null)
              || ((setupWaitsForMachine || hostWaitsForSetup) && !partialEnvironment && !createOutcomeUnknown && !stepReview)
              // The Home needs a purchase this app cannot make here: Deploy waits rather than fail on press.
              || (alwaysOn.waitsForPurchase && !revising && !partialEnvironment && !createOutcomeUnknown),
          loading: saveAction.loading, testID: 'project-deployments.draft.deploy' }
        : draftStep === 'deploying' ? handoffFooter?.primary === 'openEnvironment' ? { title: t('projects.deployments.openEnvironment'),
          disabled: false, loading: false, testID: 'project-deployments.draft.openEnvironment' }
          : handoffFooter?.primary === 'retry' ? { title: t('projects.deployments.deployAgain'),
            disabled: saving, loading: false, testID: 'project-deployments.draft.retryDeploy' }
          : { title: t(handoffFooter?.primary === 'close' ? 'common.close' : 'common.done'), disabled: false, loading: false,
            testID: 'project-deployments.draft.done' }
        : { title: saveAction.title, disabled: saveAction.disabled, loading: saveAction.loading, testID: saveAction.testID };
    const runsOnKind = onPlatform && platformTarget ? 'platform' : chosen ? 'machine' : null;
    const runsOnTitle = onPlatform && platformTarget ? platformTarget.title : chosen ? machineName(chosen.id) : null;
    const runsOnPluginId = onPlatform && platformTarget ? platformTarget.pluginId : null;
    // A saved Source carries no checkout path or Machine, so the summary names it by its name alone (journey-deploy:
    // "name ~/path on Machine" belongs to a local checkout, which this draft is not given).
    // A catalog app has no saved Source yet; the summary names the app and where it comes from (journey-deploy catWhere).
    // A repository Source says where its code lives (jdF-where's quiet note after the name); the name already says which.
    const sourceNote = props.catalogApp ? t('newApp.deploy.catalogSourceNote')
      : effectiveRepository?.provider.displayName ?? null;
    const sourceIsRepository = effectiveRepository != null && !props.catalogApp;
    const platformAccountRef = onPlatform ? readPreparedPlatformAccount(platformProvider) : null;
    const platformAccountProfile = useStorage((state) => {
      if (!platformAccountRef) return null;
      const accountId = props.lifetime?.scope.accountId ?? null;
      if (accountId !== null && state.profile.id !== accountId) return null;
      return (state.profile.connectedAccountsV4 ?? []).find(
        (entry) => entry.ref.accountId === platformAccountRef.accountId
          && entry.ref.service.pluginId === platformAccountRef.service.pluginId
          && entry.ref.service.localId === platformAccountRef.service.localId,
      ) ?? null;
    }, platformAccountRef ? PLATFORM_ACCOUNT_PROFILE_SCOPE : EMPTY_STORAGE_SCOPE);
    const platformAccountDisplayName = useConnectedAccountTargetLabel(platformAccountProfile);
    // When Deploy's carried review asks (R7 #2): one line in the person's words naming what is new; the press answers it.
    const deployAskLine = reviewingDeploy && deployAsk ? deployAsk.existing
      ? { title: askEnvironment.name ?? t('projects.deployments.platformLink.anotherEnvironment'),
        reason: t('newApp.deploy.askExisting', { what: resultWhat }) }
      : describeDeployAsk(deployAsk.facts, {
        platform: runsOnTitle,
        account: onPlatform ? platformAccountDisplayName ?? platformAccountRef?.accountId ?? null : null,
        branch: branch ?? null,
        machineName,
        machine: onPlatform ? null : runsOnTitle,
      }) : null;
    const { askUnsetVariable, askRailpackSetupMachineId } = React.useMemo(() => {
      const approval = reviewingDeploy && stepReview ? readDeploymentReviewApproval(stepReview) : null;
      return { askUnsetVariable: approval ? readDeploymentReviewUnsetVariables(approval)[0] ?? null : null,
        askRailpackSetupMachineId: approval ? readDeploymentReviewRailpackSetupMachineId(approval) : null };
    }, [reviewingDeploy, stepReview]);
    // The Environment is saved already, so its own Variables form takes the value; this review is declined, not kept waiting.
    const addAskedVariable = askUnsetVariable && deployAsk ? () => {
      openInlineAddDraft(inlineAddDraftKey(props.lifetime?.scope ?? null, deployAsk.environmentId, 'variables'), 'secret',
        { [INLINE_ADD_SUGGESTED_NAME]: askUnsetVariable });
      answerStepConfirmation(false);
      openSavedEnvironment(deployAsk.environmentId, deployAsk.projectSourceId, 'variables');
    } : null;
    // A Machine review asks with its own items (risks, then services, f-d12), read from the carried review itself.
    const askMachineItems = React.useMemo(() => {
      if (!reviewingDeploy || !stepReview || !deployAsk?.facts.some(fact => fact.kind === 'machineReview')) return null;
      const approval = readDeploymentReviewApproval(stepReview);
      const items = approval ? describeDeploymentMachineReviewItems(approval) : [];
      return items.length > 0 ? items : null;
    }, [reviewingDeploy, stepReview, deployAsk]);
    // The ask opens in place where the press left the sheet, often below the fold: the host brings it into view with the
    // footer that answers it, so the next press answers what the person has seen (UI-FIDELITY-R4 R4-1, R5 D1).
    const folderReview = deployAsk?.facts.some(fact => fact.kind === 'folder') ?? false;
    const askShown = !reviewingCheckout && Boolean(stepReview) && deployAskLine !== null;
    const askHostRef = React.useRef<View>(null);
    const askScrollSource = usePopoverScrollSourceRef();
    const askReducedMotion = useReducedMotionPreference();
    const revealAsk = useEventCallback(() => {
      revealInScrollSource(askHostRef.current, askScrollSource, { reducedMotion: askReducedMotion });
    });
    // The Environment is saved before a Machine can say what it runs (R3-6): the ask says so once, under its items.
    const askSavedNote = askMachineItems && !deployAsk?.existing ? t('newApp.deploy.askSaved', { name: name.trim(),
      action: t('newApp.deploy.deployWithTheseAction') }) : null;
    // A Machine review's ask stands whole in the sheet (lead, items, saved note): the footer repeats none of it (R3-5).
    const footerStatus = askMachineItems || folderReview ? null
      : deployAskLine ? [deployAskLine.title, deployAskLine.reason].filter(Boolean).join(' · ')
      : draftStep !== 'configure' ? null
      : stepped && conflictingEnvironment ? [t('newApp.deploy.plan.nameTaken'),
        t('newApp.deploy.plan.nameTakenInProject', { name: conflictingEnvironment.name })].join(' · ')
      : revising?.link ? null : placeStop;
    // Setup asks its question with a lead under it (lab f-d1, f-d11): Railpack builds, a Machine runs Compose or an image
    // as it is (UI-FIDELITY-R3 R3-3). A platform names its own question, or the step names what it makes.
    const runsAsItIs = !onPlatform && !railpack && (definitionKind === 'compose' || definitionKind === 'image' || hasCatalogApp);
    const setupHeading = platformSetup?.heading ?? (railpack ? t('newApp.deploy.setupTitleRailpack')
      : runsAsItIs ? t('newApp.deploy.setupTitleRun') : null);
    const railpackFound = railpack && Object.values(resolveDeploymentRailpackHints(props.prepareRailpack?.recognized ?? null, railpackFields.root).hints)
      .some(hint => hint != null);
    const setupLead = railpack ? t(railpackFound ? 'newApp.deploy.setupLeadRailpack' : 'newApp.deploy.setupLeadRailpackUnread')
      // A catalog app brings its own Compose file: there is none of the person's to speak of.
      : runsAsItIs && !hasCatalogApp ? definitionKind === 'image' ? t('newApp.deploy.setupLeadImage') : t('newApp.deploy.setupLeadCompose') : null;
    // Setup's prepared platform resource, named by the platform once Setup prepared it.
    const namedResource = onPlatform && platformTarget ? readPreparedPlatformResourceName(platformProvider, platformTarget.title) : null;
    // The route names what it deploys to where: the resource Setup prepared or the one the person chose to Use ("<resource>
    // on Vercel"), else the Environment on its Machine ("Production on vps-ams", f-e15). One with no name of its own is said
    // by its platform alone, never "Vercel on Vercel" (R10 D4).
    const routeResource = namedResource ?? (deployAsk?.existing ? askResource : null) ?? (onPlatform ? null : name.trim() || null);
    const handoffCard = handoff !== null;
    // The press created the Environment (or more) and then something refused: the hand-off replaces Setup, and its title
    // names the stop over what went where (R6-LIVE N2); the line under it says why.
    const handedOffRefused = stepped && draftStep === 'configure' && partialEnvironment && refusal?.kind === 'refused';
    const stopTitle = !handedOffRefused || refusal?.kind !== 'refused' ? null
      : createOutcomeUnknown ? t('projects.deployments.stateUnknown')
      : refusedDiscard ? t('newApp.deploy.discardFailed')
      : partial?.phase === 'deploy' && isActionApprovalDeclinedErrorCode(refusal.code) ? t('projects.deployments.deployCanceledTitle')
      : appName ? t('projects.deployments.receipt.couldntDeployApp', { app: appName }) : t('projects.deployments.deployFailedTitle');
    const deployCancel = handoffFooter?.secondary === 'cancelDeploy' ? runHead?.cancel ?? null : null;
    const leaveHandoff = useEventCallback(() => props.onDiscard());
    const openRevisedEnvironment = useEventCallback(() => {
      if (savedDraft) openSavedEnvironment(savedDraft.saved.environmentId, savedDraft.saved.projectSourceId);
    });
    const savedNote = revisingSetup ? t('projects.deployments.deployEnvironmentSaved', { name: name.trim() }) : null;
    const canGoBack = draftStep === 'deploying' ? reviseSaved !== null
      : revisingSetup === null && !(handedOffRefused && linkRecovery);
    const handoffRoute = runsOnTitle ? routeResource ? t('newApp.deploy.setupTitle', { name: routeResource, target: runsOnTitle })
      : runsOnTitle : null;
    const frame = React.useMemo((): DeploymentDraftFrame => ({
      step: draftStep,
      runsOn: runsOnKind ? { kind: runsOnKind, title: runsOnTitle, ...(runsOnPluginId ? { pluginId: runsOnPluginId } : {}),
        ...(setupHeading ? { heading: setupHeading } : {}),
        ...(setupLead ? { lead: setupLead } : {}) } : null,
      waitingFor: whereWaitingFor ?? configureWaitingFor,
      status: footerStatus,
      source: sourceTitle ? { title: sourceTitle, note: sourceNote, ...(sourceIsRepository ? { repository: true } : {}) } : null,
      appName,
      refused: !partialEnvironment && !createOutcomeUnknown && refusal?.kind === 'refused',
      // After Create, answering Deploy's review: the Environment exists, so the footer never
      // says nothing changes, and the screen fits what it asks instead of keeping Setup's height (R5 E4).
      created: copyRestore !== null || partialEnvironment || createOutcomeUnknown || reviewingDeploy,
      handedOff: draftStep === 'deploying' || handedOffRefused,
      route: handoffRoute,
      runHead: handoffCard ? runHead : stopTitle ? { title: stopTitle, lead: null, cancel: null } : null,
      primary: { title: primary.title, disabled: copyRestore !== null || primary.disabled, loading: primary.loading, testID: primary.testID },
      handoff: handoffPhase,
      // Beside Close, a running deploy offers its Cancel, in place and busy until the deploy settles; with the result the
      // Environment page is the quieter way on, or the primary itself when it needs a look (lab f-e1, f-e3, f-e9).
      // While Deploy's review asks in place, the ask is the step: its press and Back answer it, nothing beside them.
      secondary: handoffFooter && !stepReview ? handoffFooter.secondary === 'cancelDeploy'
        ? { title: t('projects.deployments.receipt.cancelAnyway'), testID: 'newApp.deploy.live.cancel',
          press: deployCancel?.press ?? NO_PRESS, loading: deployCancel?.busy ?? false, disabled: deployCancel === null || deployCancel.busy || deployCancel.disabled }
        : handoffFooter.secondary === 'close'
          ? { title: t('common.close'), testID: 'project-deployments.draft.close', press: leaveHandoff }
          : { title: t('projects.deployments.openEnvironment'), testID: 'project-deployments.draft.openEnvironment', press: openHandoffEnvironment }
        : discardTitle ? { title: discardTitle,
          testID: 'project-deployments.draft.deployAsk.discard', press: pressDiscard }
        : savedNote || missingCompose ? { title: t('projects.deployments.openEnvironment'), testID: 'project-deployments.draft.openEnvironment',
          press: openRevisedEnvironment } : null,
      revealAsk: askShown ? revealAsk : null,
      press: pressStep, back: backStep, canGoBack, savedNote, toWhere,
    }), [canGoBack, savedNote, missingCompose, openRevisedEnvironment, handoffPhase, handoffFooter?.primary, handoffFooter?.secondary, deployCancel, leaveHandoff, stopTitle, handedOffRefused, openHandoffEnvironment, draftStep, runsOnKind, runsOnTitle, runsOnPluginId, setupHeading, setupLead, whereWaitingFor, configureWaitingFor, sourceTitle, sourceNote, sourceIsRepository, appName, partialEnvironment, createOutcomeUnknown, refusal, primary.title, primary.disabled,
      primary.loading, primary.testID, pressStep, backStep, toWhere, reviewingDeploy, footerStatus, stepReview, copyRestore,
      discardTitle, pressDiscard, askShown, revealAsk, handoffRoute, handoffCard, runHead]);
    const stepsHost = React.useRef(props.steps);
    stepsHost.current = props.steps;
    React.useEffect(() => { stepsHost.current?.onFrame(frame); }, [frame]);

    if (copyRestore && props.copyFrom && props.lifetime) {
      const source = props.copyFrom;
      return <DeploymentCopyRestoreContinuation environmentId={copyRestore.environmentId} projectSourceId={copyRestore.projectSourceId}
        name={name.trim() || t('projects.deployments.newEnvironment')} lifetime={props.lifetime} source={source}
        onApprovalRequested={props.onApprovalRequested}
        onOpenSource={() => openSavedEnvironment(source.environment.id, source.environment.projectSourceId)}
        onOpen={() => openSavedEnvironment(copyRestore.environmentId, copyRestore.projectSourceId, undefined,
          copyRestore.pageFilesKeptFromSource)} />;
    }

    if (creatingMachine && props.lifetime) return <MachineCreationContinuation
      serverId={props.lifetime.scope.serverId} testID="project-deployments.draft.createMachine"
      draft={machineCreationDraft} onDraftChange={setMachineCreationDraft}
      onCancel={() => setCreatingMachine(false)}
      onArrived={({ machineId }) => { setMachineId(machineId); setCreatingMachine(false); }} />;

    const header = stepped ? null : (
          <PageHeader
            testID="project-deployments.draft.header"
            title={name.trim() || t('projects.deployments.newEnvironment')}
            alwaysShowTitle
            leading={
              // A copy carries the Environment's own mark; a new one starts from "+" (R11-D7).
              <PageHeaderMarkIcon name={props.copyFrom ? 'copy' : 'plus'} />
            }
            titleEditor={partialEnvironment ? undefined : {
              value: name,
              // The rail's draft row reads the same until a name is typed (one name for one draft).
              placeholder: t('projects.deployments.newEnvironment'),
              accessibilityLabel: t('projects.deployments.name'),
              onChangeText: setName,
              onCommit: () => setName((current) => current === null ? null : current.trim()),
            }}
            description={stepReview?.summary ?? t(partialEnvironment ? 'projects.deployments.partialProgressBody' : props.copyFrom
              // Choose only where the copy offers a choice (PAGE-ACCEPT-176 R12-D6).
              ? copyChoices?.secrets.length || copyChoices?.data.length ? 'projects.deployments.copy.description' : 'projects.deployments.copy.descriptionNoChoice'
              : 'projects.deployments.draftDescription')}
            {...(props.phone ? {} : { primaryAction: saveWithReason })}
            cancelAction={partialEnvironment ? {
              title: t('common.close'), onPress: props.onDiscard, testID: 'project-deployments.draft.close',
            } : prepared || stepReview ? {
              title: t('common.back'),
              onPress: backStep,
              disabled: saving && !stepReview,
              testID: 'project-deployments.draft.back',
            } : {
              title: t('common.discard'),
              onPress: props.onDiscard,
              testID: 'project-deployments.draft.discard',
            }}
          />
    );
    // Create saved the Environment, then the platform refused its resource (journey-deploy revFail after a partial
    // Create): the stepped Review keeps its plan and says what exists, row by row, instead of the generic progress list.
    const platformRefusal = stepped && onPlatform && platformTarget && partial?.phase === 'target'
      && refusal?.kind === 'refused' && !dataAdoption ? refusal : null;
    // Create and link-existing refusals are named by what was asked of the platform (taken name, already linked).
    const platformRefusalCopy = platformRefusal && platformTarget ? describeDeploymentPlatformRefusal({
      platform: platformTarget.title, resource: platformProvider?.kind === 'existing' ? 'existing' : platformSetup?.kind === 'addBuild' ? 'addBuild' : 'create',
      name: readPreparedPlatformResourceName(platformProvider, platformTarget.title) ?? platformTarget.title,
      code: platformRefusal.code, ...(platformRefusal.failure?.failureCause ? { cause: platformRefusal.failure.failureCause } : {}),
    }) : null;
    // The shared deployment failure presenter gives the reason (any refusal but a taken name) and the technical details.
    const platformOutcome = platformRefusal?.failure ? presentActionFailureOutcome(platformRefusal.failure, 'deployment') : null;
    const partialProgress = !createOutcomeUnknown && partial && refusal?.kind === 'refused' && refusal.failure && !platformRefusal && !refusedDiscard
      ? <DeploymentPartialProgress testID="project-deployments.draft.progress" progress={partial} failure={refusal.failure} framedInModal={stepped}
        remedy={missingCompose ?? undefined}
        environmentTitle={name.trim() || t('projects.deployments.newEnvironment')} /> : null;
    const deployRefusal = partialProgress && partial?.phase === 'deploy' && partial.environmentId === savedDraft?.saved.environmentId
      && refusal?.kind === 'refused' ? refusal : undefined;
    const imageRefusal = deployRefusal ? DeploymentImageResolutionFailureV1Schema.safeParse(deployRefusal.failure?.details).data : undefined;
    const registryHost = deployRefusal?.code === 'deployment_registry_secret_invalid' ? savedDraft?.registrySignIn?.host
      : imageRefusal?.reason === 'deployment_image_pull_denied' && savedDraft?.authored.definition?.from === 'image'
        ? readDeploymentImageRegistryHostV1(imageRefusal.reference ?? savedDraft.authored.definition.image) : null;
    const registryWriteFailure = refusal?.registryWriteFailure;
    const chooseRegistrySecret = async () => {
      if (!registryHost || !savedDraft?.link || !props.lifetime || saving) return;
      const draft = { ...savedDraft, link: savedDraft.link };
      const lifetime = props.lifetime;
      wizardAbortRef.current?.abort();
      const picker = new AbortController();
      wizardAbortRef.current = picker;
      const selection = await presentSavedSecretReferencePicker({ accountLifetime: lifetime, signal: picker.signal,
        title: t('deploymentRecovery.registrySignIn', { host: registryHost }), isCurrent: lifetime.isCurrent,
        selected: draft.registrySignIn?.host === registryHost ? draft.registrySignIn.selection : undefined });
      if (selection && !picker.signal.aborted && lifetime.isCurrent()) await save(undefined, { draft, host: registryHost, selection });
    };
    const registrySignInRow = registryHost && savedDraft?.link ? <>
      <SurfaceStateCard testID="project-deployments.draft.registrySignIn" size="line" kind="warning"
        title={t('deploymentRecovery.registrySignIn', { host: registryHost })}
        reason={t('deploymentRecovery.registrySecretFormat')}
        action={{ label: savedDraft.registrySignIn?.host === registryHost ? t('common.change') : t('connectedServicesSettings.manualUseSavedSecret'),
          testID: 'project-deployments.draft.registrySignIn.choose', onPress: chooseRegistrySecret, disabled: saving }} />
      {registryWriteFailure ? <SurfaceStateCard testID="project-deployments.draft.registrySignIn.failed" size="line" kind="error"
        title={t('projects.deployments.settingChangeFailedTitle')}
        reason={readDeploymentRefusalRecovery(registryWriteFailure.code, registryWriteFailure.failure?.details,
          registryWriteFailure.request, registryWriteFailure.failure?.failureCause?.errorCode,
          { failureCause: registryWriteFailure.failure?.failureCause })?.remedy ?? deploymentActionRefusalRemedy(registryWriteFailure.code, definition)}
        diagnosticCode={registryWriteFailure.code} /> : null}
    </> : null;
    // One notice per cause: a chosen Machine that stopped answering is said once, by its own notice, in place of the
    // target refusal and the setup failure that both come from it (journey-deploy revFail).
    const awayMachine = chosenPresence === 'offline' ? chosen : null;
    // The shared notice line (SurfaceStateCard size="line"), placed at the Machine it concerns.
    const machineAwayNotice = awayMachine ? (
      <SurfaceStateCard testID="project-deployments.draft.machineAwayNotice" kind="unavailable" size="line"
        title={machineName(awayMachine.id)} reason={t('errors.machineNotAnswering')} />
    ) : null;
    // Every stop after the press made the Environment names it as saved, by its name (R4 D4), as DeploymentPartialProgress does.
    const savedEnvironment = partialEnvironment
      ? t('projects.deployments.deployEnvironmentSaved', { name: name.trim() || t('projects.deployments.newEnvironment') }) : null;
    const discardName = name.trim() || t('projects.deployments.newEnvironment');
    const discardConflict = refusal?.kind === 'refused' && refusal.code === 'deployment_conflict';
    const withSaved = (reason: string | undefined) => [reason, savedEnvironment].filter(Boolean).join(' ') || undefined;
    const draftRefusal = refusal?.kind === 'refused' ? refusal : null;
    const refusalRecovery = draftRefusal ? readDeploymentRefusalRecovery(draftRefusal.code,
      draftRefusal.failure?.details, draftRefusal.request, draftRefusal.failure?.failureCause?.errorCode,
      { failureCause: draftRefusal.failure?.failureCause }) : null;
    const connectionRecovery = refusalRecovery?.nextAction.destination === 'connectedAccounts' ? refusalRecovery : null;
    const retryLink = platformRefusal?.retryLink;
    const platformRefusalReason = platformRefusalCopy && (linkRecovery ? platformOutcome?.reason ?? t('projects.deployments.platformLink.provisioned')
      : platformRefusalCopy.specific ? platformRefusalCopy.description
      : connectionRecovery?.remedy ?? platformOutcome?.reason ?? platformRefusalCopy.description);
    const stepRefusalReason = draftRefusal ? withSaved(refusedVariableKey
      ? t('session.actionsDraft.validation.requiredField', { field: refusedVariableKey })
      : missingCompose ?? refusalRecovery?.remedy ?? deploymentActionRefusalRemedy(draftRefusal.code, definition)) : undefined;
    // The recovery owner names where a refusal is fixed: a Machine cause, or the unavailable target, is that Machine.
    const machineCausedRefusal = awayMachine !== null && draftRefusal !== null && (draftRefusal.code === 'target_unavailable'
      || refusalRecovery?.nextAction.destination === 'machines');
    // It stands right under the name it is about (R6 D10); the other Environment stays one press away.
    const nameTakenStop = conflictingEnvironment ? (
      <SurfaceStateCard testID="project-deployments.draft.duplicateEnvironment" size="line" kind="error"
        title={t('newApp.deploy.plan.nameTaken')}
        reason={t('newApp.deploy.plan.nameTakenInProject', { name: conflictingEnvironment.name })}
        action={{ label: t('projects.deployments.openEnvironment'),
          onPress: () => openSavedEnvironment(conflictingEnvironment.id, conflictingEnvironment.projectSourceId) }} />
    ) : null;
    const refusalBanner = createOutcomeUnknown ? (
      <AttentionBanner testID="project-deployments.draft.outcome-unknown" tone="neutral"
        title={t(recoveryEnvironmentId ? 'projects.deployments.createResultUnknownTitle' : 'projects.deployments.createOutcomeUnknownTitle')}
        description={t('projects.deployments.createOutcomeUnknownBody')}
        details={[t('projects.deployments.createOutcomeUnknownDetails'), ...(refusal?.kind === 'refused' && refusal.code ? [refusal.code] : [])]} />
    ) : machineCausedRefusal ? null
      : refusal && refusal.kind === 'approval' ? (
            stepped ? (
              <View testID="project-deployments.draft.approval">
                <HappierInlineStateRow
                  theme={pluginTheme}
                  leading={<ActivitySpinner size="small" />}
                  title={t('newApp.deploy.approvalSavedTitle')}
                  subtitle={t('newApp.deploy.approvalSavedSubtitle')}
                />
              </View>
            ) : (
              <AttentionBanner
                testID="project-deployments.draft.approval"
                tone="neutral"
                title={t('projects.deployments.createApprovalTitle')}
                description={t('projects.deployments.createApprovalBody')}
              />
            )
          ) : platformRefusal?.code === 'needsGitAccess' ? (
            <DeploymentPlatformInspectState platform={platformTarget?.title ?? ''} outcome={null} refusal={{ code: platformRefusal.code, details: platformRefusal.failure?.details }}
              saved={savedEnvironment}
              checkAgain={retryLink ? { label: t('projects.deployments.platformLink.checkAgain'),
                testID: 'project-deployments.platform.checkAgain', onPress: () => { void save(retryLink); }, disabled: saving } : undefined} />
          ) : platformRefusal && platformRefusalCopy ? (
            // The hand-off's one anatomy (R3 D4): the shared state line, as the Git-access and deploy stops use.
            <SurfaceStateCard
              testID="project-deployments.draft.refused"
              size="line"
              kind="error"
              title={createdResourceName && platformTarget
                ? t('newApp.deploy.setupTitle', { name: createdResourceName, target: platformTarget.title }) : platformRefusalCopy.title}
              reason={withSaved(platformRefusalReason ?? undefined)}
              action={connectionRecovery ? {
                label: connectionRecovery.nextAction.label, onPress: () => router.pushRetainingCurrent(SETTINGS_ROUTES.connectedServices),
              } : retryLink ? { label: t('common.retry'), onPress: () => { void save(retryLink); }, disabled: saving } : undefined}
              diagnosticCode={platformRefusal.code}
              diagnosticDetail={platformOutcome?.technicalDetails
                .filter(line => line.value !== platformRefusal.code && line.value !== platformRefusalReason)
                .map(line => `${line.label}: ${line.value}`).join('\n') || null}
            />
          ) : refusal && refusal.kind === 'refused' && refusedDiscard ? (
            // A refused Discard: why, and that the Environment stands. Open environment is the footer's primary, as after
            // every stop once something exists; Try again is here (UI-FIDELITY-R5 D5). No refusal says what runs, so the
            // card doesn't either. After a conflict someone else changed it, perhaps by deploying: only opening it shows
            // what Discard would delete (SEC-BATCH-AK K6).
            <SurfaceStateCard testID="project-deployments.draft.refused" size="line" kind="error"
              // The sheet's title says the Discard failed; the line says why and what is left (R6-LIVE N2).
              title={isActionOutcomeUnknownErrorCodeV1(refusal.code)
                ? t('newApp.deploy.discardUnconfirmed', { name: discardName })
                : [discardConflict ? t('newApp.deploy.discardChanged')
                  : refusal.reason === 'other' ? null : refusalRecovery?.remedy ?? deploymentActionRefusalRemedy(refusal.code, definition),
                t('newApp.deploy.discardStillSaved', { name: discardName, project: projectName })].filter(Boolean).join(' ')}
              action={discardConflict ? undefined
                : { label: t('newApp.retry'), onPress: retryDiscard, disabled: discarding, busy: discarding }}
              diagnosticCode={refusal.code} />
          ) : refusal && refusal.kind === 'refused' && stepped ? (
            // Setup's one stop anatomy (R4 N5): the shared state line, its remedy, the code behind Details. The choices
            // it names are the ones on Setup beneath it.
            <SurfaceStateCard testID="project-deployments.draft.refused" size="line" kind="error"
              // Once the Environment exists the sheet's title names the stop, so the line gives its reason only.
              title={(handedOffRefused ? stepRefusalReason : null) ?? t('projects.deployments.createFailedTitle')}
              {...(handedOffRefused ? {} : { reason: stepRefusalReason })}
              diagnosticCode={refusal.code} />
          ) : refusal && refusal.kind === 'refused' ? (
            <AttentionBanner
              testID="project-deployments.draft.refused"
              tone="danger"
              title={t('projects.deployments.createFailedTitle')}
              description={refusedVariableKey
                ? t('session.actionsDraft.validation.requiredField', { field: refusedVariableKey })
                : refusalRecovery?.remedy ?? deploymentActionRefusalRemedy(refusal.code, definition)}
              details={[refusal.code]}
            />
          ) : null;
    // Stepped, the review reads as groups (journey-deploy rev, revM) from the operands the prepared review was made
    // from; any edit drops it, so they stay what was reviewed.
    const reviewPlan: DeploymentCreationReviewPlan | null = stepped && prepared && chosen ? {
      newProjectName: projectSelection && 'newProject' in projectSelection ? projectSelection.newProject.name.trim() || null : null,
      environment: { name: name.trim(), production, deployers: deployerMode },
      runs: props.copyFrom ? null : props.catalogApp ? { kind: 'app', name: props.catalogApp.title }
        : definitionKind === 'image' ? { kind: 'image', image: imageName.trim() }
        : definitionKind === 'folder' && folderPath !== null ? { kind: 'folder', folder: folderLabel(folderPath) }
        : storedDefinition ? { kind: 'compose' } : branch ? { kind: 'repository', ref: branch } : null,
      runsOn: onPlatform && platformTarget ? { kind: 'platform', platform: platformTarget.title, pluginId: platformTarget.pluginId,
        machine: machineName(chosen.id), machineId: chosen.id, resource: platformProvider?.kind === 'existing' ? 'existing' : 'create',
        resourceName: readPreparedPlatformResourceName(platformProvider, platformTarget.title) }
        : { kind: 'machine', machine: machineName(chosen.id), machineId: chosen.id },
      answered: refusal !== null,
      refused: refusal?.kind === 'refused' && !platformRefusal,
      ...(platformRefusalCopy ? { platformRefused: { status: platformRefusalCopy.row } } : {}),
    } : null;
    // The account this platform acts through, once Configure has named it: Review says which of its plans it is on.
    const platformAccount = onPlatform ? readPreparedPlatformAccount(platformProvider) : null;
    const authoredCompose = definitionKind === 'compose' && !props.copyFrom && !hasCatalogApp ? composeDocument : undefined;
    const reviewFacts = stepReview ? (
            <ActionConfirmationReviewFacts actionId={stepReview.actionId} actionArgs={stepReview.actionArgs}
              summaryPlacement="host" authoredCompose={authoredCompose}
              preview={stepReviewPreview} serverId={props.lifetime?.scope.serverId ?? null}
              testID="project-deployments.draft.confirmation" />
          ) : prepared ? (
            <DeploymentCreationReviewFacts review={prepared.review} serverId={props.lifetime?.scope.serverId ?? null}
              testID="project-deployments.draft" plan={reviewPlan ?? undefined} authoredCompose={authoredCompose}
              // The chosen platform's declared plans, as its Where card showed them (deploy auto-mode U3).
              cost={onPlatform && platformTarget?.plans?.length ? (platformAccount
                ? <DeploymentTargetPlansForAccount account={platformAccount} plans={platformTarget.plans} platform={platformTarget.title}
                  columns={!props.phone} phone={props.phone} testID="project-deployments.draft.cost.plans" />
                : <DeploymentTargetPlans plans={platformTarget.plans} platform={platformTarget.title} columns={!props.phone}
                  phone={props.phone} testID="project-deployments.draft.cost.plans" />)
                : reviewPlan?.runsOn.kind === 'machine'
                  ? <DeploymentOwnMachineCost machine={reviewPlan.runsOn.machine} testID="project-deployments.draft.cost.ownMachine" />
                  : undefined} />
          ) : null;
    // What making this platform resource means, in the platform's own words (deploy auto-mode U8, e.g. a Pages source
    // is final at creation): one field from its inspect, shown before Create.
    const platformNotice = prepared && !stepped && onPlatform && platformProvider?.reviewNotice ? (
      <AttentionBanner testID="project-deployments.draft.reviewNotice" tone="neutral" title={platformProvider.reviewNotice} />
    ) : null;
    // What a create upload builds with: the runtime as name and version, its pin short beside the build tool
    // (PAGE-ACCEPT-176 R9-D5). The platform supplies it only for builds Happier runs, never Git integration.
    const reviewRuntime = (prepared || stepped) && onPlatform && platformProvider?.kind === 'create' ? platformProvider.reviewRuntime ?? null : null;
    const platformRuntime = reviewRuntime ? (
      <ItemGroup testID="project-deployments.draft.reviewRuntime" header="none">
        {/* How it deploys already names the Machine it builds on; this row says with what. */}
        <Item mode="info" title={t('projects.deployments.platformLink.buildImage')}
          detail={`${reviewRuntime.name} ${reviewRuntime.version}`}
          subtitle={`${reviewRuntime.tool} ${reviewRuntime.toolVersion} · ${formatContentDigestPrefix(reviewRuntime.pin)}`} />
      </ItemGroup>
    ) : null;
    // What Happier creates leads; the build runtime is a developer detail after it (PAGE-ACCEPT-176 R10-D7).
    const reviewBody = createOutcomeUnknown ? null : platformNotice || platformRuntime ? <>{platformNotice}{reviewFacts}{platformRuntime}</> : reviewFacts;
    const projectChoiceGroups = props.projectChoice ? <DeploymentProjectChoiceGroups model={props.projectChoice}
            testIDPrefix="project-deployments.draft.project"
            description={t('capabilities.store.appPage.projectDescription')}
            newProjectHint={t('capabilities.store.appPage.projectNewHint')}
            presentation={stepped ? 'flow' : 'item'} readOnly={setupReadOnly || revising !== null} /> : null;
    // Stepped Setup pairs the choice with Production in its place section; the full draft gives it its own row.
    const retentionChoice = onPlatform || stepped ? null : (
              <DeploymentRetentionChoice
                testID="project-deployments.draft.retention"
                serverId={props.lifetime?.scope.serverId ?? null}
                machineId={chosen?.id ?? null}
                value={retention}
                onChange={setRetention}
              />
            );
    const noMachine = machines.length === 0 && machineId === null;
    const createMachineRow = (
      <Item testID="project-deployments.draft.noMachine.create" title={t('managedMachines.add.createPath')}
        subtitle={t('managedMachines.add.createPathSubtitle')} onPress={() => setCreatingMachine(true)} disabled={!props.lifetime} />
    );
    const machineEmpty = noMachine ? (
      <DeploymentMachinesEmpty serverId={props.lifetime?.scope.serverId ?? ''} testID="project-deployments.draft" empty={
        <>
          {createMachineRow}
          <Item testID="project-deployments.draft.noMachine.connect" title={t('projects.deployments.overviewStatus.connectServerTitle')}
            subtitle={t('projects.deployments.overviewStatus.connectServerSubtitle')} onPress={openConnectMachine} disabled={!props.lifetime} />
        </>} />
    ) : null;
    // Where already offers "Your own server" as its own choice, so its Machine follow-up only creates one.
    const whereMachineEmpty = noMachine && props.lifetime ? (
      <DeploymentMachinesEmpty serverId={props.lifetime.scope.serverId} testID="project-deployments.draft" empty={createMachineRow} />
    ) : machineEmpty;
    const soleTarget = props.platformAvailable && targetTiles.length === 1 && targetTiles[0]?.id === OWN_SERVER_TARGET
      ? targetTiles[0] : null;
    // Where a platform's deploys come from: one of the person's Machines, or the Home (no Machine, around the clock).
    const deployMachines = machines.map(machine => ({ id: machine.id, name: getMachineDisplayName(machine, allMachines ?? []),
      online: answers(machine) }));
    const deployFrom = homeDeployOffered ? (
      <CorePluginUiPresentationScope>
        <View style={styles.fieldWithNote}>
          <LookedAfterByField testID="project-deployments.draft.deploysFrom" purpose="platformDeploy" offer={homeOffer}
            label={t('projects.deployments.platformLink.deploysFrom')} machines={deployMachines} canControlPower={false}
            value={homeDeploys ? { kind: 'home' } : chosen ? { kind: 'machine', machineId: chosen.id } : teamOwned ? null : { kind: 'home' }} disabled={saving || revising !== null}
            onChange={(next) => {
              setDeployFromHome(next.kind === 'home');
              if (next.kind === 'machine') setMachineId(next.machineId);
            }} />
          {teamOwned && homeDeploys ? (
            <DisclosureLine testID="project-deployments.draft.homeCanRead">
              {t('projects.deployments.platformLink.homeCanRead')}
            </DisclosureLine>
          ) : null}
        </View>
      </CorePluginUiPresentationScope>
    ) : null;
    // On the page it is a row of its section, on the same edges as the rows around it.
    const deployFromField = deployFrom && !stepped
      ? <SectionContentRow showDivider={false}>{deployFrom}</SectionContentRow> : deployFrom;
    const controllerChoice = (onPlatform ? deployFromField : null) ?? machineEmpty ?? (
      <SessionMachineField
        testID="project-deployments.draft.machine"
        serverId={props.lifetime?.scope.serverId ?? ''}
        machines={machines}
        machineId={machineId ?? chosen?.id ?? null}
        machineName={t('approvals.machineNotKnown')}
        title={t(onPlatform ? 'projects.deployments.platformLink.deploysFrom' : 'projects.deployments.machine')}
        // On a platform, the Machine's part needs saying: it runs the platform's deploys for this Environment (R14-D11).
        {...(onPlatform ? { subtitle: t('projects.deployments.platformLink.deploysFromBody') }
          : soleTarget?.subtitle ? { subtitle: soleTarget.subtitle } : {})}
        awayMachinesChoosable={!stepped}
        readOnly={setupReadOnly || revising !== null}
        presentation={stepped ? 'flow' : 'field'}
        onSelectMachine={(machine) => setMachineId(machine.id)}
      />
    );
    const ownMachine = machines.find(machine => !machine.isShared && answers(machine)) ?? null;
    const sharedMachineStop = sharedMachineStops && chosen && (!stepped || draftStep === 'configure') ? (
      <DeploymentSharedMachineStop testID="project-deployments.draft.sharedMachine" machine={machineName(chosen.id)}
        ownMachine={ownMachine && { name: machineName(ownMachine.id), onUse: () => setMachineId(ownMachine.id) }}
        onAddMachine={openConnectMachine} projectChoice={props.projectChoice} />
    ) : null;
    const controllerField = !homeDeploys && chosen?.isShared && !sharedMachineStop ? (
      <View>
        {controllerChoice}
        <BareSectionContent><RequesterDisclosureLine machine={machineName(chosen.id)} /></BareSectionContent>
      </View>
    ) : controllerChoice;
    const whereGroup = <>
          <ItemGroup
            // Stepped, the host's step description asks the question; omit the group header slot so head→choices matches f-c1 (28px).
            header={stepped ? 'none' : undefined}
            title={stepped ? undefined : t('projects.deployments.whereTitle')}
            description={stepped ? undefined : deploymentRecommendationDescription(recommendation)}
          >
            {/* One possible target is no choice: the Machine field carries its line instead of a lone radio (R13-D8). */}
            {props.platformAvailable && !soleTarget ? (
              <SelectionTiles<string>
                accessibilityLabel={t('projects.deployments.whereTitle')}
                testIdPrefix="project-deployments.draft.target"
                surface="sheet"
                options={targetTiles}
                value={targetKey}
                onChange={chooseTarget}
                minimumColumns={1}
                maximumColumns={props.phone ? 1 : targetTileColumns(targetTiles.length)}
              />
            ) : null}
            {controllerField}
            {/* Stepped, how long it keeps running is one of More settings (journey-deploy cfgM). */}
            {stepped ? null : machineAwayNotice}
            {retentionChoice}
          </ItemGroup>
          {stepped ? null : sharedMachineStop}
          {/* On the page column like every other section, not across the whole pane (PAGE-ACCEPT-176 round 14). */}
          {/* Only for a platform that is chosen: a refusal of an option the page doesn't draw is a stray line (R11-D7). */}
          {selectedPlatformUnavailable ? <ItemGroup header="none" surface="none">
            <SurfaceStateCard kind="unavailable" size="line" title={t('common.unavailable')} reason={repositoryOnlyReason} />
          </ItemGroup> : null}
    </>;
    // The chosen platform's row holds the mounted editor's own rows (account, resource, their check), so Setup no longer
    // asks for them (lab deploy-flow-final-1203 f-c7–c9).
    const linkAfterCreateLine = linksAfterCreate
      ? <BareSectionContent><DisclosureLine>{t('projects.deployments.platformLink.platformLater')}</DisclosureLine></BareSectionContent> : null;
    const stepWhereOptions: Array<HappierRadioChoiceOption<string>> = stepped ? [
      ...[...choiceTiles.filter(tile => tile.id !== OWN_SERVER_TARGET), ...choiceTiles.filter(tile => tile.id === OWN_SERVER_TARGET)]
        .map((tile): HappierRadioChoiceOption<string> => {
          const target = offeredPlatformTargets.find(entry => entry.key === tile.id);
          const isOwnServer = tile.id === OWN_SERVER_TARGET;
          const isSelected = targetKey === tile.id;
          // A platform's line is the account it deploys as; a recommendation's reason still leads (P60 R3).
          const accountLine = target && !reasonFor(target.key) && !saysLinkLater(target.key) ? whereAccountLines.get(target.key) : undefined;
          const ownServerNames = machines.slice(0, 3).map(entry => machineName(entry.id)).join(', ');
          const ownServerSummary = ownServerNames && tile.subtitle
            ? `${ownServerNames} · ${tile.subtitle}`
            : ownServerNames || tile.subtitle;
          return {
            id: tile.id,
            title: tile.title,
            ...(isOwnServer
              ? { leading: <Icon name="hard-drives" size={16} color={theme.colors.text.secondary} /> }
              : target
                ? { leading: <PluginMark title={target.title} pluginId={target.pluginId} size="glyph" /> }
                : tile.icon
                  ? { leading: <Icon name={tile.icon} size={16} color={theme.colors.text.secondary} /> }
                  : {}),
            ...(tile.id === lastUsedOffered ? { tag: t('newApp.deploy.lastUsed') } : {}),
            ...(isOwnServer && ownServerSummary ? { description: ownServerSummary }
              : accountLine ? { description: accountLine }
              : tile.subtitle ? { description: tile.subtitle } : {}),
            ...(tile.disabled ? { disabled: true } : {}),
            ...(isSelected && !tile.disabled && !(target && saysLinkLater(target.key)) ? {
              detail: isOwnServer
                ? <View testID={`project-deployments.draft.target:${tile.id}:footer`}>{whereMachineEmpty ?? controllerField}</View>
                : target
                  ? <View testID={`project-deployments.draft.target:${tile.id}:footer`}>
                      {platformEditorMounted ? <HappierNodeOutletView outlet={platformPlaceSlot}
                        // With nothing to ask (a resource Setup already made), the row keeps its connect line fallback.
                        render={rows => rows ?? <DeployWherePlatformFooter lifetime={props.lifetime} target={target}
                          testID={`project-deployments.draft.target:${target.key}`} />} />
                        : linkAfterCreateLine ?? <DeployWherePlatformFooter lifetime={props.lifetime} target={target}
                          testID={`project-deployments.draft.target:${target.key}`} />}
                    </View>
                  : undefined,
            } : {}),
          };
        }),
      ...(props.lifetime ? [{
        id: CONNECT_SERVER_TARGET,
        title: t('projects.deployments.overviewStatus.connectServerTitle'),
        description: t('projects.deployments.overviewStatus.connectServerSubtitle'),
        leading: <Icon name="laptop" size={16} color={theme.colors.text.secondary} />,
      }] : []),
      // One sentence for the dimmed platforms ("These platforms …"), under the first of them, not repeated per row.
      ...repositoryOnlyPlatforms.map((target, index): HappierRadioChoiceOption<string> => ({
        id: target.key,
        title: target.title,
        disabled: true,
        leading: <PluginMark title={target.title} pluginId={target.pluginId} size="glyph" dimmed />,
        ...(repositoryOnlyReason && index === 0 ? { description: repositoryOnlyReason } : {}),
      })),
    ] : [];
    const stepWhere = stepped ? <>
          {/* The places start right under the question head, which spaces itself (deploy-flow-final f-c1). */}
          <ItemGroup surface="none" header="none">
            <BareSectionContent>
              <HappierRadioChoiceList<string>
                presentation="rows"
                theme={pluginTheme}
                accessibilityLabel={t('projects.deployments.whereTitle')}
                testIDPrefix="project-deployments.draft.target"
                options={stepWhereOptions}
                value={targetKey}
                onChange={chooseTarget}
              />
            </BareSectionContent>
          </ItemGroup>
          {platformNeedsMachine && platformTarget ? (
            <SurfaceStateCard testID="project-deployments.draft.platformNeedsMachine" size="line" kind="unavailable"
              title={t('newApp.deploy.platformNeedsMachine', { platform: platformTarget.title })}
              action={{ label: t('newApp.auto.addMachine'), onPress: () => setCreatingMachine(true),
                testID: 'project-deployments.draft.platformNeedsMachine.add', disabled: !props.lifetime }} />
          ) : null}
          <ItemGroup surface="none" header="none">
            <BareSectionContent>
              <DeploymentWhereFooter testID="project-deployments.draft" places={offeredPlatformTargets.map(target => ({ key: target.key, title: target.title, pluginId: target.pluginId, plans: target.plans ?? [] }))} onMorePlatforms={openPlugins} />
            </BareSectionContent>
          </ItemGroup>
    </> : null;
    // Delivery is the code's: chosen on "Your code" (a GitHub repository defaults to Git integration, as the platform
    // create owner seeds it; other code is uploaded), offered only among the place's own methods.
    // The Home deploys only through the platform's Git integration (nothing is uploaded from a Machine).
    const deliveryMethods = homeDeploys || linksAfterCreate ? HOME_SOURCE_METHODS
      : onPlatform && platformTarget ? (folderDefinition ? FOLDER_SOURCE_METHODS : platformTarget.sourceMethods) : NO_SOURCE_METHODS;
    const defaultDelivery: DeploymentSourceMethodV1 = resolveDeploymentCreateSourceMethod({
      repository: (source ? readProjectSourceRepositoryIdentityV1(source.repository) : pastedRepositoryIdentity) ?? undefined });
    const delivery = deliveryMethods.length === 0 ? undefined
      : [pickedDelivery, defaultDelivery].find((method): method is DeploymentSourceMethodV1 => method != null && deliveryMethods.includes(method))
        ?? deliveryMethods[0];
    const renderPlatformEditor = (renderSetup?: React.ComponentProps<typeof DeploymentPlatformTargetEditor>['renderSetup']) => platformEditorMounted && platformTarget && platformEnvironment && props.lifetime && actions ? (
            <DeploymentPlatformTargetEditor key={`${platformTarget.key}:${source?.revision ?? ''}:${hostedNewProject?.requestKey ?? ''}`}
              name={name} environment={platformEnvironment} ownerAccountId={props.lifetime.scope.accountId}
              lifetime={props.lifetime} actions={actions} platforms={platforms}
              {...(stepped ? { presentation: 'card' as const, ...(delivery ? { sourceMethod: delivery } : {}) } : {})}
              initialTargetKey={platformTarget.key} onPrepared={setPlatformProvider}
              // The Home's Use opens that Environment, whose own Deploy knows its placement and token.
              {...(stepped ? { ...(homeDeploys ? {} : { onUseExistingEnvironment: chooseExisting }), onStopChange: setPlaceStop,
                useAnswered: reviewingDeploy && deployAsk?.existing === true } : {})}
              {...(stepped ? { placeSlot: platformPlaceSlot, onAccountChange: setPlatformChosenAccount } : {})}
              onWaitingForChange={stepped ? onPlatformWaiting : undefined} onCreatingChange={stepped ? setPlatformCreating : undefined} renderSetup={renderSetup}
              onApproval={onApprovalRequested} onClose={props.onDiscard} />
          ) : null;
    const hostShareRefusal = host.prepared?.ok === false
      ? resolveMachineShareRefusalCopy(host.prepared.errorCode, host.prepared.failureCause) : null;
    const hostNeedsReview = !onPlatform && chosen !== null && !sharedMachineStops
      && ((Boolean(host.setup) && !host.prepared) || (!host.setup && host.readiness === 'unknown' && !awayMachine));
    // Setup's first deploy to a fresh Machine (lab deploy-target-step r4/r5): one calm line names the prerequisite and its
    // one action; the recipe's own questions open behind that action, never as a form at rest under the map.
    const hostSetupAtRest = stepped && !hostSetupOpen && hostNeedsReview && Boolean(host.setup);
    // A fresh Machine's one calm line: what it lacks and its way on, right after the sentence, under the Machine it is
    // about in the place's card (R3 D9, D15). Its own setup glyph, not the cloud of an unreachable service.
    const hostNeedsSetupLine = hostSetupAtRest && chosen ? (
          <SurfaceStateCard testID="project-deployments.draft.hostNeedsSetup" size="line" kind="unavailable" iconName="wrench"
            lineLayout="after" title={t('projects.deployments.platformLink.hostNeedsSetup')}
            action={{ label: t('projects.deployments.platformLink.hostSetupAction', { machine: machineName(chosen.id) }),
              onPress: () => setHostSetupOpen(true), testID: 'project-deployments.draft.hostSetup.open' }} />
    ) : null;
    const hostReviewAction: AttentionBannerAction | null = hostNeedsReview && chosen && !hostShareRefusal ? {
      label: t('projects.deployments.platformLink.hostReviewShort'),
      onPress: () => {
        if (host.setup) void host.review();
        else if (props.lifetime) router.pushRetainingCurrent(machinePageHref({ door: 'rail',
          target: { machineId: chosen.id, serverId: props.lifetime.scope.serverId }, tab: { id: 'setup' } }));
      }, loading: host.reviewing,
      disabled: hostApplyPending || (host.setup ? !host.canReview : !props.lifetime),
      testID: 'project-deployments.draft.hostSetup.prepare' } : null;
    // A check that never got an answer is asked again; one that answered goes on to the Machine's setup.
    const hostRereadAction: AttentionBannerAction | null = hostReviewAction && host.readFailed && chosen ? {
      label: t('common.retry'), display: 'secondary', loading: host.rereading,
      onPress: () => { if (props.lifetime) refreshHostReadiness(props.lifetime, chosen.id); },
      testID: 'project-deployments.draft.hostUnchecked.retry' } : null;
    const hostBlocks = hostNeedsSetupLine ? null : <>
          {/* Unknown readiness opens the Machine setup owner; a confirmed setup need can review its recipe here.
              A Machine that is not answering is unknown because of that cause, which its own notice already says. */}
          {hostNeedsReview && chosen ? (
            <AttentionBanner
              testID={host.readiness === 'needsSetup' ? 'project-deployments.draft.hostNeedsSetup' : 'project-deployments.draft.hostUnchecked'}
              tone="warning"
              title={hostShareRefusal?.message ?? t(host.readiness === 'needsSetup' ? 'projects.deployments.platformLink.hostNeedsSetup'
                : 'projects.deployments.platformLink.hostUnchecked')}
              // Unknown readiness says what Review setup does, on which Machine (DESIGN-ACCEPT C5: status is not
              // guidance); a confirmed setup need keeps the review reassurance.
              description={hostShareRefusal ? undefined : host.readiness === 'needsSetup' ? t('projects.deployments.platformLink.hostSetupBody')
                : resolveActionExecutionFailureMessage(host.prepared,
                    t('projects.deployments.platformLink.hostUncheckedBody', { machine: machineName(chosen.id) }),
                    { closedCodesOnly: true }) ?? undefined}
              // The Machine field above names it, so the title says "this Machine"; the way forward stays quiet beside the
              // footer's one primary (R2-D5).
              action={hostRereadAction ?? (hostReviewAction ? { ...hostReviewAction, display: 'secondary' } : null)}
              secondaryAction={hostRereadAction ? hostReviewAction : null}
            />
          ) : null}
          {!onPlatform && host.setup ? <MachineSetupRecipeInputs setup={host.setup} projection={host.inputProjection}
            scope={props.lifetime?.scope} onChange={host.setSetup} testID="project-deployments.draft.hostSetup.inputs" /> : null}
          {!onPlatform && chosen && host.prepared?.ok && host.readiness !== 'ready' ? <>
            <AttentionBanner
              testID="project-deployments.draft.hostSetup"
              tone="warning"
              title={t('projects.deployments.platformLink.hostNeedsSetup')}
              description={t('projects.deployments.platformLink.hostSetupBody')}
              {...(hostApplyError ? { details: [hostApplyError] } : {})}
              action={{ label: t('projects.deployments.platformLink.hostSetupAction', { machine: machineName(chosen.id) }),
                onPress: () => { void applyHostSetup(); }, loading: hostApplyPending && hostApply?.machineId === chosen.id,
                disabled: hostApplyPending || describeMachineSetupReviewUnavailable(host.prepared, machineName) !== undefined,
                display: 'secondary', testID: 'project-deployments.draft.hostSetup.apply' }}
            />
            <MachineSetupPlanReview testID="project-deployments.draft.hostSetup.review" prepared={host.prepared}
              nameOf={machineName} disabled={hostApplyPending}
              onReplan={() => { void host.review(); }} />
          </> : !onPlatform && host.setup && host.prepared?.ok === false ? awayMachine ? null : (
            <AttentionBanner testID="project-deployments.draft.hostSetup.failed" tone="warning" title={t('machinePresets.setup.title')}
              description={describeMachineSetupPlanFailure(host.prepared, machineName)}
              action={{ label: t('common.retry'), display: 'secondary', testID: 'project-deployments.draft.hostSetup.failed.retry',
                loading: host.reviewing, onPress: () => {
                  // Another review of a setup that changed elsewhere needs the Machine's present one; anything else reviews again.
                  if (host.prepared?.ok === false && host.prepared.errorCode === 'plan_changed' && props.lifetime && chosen)
                    refreshHostReadiness(props.lifetime, chosen.id);
                  else void host.review();
                } }} />
          ) : null}
    </>;
    const buildOptions: readonly SegmentedChoiceOption<'compose' | 'railpack'>[] = [
      { id: 'compose', label: t('projects.deployments.composeFile') },
      { id: 'railpack', label: t('projects.deployments.preparation.railpack.automatic') },
    ];
    const whatRunsRows = <>
            {/* What the copy runs, named for itself, not the section's title again (PAGE-ACCEPT-176 R11-D7). */}
            {props.copyFrom ? <><Item title={copiedDefinition?.kind === 'repository' && copiedDefinition.railpack
              ? 'Railpack' : (props.copyFrom.content ? deploymentDefinitionLabel(props.copyFrom.content) : null) ?? t('projects.deployments.composeFile')}
              subtitle={props.copyFrom.content?.name ?? props.copyFrom.environment.id} mode="info" />
              {copiedDefinition?.kind === 'repository' ? <ProjectRefSelect testID="project-deployments.draft.ref"
                title={t('projects.deployments.branch')} value={ref}
                defaultLabel={t('projects.deployments.branchDefault', { ref: copiedDefinition.ref })}
                compact={props.phone && !stepped} disabled={saving} onChange={setRef} /> : null}
            </> : catalogDomains ? (
                <DeploymentTemplateDomainRows domains={catalogDomains} testIDPrefix="project-deployments.draft.domain"
                  hostname={key => domainHostnames[key] ?? ''} invalidKeys={domainChoices?.invalidKeys} focusKey={refusedDomainKey}
                  onChangeHostname={(key, hostname) => {
                    setDomainHostnames(current => ({ ...current, [key]: hostname }));
                    if (key === refusedDomainKey) setRefusal(null);
                  }} />
              ) : definitionKind === 'image' && stepped ? (
              /* Stepped Setup: the image and its port are one pair of flow fields on the sheet's left edge, as Start
                 command | Port are (deploy-flow-final f-d1); each says what it takes under its box. */
              <HappierFieldRow testID="project-deployments.draft.pair.image">
                {[
                  <HappierField key="image" testID="project-deployments.draft.imageName.row" label={t('managedMachines.config.image')}
                    hint={t('newApp.builtImageSubtitle')} readOnly={setupReadOnly} theme={pluginTheme}>
                    <FieldTextInput testID="project-deployments.draft.imageName" accessibilityLabel={t('managedMachines.config.image')}
                      value={imageName} onChangeText={setImageName} editable={!setupReadOnly} monospace autoCapitalize="none" autoComplete="off" />
                  </HappierField>,
                  <HappierField key="port" testID="project-deployments.draft.imagePort.row" label={t('projects.deployments.domainFieldPort')}
                    hint={t('newApp.deploy.imagePortDescription')} readOnly={setupReadOnly} theme={pluginTheme}>
                    <FieldTextInput testID="project-deployments.draft.imagePort" accessibilityLabel={t('projects.deployments.domainFieldPort')}
                      value={imagePort} onChangeText={setImagePort} editable={!setupReadOnly} monospace autoCapitalize="none" autoComplete="off"
                      keyboardType="number-pad" />
                  </HappierField>,
                ]}
              </HappierFieldRow>
            ) : definitionKind === 'image' ? <>
              {/* Each field says what it takes, as the source tile and journey-deploy imgCfg do (DESIGN-ACCEPT-3). */}
              <Item title={t('managedMachines.config.image')} subtitle={t('newApp.builtImageSubtitle')}
                accessoryLayout="stacked" showChevron={false}
                rightElement={<FieldTextInput testID="project-deployments.draft.imageName"
                  accessibilityLabel={t('managedMachines.config.image')} value={imageName}
                  onChangeText={setImageName} editable={!setupReadOnly} monospace autoCapitalize="none" autoComplete="off" />}
              />
              <Item title={t('projects.deployments.domainFieldPort')} subtitle={t('newApp.deploy.imagePortDescription')}
                accessoryLayout="stacked" showChevron={false}
                rightElement={<FieldTextInput testID="project-deployments.draft.imagePort"
                  accessibilityLabel={t('projects.deployments.domainFieldPort')} value={imagePort}
                  onChangeText={setImagePort} editable={!setupReadOnly} monospace autoCapitalize="none" autoComplete="off" />}
              />
            </> : definitionKind === 'folder' ? <>
              {/* The folder is a destination on the chosen Machine: its value and a chevron, its browser one press away. */}
              <Item testID="project-deployments.draft.folder" title={t('newApp.deploy.folder')}
                detail={folderPath !== null ? folderLabel(folderPath) : t('newApp.deploy.folderChoose')}
                disabled={chosen === null || setupReadOnly} onPress={() => { void pickFolder(); }} />
              {!onPlatform ? <>
              <FieldValueItem
                testID="project-deployments.draft.compose"
                title={t('projects.deployments.composeFile')}
                value={composePath}
                placeholder={DEFAULT_COMPOSE_PATH}
                disabled={setupReadOnly}
                error={folderCompose.missingFile ? t('newApp.deploy.folderComposeMissing', { file: folderCompose.missingFile }) : null}
                monospace
                autoCapitalize="none"
                autoComplete="off"
                onCommit={(text) => {
                  setComposePath(text.trim());
                  return text.trim();
                }}
              />
              <Item title={t('newApp.deploy.folderEnvFiles')}
                subtitle={t(folderEnvFiles ? 'newApp.deploy.folderEnvFilesOn' : 'newApp.deploy.folderEnvFilesOff')}
                rightElement={<Switch testID="project-deployments.draft.folderEnvFiles" value={folderEnvFiles} disabled={setupReadOnly}
                  onValueChange={setFolderEnvFiles} />}
                onPress={setupReadOnly ? undefined : () => setFolderEnvFiles(current => !current)} showChevron={false} />
              </> : null}
            </> : storedDefinition ? (
              <Item title={t('projects.deployments.composeFile')} accessoryLayout="stacked" showChevron={false}
                rightElement={<FieldTextInput testID="project-deployments.draft.composeDocument"
                  accessibilityLabel={t('projects.deployments.composeFile')} value={composeDocument}
                  // The file's shape, so an empty field says what goes in it.
                  placeholder={COMPOSE_PLACEHOLDER}
                  onChangeText={setComposeDocument} editable={!setupReadOnly} multiline growWithText monospace autoCapitalize="none" autoComplete="off" />}
              />
            ) : steppedRailpack ? <>
            {/* Stepped Railpack Setup (deploy-flow-final-1203 f-d1): compact 2-column Branch|Build with and Start|Port,
                with Repository folder, Framework, Builds on and Review Railpack setup behind More build settings. */}
            <HappierFieldRow testID="project-deployments.draft.pair.build">
              {[
                <ProjectRefSelect
                  key="ref"
                  testID="project-deployments.draft.ref"
                  title={t('projects.deployments.branch')}
                  value={ref}
                  defaultBranchName={defaultBranch}
                  defaultLabel={
                    defaultBranch
                      ? t('projects.deployments.branchDefault', { ref: defaultBranch })
                      : t('projects.deployments.branchChoose')
                  }
                  defaultIsPrompt={!defaultBranch}
                  presentation="flow"
                  compact={false}
                  onChange={setRef}
                />,
                <SegmentedChoiceItem
                  key="buildStrategy"
                  title={t('projects.deployments.preparation.railpack.buildStrategy')}
                  testIDPrefix="project-deployments.draft.buildStrategy"
                  presentation="flow"
                  accessoryLayout="stacked"
                  value={repositoryBuild}
                  onChange={setRepositoryBuild}
                  options={buildOptions}
                />,
              ]}
            </HappierFieldRow>
            <SteppedRailpackBuildFields
              lifetime={props.lifetime}
              sourceId={sourceId ?? ''}
              repository={effectiveRepository?.repository.nameWithOwner ?? null}
              value={railpackFields}
              hint={props.prepareRailpack?.recognized ?? null}
              onChange={setRailpackFields}
              disabled={saving}
              invalidField={railpackDraft.invalidField}
              builderCustomized={railpackBuilderId !== null}
              builderField={
                <SessionMachineField testID="project-deployments.draft.railpack.builder" title={t('projects.deployments.buildsOn')}
                  serverId={props.lifetime?.scope.serverId ?? ''} machines={machines} machineId={railpackBuilder?.id ?? null}
                  onSelectMachine={machine => setRailpackBuilderId(machine.id)} disabled={saving} />
              }
              reviewSetupItem={railpackBuilder && props.lifetime ? (
                <Item title={t('projects.deployments.preparation.railpack.reviewSetup')}
                  testID="project-deployments.draft.railpack.setup" onPress={() => openRailpackSetup(props.lifetime!.scope, railpackBuilder.id)} />
              ) : null}
            />
            {!onPlatform && props.lifetime && source?.repository && rootCompose === 'absent' ? (
              <Item testID="project-deployments.draft.agent" title={t('projects.deployments.preparation.askAgent')}
                subtitle={t('projects.deployments.preparation.askAgentBody')} subtitleLines={0}
                showChevron={false} accessoryLayout={props.phone ? 'stacked' : 'adaptive'}
                rightElement={<View style={styles.agentEntries}>
                  <DeploymentPreparationEntry lifetime={props.lifetime} projectSourceId={source.id} mode="prepare" emphasis="secondary" inDraft />
                  <DeploymentPreparationEntry lifetime={props.lifetime} projectSourceId={source.id} mode="import" emphasis="plain" />
                </View>} />
            ) : null}
            </> : <>
            {/* The branch is the code's second fact, after the repository and before how it is built (lab dt10-m-setup). */}
            <ProjectRefSelect
              testID="project-deployments.draft.ref"
              title={t('projects.deployments.branch')}
              value={ref}
              defaultLabel={
                defaultBranch
                  ? t('projects.deployments.branchDefault', { ref: defaultBranch })
                  : t('projects.deployments.branchChoose')
              }
              defaultIsPrompt={!defaultBranch}
              compact={props.phone && !stepped}
              onChange={setRef}
            />
            {!onPlatform && effectiveRepository ? <SegmentedChoiceItem
              title={t('projects.deployments.preparation.railpack.buildStrategy')}
              testIDPrefix="project-deployments.draft.buildStrategy" value={repositoryBuild} onChange={setRepositoryBuild}
              // Stepped, Setup's lead says this; here the row does, naming the tool the settings below belong to.
              subtitle={railpack ? t('newApp.deploy.setupLeadRailpackUnread') : undefined}
              options={buildOptions} /> : null}
            {railpack ? <>
              <SessionMachineField testID="project-deployments.draft.railpack.builder" title={t('projects.deployments.buildsOn')}
                serverId={props.lifetime?.scope.serverId ?? ''} machines={machines} machineId={railpackBuilder?.id ?? null}
                onSelectMachine={machine => setRailpackBuilderId(machine.id)} disabled={saving} />
              <DeploymentRailpackAuthorFields lifetime={props.lifetime} sourceId={sourceId ?? ''}
                repository={effectiveRepository?.repository.nameWithOwner ?? null}
                value={railpackFields} hint={props.prepareRailpack?.recognized ?? null}
                onChange={setRailpackFields} disabled={saving} invalidField={railpackDraft.invalidField} />
              {railpackBuilder && props.lifetime ? <Item title={t('projects.deployments.preparation.railpack.reviewSetup')}
                testID="project-deployments.draft.railpack.setup" onPress={() => openRailpackSetup(props.lifetime!.scope, railpackBuilder.id)} /> : null}
            </> : onPlatform ? null : <FieldValueItem
              testID="project-deployments.draft.compose"
              title={t('projects.deployments.composeFile')}
              value={composePath}
              placeholder={DEFAULT_COMPOSE_PATH}
              monospace
              autoCapitalize="none"
              autoComplete="off"
              onCommit={(text) => {
                setComposePath(text.trim());
                return text.trim();
              }}
            />}
            {/* The agent entries are one row of What runs: its title says what they do, the two entries are its buttons,
                beneath it on a phone (DESIGN-ACCEPT-2 C7: they were two centred sparkle links under Branch). */}
            {/* It says what gets set up and stands only while the repository has no Compose file it can see; Prepare is
                its action, Import a quiet second (PAGE-ACCEPT-176 R8-D7). */}
            {/* Only a repository seen without a Compose file asks for one; an unread one may well have it (D25). */}
            {!onPlatform && props.lifetime && source?.repository && rootCompose === 'absent' ? (
              <Item testID="project-deployments.draft.agent" title={t('projects.deployments.preparation.askAgent')}
                subtitle={t('projects.deployments.preparation.askAgentBody')} subtitleLines={0}
                showChevron={false} accessoryLayout={props.phone ? 'stacked' : 'adaptive'}
                rightElement={<View style={styles.agentEntries}>
                  <DeploymentPreparationEntry lifetime={props.lifetime} projectSourceId={source.id} mode="prepare" emphasis="secondary" inDraft />
                  <DeploymentPreparationEntry lifetime={props.lifetime} projectSourceId={source.id} mode="import" emphasis="plain" />
                </View>} />
            ) : null}
            </>}
    </>;
    const extraGroups = <>
          {catalogTemplate && props.lifetime && !revising ? (
            <DeploymentTemplateChoices template={catalogTemplate} lifetime={props.lifetime} mode="create"
              value={templateChoices} onChange={choices => {
                setTemplateChoices(choices);
                if (refusedVariableKey) setRefusal(null);
              }}
              testID="project-deployments.draft.catalogChoices" refusedVariableKey={refusedVariableKey} />
          ) : null}
          {props.copyFrom && copyChoices ? (
            <ItemGroup title={t('projects.deployments.copy.bindings')} description={t('projects.deployments.copy.domainsStay')}>
              {copyChoices.secrets.map((choice, index) => {
                const identity = choice.binding;
                if (identity.purpose !== 'variable' && identity.purpose !== 'registry') return null;
                const title = identity.purpose === 'variable' ? identity.name : identity.registryOrigin;
                return <SegmentedChoiceItem<SecretCopyChoice> key={`secret:${index}`} title={title}
                  testIDPrefix={`project-deployments.draft.copy.secret:${index}`}
                  value={choice.kind === 'rebind' ? 'choose' : choice.kind}
                  options={[
                    { id: 'useSameReference', label: t('projects.deployments.copy.same') },
                    { id: 'choose', label: t('projects.deployments.copy.choose'), disabled: !props.lifetime },
                    { id: 'omit', label: t('projects.deployments.copy.omit') },
                  ]}
                  onChange={next => {
                    if (next !== 'choose') {
                      setCopyChoices(current => current ? { ...current, secrets: current.secrets.map((row, i) => i === index
                        ? { binding: row.binding, kind: next } : row),
                        data: next === 'omit' ? current.data.map(row => row.kind === 'reuse'
                          ? { ...row, bindings: row.bindings?.filter(binding => environmentSecretBindingIdentityV1(binding) !== environmentSecretBindingIdentityV1(identity)) } : row) : current.data,
                      } : current);
                      return;
                    }
                    if (!props.lifetime) return;
                    // Choose another opens the one Saved Secret picker; dismissing it keeps the previous choice.
                    const lifetime = props.lifetime;
                    void presentSavedSecretReferencePicker({ accountLifetime: lifetime, signal: new AbortController().signal,
                      ...(choice.kind === 'rebind' ? { selected: { ref: choice.source.ref,
                        resourceRevision: choice.source.resourceRevision } } : {}),
                      isCurrent: lifetime.isCurrent }).then(selected => {
                      if (!selected) return;
                      setCopyChoices(current => current ? { ...current, secrets: current.secrets.map((row, i) => i === index
                        ? { binding: row.binding, kind: 'rebind', source: { kind: 'secret', ref: selected.ref,
                          resourceRevision: selected.resourceRevision } } : row) } : current);
                    });
                  }} />;
              })}
              {copyChoices.values.map((choice, index) => <Item key={`value:${index}`}
                title={choice.binding.purpose === 'variable' ? choice.binding.name : choice.binding.purpose}
                showChevron={false} subtitle={t('projects.deployments.copy.include')}
                rightElement={<Switch value={choice.kind !== 'omit'} onValueChange={include => setCopyChoices(current => current
                  ? { ...current, values: current.values.map((row, i) => i === index
                    ? { binding: row.binding, kind: include ? 'include' : 'omit' } : row) } : current)} />} />)}
            </ItemGroup>
          ) : null}
          {copyChoices && (copyChoices.data.length > 0 || nativeData.length > 0 || startsEmpty.length > 0) ? (
            <ItemGroup title={t('projects.deployments.copy.dataTitle')}>
              {nativeCopySource && copyLifetime && copyActions ? nativeData.map(({ service }) => {
                const id = `project-deployments.draft.copy.native:${service}`;
                const selected = nativeRestores[service];
                const waitingForChoice = requestedBackupServices.includes(service) && !(service in nativeRestores);
                const preselect = waitingForChoice
                  ? requestedBackup === 'latest' ? 'latest' : requestedBackup?.snapshotId : undefined;
                return <React.Fragment key={id}>
                  <Item title={service} showChevron={false} rightElement={<SectionActionButton testID={`${id}.choose`}
                    disabled={saving} title={t('projects.deployments.restoreTitle')}
                    onPress={() => setChoosingNative(current => current === service ? null : service)} />} />
                  {choosingNative === service || selected || waitingForChoice ? <DeploymentNativeBackupCapturePicker detail={nativeCopySource}
                    preselect={preselect} lifetime={copyLifetime} actions={copyActions} service={service} selected={selected?.snapshotId ?? null} testID={id}
                    onSelect={({ copyFrom: { targetLinkId, deploymentId, snapshotId, backupOperationId } }) =>
                      setNativeRestores(current => ({ ...current, [service]: {
                        kind: 'restoreBackup', service, targetLinkId, deploymentId, snapshotId, backupOperationId,
                      } }))} /> : null}
                  {selected || waitingForChoice ? <SectionActionButton testID={`${id}.omit`} title={t('projects.deployments.copy.dataOmit')}
                    disabled={saving} onPress={() => {
                      setNativeRestores(current => ({ ...current, [service]: undefined }));
                      setChoosingNative(current => current === service ? null : current);
                    }} /> : null}
                </React.Fragment>;
              }) : null}
              {startsEmpty.map(service => <SurfaceStateCard key={`empty:${service}`} size="line" kind="warning"
                testID={`project-deployments.draft.copy.startsEmpty:${service}`} title={t('projects.deployments.copy.dataStartsEmpty', { name: service })} />)}
              {copyChoices.data.map((choice, index) => {
                const link = props.copyFrom?.targetLinks.find(row => row.targetLink.id === choice.targetLinkId);
                return <React.Fragment key={choice.targetLinkId}><SegmentedChoiceItem<DataCopyChoice>
                  title={link?.targetLink.targetKind ?? choice.targetLinkId}
                  testIDPrefix={`project-deployments.draft.copy.data:${index}`}
                  value={choice.kind}
                  options={DATA_COPY_OPTIONS()}
                  onChange={next => {
                    if (next === 'restoreBackup') return;
                    setProvisionDrafts(current => ({ ...current, [choice.targetLinkId]: null }));
                    setCopyChoices(current => current ? { ...current, data: current.data.map((row, i) => i === index
                      ? { targetLinkId: row.targetLinkId, kind: next } : row) } : current);
                  }} />
                  {choice.kind === 'createEmpty' && link?.targetLink.source.kind === 'plugin' && props.lifetime ?
                    <DeploymentCopyProvisionEditor targetLinkId={choice.targetLinkId} contribution={link.targetLink.source.contribution}
                      lifetime={props.lifetime} disabled={saving} onChange={onProvisionDraftChange} /> : null}
                  {choice.kind === 'reuse' ? <ItemGroup title={t('projects.deployments.copy.dataConnections')}
                    description={t('projects.deployments.copy.dataConnectionsHint')}>
                    {reusableBindings.length === 0 ? <SurfaceStateCard size="line" kind="unavailable"
                      title={t('common.unavailable')} reason={t('projects.deployments.copy.dataConnectionsUnavailable')} /> : null}
                    {reusableBindings.map(binding => {
                      if (binding.purpose !== 'variable') return null;
                      const identity = environmentSecretBindingIdentityV1(binding);
                      const selected = choice.bindings?.some(row => environmentSecretBindingIdentityV1(row) === identity) ?? false;
                      return <Item key={identity} title={binding.name} showChevron={false}
                        rightElement={<Switch testID={`project-deployments.draft.copy.data:${index}:binding:${binding.phase}:${binding.name}`}
                          disabled={saving} value={selected} onValueChange={include => setCopyChoices(current => current ? {
                            ...current, data: current.data.map(row => row.targetLinkId === choice.targetLinkId && row.kind === 'reuse'
                              ? { ...row, bindings: include ? [...row.bindings ?? [], binding]
                                : (row.bindings ?? []).filter(entry => environmentSecretBindingIdentityV1(entry) !== identity) } : row),
                          } : current)} />} />;
                    })}
                  </ItemGroup> : null}
                </React.Fragment>;
              })}
            </ItemGroup>
          ) : null}
    </>;
    const configureGroups = <>
          {renderPlatformEditor()}
          {hostBlocks}
          {/* A one-service catalog app adds nothing here the summary doesn't say (its name is the Source): the section
              stands only when it carries the app's addresses (DESIGN-ACCEPT C6, lab catCfg). */}
          {catalogDomains?.length === 0 ? null : <ItemGroup
            title={t('projects.deployments.whatRunsTitle')}
            description={props.copyFrom || storedDefinition || props.catalogApp || railpack ? undefined : onPlatform
              ? t('projects.deployments.platformLink.platformBuilds')
              : t('projects.deployments.whatRunsDescription')}
          >{whatRunsRows}</ItemGroup>}
          {extraGroups}
    </>;
    const codeBuilder = !onPlatform && 'kind' in definition && definition.kind === 'repository' ? railpackBuilder ?? chosen : null;
    const whoMayDeployControl = (
      <DeploymentDeployerFields mode={deployerMode} principals={deployerPrincipals}
        scope={props.lifetime?.scope ?? null} lifetime={props.lifetime} source={source}
        owner={projectSelection && 'newProject' in projectSelection ? projectSelection.newProject.owner : undefined} editable
        // The deploy press stays in flight while its ask is open; under the ask Setup reads as read-only, not dimmed (R4-2).
        disabled={saving && !setupReadOnly} readOnly={setupReadOnly}
        label={stepped ? t('projects.deployments.whoMayDeploy') : undefined}
        presentation={stepped ? 'flow' : 'item'}
        buildsOn={codeBuilder && !codeBuilder.isShared ? machineName(codeBuilder.id) : null}
        onModeChange={setDeployerMode} onChangePrincipals={setDeployerPrincipals} />
    );
    const productionControl = (
      <Item
        testID="project-deployments.draft.production"
        title={t('projects.deployments.production')}
        subtitle={t('projects.deployments.productionHint')}
        rightElement={
          <Switch value={production} disabled={props.createProduction} onValueChange={setProductionChoice} />
        }
        onPress={props.createProduction ? undefined : () => setProductionChoice(!production)}
        showChevron={false}
      />
    );
    const deployerGroups = <>
          <ItemGroup
            title={t('projects.deployments.whoMayDeploy')}
            description={t('projects.deployments.whoMayDeployDescription')}
          >
            {whoMayDeployControl}
          </ItemGroup>
          <ItemGroup>
            {productionControl}
          </ItemGroup>
    </>;

    // An upload names the Machine it is sent from on the code card; without an answering Machine the place's card asks for one.
    const codeMachine = onPlatform && delivery === 'upload' && !setupWaitsForMachine && !sharedMachineStops;
    const placeMachine = !onPlatform || setupWaitsForMachine || sharedMachineStops;
    // Setup's result (lab dt11): one line saying what the press makes and then deploys, with Details beside it: the
    // facts that only Confirm used to carry (the build runtime, which Machine builds or reaches the platform).
    const resultResource = onPlatform && platformTarget ? namedResource ?? platformTarget.title : null;
    // For own-server stepped Setup, the footer already carries the summary line ("Deploys main on vps-1 · free"),
    // so omit the duplicate body line (DEPLOY-R5-ACCEPT-1206 fix 1a). Platform setups keep their line + Details disclosure.
    const resultLine = !onPlatform ? null : platformSetup?.result ?? null;
    // Details (lab dt12 cf-details): the facts behind the line, one label column, values on one edge. The Machine a platform
    // is reached from and an upload's build Machine are named here, never as rows at rest on the cards.
    // Every value takes one treatment (lab dt12 cf-details, R4 N7): its own mark, then the value in the row's ink.
    const machineMark = <DeployMachineGlyph online={chosenPresence === 'online'} />;
    // The pinned build image reads by its digest's first characters; the whole pin is one Copy away (R8 D4).
    // An upload is built on the Machine it is sent from unless the platform builds it: a create's inspection names the build
    // runtime only for builds Happier runs (Cloudflare), never for one the platform runs (Vercel, R10 D2). The deploy card
    // then says the running receipt's own record.
    const uploadBuiltOnMachine = codeMachine && (platformProvider?.kind !== 'create' || reviewRuntime !== null);
    const buildImageDigest = reviewRuntime ? <FieldValue value={shortImagePin(reviewRuntime.pin)} code copyValue={reviewRuntime.pin} /> : null;
    const detailRows: ReadonlyArray<Readonly<{ key: string; label: string; value: React.ReactNode }>> = [
      ...(reviewRuntime ? [{ key: 'runtime', label: t('newApp.deploy.detailsRuntime'), value: <FieldValue
        mark={<Icon name="cube" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
        value={`${reviewRuntime.name} ${reviewRuntime.version}`} note={`${reviewRuntime.tool} ${reviewRuntime.toolVersion}`} /> }] : []),
      ...(buildImageDigest ? [{ key: 'buildImageDigest', label: t('projects.deployments.platformLink.buildImage'), value: buildImageDigest }] : []),
      // The result line already names a Machine target's Machine; only an upload's build Machine is a fact here (R3 D9).
      ...(chosen && uploadBuiltOnMachine ? [{ key: 'builtOn', label: t('newApp.deploy.detailsBuiltOn'),
        value: <FieldValue mark={machineMark} value={machineName(chosen.id)} /> }] : []),
      ...(onPlatform && platformTarget && platformAccountProfile ? [{ key: 'billing', label: t('newApp.deploy.detailsBilling'),
        value: <DeployPlatformAccountValue account={platformAccountProfile} target={platformTarget} testID="project-deployments.draft.result.billing" /> }] : []),
      // The runtime line already says where the code comes from; this row is the Machine that reaches the platform (R5 E11).
      ...(onPlatform && (chosen || homeDeploys) && platformTarget ? [{ key: 'deploysFrom', label: t('newApp.deploy.detailsReachesFrom', {
        platform: resolveQualifiedConnectedServiceRegistryDisplayName(serviceRegistry, platformTarget.service, t, localizePluginText) }),
        value: homeDeploys ? <FieldValue value={homeOffer.homeName} />
          : chosen ? <FieldValue mark={machineMark} value={machineName(chosen.id)} /> : null }] : []),
      // The platform's own words on what making this resource means (a Pages source is final at creation).
      ...(setupProviderNotice && platformTarget ? [{ key: 'notice', label: platformTarget.title,
        value: <FieldValue mark={<PluginMark title={platformTarget.title} pluginId={platformTarget.pluginId} size="glyph" />}
          value={setupProviderNotice} /> }] : []),
    ];
    // What the hand-off's card is about (lab dt10): the app, who builds it (the platform; the Machine an upload is built on,
    // as Details says; the Machine that runs it), and the branch Setup named.
    const handoffBuilder = chosen && (!onPlatform || uploadBuiltOnMachine) ? { name: machineName(chosen.id), machine: !onPlatform }
      : onPlatform && runsOnTitle ? { name: runsOnTitle, machine: false } : null;
    const handoffSubject = { appName, builder: handoffBuilder, what: sourceIsRepository ? branch : null,
      // Use <Environment> deploys that Environment, not the one Setup was naming.
      environmentTitle: (handoff?.redeploy ? askEnvironment.name : null) ?? (name.trim() || t('projects.deployments.newEnvironment')) };
    const stepResult = stepped && resultLine ? (
      <ItemGroup surface="none" header="none" testID="project-deployments.draft.result">
        <BareSectionContent>
          <View style={[styles.resultLine, styles.resultBlock]}>
            <Text variant="body" style={[styles.resultText, { color: theme.colors.text.secondary }]}>
              {resultLine}
              {onPlatform && platformAccount && platformTarget?.plans?.length ? (
                <DeploymentAccountPlanCost account={platformAccount} plans={platformTarget.plans}
                  testID="project-deployments.draft.result.cost" />
              ) : null}
            </Text>
            {detailRows.length ? (
              // A disclosure: its chevron says whether the facts are open (lab dt12 "Details ›" / "Details ⌄").
              <HappierPressable testID="project-deployments.draft.result.details" accessibilityRole="button"
                expanded={detailsOpen} onPress={() => setDetailsOpen(open => !open)} style={styles.detailsToggle}>
                <Text variant="body" style={{ color: theme.colors.text.secondary }}>{t('newApp.deploy.details')}</Text>
                <Icon name={detailsOpen ? 'caret-down' : 'caret-right'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
              </HappierPressable>
            ) : null}
          </View>
          {detailsOpen ? <View testID="project-deployments.draft.result.facts" style={styles.resultFacts}>
            {detailRows.map(row => (
              <FieldLayout key={row.key} label={row.label} columns={!props.phone}>{row.value}</FieldLayout>
            ))}
          </View> : null}
        </BareSectionContent>
      </ItemGroup>
    ) : null;

    // Setup's single-column flow (deploy-flow-final-1203 f-d1–f-d14): what runs above the `Release on` connector,
    // and where it releases (Machine/Platform, Restarts, Environment, Who may deploy, Production, and SESSION6-ALWAYS-ON
    // slot) directly below — no side-by-side 2-card map and no hidden More settings drawer.
    const placeTitle = onPlatform && platformTarget ? platformTarget.title : t('projects.deployments.platformLink.onMachine');
    const hasCodeSection = Boolean(effectiveRepository) || catalogDomains?.length !== 0 || Boolean(delivery) || codeMachine;
    const codeSection = hasCodeSection ? (
          <View key="code" testID="project-deployments.draft.map.code" style={styles.setupSection}>
            <FieldCardRowsContext.Provider value>
            {effectiveRepository && !steppedRailpack ? (
              <FieldLayout label={t('projects.sources.repositoryTitle')} columns={false}>
                <FieldValue value={effectiveRepository.repository.nameWithOwner} />
              </FieldLayout>
            ) : null}
            {/* A saved catalog app keeps its addresses and answers; they change on its own page. */}
            {catalogDomains?.length === 0 || (revising && hasCatalogApp) ? null : whatRunsRows}
            {delivery ? <DeploymentSourceMethodChoice methods={deliveryMethods} value={delivery} onChange={setDelivery}
              disabled={saving || Boolean(revising?.link)} testID="project-deployments.draft.delivery" describe={false} /> : null}
            {codeMachine ? <SessionMachineField testID="project-deployments.draft.machine"
              serverId={props.lifetime?.scope.serverId ?? ''} machines={machines} machineId={machineId ?? chosen?.id ?? null}
              machineName={t('approvals.machineNotKnown')} title={t('newApp.deploy.uploadsFrom')}
              awayMachinesChoosable={false} onSelectMachine={revising ? undefined : (machine) => setMachineId(machine.id)} /> : null}
            </FieldCardRowsContext.Provider>
          </View>
    ) : null;
    const renderSetupFlow = (platformEditor: React.ReactNode, moreSettings: React.ReactNode) => {
      if (!platformDefinitionAccepted) return null;
      const setupFields = <>
        {codeSection}
        <HappierSectionRule
          testID="project-deployments.draft.releaseRule"
          variant="connector"
          theme={pluginTheme}
          prefix={[t('newApp.deploy.releaseOnVerb'), t('newApp.deploy.releaseOnJoiner')]}
          mark={onPlatform && platformTarget
            ? <PluginMark title={platformTarget.title} pluginId={platformTarget.pluginId} size="glyph" />
            : ({ color, size }) => <Icon name="hard-drives" size={size} color={color} />}
          label={onPlatform && platformTarget ? platformTarget.title : chosen ? machineName(chosen.id) : placeTitle}
          account={onPlatform ? platformAccountDisplayName ?? undefined : undefined}
          flushTop={!hasCodeSection}
        />
        <View key="place" testID="project-deployments.draft.map.place" style={styles.setupSection}>
          <FieldCardRowsContext.Provider value>
            {(() => {
              const targetControl = placeMachine ? controllerField : onPlatform ? platformEditor : null;
              const alwaysOnSlot = props.alwaysOnSlot ?? alwaysOn.field;
              if (targetControl && alwaysOnSlot) {
                // A Machine's or platform's name needs the room: below the stack width the pair stacks rather than cut
                // the name ("NLD…", UI-FIDELITY-R3 R3-4); even short pairs keep their line (owner ruling 2026-12-03).
                return (
                  <HappierFieldRow testID="project-deployments.draft.pair.target" stack="narrow">
                    {[targetControl, alwaysOnSlot]}
                  </HappierFieldRow>
                );
              }
              return <>{targetControl}{alwaysOnSlot}</>;
            })()}
            {sharedMachineStop}
            {alwaysOn.token}
            {alwaysOn.notice}
            {/* Setup names a platform's Machine only when it waits for one; the Home's offer is the place's choice. */}
            {onPlatform && !placeMachine ? deployFromField : null}
            {placeMachine ? hostNeedsSetupLine : null}
            {placeMachine && onPlatform ? platformEditor : null}
            <HappierFieldRow testID="project-deployments.draft.pair.environment">
              {[
                <HappierField
                  key="env"
                  testID="project-deployments.draft.name"
                  label={t('projects.deployments.services.columnEnvironment')}
                  readOnly={setupReadOnly || revising !== null}
                  theme={pluginTheme}
                >
                  <FieldTextInput
                    testID="project-deployments.draft.nameField"
                    accessibilityLabel={t('projects.deployments.services.columnEnvironment')}
                    value={name}
                    onChangeText={setName}
                    editable={!setupReadOnly && revising === null}
                    placeholder={t('projects.deployments.newEnvironment')}
                  />
                </HappierField>,
                <View key="who">{whoMayDeployControl}</View>,
              ]}
            </HappierFieldRow>
            {nameTakenStop}
            {(() => {
              const setupProductionField = (
                <HappierField
                  key="production"
                  testID="project-deployments.draft.productionField"
                  label={t('projects.deployments.production')}
                  hint={production ? t('projects.deployments.productionHint') : t('newApp.deploy.productionHint')}
                  disabled={props.createProduction}
                  readOnly={setupReadOnly}
                  theme={pluginTheme}
                >
                  <HappierToggle
                    testID="project-deployments.draft.production"
                    label={t('projects.deployments.production')}
                    value={production}
                    disabled={props.createProduction}
                    onChange={setProductionChoice}
                    theme={pluginTheme}
                  />
                </HappierField>
              );
              // The retention choice pairs itself with Production when it shows (R3-2).
              return onPlatform ? setupProductionField : (
                <DeploymentRetentionChoice
                  testID="project-deployments.draft.retention"
                  serverId={props.lifetime?.scope.serverId ?? null}
                  machineId={chosen?.id ?? null}
                  value={retention}
                  onChange={setRetention}
                  presentation="flow"
                  readOnly={setupReadOnly || revising !== null}
                  pairWith={{ field: setupProductionField, testID: 'project-deployments.draft.pair.restarts' }}
                />
              );
            })()}
            {/* Where it is kept: a field like the rest, never a titled section of its own (R3-1). */}
            {projectChoiceGroups}
            {/* What the Home costs once it looks after the Machine (lab f-d3 Pro · Always-On, f-d5 one more server). */}
            {alwaysOn.billing}
            {moreSettings}
          </FieldCardRowsContext.Provider>
        </View>
      </>;
      const setupGutter = inheritedSetupGutter ?? PAGE_LIST_METRICS.sheetInsetPx;
      return (
        <PageFrame content="column" testID="project-deployments.draft.map">
          <ContainedPageScopeProvider gutterPx={setupGutter}>
            <View style={inheritedSetupGutter === null ? styles.setupPageGutter : undefined}>
              {setupFields}
            </View>
          </ContainedPageScopeProvider>
        </PageFrame>
      );
    };

    const renderConfigure = (platformEditor: React.ReactNode, moreSettings: React.ReactNode, repositoryAccessNotice: React.ReactNode) => (
      <View style={draftStep === 'configure' ? null : styles.hiddenStep}>
        {reviewingCheckout && checkoutProviderNotice && platformTarget
          ? <ItemGroup surface="none" header="none">
            <SurfaceStateCard size="line" kind="warning" title={platformTarget.title} reason={checkoutProviderNotice} />
          </ItemGroup> : null}
        {/* What the press ran into says itself once, at the top of Setup: what already exists and its way on, or
            the refusal; a Machine that stopped answering is said by its own notice. */}
        {/* Its stop lines stand on the dialog's text edge, as a section's lines do (R6 D10). */}
        {partialProgress ? <ItemGroup surface="none" header="none">{partialProgress}{registrySignInRow}</ItemGroup> : (machineAwayNotice || refusalBanner ? <ItemGroup surface="none" header="none">
          {machineCausedRefusal ? machineAwayNotice : <>{machineAwayNotice}{refusalBanner}</>}
        </ItemGroup> : null)}
        {/* Once the press made something and then was refused, the hand-off replaces Setup (lab dt10): the route line
            above and what happened stand alone; the form stays mounted, out of sight, with the person's choices. */}
        <View style={handedOffRefused ? styles.hiddenStep : null}>
        {/* Setup single-column flow (deploy-flow-final-1203 f-d1–f-d14): what runs → Release on connector → where it releases. */}
        {renderSetupFlow(platformEditor, moreSettings)}
        {repositoryAccessNotice ? <ItemGroup surface="none" header="none">{repositoryAccessNotice}</ItemGroup> : null}
        {placeMachine ? null : hostNeedsSetupLine}
        {hostBlocks}
        {extraGroups}
        {catalogTemplate?.firstRunSetup ? (
          <AttentionBanner testID="project-deployments.draft.firstRunWarning"
            title={t('capabilities.store.appPage.firstRunWarningTitle')}
            description={t('capabilities.store.appPage.firstRunWarningBody')} />
        ) : null}
        {stepResult}
        {platformNotice}
        {/* The controller's own facts, when it carries any, open under the result; the next press answers them. */}
        {reviewingCheckout && stepReview
          ? <ItemGroup title={t('projects.open.title')} description={stepReview.summary ?? undefined}>{reviewFacts}</ItemGroup>
          // Deploy's review asks in place inside a hairline HappierDecisionBlock ("Deploy with these?", f-d12);
          // technical details wait behind Technical details, and the footer's Deploy answers it.
          : reviewingDeploy && stepReview && deployAsk && deployAskLine ? (
            <ItemGroup testID="project-deployments.draft.deployReview" surface="none" header="none">
              <View ref={askHostRef} testID="project-deployments.draft.deployAsk.host" style={styles.askHost}>
              <HappierDecisionBlock
                theme={pluginTheme}
                divided
                title={t('newApp.deploy.deployWithThese')}
                // A Machine review leads with what starts and what needs an OK, then lists exactly that (f-d12): the
                // line is said once, never again as a banner or the footer (UI-FIDELITY-R3 R3-5).
                lead={askMachineItems ? [deployAskLine.title, deployAskLine.reason].filter(Boolean).join(' · ') : deployAskLine.title || undefined}
                {...(askMachineItems ? { items: askMachineItems } : {})}
                {...(askSavedNote ? { footnote: askSavedNote } : {})}
                testID="project-deployments.draft.deployAsk"
              >
                {folderReview
                  ? deployAskLine.reason ? <SurfaceStateCard testID="project-deployments.draft.deployAsk.summary" size="line"
                    kind="warning" title={deployAskLine.reason} /> : null
                  : askMachineItems ? null : <SurfaceStateCard testID="project-deployments.draft.deployAsk.summary" size="line"
                    kind="warning" title={deployAskLine.title} reason={deployAskLine.reason ?? undefined} />}
              </HappierDecisionBlock>
              </View>
              {/* The full record (Environment, Machine, every field) stays one quiet press away. */}
              <BareSectionContent>
                <View style={styles.askDetails}>
                  {askRailpackSetupMachineId && props.lifetime ? <TextLinkButton testID="project-deployments.draft.deployAsk.railpackSetup"
                    label={t('projects.deployments.preparation.railpack.reviewSetup')} tone="strong" size="meta"
                    onPress={() => openRailpackSetup(props.lifetime!.scope, askRailpackSetupMachineId)} /> : null}
                  {addAskedVariable ? <TextLinkButton testID="project-deployments.draft.deployAsk.variables"
                    label={t('projects.deployments.databaseConnectOpenVariables')} tone="strong" size="meta" onPress={addAskedVariable} /> : null}
                  {folderReview ? null : <TextLinkButton testID="project-deployments.draft.deployAsk.details"
                    label={t('approvals.technicalDetails')} tone="quiet" size="meta" expanded={deployAskOpen}
                    onPress={() => setDeployAskOpen(open => !open)} />}
                </View>
              </BareSectionContent>
              {deployAskOpen || folderReview ? <>{reviewFacts}{buildImageDigest ? <ItemGroup header="none">
                <Item mode="info" title={t('projects.deployments.platformLink.buildImage')} rightElement={buildImageDigest} />
              </ItemGroup> : null}</> : null}
            </ItemGroup>
          )
          : stepReview ? reviewFacts : null}
        </View>
      </View>
    );
    // Setup shows the platform's place only when one of its own choices (Deploys from, delivery) left that place asking
    // the person something, and keeps it for the rest of that visit so a Check or a read never takes answered rows away.
    const renderPlatformSetup: NonNullable<React.ComponentProps<typeof DeploymentPlatformTargetEditor>['renderSetup']> =
      (platformEditor, moreSettings, repositoryAccessNotice) => configureVisited
        ? renderConfigure(placeOnSetup ? <><HappierNodeOutletView outlet={platformPlaceSlot} />{platformEditor}</> : platformEditor,
          moreSettings, placeOnSetup ? null : repositoryAccessNotice)
        : null;
    if (stepped) {
      // Keep the visited Setup editor's resource and document when the person goes back to Where.
      return (
        <View testID="project-deployments.draft">
          {handoff && props.lifetime ? (
            // The Environment page's deploy card in its sheet presentation (f-e1, f-e9, f-e15): the sheet's title and subtitle
            // say what deploys and where (its run heading or the route, UI-FIDELITY-R4 R4-3), so the card draws its own boxes
            // and no heading of its own; a canceled or unconfirmed deploy is the unboxed stop line every other stop is (R5 E7,
            // R6 D12). The phase alone decides, so the card's topology never flips while its reads settle.
            <View style={draftStep === 'deploying' ? null : styles.hiddenStep}>
              <ItemGroup testID="project-deployments.draft.handoff.card" surface="none" header="none">
                <DeploymentFirstDeployCard serverId={props.lifetime.scope.serverId} projectSourceId={handoff.projectSourceId}
                  environmentId={handoff.environmentId} accountId={props.lifetime.scope.accountId} phone={props.phone}
                  platformTitle={onPlatform ? runsOnTitle : null} subject={handoffSubject} onOpenEnvironment={openHandoffEnvironment} onAddAddress={addHandoffAddress}
                  onPhase={onHandoffPhase} onApprovalRequested={onApprovalRequested} framedInModal onFramedHead={setRunHead} answering={saving}
                  answerLost={handoff.answerLost} deploymentId={handoff.deploymentId}
                  footerLogOutlet={props.steps?.footerLogOutlet}
                  {...(handoff.redeploy ? { earlier: redeployEarlier } : {})} />
              </ItemGroup>
            </View>
          ) : null}
          {draftStep === 'where' ? stepWhere : null}
          {/* One platform editor serves both steps: its place rows in Where's chosen row (through the outlet), its press
              outcomes in Setup, so the account and resource chosen on Where are the ones Setup creates and deploys with. */}
          {renderPlatformEditor(renderPlatformSetup) ?? renderPlatformSetup(null, null, null)}
        </View>
      );
    }

    return (
      <View style={styles.page}>
        <ItemList testID="project-deployments.draft">
          {header}
          {partialProgress ?? <>
          {refusalBanner ? <DraftRefusalInView refusal={refusal}>{refusalBanner}</DraftRefusalInView> : null}
          {reviewBody}
          {/* The Review replaces the form (PAGE-ACCEPT-176 R12-D6); the form stays mounted, so Back returns to what was typed. */}
          <View testID="project-deployments.draft.form" style={reviewBody ? styles.hiddenStep : null}>
          {projectChoiceGroups}
          {whereGroup}
          {configureGroups}
          {deployerGroups}
          </View>
          </>}
        </ItemList>
        {props.phone ? (
          <KeyboardStickyFooter>
            <PagePinnedBar>
              <RoundButton
                testID="project-deployments.draft.save.phone"
                title={saveAction.title}
                disabled={saveAction.disabled}
                {...(saveDisabledReason ? { disabledReason: saveDisabledReason } : {})}
                loading={saveAction.loading}
                onPress={saveAction.onPress}
              />
            </PagePinnedBar>
          </KeyboardStickyFooter>
        ) : null}
      </View>
    );
  },
);

/** The press can sit far below the page's top (a phone's pinned Save): each refused press brings its answer into view. */
function DraftRefusalInView({ refusal, children }: Readonly<{ refusal: DeploymentActionOutcome | null; children: React.ReactNode }>) {
  const hostRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const scrollSource = usePopoverScrollSourceRef();
  const reducedMotion = useReducedMotionPreference();
  const reveal = useEventCallback(() => revealInScrollSource(hostRef.current, scrollSource, { reducedMotion }));
  React.useEffect(() => { if (refusal !== null) reveal(); }, [refusal, reveal]);
  return <View ref={hostRef} testID="project-deployments.draft.refusal.host">{children}</View>;
}

const MORE_RAILPACK_FIELDS: readonly DeploymentRailpackFieldKey[] = ['root', 'framework'];

function DeploymentRailpackAuthorFields({ lifetime, sourceId, hint, ...fields }: Omit<
  React.ComponentProps<typeof DeploymentRailpackFields>, 'testID' | 'recognized'
> & Readonly<{ lifetime: ServerAccountScopeLifetime | null; sourceId: string; hint: RecognizedRepositoryRead | null }>) {
  const checkout = useOwnSourceCheckout(sourceId, lifetime?.scope.serverId ?? '', 'machine');
  const recognized = useRecognizedApplications(lifetime, checkout, hint === null);
  return <DeploymentRailpackFields {...fields} testID="project-deployments.draft.railpack" recognized={hint ?? recognized.read} />;
}

function SteppedRailpackBuildFields(props: Omit<
  React.ComponentProps<typeof DeploymentRailpackFields>, 'testID' | 'recognized' | 'fields' | 'showFoundHeader'
> & Readonly<{
  lifetime: ServerAccountScopeLifetime | null;
  sourceId: string;
  hint: RecognizedRepositoryRead | null;
  builderCustomized: boolean;
  builderField: React.ReactNode;
  reviewSetupItem: React.ReactNode;
}>) {
  const { lifetime, sourceId, hint, builderCustomized, builderField, reviewSetupItem, ...fields } = props;
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const checkout = useOwnSourceCheckout(sourceId, lifetime?.scope.serverId ?? '', 'machine');
  const recognizedRead = useRecognizedApplications(lifetime, checkout, hint === null);
  const recognized = hint ?? recognizedRead.read;
  const { hints } = resolveDeploymentRailpackHints(recognized, fields.value.root);
  const [portEdited, setPortEdited] = React.useState(false);
  const [moreBuildSettingsOpen, setMoreBuildSettingsOpen] = React.useState(false);
  const moreOpen = moreBuildSettingsOpen || fields.invalidField === 'root' || fields.invalidField === 'framework';
  const asFound = fields.value.root.trim() === '' && fields.value.framework.trim() === '' && !builderCustomized;
  const portValue = portEdited || fields.value.port !== '' ? fields.value.port : (hints.port != null ? String(hints.port) : '');

  return (
    <View style={styles.railpackBuildGroup}>
      <HappierFieldRow testID="project-deployments.draft.pair.railpack">
        {[
          <HappierField
            key="start"
            testID="project-deployments.draft.railpack.start.row"
            label={t('projects.deployments.preparation.railpack.start')}
            issue={fields.invalidField === 'start' ? t('errors.invalidFormat') : undefined}
            theme={pluginTheme}
          >
            <FieldTextInput
              testID="project-deployments.draft.railpack.start"
              accessibilityLabel={t('projects.deployments.preparation.railpack.start')}
              value={fields.value.start}
              placeholder={hints.start ?? t('projects.deployments.preparation.railpack.decidesAtBuild')}
              onChangeText={text => fields.onChange(current => ({ ...current, start: text }))}
              editable={!fields.disabled}
              monospace
              autoCapitalize="none"
              autoComplete="off"
            />
          </HappierField>,
          <HappierField
            key="port"
            testID="project-deployments.draft.railpack.port.row"
            label={t('projects.deployments.preparation.railpack.port')}
            issue={fields.invalidField === 'port' ? t('errors.invalidFormat') : undefined}
            theme={pluginTheme}
          >
            <FieldTextInput
              testID="project-deployments.draft.railpack.port"
              accessibilityLabel={t('projects.deployments.preparation.railpack.port')}
              value={portValue}
              placeholder={hints.port != null ? String(hints.port) : t('projects.deployments.preparation.railpack.decidesAtBuild')}
              onChangeText={text => {
                setPortEdited(true);
                fields.onChange(current => ({ ...current, port: text }));
              }}
              editable={!fields.disabled}
              monospace
              autoCapitalize="none"
              autoComplete="off"
              keyboardType="number-pad"
            />
          </HappierField>,
        ]}
      </HappierFieldRow>
      {hints.framework ? (
        <Text variant="meta" testID="project-deployments.draft.railpack.foundCaption" style={{ color: theme.colors.text.tertiary }}>
          {t('projects.deployments.preparation.railpack.foundFramework', { framework: hints.framework })}
        </Text>
      ) : null}
      <HappierPressable
        testID="project-deployments.draft.railpack.moreSettings"
        accessibilityRole="button"
        expanded={moreOpen}
        onPress={() => setMoreBuildSettingsOpen(open => !open)}
        style={styles.moreBuildSettingsToggle}
      >
        <Icon name={moreOpen ? 'caret-down' : 'caret-right'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        <Text variant="body" emphasis="medium" style={{ color: theme.colors.text.secondary }}>
          {t('projects.deployments.preparation.railpack.moreBuildSettings')}
        </Text>
        <Text variant="meta" style={{ color: theme.colors.text.tertiary }}>
          {asFound
            ? t('projects.deployments.preparation.railpack.moreBuildSettingsAsFound')
            : t('projects.deployments.preparation.railpack.moreBuildSettingsSummary')}
        </Text>
      </HappierPressable>
      {moreOpen ? (
        <View testID="project-deployments.draft.railpack.moreSettings.body" style={styles.setupSection}>
          <DeploymentRailpackFields
            {...fields}
            testID="project-deployments.draft.railpack"
            recognized={recognized}
            fields={MORE_RAILPACK_FIELDS}
            showFoundHeader={false}
          />
          {builderField}
          {reviewSetupItem}
        </View>
      ) : null}
    </View>
  );
}

type DraftCopyDataChoice = Exclude<DeploymentEnvironmentCopyChoicesV1['data'][number], { kind: 'createEmpty' | 'restoreBackup' }>
  | Readonly<{ targetLinkId: string; kind: 'createEmpty'; provision?: ManagedDataProvisionDraft }>;
type DraftCopyChoices = Omit<DeploymentEnvironmentCopyChoicesV1, 'data'> & { data: DraftCopyDataChoice[] };
type NativeRestoreChoice = Extract<DeploymentEnvironmentCopyChoicesV1['data'][number], { kind: 'restoreBackup' }>;

type SecretCopyChoice = 'useSameReference' | 'choose' | 'omit';
type DataCopyChoice = DeploymentEnvironmentCopyChoicesV1['data'][number]['kind'];
/** A copy's data is a deliberate choice; each option says what the new Environment gets. */
const DATA_COPY_OPTIONS = (): ReadonlyArray<SegmentedChoiceOption<DataCopyChoice>> => Object.values({
  omit: { id: 'omit', label: t('projects.deployments.copy.dataOmit'), description: t('projects.deployments.copy.dataOmitHint') },
  reuse: { id: 'reuse', label: t('projects.deployments.copy.dataReuse'), description: t('projects.deployments.copy.dataReuseHint') },
  createEmpty: { id: 'createEmpty', label: t('projects.deployments.copy.dataEmpty'), description: t('projects.deployments.copy.dataEmptyHint') },
  restoreBackup: { id: 'restoreBackup', label: t('projects.deployments.copy.dataRestore'), description: t('projects.deployments.copy.dataRestoreHint'),
    unavailableReason: t('projects.deployments.copy.dataRestoreUnavailable') },
} satisfies { [Choice in DataCopyChoice]: SegmentedChoiceOption<Choice> });

/** Where it runs fills whole rows: three across, or two when three would leave one tile alone (four choices). */
function targetTileColumns(count: number): number {
  return count <= 3 ? Math.max(count, 1) : count % 3 === 1 ? 2 : 3;
}

const HOST_SETUP_APPLY_ACTION = 'machines.setup.apply';
type HostSetupApply = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  machineId: string;
  pending: boolean;
  error: string | null;
  operationId?: string;
}>;
const NO_PRESS = () => {};
const HANDOFF_DEPLOYING = Object.freeze({ phase: 'deploying' as const, address: null });
const NO_SOURCE_METHODS: readonly DeploymentSourceMethodV1[] = [];
const FOLDER_SOURCE_METHODS: readonly DeploymentSourceMethodV1[] = ['upload'];
const HOME_SOURCE_METHODS: readonly DeploymentSourceMethodV1[] = ['gitIntegration'];
const hostSetupExecute = createFrontDoorActionExecute();

const NO_PLATFORM_TARGETS: ReturnType<typeof readDeploymentPlatformTargets> = [];

/** The source's runtime Machine, else its controller: where the copy is most likely meant to run. */
function copySourceMachineId(source: DeploymentEnvironmentDetailV1): string | null {
  return source.targetLinks.find((row) => row.targetLink.role === 'runtime')?.targetLink.machines[0] ?? source.environment.controllerMachineId;
}

/** Copy admission requires an explicit choice per source row; no values or credentials are opened here. */
function initialCopyChoices(source: DeploymentEnvironmentDetailV1): DraftCopyChoices {
  const bindings = source.content?.bindings ?? [];
  return {
    secrets: bindings.filter(row => row.source.kind === 'secret').map((row): DeploymentEnvironmentCopyChoicesV1['secrets'][number] => ({
      binding: projectEnvironmentSecretBindingIdentityV1(row), kind: row.purpose === 'variable' || row.purpose === 'registry' ? 'useSameReference' : 'omit',
    })),
    values: bindings.filter(row => row.source.kind !== 'secret').map((row): DeploymentEnvironmentCopyChoicesV1['values'][number] => ({
      binding: projectEnvironmentSecretBindingIdentityV1(row), kind: 'include',
    })),
    data: source.targetLinks.filter(row => row.targetLink.role === 'data').map(row => ({ targetLinkId: row.targetLink.id, kind: 'omit' })),
    retainPreviousDeployments: 'copy',
  };
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0 },
  // A visited step that another step covers: kept mounted with its choices, out of layout and out of the tab order.
  hiddenStep: { display: 'none' },
  agentEntries: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
  resultLine: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s12 },
  // The outcome stands apart from the cards above it (lab dt12: a clear step of air, never touching them).
  resultBlock: { marginTop: theme.space.s20 },
  // Pair pitch matches deploy-flow-final f-d1 (72 px: HappierField label + 32 px control + 16 px section gap).
  setupSection: { gap: theme.space.s16 },
  // A field and the sentence its choice brings read as one, apart from the next pair.
  fieldWithNote: { gap: theme.space.s8 },
  // Start/Port -> Railpack caption (4 px, caption y294) -> More build settings (+14 px = lab y329, Release y366).
  railpackBuildGroup: { gap: theme.space.s4 },
  resultFacts: { gap: theme.space.s6, marginTop: theme.space.s12 },
  detailsToggle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  moreBuildSettingsToggle: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s6, marginTop: theme.space.s14, paddingVertical: 0 },
  // The route line stands a step above what the press made (lab dt10), never touching the card under it.
  /** The ask's own rule stands clear of the field above it (f-d11, f-d12). */
  askHost: { marginTop: theme.space.s20 },
  askDetails: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16, paddingTop: theme.space.s8 },
  // The map row opens one untitled section's step below what precedes it, as the sections around it do.
  // Each card is as tall as what it holds: a short Machine card beside a long code card is not stretched into an
  // empty box (DESIGN-ACCEPT-OWNED-1202 §2 Q8).
  map: { flexDirection: 'row', alignItems: 'flex-start', paddingTop: Platform.select(ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX) },
  mapSide: { flex: 1, flexBasis: 0, minWidth: 0 },
  mapSideSheet: { flexGrow: 1 },
  // A card's rows a clear step apart, the label close to its own field (lab dt12: 12 between rows, 4 under a label).
  mapCard: { gap: theme.space.s12, paddingVertical: theme.space.s12 },
  mapHeader: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, alignSelf: 'flex-start',
    paddingHorizontal: theme.space.s16, minHeight: theme.space.s24 },
  setupPageGutter: { paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx },
  // The bridge is the gap between the cards (lab dt12: 56): hairline, chevron, hairline across it, at the cards' centre.
  // It joins the cards' header lines (card inset above a header line, centred), so it reads the same at any card height.
  bridge: { width: theme.space.s48 + theme.space.s8, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4,
    height: (theme.space.s12 + theme.space.s12) * 2 },
  bridgeLine: { flex: 1, height: StyleSheet.hairlineWidth },
  // The next card's section spacing sits below the bridge; pulling it up centres the bridge in the gap.
  bridgeDown: { alignItems: 'center', gap: theme.space.s2, marginTop: theme.space.s4, marginBottom: -theme.space.s16 },
  bridgeDownLine: { width: StyleSheet.hairlineWidth, height: theme.space.s8 },
  resultText: { flex: 1, minWidth: 0 },
}));

function DeploymentCopyProvisionEditor(props: Readonly<{
  targetLinkId: string;
  contribution: Readonly<{ pluginId: string; localId: string }>;
  lifetime: ServerAccountScopeLifetime;
  disabled: boolean;
  onChange: (targetLinkId: string, draft: ManagedDataProvisionDraft | null) => void;
}>) {
  const onChange = React.useCallback((draft: ManagedDataProvisionDraft | null) => props.onChange(props.targetLinkId, draft),
    [props.onChange, props.targetLinkId]);
  return <DeploymentManagedDataProvisionEditor lifetime={props.lifetime} contribution={props.contribution}
    disabled={props.disabled} onChange={onChange} />;
}
