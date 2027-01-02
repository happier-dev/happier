import { DEPLOYMENT_PLATFORM_KEY_REFUSED } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { HostedDeploymentBrokerEntryV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import {
  DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION,
  readDeploymentDefinitionSourceKindV1,
  readDeploymentTargetSourceCheckV1,
  type PublishTargetRecommendationInput,
} from '@happier-dev/protocol/deployments/resolvePublishTargetRecommendation';
import * as React from 'react';
import { deploymentCreateBuildCommandPath, deploymentCreateOutputDirectoryPath } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { AgentConnectedAccountPurposeTeamResourceDefault } from '@happier-dev/protocol/account/settings/connected-services';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { randomUUID } from '@/platform/randomUUID';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { useDeploymentTargetLinkOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { observeActionOperationByRequestId } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import { StyleSheet } from 'react-native-unistyles';
import {
  resolveEffectiveActionInputFields,
  readActionInputOptionValue,
  isSameActionInputOptionValue,
  type EffectiveActionInputField,
} from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { seedInputByFieldHints, writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildDeploymentTargetDraftInspectInputV1, readCreatedPlatformResourceName } from '@happier-dev/deployments';
import { DeploymentSourceMethodV1Schema, type DeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { readDeploymentReadRefusalRecovery, readDeploymentRefusalRecovery } from './deploymentPresentation';
import type { DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

import {
  ActionInputFields,
  getValueAtPath,
  setValueAtTopLevelPatch,
  type ActionFieldOption,
} from '@/components/sessions/actions/ActionInputFields';
import { useRecognizedApplications } from './DeploymentPreparation';
import { useOwnSourceCheckout } from './DeploymentSourceCheckoutRow';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { resolveDeploymentDraftOptionsMachineId } from '@/sync/ops/actions/accountActionDeps';
import { ConnectedAccountPurposeTargetChooser } from '@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { deriveRepositoryName } from '@/components/projects/starters/newAppDraft';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { FIELD_INLINE_ACTION_SIZE_PX, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { findSoleEligibleOption } from '@/components/ui/selectionList/findSoleEligibleOption';
import { readDeploymentTargetCreateRecoveryV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { deploymentEnvironmentRoute } from './deploymentNavigation';
import type { DeployWhereChosenAccount } from './DeployWherePlaceFooter';
import { useEnvironmentName } from './useEnvironmentName';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider, useListPresentation, usePageListInsets } from '@/components/ui/lists/listPresentation';
import type { HappierNodeOutlet } from '@happier-dev/plugin-ui/presentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { useFirstConnection } from './useFirstConnection';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { DeploymentPlatformCredentialDisclosure } from './DeploymentPlatformCredentialDisclosure';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readPluginAccountAvailability, usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { DeploymentNewProjectV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { t } from '@/text';

import { readDeploymentActionError, readDeploymentRefusal } from './deploymentActionOutcome';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentTargetLinkProvisionedResultV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { deploymentActionRefusalRemedy, readDeploymentConnectionPermissionRemedy } from './deploymentPresentation';
import { createDeploymentActions, type DeploymentUiInspectPlatformTargetResult } from './deploymentActions';
import { isJsonObject, projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentSourceMethodChoice } from './DeploymentSourceMethodChoice';
import { DeploymentPrivateVercelSheet } from './DeploymentPrivateVercelSheet';
import { canSendHostedDeploymentVariables, deploymentNeedsMachine, privateDeploymentCheckUnavailable, useDeploymentCustody } from './useDeploymentCustody';
import { DeploymentPlatformInspectState } from './DeploymentPlatformInspectState';
import {
  buildPlatformTargetDraft,
  platformTargetCredentialRef,
  seedPlatformTargetDraftValues,
  buildPlatformTargetCreateLinkInput,
  buildPlatformTargetLinkInput,
  readDeploymentPlatformTargets,
  readProviderCreate,
  type PreparedPlatformTargetLink,
  readPlatformReviewNotice,
  sendSavedPlatformVariables,
  readPlatformGitCreateReview,
  type DeploymentHostedCredentialPin,
  readPlatformReviewRuntime,
  type PlatformInspectOutcome,
  applyPlatformFieldPatch,
  disclosePlatformFields,
  drawPlatformFields,
  readWaitingPlatformFields,
  isPlatformConnectionScopeField,
} from './platformTargetLink';
import { managedDataTargets } from './managedData';
import { useActionFieldCreation } from '@/components/sessions/actions/useActionFieldCreation';

import { DeploymentHostedCredentialField } from './DeploymentHostedCredentialField';


type Actions = ReturnType<typeof createDeploymentActions>;
type TargetMode = 'existing' | 'create' | 'createParent';
type ProductionBranchOutcome = NonNullable<Extract<Awaited<ReturnType<Actions['link']>>, { ok: true }>['productionBranchOutcome']>;
type LinkRefusal = Extract<Awaited<ReturnType<Actions['link']>>, { ok: false }>
  | Readonly<{ ok: false; error: 'action_outcome_unknown' }>;
export type DeploymentPlatformLinkActions = Pick<
  Actions,
  'checkPlatformTarget' | 'inspectPlatformTarget' | 'link'
> & Partial<Pick<Actions, 'setBindings'>>;

type PlatformLinkEnvironment = Readonly<{
  projectSourceId: string;
  definition: (PublishTargetRecommendationInput['definition'] & Readonly<{ ref?: string }>) | null;
  /** `null`: no Machine; the Home deploys with a saved token the person let it read. */
  controllerMachineId?: string | null;
}>;

type PlatformEditorEnvironment = Readonly<{
  definition: PlatformLinkEnvironment['definition'];
  /** What runs owns the repository choice in the guided draft. Null means a choice is still required. */
  repositoryBranch?: string | null;
}> & (
  | (PlatformLinkEnvironment & Readonly<{ id?: string; revision?: number; newProject?: never }>)
  | Readonly<{ projectSourceId?: string; controllerMachineId: string; id?: never; revision?: never; newProject?: never }>
  | Readonly<{ newProject: DeploymentNewProjectV1; controllerMachineId: string | null; projectSourceId?: never; id?: never; revision?: never }>
);

export type DeploymentPlatformTargetSheetInput = Readonly<{
  name: string;
  environment: PlatformLinkEnvironment & Readonly<{ id: string; revision: number }>;
  ownerAccountId: string;
  /** The Team that owns the Environment. */
  teamId?: string;
  lifetime: ServerAccountScopeLifetime;
  actions: DeploymentPlatformLinkActions;
  /** A held approval continues on the page's one approval handle. */
  onApproval: (artifactId: string) => void;
  /** The platform already chosen in the draft, so the person never picks it twice. */
  initialTargetKey?: string | null;
  /** The Environment saved variables before this link: a successful link sends them on. */
  hasSavedVariables?: boolean;
  /** A wizard can hand the already-acknowledged association to this sheet before its operation arrives. */
  initialRecovery?: DeploymentTargetLinkProvisionedResultV1['recovery'];
  /** Linked, with what became of the saved variables: the ones left are settled in Variables. */
  onLinked?: (linked: Readonly<{ variablesLeft: boolean }>) => void;
  /** The page's recovery router, for a refusal's next step (Source details, Settings, …). */
  onOpenRecoveryDestination?: (destination: DeploymentFailureRecoveryDestinationV1) => void;
}>;

type TargetDeclarationsState =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; declarations: readonly Readonly<{ manifest: PluginPortableReleaseManifestV1 }>[] }>
  | Readonly<{ status: 'failed'; code: string }>;

const LOADING_TARGET_DECLARATIONS: TargetDeclarationsState = Object.freeze({ status: 'loading' });

/** The plugins' own deployment targets, loaded only while a consumer asks for them. */
export function useDeploymentTargetDeclarations(lifetime: ServerAccountScopeLifetime | null) {
  usePluginAccountAvailabilityDemand(lifetime?.scope ?? null, lifetime !== null);
  const [read, setRead] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; state: TargetDeclarationsState }> | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!lifetime) return;
    const reader = readPluginAccountAvailability(lifetime.scope);
    let live = true;
    let running = false;
    let changed = false;
    const publish = (state: TargetDeclarationsState) => {
      if (!live) return;
      stopWaiting();
      setRead({ lifetime, state });
    };
    const acquire = async () => {
      running = true;
      try {
        do {
          changed = false;
          const result = await reader.ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' });
          if (!live) return;
          if (result.kind === 'available') {
            publish({ status: 'ready', declarations: result.declarations });
            return;
          }
          if (result.code !== 'account_availability_not_loaded' && result.code !== 'account_availability_scope_mismatch'
            && result.code !== 'plugin_ui_declaration_pending') {
            publish({ status: 'failed', code: result.code });
            return;
          }
          // A publication while the read was settling must wake a still-pending result.
        } while (changed);
      } catch (error: unknown) {
        const code = (error as { code?: unknown } | null)?.code;
        publish({ status: 'failed', code: typeof code === 'string' && code ? code : 'unknown_error' });
      } finally {
        running = false;
      }
    };
    const stopWaiting = reader.subscribe(() => {
      changed = true;
      if (!running) void acquire();
    });
    setRead({ lifetime, state: LOADING_TARGET_DECLARATIONS });
    void acquire();
    return () => {
      live = false;
      stopWaiting();
    };
  }, [lifetime, attempt]);
  return {
    state: read && read.lifetime === lifetime ? read.state : LOADING_TARGET_DECLARATIONS,
    retry: React.useCallback(() => setAttempt((value) => value + 1), []),
  };
}

/** Runtime and data pickers consume the same Account deployment-target declaration acquisition. */
export function useDeploymentPlatformTargets(lifetime: ServerAccountScopeLifetime | null) {
  const { state, retry } = useDeploymentTargetDeclarations(lifetime);
  const localize = useProjectedPluginLocalizedTextResolver();
  const projected = React.useMemo(() => state.status === 'ready'
    ? { ...state, targets: readDeploymentPlatformTargets(state.declarations, localize) } : state, [state, localize]);
  return { state: projected, retry };
}

type PlatformTargetSource = Readonly<{ contribution: Readonly<{ pluginId: string; localId: string }> }>;
const NO_TITLES: ReadonlyMap<string, string> = new Map();
const titleKey = (pluginId: string, localId: string) => `${pluginId}/${localId}`;

/**
 * Platform and managed data targets' own names (Vercel, Cloudflare Pages, Neon), read once from the Account's
 * deployment-target declarations while `wanted`. Every Environment row, header and Settings row names its platform
 * through this, and Move names the provider a destination's data lives on.
 */
export function useDeploymentPlatformTargetTitles(lifetime: ServerAccountScopeLifetime | null, wanted: boolean) {
  const { state } = useDeploymentPlatformTargets(wanted ? lifetime : null);
  const titles = React.useMemo(() => state.status === 'ready'
    ? new Map([...state.targets, ...managedDataTargets(state.declarations)]
      .map(target => [titleKey(target.pluginId, target.targetId), target.title]))
    : NO_TITLES, [state]);
  return React.useCallback(
    (source: PlatformTargetSource) => titles.get(titleKey(source.contribution.pluginId, source.contribution.localId)) ?? null,
    [titles],
  );
}

const EMPTY_VALUES: Readonly<Record<string, unknown>> = Object.freeze({});
/** The provider's own remedy on a refusal (the shared `remedy` recovery fact), when it states one. */
function readRefusalRemedy(outcome: PlatformInspectOutcome | null): string | null {
  const details = outcome?.kind === 'refused' ? outcome.failure?.details : undefined;
  return details && typeof details === 'object' && 'remedy' in details && typeof details.remedy === 'string' ? details.remedy : null;
}

/**
 * Prepare a platform target inline in the draft, or link one from an existing Environment:
 * choose a target from the plugins' declarations, the connected account it uses, and the project, environment
 * and product through the provider's own choices. Check reads the provider and the saved association. Link records
 * the checked target after write admission. Linking deploys nothing.
 */
export function DeploymentPlatformTargetEditor(
  props: Omit<DeploymentPlatformTargetSheetInput, 'environment'> & CustomModalInjectedProps & Readonly<{
    environment: PlatformEditorEnvironment;
    /** Drafts review the same provider result in place; the creating page commits the association. */
    /** Inside the new-Environment draft: the chosen existing resource or reviewed create intent, linked after Create. */
    onPrepared?: (prepared: PreparedPlatformTargetLink | null) => void;
    /**
     * Embedded only. `section` (default): the platform names its own section ("On Cloudflare Workers") with its Check.
     * `card`: the host's card already names the platform in its header (Deploy an app's Setup map, lab dt9–dt12), so
     * the rows stand bare inside it and Check closes them.
     */
    presentation?: 'section' | 'card';
    renderSetup?: (content: React.ReactNode, moreSettings: React.ReactNode, repositoryAccessNotice: React.ReactNode) => React.ReactNode;
    /**
     * Deploy an app draws the platform's own rows (status, connection, account, resource and their check) in its Where
     * row through `HappierNodeOutletView`. Setup can show the Git access notice when it doesn't draw those rows.
     */
    placeSlot?: HappierNodeOutlet;
    /** This editor's credential choice for the host's Where line. */
    onAccountChange?: (selection: DeployWhereChosenAccount | null) => void;
    /**
     * Host-held delivery (Git integration or Upload): Deploy an app's Setup draws the choice on its "Your code" card
     * (lab dt11/dt12), so the editor neither draws nor asks for it and every draft it builds carries this method.
     */
    sourceMethod?: DeploymentSourceMethodV1;
    /**
     * Deploy an app: the resource is already deployed by another Environment, and the person uses that one. The wizard
     * keeps them (it hands off to that Environment) instead of the sheet leaving for its page.
     */
    onUseExistingEnvironment?: (existing: Readonly<{ environment: DeploymentEnvironmentRefV1; targetLinkId: string }>) => void;
    /** The already-linked stop's line while it stands, so a phone host can say it where its disabled press is (R7 #3). */
    onStopChange?: (line: string | null) => void;
    /** The person pressed Use and that Environment's ask is showing: the stop and its Use step aside (R8 D6). */
    useAnswered?: boolean;
    /** Preloaded platform targets from the host draft, avoiding a duplicate declaration read. */
    platforms?: ReturnType<typeof useDeploymentPlatformTargets>;
    onWaitingForChange?: (waitingFor: string | null, asksPerson?: boolean) => void;
    /** Whether the person is making a new resource here, so the host names its press by that even before it is ready. */
    onCreatingChange?: (creating: boolean) => void;
  }>,
) {
  const shouldContinue = useMountedShouldContinue();
  const router = useRouter();
  const controllerLabel = useServerScopedMachineLabel(props.lifetime.scope.serverId, props.environment.controllerMachineId ?? null);
  const [mode, setMode] = React.useState<TargetMode>(props.initialRecovery ? 'create' : 'existing');
  const [knownResourceNames, setKnownResourceNames] = React.useState<ReadonlySet<string> | null>(null);
  const [requestKey, setRequestKey] = React.useState<string | null>(null);
  const [linkSettlement, setLinkSettlement] = React.useState<LinkRefusal | null>(() => props.initialRecovery
    ? { ok: false, error: 'deployment_link_incomplete', recovery: props.initialRecovery } : null);
  const [createdBranchOutcome, setCreatedBranchOutcome] = React.useState<ProductionBranchOutcome | null>(null);
  const [recoveryReadRefused, setRecoveryReadRefused] = React.useState<string | null>(null);
  const provisioned = linkSettlement?.error === 'deployment_link_incomplete' ? linkSettlement.recovery : null;
  const createdResourceName = readCreatedPlatformResourceName(provisioned?.provider);
  const outcomeUnknown = linkSettlement?.error === 'action_outcome_unknown';
  const duplicate = linkSettlement?.error === 'provider_scope_already_linked' ? linkSettlement : null;
  const reviewingCreate = provisioned !== null || outcomeUnknown || createdBranchOutcome !== null;
  const linkOperations = useDeploymentTargetLinkOperations({
    serverId: props.lifetime.scope.serverId, accountId: props.lifetime.scope.accountId,
    machineId: undefined, environmentId: props.onPrepared ? null : props.environment.id ?? null,
  });
  // Hydrate retained summaries through their original executor, one canonical finite observer at a time.
  const observation = linkOperations.find(operation => operation.snapshot.requestId
    && (operation.snapshotComplete !== true || operation.snapshot.state === 'accepted' || operation.snapshot.state === 'running'));
  const unresolvedLink = linkOperations.some(operation => operation.snapshotComplete !== true);
  const pendingLink = linkOperations.some(operation => operation.snapshot.state === 'accepted' || operation.snapshot.state === 'running');
  const linkRequestId = observation?.snapshot.requestId;
  const linkMachineId = observation?.snapshot.scope.machineId;
  const linkServerId = observation?.serverId ?? props.lifetime.scope.serverId;
  const linkAccountId = props.lifetime.scope.accountId;
  React.useEffect(() => {
    if (!linkRequestId || !linkMachineId) return;
    const controller = new AbortController();
    setRecoveryReadRefused(null);
    void observeActionOperationByRequestId({ serverId: linkServerId, accountId: linkAccountId, machineId: linkMachineId,
      requestIdentity: { actionId: 'deployments.targets.link', requestId: linkRequestId }, signal: controller.signal,
      onUnavailable: code => { if (!controller.signal.aborted) setRecoveryReadRefused(code); } });
    return () => controller.abort();
  }, [linkRequestId, linkMachineId, linkServerId, linkAccountId]);
  React.useEffect(() => {
    if (linkOperations.length === 0) return;
    let live = true;
    void import('@happier-dev/protocol/deployments/deploymentActionsV1').then(({ DeploymentTargetLinkResultV1Schema }) => {
      if (!live) return;
      const settlements = linkOperations.flatMap(operation => {
        const domain = operation.snapshot.domainRef;
        if (domain?.kind !== 'deploymentTargetLink') return [];
        const parsed = DeploymentTargetLinkResultV1Schema.safeParse(operation.snapshot.result ?? operation.snapshot.error?.details);
        const result = parsed.success ? parsed.data : isActionOutcomeUnknownErrorCodeV1(operation.snapshot.error?.errorCode)
          ? { ok: false as const, error: 'action_outcome_unknown' as const } : null;
        // A confirmed association conflict leaves the acknowledged native project available for Finish linking.
        if (result && !result.ok && result.error === 'deployment_link_incomplete'
          && !result.failure
          && result.recovery.expectedRevision !== props.environment.revision) return [];
        if (result?.ok && result.productionBranchOutcome && props.environment.revision !== undefined
          && result.revision < props.environment.revision) return [];
        return result ? [{ operation, domain, result }] : [];
      });
      const completed = new Set(settlements.filter(entry => entry.result.ok).map(entry => entry.domain.requestKey));
      // A failed or unrelated association cannot erase a created resource. Finish the newest orphan first.
      const orphans = settlements.filter(entry => entry.domain.purpose === 'create' && !completed.has(entry.domain.requestKey)
        && !entry.result.ok && (entry.result.error === 'deployment_link_incomplete' || entry.result.error === 'action_outcome_unknown'));
      const selected = (orphans.length ? orphans : settlements).reduce<(typeof settlements)[number] | null>((latest, entry) =>
        !latest || entry.operation.snapshot.createdAt > latest.operation.snapshot.createdAt ? entry : latest, null);
      if (!selected) return;
      const result = selected.result;
      setLinkSettlement(result.ok ? null : result);
      setCreatedBranchOutcome(result.ok ? result.productionBranchOutcome ?? null : null);
      if (!result.ok && result.error === 'deployment_link_incomplete') {
        setTargetKey(`${result.recovery.source.contribution.pluginId}/${result.recovery.source.contribution.localId}`);
        setMode('create');
      }
      const association = orphans.includes(selected) ? linkOperations.filter(operation => operation.snapshot.domainRef?.kind === 'deploymentTargetLink'
        && operation.snapshot.domainRef.purpose === 'associate' && operation.snapshot.domainRef.requestKey === selected.domain.requestKey)
        .reduce<(typeof linkOperations)[number] | null>((latest, operation) =>
          !latest || operation.snapshot.createdAt > latest.snapshot.createdAt ? operation : latest, null) : null;
      const failure = association?.snapshot.error ?? (!result.ok && result.error === 'deployment_link_incomplete' ? result.failure : undefined);
      const refusedCode = failure?.errorCode ?? (!result.ok && result.error !== 'deployment_link_incomplete'
        && result.error !== 'provider_scope_already_linked' && result.error !== 'action_outcome_unknown' ? result.error : null);
      setLinkRefused(refusedCode ? { code: refusedCode, details: failure?.details } : null);
    });
    return () => { live = false; };
  }, [linkOperations, props.environment.revision]);
  const ownPlatforms = useDeploymentPlatformTargets(props.platforms ? null : props.lifetime);
  const { state: platformsState, retry: retryPlatforms } = props.platforms ?? ownPlatforms;
  const sourceKind = readDeploymentDefinitionSourceKindV1(props.environment.definition);
  const { targets, sourceRefusals } = React.useMemo(() => {
    const sourceRefusals = new Map<string, typeof DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION>();
    const targets = platformsState.status === 'ready' ? platformsState.targets.filter(entry => {
      const refusal = readDeploymentTargetSourceCheckV1(entry)?.(sourceKind);
      if (!refusal) return true;
      sourceRefusals.set(entry.key, refusal);
      return false;
    }) : [];
    return { targets, sourceRefusals };
  }, [platformsState, sourceKind]);
  const provisionedSourceRefusal = provisioned
    ? sourceRefusals.get(titleKey(provisioned.source.contribution.pluginId, provisioned.source.contribution.localId)) : undefined;
  const sourceRefusal = provisionedSourceRefusal ?? (targets.length === 0 ? sourceRefusals.values().next().value : undefined);
  const [targetKey, setTargetKey] = React.useState<string | null>(props.initialTargetKey ?? null);
  const target = provisioned
    ? targets.find(entry => entry.pluginId === provisioned.source.contribution.pluginId && entry.targetId === provisioned.source.contribution.localId) ?? null
    : targets.find((entry) => entry.key === targetKey) ?? targets[0] ?? null;
  const hosted = props.environment.controllerMachineId === null;
  const serverId = props.lifetime.scope.serverId;
  const { activeHome, cloudHome, custody, legacyBrokerOnly, signedSavedSecrets, hostedVariablesPlacement } = useDeploymentCustody(serverId, hosted, props.lifetime);
  const brokerTarget = target !== null && requiresPrivateBrokerDeploymentCustodyV1(target.pluginId, target.targetKind);
  const privateCustody = hosted && !signedSavedSecrets
    && (legacyBrokerOnly || (brokerTarget && (!activeHome || custody !== 'home')));
  const needsMachine = hosted && deploymentNeedsMachine(legacyBrokerOnly, target);
  const { projectSourceId, newProject, id: environmentId } = props.environment;
  const privateDraftRefusal = privateCustody && newProject ? t('projects.widgets.sourceRequired') : null;
  // Create new makes the resource for an existing Environment here, or for the draft's Environment once it exists. The
  // Home links a resource that already exists; making one runs on a Machine.
  const createAvailable = !hosted && Boolean(props.onPrepared || (props.environment.id && props.environment.revision !== undefined));
  const create = mode !== 'existing' && createAvailable ? target?.create : undefined;
  // A Machine reads an existing resource for a saved Project only: one created with this deploy gets a new resource.
  const onlyCreates = newProject !== undefined && !hosted;
  const resourceField = props.presentation === 'card' && createAvailable ? target?.create?.resourceField : undefined;
  const parentField = createAvailable ? target?.create?.resourceField?.parent : undefined;
  const newParent = mode === 'createParent' ? parentField : undefined;
  const form = React.useMemo(() => create && target
    ? { ...target, ...create, inspectLocalId: create.localId, inspectActionId: create.actionId } : target, [target, create]);
  const [selectedMethod, setSourceMethod] = React.useState<DeploymentSourceMethodV1>('gitIntegration');
  const folderSource = sourceKind === 'folder';
  const desiredMethod = folderSource ? 'upload' : props.sourceMethod;
  const sourceMethods: readonly DeploymentSourceMethodV1[] | undefined = hosted
    ? target?.sourceMethods.filter(method => method === 'gitIntegration') : target?.sourceMethods;
  const hostMethod = desiredMethod !== undefined && sourceMethods?.includes(desiredMethod) ? desiredMethod : undefined;
  const sourceMethod = hostMethod ?? (sourceMethods?.includes(selectedMethod) ? selectedMethod : sourceMethods?.[0]);
  const [platformMenuOpen, setPlatformMenuOpen] = React.useState(false);
  const [account, setAccount] =
    React.useState<QualifiedConnectedAccountRef | null>(null);
  const [teamResource, setTeamResource] =
    React.useState<AgentConnectedAccountPurposeTeamResourceDefault | null>(null);
  const selectedCredentialRef = platformTargetCredentialRef(account, teamResource);
  const { onAccountChange } = props;
  const editorTargetKey = target?.key;
  const choseTeam = teamResource !== null;
  React.useEffect(() => {
    onAccountChange?.(editorTargetKey === undefined ? null : choseTeam
      ? { targetKey: editorTargetKey, team: true }
      : { targetKey: editorTargetKey, account });
  }, [onAccountChange, editorTargetKey, account, choseTeam]);
  React.useEffect(() => () => onAccountChange?.(null), [onAccountChange]);
  const [savedHostedCredential, setHostedCredential] = React.useState<DeploymentHostedCredentialPin | null>(null);
  const hostedCredential = savedHostedCredential;
  const hasCredential = hosted ? hostedCredential !== null : selectedCredentialRef !== null;
  const teamResourcesEnabled = useFeatureEnabled('teams.credentialResources', {
    scopeKind: 'spawn',
    serverId: props.lifetime.scope.serverId,
  });
  const teamCredentialCatalog = useHomeTeamCredentialModelCatalog({
    serverId: props.lifetime.scope.serverId,
    machineId: props.environment.controllerMachineId,
    enabled: teamResourcesEnabled && !hosted,
    includeOwnBrokeredTeamShares: true,
  });
  const [enteredValues, setValues] =
    React.useState<Readonly<Record<string, unknown>>>(EMPTY_VALUES);
  // One page of choices per field; Previous walks back the cursors this field was asked with.
  const [cursors, setCursors] = React.useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [outcome, setOutcome] = React.useState<PlatformInspectOutcome | null>(
    null,
  );
  const [busy, setBusy] = React.useState<'check' | 'link' | 'variables' | null>(null);
  const [linkRefused, setLinkRefused] = React.useState<Readonly<{ code: string; details?: unknown; failureCause?: ActionExecuteFailure['failureCause'] }> | null>(null);
  // Add a token runs the one shared connect flow for this service; its account becomes this link's account,
  // and the platform's own choices and Check (what the token can do) follow in place.
  const firstConnection = useFirstConnection(props.lifetime, hosted ? null : form?.service ?? null, (connected) => {
    setAccount(connected);
    setTeamResource(null);
    resetValues();
    setCursors({});
    resetFrom();
  }, undefined, teamResourcesEnabled ? teamCredentialCatalog : undefined);
  const needsConnect = target !== null && !hasCredential && firstConnection.missing;
  const connectionPending = firstConnection.pending;
  const connectionNeeded = needsConnect || connectionPending || firstConnection.awaitingPublication || firstConnection.unavailable;
  const sourceRead = useProjectSource(props.lifetime, projectSourceId ?? null);
  const source = sourceRead.source?.source ?? null;
  const repositorySelector = folderSource ? undefined : newProject?.repository ?? source?.repository;
  const repository = React.useMemo(
    () => readProjectSourceRepositoryIdentityV1(repositorySelector),
    [repositorySelector],
  );

  const takesRepositoryBranch = create?.fields.some(field => field.path === 'productionBranch') === true;
  const usesDraftBranch = takesRepositoryBranch && props.environment.repositoryBranch !== undefined;
  const repositoryName = repositorySelector?.repository.nameWithOwner.split('/').at(-1);
  const resourceNameRule = create?.resourceField?.nameRule;
  const suggestedName = React.useMemo(() => {
    if (!takesRepositoryBranch || !repositoryName) return '';
    const base = deriveRepositoryName(repositoryName);
    if (!knownResourceNames?.has(base)) return base;
    let name = base;
    for (let index = 2; knownResourceNames.has(name); index++) {
      const suffix = `-${index}`;
      const length = resourceNameRule?.maxLength === undefined ? base.length : resourceNameRule.maxLength - suffix.length;
      name = base.slice(0, Math.max(0, length)).replace(/-+$/u, '') + suffix;
    }
    return name;
  }, [knownResourceNames, repositoryName, resourceNameRule, takesRepositoryBranch]);
  const projectBranch = source?.defaultRef ?? source?.repository?.repository.defaultBranch;
  const checkedBranch = hosted && signedSavedSecrets && brokerTarget
    ? props.environment.repositoryBranch ?? props.environment.definition?.ref ?? projectBranch ?? newProject?.repository?.repository.defaultBranch ?? undefined
    : undefined;
  const checkBasis = JSON.stringify([props.environment.controllerMachineId, checkedBranch]);
  const previousCheckBasis = React.useRef(checkBasis);
  React.useLayoutEffect(() => {
    if (previousCheckBasis.current === checkBasis) return;
    previousCheckBasis.current = checkBasis;
    if (mode === 'existing') {
      setOutcome(null);
      props.onPrepared?.(null);
    }
  }, [checkBasis, mode, props.onPrepared]);
  const draftBranch = usesDraftBranch ? props.environment.repositoryBranch : projectBranch;
  const seededValues = React.useMemo(() => {
    const staged = Object.entries(newParent?.defaults ?? {}).reduce(
      (input, [path, value]) => writeInputPath(input, path, value), enteredValues);
    return seedPlatformTargetDraftValues(form?.fields, {
      ...staged,
      ...(suggestedName && staged.resourceName === undefined ? { resourceName: suggestedName } : {}),
      ...(takesRepositoryBranch && (usesDraftBranch || staged.productionBranch === undefined)
        ? { productionBranch: draftBranch } : {}),
      ...(hostMethod && form?.fields.some(field => field.path === 'sourceMethod') ? { sourceMethod: hostMethod } : {}),
      ...(folderSource ? { providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } : {}),
    }, repository);
  }, [draftBranch, enteredValues, form?.fields, repository, suggestedName, takesRepositoryBranch, usesDraftBranch, hostMethod, newParent, folderSource]);
  const inspectsOutput = seededValues.sourceMethod === 'upload'
    && create?.fields.some(field => field.path === deploymentCreateOutputDirectoryPath) === true;
  const checkout = useOwnSourceCheckout(inspectsOutput ? projectSourceId ?? '' : '', props.lifetime.scope.serverId, 'machine');
  const inspection = useRecognizedApplications(props.lifetime, checkout, inspectsOutput).read;
  const outputDirectory = inspection?.status === 'ready' ? inspection.facts.staticOutputDirectory : undefined;
  // Pages builds at the checkout root, so only the root package's own script answers for it.
  const buildScript = inspection?.status === 'ready'
    ? inspection.facts.applications.find(application => application.file === 'package.json')?.build?.target : undefined;
  const values = React.useMemo(() => Object.entries({
    [deploymentCreateOutputDirectoryPath]: outputDirectory,
    [deploymentCreateBuildCommandPath]: buildScript && `npm run ${buildScript}`,
  }).reduce((input, [path, value]) => value !== undefined && create?.fields.some(field => field.path === path)
    && getValueAtPath(input, path) === undefined ? writeInputPath(input, path, value) : input, seededValues),
  [buildScript, create?.fields, outputDirectory, seededValues]);

  const draft = React.useMemo(
    () =>
      form && hasCredential && !connectionNeeded
        ? buildPlatformTargetDraft({
            target: form,
            ownerAccountId: props.ownerAccountId,
            serverId: props.lifetime.scope.serverId,
            environment: props.environment,
            account,
            teamResource,
            ...(hosted ? { hostedCredential } : {}),
            repository,
            values,
            ...(!create && form.sourceMethods.includes('upload') && sourceMethod ? { sourceMethod } : {}),
          })
        : null,
    [
      form,
      hasCredential,
      account,
      teamResource,
      hosted,
      hostedCredential,
      connectionNeeded,
      props.ownerAccountId,
      props.lifetime.scope.serverId,
      props.environment,
      repository,
      values,
      sourceMethod,
      create,
    ],
  );
  const effectiveFields = React.useMemo(() => form
    ? resolveEffectiveActionInputFields(
      { inputHints: { fields: form.fields.filter(field => !folderSource || (field.path !== 'productionBranch' && field.path !== 'providerEnvironment')) } }, draft ?? values, { includeHidden: true },
    ) : [], [form, draft, values, folderSource]);
  const fields = React.useMemo(
    () => disclosePlatformFields(effectiveFields, values),
    [effectiveFields, values],
  );
  // A refusal may declare that the target's own reviewed Create recovers it (Protocol `createRecovery`): the same card
  // asks only the declared Create fields and prepares that Create. The sheet never reads the refusal's code.
  const createRecovery = React.useMemo(() => target?.create && createAvailable && outcome?.kind === 'refused'
    ? readDeploymentTargetCreateRecoveryV1(outcome.failure?.details) : null, [target, createAvailable, outcome]);
  const [recoveryPatch, setRecoveryPatch] = React.useState<Readonly<Record<string, unknown>>>(EMPTY_VALUES);
  React.useEffect(() => { setRecoveryPatch(EMPTY_VALUES); }, [createRecovery]);
  const recoveryForm = React.useMemo(() => createRecovery && target?.create
    ? { ...target, ...target.create, inspectLocalId: target.create.localId, inspectActionId: target.create.actionId } : null,
  [createRecovery, target]);
  const recoveryValues = React.useMemo(() => createRecovery && recoveryForm ? {
    ...createRecovery.providerCreate, providerAccountId: createRecovery.providerCreate.providerIdentity.providerAccountId,
    ...(sourceMethod ? { sourceMethod } : {}),
    ...(draftBranch && !createRecovery.fields.includes('productionBranch')
      && recoveryForm.fields.some(field => field.path === 'productionBranch') ? { productionBranch: draftBranch } : {}),
    ...recoveryPatch,
  } : null, [createRecovery, recoveryForm, sourceMethod, draftBranch, recoveryPatch]);
  const recoveryDraft = React.useMemo(() => recoveryForm && recoveryValues && hasCredential && !connectionNeeded
    ? buildPlatformTargetDraft({ target: recoveryForm, ownerAccountId: props.ownerAccountId, serverId: props.lifetime.scope.serverId,
      environment: props.environment, account, teamResource, repository, values: recoveryValues })
    : null, [recoveryForm, recoveryValues, hasCredential, account, teamResource, connectionNeeded, props.ownerAccountId, props.lifetime.scope.serverId,
    props.environment, repository]);
  // Declared fields are answered in the card itself, never behind More settings.
  const recoveryFields = React.useMemo(() => createRecovery && recoveryForm && recoveryDraft
    ? resolveEffectiveActionInputFields({ inputHints: { fields: [...recoveryForm.fields] } }, recoveryDraft, { includeHidden: true })
      .filter(field => createRecovery.fields.includes(field.path))
      .map(({ visibleWhenContextSlot: _slot, ...field }) => field)
    : [], [createRecovery, recoveryForm, recoveryDraft]);
  const requests = React.useMemo(
    () => [
      ...(form && draft
        ? fields.map((field) => {
            const cursor = cursors[field.path]?.at(-1);
            return {
              field,
              actionId: form.inspectActionId,
              draftInput: draft,
              ...(cursor ? { cursor } : {}),
            };
          })
        : []),
      ...(recoveryForm && recoveryDraft
        ? recoveryFields.map(field => ({ field, actionId: recoveryForm.inspectActionId, draftInput: recoveryDraft }))
        : []),
    ],
    [form, draft, fields, cursors, recoveryForm, recoveryDraft, recoveryFields],
  );
  // The Home reads the platform's choices with the chosen token, as it will check and deploy; no Machine is asked.
  const hostedDeploymentTarget = React.useMemo(() => hosted && hostedCredential && target && !privateDraftRefusal && (newProject || projectSourceId) ? {
    controllerMachineId: null,
    ...(newProject ? { newProject } : { projectSourceId: projectSourceId!, ...(environmentId ? { environmentId } : {}) }),
    target: { pluginId: target.pluginId, localId: target.targetId }, hostedCredential,
  } : undefined, [hosted, hostedCredential, target, newProject, projectSourceId, environmentId, privateDraftRefusal]);
  const optionsMachineId = hosted ? undefined : resolveDeploymentDraftOptionsMachineId(
    props.lifetime.scope, props.environment.controllerMachineId, teamResource);
  const options = useInputFieldOptions({
    requests,
    declaredInputTypes: form?.declaredInputTypes,
    enabled: draft !== null,
    serverId: props.lifetime.scope.serverId,
    accountLifetime: props.lifetime,
    ...(optionsMachineId ? { machineId: optionsMachineId } : {}),
    ...(hostedDeploymentTarget ? { hostedDeploymentTarget } : {}),
  });
  const fieldCreation = useActionFieldCreation({
    declarations: platformsState.status === 'ready' ? platformsState.declarations : undefined,
    lifetime: props.lifetime, enabled: draft !== null && !hosted, account, teamResource, fields: effectiveFields, values,
    pickerContext: optionsMachineId ? { machineId: optionsMachineId, draftInput: { serverId: props.lifetime.scope.serverId } } : undefined,
    brokeredWriteMachineId: optionsMachineId,
    onCreated: (created) => patch(created, true),
  });
  const resolveOptions = fieldCreation.withCreatedChoices(options.resolveOptions);
  function resolveChoiceAction(field: EffectiveActionInputField, includeChoices = true) {
    if ((create || props.presentation === 'card') && parentField?.existingPath === field.path) {
      if (newParent || busy !== null || reviewingCreate) return undefined;
      return { label: t('projects.deployments.platformLink.newResource', { resource: parentField.label }),
        run: () => chooseMode('createParent'), presentation: 'dropdown' as const };
    }
    if (!create && resourceField?.existingPath === field.path && busy === null && !reviewingCreate) {
      return { label: t('projects.deployments.platformLink.newResource', { resource: resourceField.label }),
        run: () => chooseMode('create'), presentation: 'dropdown' as const };
    }
    return fieldCreation.choiceAction(field, includeChoices ? resolveOptions : undefined);
  }
  // A required provider choice with exactly one eligible option is answered in field order.
  const mayPreselect = draft !== null && !connectionNeeded && busy === null && !reviewingCreate;
  const soleChoice = mayPreselect ? fields.reduce<Readonly<{ path: string; value: ActionFieldOption['value'] }> | null>((found, field) => {
    if (found || (!field.required && field.visibleWhenContextSlot !== 'moreSettings')
      || field.allowCustomValue || field.widget !== 'select'
      || (onlyCreates && !create && field.path === resourceField?.existingPath)) return found;
    if (getValueAtPath(values, field.path) !== undefined || (cursors[field.path]?.length ?? 0) > 0) return found;
    const choices = options.state(field);
    if (choices.status !== 'ready' || choices.nextCursor !== undefined) return found;
    const option = findSoleEligibleOption(choices.options, choice => !choice.disabled);
    return option ? { path: field.path, value: option.value } : found;
  }, null) : null;
  // One failed read is said once, at the sheet; an optional choice this target has nothing for is not drawn.
  const drawn = drawPlatformFields(fields, values, (field) => options.state(field),
    (field) => (cursors[field.path]?.length ?? 0) > 0,
    (field) => newParent?.existingPath === field.path || resolveChoiceAction(field, false) !== undefined, soleChoice?.path);
  // Keep the resource control in place while the connection supplies its provider scope. Only disclosed
  // fields can request options, so reserving this row does not read choices before their scope exists.
  const pendingScope = fields.find(field => isPlatformConnectionScopeField(field)
    && !drawn.fields.includes(field) && getValueAtPath(values, field.path) === undefined);
  const resourcePath = create ? resourceField?.namePath : resourceField?.existingPath;
  // The scope is read from the chosen account: before one is chosen the place's rows wait on it instead (R6 D6).
  const reservedResource = pendingScope && hasCredential && !drawn.failure && resourcePath
    ? effectiveFields.find(field => field.visible && field.path === resourcePath && !fields.includes(field))
    : undefined;
  const resourceFields = reservedResource ? [...drawn.fields, reservedResource] : drawn.fields;
  const parentNameField: EffectiveActionInputField | undefined = newParent
    ? { path: newParent.namePath, title: newParent.label, widget: 'text', required: true, visible: true, disabled: false }
    : undefined;
  const renderedFields = parentNameField ? [parentNameField, ...resourceFields] : resourceFields;
  const visibleFields = renderedFields.filter(field => !(usesDraftBranch && field.path === 'productionBranch')
    && !(hostMethod && field.path === 'sourceMethod'));
  const optionRefusal = drawn.failure;
  const missingOptionScope = optionRefusal?.code === 'deployment_unavailable';
  const optionRecovery = optionRefusal && readDeploymentReadRefusalRecovery(optionRefusal.code, optionRefusal);
  const linkRefusalRecovery = linkRefused && readDeploymentRefusalRecovery(linkRefused.code, linkRefused.details,
    undefined, linkRefused.failureCause?.errorCode, { failureCause: linkRefused.failureCause });
  const isMissing = (field: EffectiveActionInputField) => {
    const value = getValueAtPath(values, field.path);
    return field.required && (value == null || (typeof value === 'string' && value.trim() === ''));
  };
  // The wait names a field the person can see first, by the label it is drawn with (Setup's "Worker", not its operand).
  const missingField = visibleFields.find(isMissing) ?? fields.find(isMissing);
  const missing = missingField !== undefined;
  const createNamePath = create?.resourceField?.namePath;
  const createNameRule = create?.resourceField?.nameRule;
  const createName = createNamePath ? getValueAtPath(values, createNamePath) : undefined;
  const createNameValidator = React.useMemo(() =>
    createNameRule ? compilePluginJsonSchema({ type: 'string', ...createNameRule }) : null,
  [createNameRule]);
  const createNameIssue = createNameValidator && typeof createName === 'string' && createName.trim() !== ''
    && !isValidPluginJsonSchemaValue(createNameValidator, createName) ? createNameRule?.description : undefined;

  const resetValues = (createFields: readonly EffectiveActionInputField[] | null = create?.fields ?? null) => {
    setKnownResourceNames(null);
    setValues(createFields ? seedInputByFieldHints({ inputHints: { fields: [...createFields] } }, EMPTY_VALUES) : EMPTY_VALUES);
  };
  const resetFrom = React.useCallback(() => {
    setOutcome(null);
    setLinkRefused(null);
    if (!provisioned && !outcomeUnknown) setRequestKey(null);
    props.onPrepared?.(null);
  }, [props.onPrepared, provisioned, outcomeUnknown]);
  // A new delivery from the host is a new answer: what was checked or prepared for the other method goes.
  const hostMethodSeen = React.useRef(hostMethod);
  React.useEffect(() => {
    if (hostMethodSeen.current === hostMethod) return;
    hostMethodSeen.current = hostMethod;
    resetFrom();
  }, [hostMethod, resetFrom]);
  const choosePlatform = (id: string) => {
    setPlatformMenuOpen(false);
    if (id === target?.key) return;
    setTargetKey(id);
    setSourceMethod('gitIntegration');
    setAccount(null);
    setTeamResource(null);
    setHostedCredential(null);
    if (newParent) setMode('create');
    resetValues(mode !== 'existing' ? targets.find(entry => entry.key === id)?.create?.fields ?? null : null);
    setCursors({});
    resetFrom();
  };
  // Existing and New keep each answer both ask the same way (the project just created on either path), so a choice
  // that is empty on Existing can lead to New without choosing that project again.
  function chooseMode(next: TargetMode) {
    if (!target) return;
    const nextForm = next === 'existing' ? target : target.create;
    const keepAccount = (!account && !teamResource) || !nextForm
      || (account !== null && buildQualifiedPluginContributionKey(account.service) === buildQualifiedPluginContributionKey(nextForm.service))
      || (teamResource !== null && form !== null
        && buildQualifiedPluginContributionKey(form.service) === buildQualifiedPluginContributionKey(nextForm.service));
    setMode(next);
    if (!keepAccount) {
      setAccount(null);
      setTeamResource(null);
    }
    const nextFields = next === 'existing' ? null : nextForm?.fields ?? null;
    const seeded = nextFields ? seedInputByFieldHints({ inputHints: { fields: [...nextFields] } }, EMPTY_VALUES) : EMPTY_VALUES;
    const kept = keepAccount && mode !== 'createParent' && next !== 'createParent' ? Object.fromEntries((form?.fields ?? []).flatMap(field => {
      const value = field.path.includes('.') ? undefined : values[field.path];
      const asked = field.inputType && 'pluginId' in field.inputType ? buildQualifiedPluginContributionKey(field.inputType) : null;
      return value !== undefined && asked && nextForm?.fields.some(entry => entry.path === field.path && entry.inputType
        && 'pluginId' in entry.inputType && buildQualifiedPluginContributionKey(entry.inputType) === asked) ? [[field.path, value]] : [];
    })) : {};
    const existing = next === 'create' && keepAccount
      ? fields.find(field => field.path === target.create?.resourceField?.existingPath) : undefined;
    // Leaving Existing retires its options query. Keep the names from the menu for the Create default.
    setKnownResourceNames(existing ? new Set(resolveOptions(existing).map(option => option.label.toLowerCase())) : null);
    setValues({ ...seeded, ...kept });
    setCursors({});
    resetFrom();
  }
  // A just-created project has nothing to pick on Existing: the empty choice leads to New.
  const emptyChoiceLead = !create && target?.create && createAvailable && busy === null && !reviewingCreate ? {
    label: t('projects.deployments.platformLink.createNew'), onPress: () => chooseMode('create'),
    testID: 'project-deployments.platform.createNew',
  } : undefined;
  const patch = (next: Record<string, unknown>, createdScope = false) => {
    // The staged name and parent scope are independent. Changing scope can still clear the dependent fields.
    const patchFields = newParent ? effectiveFields.filter(field => field.visible) : effectiveFields;
    const { values: kept, changedIndex: changed } = applyPlatformFieldPatch(patchFields, values, next);
    const patched = createdScope ? { ...kept, ...next } : kept;
    const parentName = newParent ? getValueAtPath({ ...values, ...next }, newParent.namePath) : undefined;
    setValues(newParent && parentName !== undefined ? writeInputPath(patched, newParent.namePath, parentName) : patched);
    setCursors((current) =>
      changed === -1
        ? current
        : Object.fromEntries(
            Object.entries(current).filter(
              ([path]) =>
                patchFields.findIndex((field) => field.path === path) <= changed,
            ),
          ),
    );
    // An unchanged automatic choice keeps its settled check. The automatic reader already handled this draft.
    if (!autoCheck || changed !== -1 || createdScope) resetFrom();
  };
  const applySoleChoice = useEventCallback(() => { if (soleChoice) patch(setValueAtTopLevelPatch(values, soleChoice.path, soleChoice.value)); });
  // The choice is rebuilt each render; its serialized form says when it changed.
  const soleChoiceKey = soleChoice ? JSON.stringify(soleChoice) : null;
  React.useEffect(() => { if (soleChoiceKey) applySoleChoice(); }, [soleChoiceKey, applySoleChoice]);
  // New is the only answer when the existing resource's settled list is empty (an empty Railway project): Setup opens on
  // New with its suggested name, so Deploy is ready (lab dt10-rw-setup, R3 D8). Once per place and scope, so the
  // person's own way back to Existing stays where they put it.
  const existingResourceField = mayPreselect && resourceField && !create
    ? fields.find(field => field.path === resourceField.existingPath) : undefined;
  const existingResourceChoices = existingResourceField ? options.state(existingResourceField) : null;
  const onlyNewKey = onlyCreates && target?.create && !create && !resourceField ? target.key
    : existingResourceField && existingResourceChoices?.status === 'ready'
    && (onlyCreates || (existingResourceChoices.nextCursor === undefined
      && existingResourceChoices.options.length === 0 && resolveOptions(existingResourceField).length === 0))
    && getValueAtPath(values, existingResourceField.path) === undefined
    ? JSON.stringify([target?.key, fields.filter(field => field.path !== existingResourceField.path).map(field => getValueAtPath(values, field.path))])
    : null;
  const openedOnNew = React.useRef<string | null>(null);
  const openOnNew = useEventCallback(() => { chooseMode('create'); });
  React.useEffect(() => {
    if (!onlyNewKey || openedOnNew.current === onlyNewKey) return;
    openedOnNew.current = onlyNewKey;
    openOnNew();
  }, [onlyNewKey, openOnNew]);
  const recoveryDrawn = drawPlatformFields(recoveryFields, recoveryValues ?? EMPTY_VALUES, (field) => options.state(field), () => false);
  const recoveryMissing = recoveryFields.find(field => getValueAtPath(recoveryValues ?? EMPTY_VALUES, field.path) === undefined) ?? null;
  const recoveryReady = Boolean(recoveryDraft && !recoveryMissing && !recoveryDrawn.failure);
  // One eligible answer is chosen for the person, as the editor's own fields are.
  const recoverySole = recoveryValues && busy === null ? recoveryFields.reduce<Readonly<{ path: string; value: ActionFieldOption['value'] }> | null>(
    (found, field) => {
      if (found || field.widget !== 'select' || getValueAtPath(recoveryValues, field.path) !== undefined) return found;
      const choices = options.state(field);
      if (choices.status !== 'ready' || choices.nextCursor !== undefined) return found;
      const option = findSoleEligibleOption(choices.options, choice => !choice.disabled);
      return option ? { path: field.path, value: option.value } : found;
    }, null) : null;
  const patchRecovery = useEventCallback((next: Readonly<Record<string, unknown>>) => setRecoveryPatch(current => ({ ...current, ...next })));
  const applyRecoverySole = useEventCallback(() => {
    if (recoverySole && recoveryValues) patchRecovery(setValueAtTopLevelPatch(recoveryValues, recoverySole.path, recoverySole.value));
  });
  const recoverySoleKey = recoverySole ? JSON.stringify(recoverySole) : null;
  React.useEffect(() => { if (recoverySoleKey) applyRecoverySole(); }, [recoverySoleKey, applyRecoverySole]);
  const page = (
    field: EffectiveActionInputField,
    direction: 'next' | 'previous',
  ) => {
    const nextCursor = options.state(field).nextCursor;
    setCursors((current) => {
      const stack = current[field.path] ?? [];
      const next =
        direction === 'next'
          ? nextCursor
            ? [...stack, nextCursor]
            : stack
          : stack.slice(0, -1);
      return { ...current, [field.path]: next };
    });
  };

  const { onClose, onApproval, onLinked, actions } = props;
  const variablesLeft = React.useRef(false);
  const finishAssociation = useEventCallback(() => { onClose(); onLinked?.({ variablesLeft: variablesLeft.current }); });
  const sendVariables = async (linked: Readonly<{ environmentId: string; revision: number; hostedBrokerEntry?: HostedDeploymentBrokerEntryV1 }>) => {
    if (!props.hasSavedVariables || !actions.setBindings) return;
    if (hosted && (privateCustody || !canSendHostedDeploymentVariables(hostedVariablesPlacement, linked.hostedBrokerEntry))) {
      variablesLeft.current = true;
      return;
    }
    setBusy('variables');
    variablesLeft.current = !(await sendSavedPlatformVariables(actions.setBindings, linked, onApproval)).allSent;
  };
  const connect = firstConnection.connect;
  const applyInspection = useEventCallback((inspected: Awaited<ReturnType<Actions['checkPlatformTarget']>>) => {
    if (inspected.kind === 'alreadyLinked') {
      setLinkSettlement(inspected.association);
      return;
    }
    setOutcome(inspected);
    if (inspected.kind === 'ready') props.onPrepared?.({ kind: 'existing', provider: inspected.provider,
      reviewNotice: readPlatformReviewNotice(inspected.provider) });
  });
  const check = async () => {
    const checkingController = props.environment.controllerMachineId;
    // The Home checks with the chosen token; a Machine checks with the chosen connection.
    const placement = hosted ? hostedDeploymentTarget
      : selectedCredentialRef && (projectSourceId || (folderSource && checkingController && !environmentId))
        ? { ...(projectSourceId ? { projectSourceId } : {}), ...(environmentId ? { environmentId } : {}),
        ...(checkingController ? { controllerMachineId: checkingController } : {}),
        credentialRef: selectedCredentialRef } : null;
    if (!target || !draft || !placement || busy) return;
    setBusy('check');
    setOutcome(null);
    props.onPrepared?.(null);
    setLinkRefused(null);
    setLinkSettlement(null);
    try {
      const { repository: _repository, environmentId: _environmentId, expectedRevision: _revision, credentialRef: _ref,
        credentialPrincipal: _principal, v: _version, serverId: _serverId, ...fields } = draft;
      const operands = projectNativeJsonValueForTransport(fields);
      if (!isJsonObject(operands)) throw new TypeError('Invalid deployment target operands');
      type MutableJson = Parameters<typeof actions.checkPlatformTarget>[0]['fields'][string];
      const toMutableJson = (value: unknown): MutableJson =>
        Array.isArray(value)
          ? value.map(toMutableJson)
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toMutableJson(v)]))
            : (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null);
      const mutableFields: Record<string, MutableJson> = Object.fromEntries(
        Object.entries(operands).map(([k, v]) => [k, toMutableJson(v)]),
      );
      const inspected = await actions.checkPlatformTarget({
        ...placement,
        target: { pluginId: target.pluginId, localId: target.targetId },
        fields: mutableFields,
        ...(checkedBranch === undefined ? {} : { branch: checkedBranch }),
        ...(hosted && repository ? { brokerReview: { repository, environmentRevision: props.environment.revision,
          inspectActionId: target.inspectLocalId, purpose: target.purpose } } : {}),
      });
      if (!shouldContinue() || !props.lifetime.isCurrent() || previousCheckBasis.current !== checkBasis) return;
      applyInspection(inspected);
    } catch (error) {
      if (!shouldContinue() || !props.lifetime.isCurrent() || previousCheckBasis.current !== checkBasis) return;
      const refusal = readDeploymentActionError(error);
      if (refusal.kind === 'approval') { onClose(); onApproval(refusal.artifactId); return; }
      if (refusal.kind === 'refused') setOutcome(refusal);
    } finally {
      if (shouldContinue() && props.lifetime.isCurrent()) setBusy(null);
    }
  };
  const link = async () => {
    if (busy) return;
    setBusy('link');
    setLinkRefused(null);
    try {
      if (!target || outcome?.kind !== 'ready' || !props.environment.id || props.environment.revision === undefined) return;
      const resourceId = outcome.provider.providerIdentity.providerResourceId;
      const resourceField = fields.find(field => field.widget === 'select' && getValueAtPath(values, field.path) === resourceId);
      const resourceTitle = resourceField ? options.resolveOptions(resourceField)
        .find(option => isSameActionInputOptionValue(option.value, resourceId))?.label : undefined;
      const input = buildPlatformTargetLinkInput({
        target,
        environment: { id: props.environment.id, revision: props.environment.revision },
        provider: outcome.provider,
        ...(resourceTitle ? { title: resourceTitle } : {}),
      });
      const result = await actions.link(input, { confirmed: true });
      if (result.ok) {
        await sendVariables(result);
        if (shouldContinue()) finishAssociation();
        return;
      }
      if (result.error === 'provider_scope_already_linked') setLinkSettlement(result);
      else setLinkRefused({ code: result.error, details: 'details' in result ? result.details : result,
        failureCause: 'failureCause' in result ? result.failureCause : undefined });
    } catch (error) {
      const read = readDeploymentActionError(error);
      if (read.kind === 'approval') {
        onClose();
        onApproval(read.artifactId);
        return;
      }
      setLinkRefused(read.kind === 'refused' ? { code: read.code, details: read.failure?.details, failureCause: read.failure?.failureCause } : { code: 'unknown_error' });
    } finally {
      setBusy(null);
    }
  };

  const createOrFinish = async () => {
    if (busy || provisionedSourceRefusal || (!provisioned && (pendingLink || unresolvedLink)) || outcomeUnknown || !props.environment.id || props.environment.revision === undefined) return;
    if (create && (awaitingNotice || createRefusal)) return;
    setBusy('link');
    setLinkRefused(null);
    try {
      let input: Parameters<Actions['link']>[0];
      if (provisioned) input = { ...provisioned, expectedRevision: props.environment.revision };
      else {
        const createDraft = createRecovery ? recoveryReady ? recoveryDraft : null : create ? draft : null;
        if (!target || !createDraft || createNameIssue) return;
        const key = requestKey ?? randomUUID();
        setRequestKey(key);
        const parsed = await buildPlatformTargetCreateLinkInput({ serverId: props.lifetime.scope.serverId, target,
          environment: { id: props.environment.id, revision: props.environment.revision }, requestKey: key,
          providerCreate: readProviderCreate(createDraft) });
        if (!parsed) { setLinkRefused({ code: 'invalid_parameters' }); return; }
        input = parsed;
      }
      const result = await actions.link(input, { confirmed: true });
      if (!shouldContinue()) return;
      if (result.ok) {
        setLinkSettlement(null);
        await sendVariables(result);
        if (!shouldContinue()) return;
        if (result.productionBranchOutcome) { setCreatedBranchOutcome(result.productionBranchOutcome); return; }
        finishAssociation(); return;
      }
      if (result.error === 'deployment_link_incomplete') {
        setLinkSettlement(result);
        if (result.failure) setLinkRefused({ code: result.failure.errorCode, details: result.failure.details, failureCause: result.failure.failureCause });
      } else if (result.error === 'provider_scope_already_linked') setLinkSettlement(result);
      else setLinkRefused({ code: result.error, details: 'details' in result ? result.details : result,
        failureCause: 'failureCause' in result ? result.failureCause : undefined });
    } catch (error) {
      const read = readDeploymentActionError(error);
      if (read.kind === 'approval') { onClose(); onApproval(read.artifactId); return; }
      if (read.kind === 'refused' && read.code === 'deployment_link_incomplete') {
        const { DeploymentTargetLinkProvisionedResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const partial = DeploymentTargetLinkProvisionedResultV1Schema.safeParse(read.failure?.details);
        if (!shouldContinue()) return;
        if (partial.success) {
          setLinkSettlement(partial.data);
          const cause = partial.data.failure;
          if (cause) setLinkRefused({ code: cause.errorCode, details: cause.details, failureCause: cause.failureCause });
          return;
        }
      }
      if (read.kind === 'refused' && isActionOutcomeUnknownErrorCodeV1(read.code) && !provisioned) setLinkSettlement({ ok: false, error: 'action_outcome_unknown' });
      else setLinkRefused(read.kind === 'refused' ? { code: read.code, details: read.failure?.details, failureCause: read.failure?.failureCause } : { code: 'unknown_error' });
    } finally { if (shouldContinue()) setBusy(null); }
  };

  const platformItems = React.useMemo(
    (): DropdownMenuItem[] =>
      targets.map((entry) => ({
        id: entry.key,
        title: entry.title,
        checked: entry.key === target?.key,
        disabled: busy !== null || reviewingCreate,
      })),
    [targets, target?.key, busy, reviewingCreate],
  );

  const providerUrl = provisioned?.provider.providerUrl;
  const disclosedProvider = provisioned?.provider ?? (outcome?.kind === 'ready' || outcome?.kind === 'needsGitAccess' ? outcome.provider : null);
  const ready = outcome?.kind === 'ready';
  // In the draft, a ready create intent is the editor's whole answer: the draft's Create makes the resource with it.
  const preparedCreateKey = React.useRef<string | null>(null);
  const createIntentReady = Boolean(create && draft && target && !missing && !createNameIssue && !needsConnect && drawn.canCheck);
  const { onPrepared, onWaitingForChange } = props;
  const connectLabel = needsConnect ? t('projects.deployments.platformLink.connectAction', { platform: target.title }) : null;
  const reviewMissing = missingField ? t('projects.deployments.platformLink.reviewMissing', {
    field: fieldTitle(missingField),
  }) : null;
  // In Setup's card an existing resource is read as soon as it is chosen (lab dt10-cf-switch): no Check press, the
  // outcome line says what Deploy does once the provider answers, and a refusal says itself under the fields.
  const autoCheck = props.presentation === 'card' && Boolean(props.setChrome === undefined && onPrepared) && !create;
  const autoCheckKey = autoCheck && draft && hasCredential && !missing && drawn.canCheck && !connectionNeeded && !reviewingCreate
    ? JSON.stringify([checkBasis, draft]) : null;
  const autoChecked = React.useRef<string | null>(null);
  const runAutoCheck = useEventCallback(() => { void check(); });
  // A choice made while a read is out reads again once it settles; each draft is read once.
  React.useEffect(() => {
    if (!autoCheckKey || busy !== null || autoChecked.current === autoCheckKey) return;
    autoChecked.current = autoCheckKey;
    runAutoCheck();
  }, [autoCheckKey, busy, runAutoCheck]);
  const { onCreatingChange } = props;
  const creating = Boolean(create);
  React.useEffect(() => { onCreatingChange?.(creating); }, [onCreatingChange, creating]);
  React.useEffect(() => () => onWaitingForChange?.(null), [onWaitingForChange]);
  // Read the platform's consequences for the selected delivery and native target before Setup offers Create.
  const controllerMachineId = props.environment.controllerMachineId;
  const draftMethod = DeploymentSourceMethodV1Schema.safeParse(draft?.sourceMethod);
  const createSourceMethod = draftMethod.success ? draftMethod.data : sourceMethod;
  const providerEnvironment = draft?.providerEnvironment;
  const gitCreateReview = create && target && draft ? readPlatformGitCreateReview(target, draft) : null;
  // Branch-head deploy providers also disclose what Send builds (Pages source mode is fixed at creation).
  const needsProviderNotice = !gitCreateReview || target?.gitSource?.guarantee === 'branchHead';
  const needsGitInspection = target?.gitSource?.guarantee === 'branchHead' && createSourceMethod === 'gitIntegration';
  const noticeKey = needsProviderNotice && (onPrepared || needsGitInspection) && create && createIntentReady && target && selectedCredentialRef
    ? JSON.stringify([target.key, selectedCredentialRef, createSourceMethod ?? null, providerEnvironment ?? null, controllerMachineId ?? null]) : null;
  const [createNotice, setCreateNotice] = React.useState<Readonly<{
    key: string;
    notice: string | null;
    runtime: ReturnType<typeof readPlatformReviewRuntime>;
    repositoryAccessGrantUrl?: string;
    refusal?: Extract<DeploymentUiInspectPlatformTargetResult, { ok: false }>;
  }> | null>(null);
  const selectSoleConnection = useEventCallback((
    next: QualifiedConnectedAccountPurposeBindingTargetV1 | null,
    nextTeamResource: AgentConnectedAccountPurposeTeamResourceDefault | null,
  ) => {
    if (nextTeamResource) {
      setAccount(null);
      setTeamResource(nextTeamResource);
    } else if (next?.kind === 'account') {
      setTeamResource(null);
      setAccount(next.account);
    }
  });
  const readCreateNotice = useEventCallback((key: string, isCurrent: () => boolean) => {
    if (!target || !hasCredential) return;
    const serverId = props.lifetime.scope.serverId;
    const input = needsGitInspection && draft && selectedCredentialRef
      ? buildDeploymentTargetDraftInspectInputV1({ serverId, credentialRef: selectedCredentialRef,
        credentialPrincipal: draft.credentialPrincipal, providerEnvironment, sourceMethod: createSourceMethod },
      { consumer: { pluginId: target.pluginId, localId: target.inspectLocalId }, purpose: target.purpose })
      : buildPlatformTargetDraft({ target, ownerAccountId: props.ownerAccountId, serverId, environment: {}, account, teamResource,
        repository: null, values: providerEnvironment === undefined ? {} : { providerEnvironment },
        ...(createSourceMethod ? { sourceMethod: createSourceMethod } : {}) });
    if (target.inspectInputSchema
      && !isValidPluginJsonSchemaValue(compilePluginJsonSchema(target.inspectInputSchema), input)) {
      // Some inspect declarations only accept existing resources.
      setCreateNotice({ key, notice: null, runtime: null,
        ...(needsGitInspection ? { refusal: { ok: false, code: 'invalid_parameters' } } : {}) });
      return;
    }
    void actions.inspectPlatformTarget(target.inspectActionId, input,
      controllerMachineId ? { externalActionTarget: { kind: 'machine', machineId: controllerMachineId } } : undefined)
      .then(result => {
        if (!isCurrent()) return;
        const value = result.ok ? result.value : null;
        const grantUrl = readInputPath(value, 'preparedNative.repositoryAccessUnobservable.grantUrl');
        setCreateNotice({ key, notice: readPlatformReviewNotice(value), runtime: readPlatformReviewRuntime(value),
          ...(typeof grantUrl === 'string' ? { repositoryAccessGrantUrl: grantUrl } : {}),
          ...(!result.ok && needsGitInspection ? { refusal: result } : {}) });
      });
  });
  React.useEffect(() => {
    if (!noticeKey) return;
    let current = true;
    readCreateNotice(noticeKey, () => current);
    return () => { current = false; };
  }, [noticeKey, readCreateNotice]);
  const currentNotice = createNotice?.key === noticeKey ? createNotice : null;
  const createRefusal = currentNotice?.refusal;
  const awaitingNotice = (props.presentation === 'card' || needsGitInspection) && noticeKey !== null && currentNotice === null;
  const waitingOnRead = Boolean(connectionPending || firstConnection.awaitingPublication || awaitingNotice || (draft && reservedResource)
    || (autoCheck && busy === 'check'));
  const privateCheckReason = privateDeploymentCheckUnavailable(cloudHome);
  const privateCheckUnavailable = privateCheckReason === null ? null : t(privateCheckReason);
  const privateCheck = t('projects.deployments.platformLink.brokerPilot.check');
  const waitingFor = !onWaitingForChange || !target || (create ? createIntentReady && !awaitingNotice : ready || recoveryReady) ? null
    : privateCustody ? privateDraftRefusal ?? (brokerTarget ? privateCheckUnavailable ?? privateCheck : null)
    : onlyCreates && !target.create ? t('projects.widgets.sourceRequired')
    : connectLabel ?? (waitingOnRead ? t('common.loading')
      : recoveryMissing ? t('projects.deployments.platformLink.reviewMissing', { field: recoveryMissing.title ?? recoveryMissing.path })
      : firstConnection.unavailable ? t('errors.connectedAccountsUnavailable')
      : !hasCredential ? t(hosted ? 'projects.deployments.platformLink.onPlatformBodyHome' : 'projects.deployments.platformLink.onPlatformBody')
      : optionRefusal ? t('projects.deployments.platformLink.choicesFailed', { platform: target.title })
      : reviewMissing ?? (!create && !autoCheck ? t(outcome ? 'projects.deployments.platformLink.checkAgain' : 'projects.deployments.platformLink.check')
        // The footer says the place's own cause in its words, never a vaguer second one beside it (R10 D12).
        : !create && outcome?.kind === 'needsGitAccess' ? t('projects.deployments.platformLink.needsGit', { platform: target.title })
        : !create && outcome ? t('projects.deployments.platformLink.refused') : null));
  // Not a read settling: an answer only the person can give, which a host drawing the place apart waits on there.
  // A missing draft branch isn't asked here either: the host asks for it beside the code.
  const asksPerson = waitingFor !== null && !waitingOnRead && !(usesDraftBranch && missingField?.path === 'productionBranch');
  React.useEffect(() => { onWaitingForChange?.(waitingFor, asksPerson); }, [onWaitingForChange, waitingFor, asksPerson]);
  const parentName = newParent ? getValueAtPath(values, newParent.namePath) : null;
  const parentScope = newParent ? fields.find(field => field.path === newParent.existingPath) : undefined;
  const selectedParentScope = parentScope ? readActionInputOptionValue(getValueAtPath(values, parentScope.path)) : undefined;
  const parentScopeName = parentScope && selectedParentScope !== undefined ? resolveOptions(parentScope).find(option =>
    isSameActionInputOptionValue(option.value, selectedParentScope))?.label : undefined;
  const parentReview = typeof parentName === 'string' && parentName.trim() && parentScopeName
    ? t('projects.deployments.platformLink.createParentReview', { name: parentName.trim(), scope: parentScopeName }) : null;
  const reviewNotice = [parentReview, gitCreateReview, currentNotice?.notice].filter(Boolean).join(' ') || null;
  React.useEffect(() => {
    if (!onPrepared || !create) return;
    if (!createIntentReady || awaitingNotice || createRefusal || !draft) { onPrepared(null); return; }
    preparedCreateKey.current ??= randomUUID();
    onPrepared({ kind: 'create', requestKey: preparedCreateKey.current, providerCreate: readProviderCreate(draft),
      reviewNotice,
      ...(currentNotice?.runtime && controllerLabel ? { reviewRuntime: { ...currentNotice.runtime, machineName: controllerLabel } } : {}),
    });
  }, [onPrepared, create, createIntentReady, awaitingNotice, createRefusal, draft, reviewNotice, currentNotice, controllerLabel]);
  // The declared recovery prepares the same reviewed Create once its fields are answered; its approval says the rest.
  const recoveryKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!onPrepared || create || !createRecovery) return;
    if (!recoveryReady || !recoveryDraft) { onPrepared(null); return; }
    recoveryKey.current ??= randomUUID();
    onPrepared({ kind: 'create', requestKey: recoveryKey.current, providerCreate: readProviderCreate(recoveryDraft), reviewNotice: null });
  }, [onPrepared, create, createRecovery, recoveryReady, recoveryDraft]);
  // Before Connect there is nothing to check or link: no disabled Check anywhere, the connection leads (DESIGN-ACCEPT C1).
  const onPrimaryPress = useEventCallback(() => { void (create || createRecovery ? createOrFinish() : ready && !onPrepared ? link() : check()); });
  const primaryTestID = createdBranchOutcome || provisioned || outcomeUnknown || duplicate || pendingLink || unresolvedLink
    || !target || ((create || createRecovery) && onPrepared) || connectionNeeded || (privateCustody && (!ready || onPrepared)) ? null
    : create || createRecovery ? 'project-deployments.platform.create'
      : ready && !onPrepared ? 'project-deployments.platform.link' : 'project-deployments.platform.check';
  const primaryLoading = busy !== null;
  const privateReady = privateCustody && ready;
  const primaryDisabled = primaryLoading || (!privateReady && (
    !draft || !target || missing || Boolean(createNameIssue) || !drawn.canCheck || (createRecovery !== null && !recoveryReady)
    || (Boolean(create) && (awaitingNotice || Boolean(createRefusal)))));
  const primaryTitle = create || createRecovery ? t('projects.deployments.platformLink.create', { platform: target?.title ?? '' })
    : ready && target && !onPrepared ? t('projects.deployments.platformLink.link', { platform: target.title })
      : outcome ? t('projects.deployments.platformLink.checkAgain') : t('projects.deployments.platformLink.check');
  const primary = React.useMemo(() => primaryTestID ? {
    testID: primaryTestID, loading: primaryLoading, disabled: primaryDisabled, title: primaryTitle, onPress: onPrimaryPress,
  } : null, [primaryTestID, primaryLoading, primaryDisabled, primaryTitle, onPrimaryPress]);
  const showDone = createdBranchOutcome !== null;
  const showCancel = !onPrepared && !showDone;
  const doneTitle = showDone ? t('common.done') : null;
  const footer = React.useMemo(() => (
    <ModalCardFooterActions {...(showCancel ? { cancel: { onPress: onClose, testID: 'project-deployments.platform.cancel', disabled: primaryLoading } } : {})}>
      {doneTitle !== null ? <RoundButton testID="project-deployments.platform.done" size="normal" title={doneTitle} loading={primaryLoading} disabled={primaryLoading} onPress={finishAssociation} />
        : primary ? <RoundButton size="normal" {...primary} /> : null}
    </ModalCardFooterActions>
  ), [showCancel, onClose, finishAssociation, primaryLoading, doneTitle, primary]);
  const { setChrome } = props;
  // Inside a page (the new-environment draft) the editor is one of the page's sections: its rows share the page's
  // edge, the platform names the section and its one action sits on the section title (lab d1r `platform`).
  const embedded = !setChrome;
  // Embedded, the editor is one of its host's sections: it keeps the host's presentation and insets, so the platform
  // section lines up with the sections around it (a dialog's or a page's), instead of adding a page inset of its own.
  const hostPresentation = useListPresentation();
  const hostInsets = usePageListInsets();
  React.useEffect(() => {
    setChrome?.({ kind: 'card', footer });
  }, [setChrome, footer]);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);

  const showFields = draft !== null && !connectionNeeded;
  // Deploy an app's Setup card (lab deploy-target-step-1129 dt12): one stacked field anatomy in the order the person
  // reads the place, the resource, its environment, then the account it acts as. What it runs on and what the account
  // means are Details' facts and the outcome line's, never rows at rest.
  const card = embedded && props.presentation === 'card';
  const primaryFields = props.renderSetup
    ? visibleFields.filter(field => field.visibleWhenContextSlot !== 'moreSettings') : visibleFields;
  const moreSettings = props.renderSetup && showFields
    ? visibleFields.filter(field => field.visibleWhenContextSlot === 'moreSettings') : [];
  // Setup's card keeps the rows that wait on a choice above them, closed under it with what to choose first (ORCH-TOP
  // R6 D6): with several accounts the Project and Environment wait on the account instead of leaving the card empty.
  const waiting = card && target && !connectionNeeded && !createRecovery && busy === null
    ? readWaitingPlatformFields(effectiveFields, fields, values, showFields, resourcePath) : null;
  const waitingFields = waiting ? waiting.fields.filter(field => !renderedFields.includes(field)
    && !(usesDraftBranch && field.path === 'productionBranch') && !(hostMethod && field.path === 'sourceMethod')) : [];
  const waitsOnLabel = !waiting ? undefined : waiting.waitsOn === 'account'
    ? t('projects.deployments.platformLink.account') : fieldTitle(waiting.waitsOn);
  function fieldTitle(field: EffectiveActionInputField): string {
    if (newParent?.existingPath === field.path) return newParent.scopeLabel;
    const newName = create && resourceField?.namePath === field.path;
    return resourceField && (newName || (!create && resourceField.existingPath === field.path))
      ? resourceField.label : field.title ?? field.path;
  }
  function renderField(field: EffectiveActionInputField) {
    const more = options.state(field).nextCursor !== undefined;
    const back = (cursors[field.path]?.length ?? 0) > 0;
    const parentName = newParent?.namePath === field.path;
    const newName = parentName || Boolean(create && resourceField?.namePath === field.path);
    const title = fieldTitle(field);
    const waits = waitingFields.includes(field);
    const editable = busy === null && !reviewingCreate && field !== reservedResource && !waits;
    const input = (
      <ActionInputFields
        fields={[newParent?.existingPath === field.path ? { ...field, title } : field]}
        input={values as Record<string, unknown>}
        editable={editable}
        busy={busy !== null}
        frame="none"
        resolveFieldOptions={resolveOptions}
        resolveChoiceAction={resolveChoiceAction}
        presentMarkedOptions={props.presentation === 'card'}
        // The resource is the place's own thing: existing ones wear the platform's mark, as the New name does (R3 D10).
        resolveOptionMark={entry => card && target && !create && resourceField?.existingPath === entry.path
          ? <PluginMark title={target.title} pluginId={target.pluginId} size="glyph" /> : undefined}
        resolveOptionsEmptyAction={field => resourceField?.existingPath !== field.path && field.required ? emptyChoiceLead : undefined}
        resolveFieldTestID={(entry) => `project-deployments.platform.field:${entry.path}`}
        resolveFieldWaitsOn={waits ? () => waitsOnLabel : undefined}
        onPatch={patch}
      />
    );
    return (
      <React.Fragment key={field.path}>
        <Item
          testID={`project-deployments.platform.row:${field.path}`}
          title={title}
          subtitle={!card && field.path === createNamePath ? createNameIssue : undefined}
          showChevron={false}
          accessoryLayout="adaptive"
          rightElement={newName && card && target ? (
            // Setup's card (lab dt10-cf-new): one full-width field holding the platform's mark, the new name and its New
            // badge; the field's own clear control goes back to choosing an existing one.
            <FieldTextInput testID={`project-deployments.platform.field:${field.path}`} accessibilityLabel={title}
              value={typeof getValueAtPath(values, field.path) === 'string' ? String(getValueAtPath(values, field.path)) : ''}
              editable={editable} error={parentName ? undefined : createNameIssue}
              onChangeText={text => patch(setValueAtTopLevelPatch(values, field.path, text))}
              leading={<View style={styles.createNameMark}><PluginMark title={target.title} pluginId={target.pluginId} size="glyph" /></View>}
              trailing={<View style={styles.createNameTrailing}>
                <StatusPill variant="neutral" size="compact" hideDot label={t('projects.deployments.platformLink.modeCreate')} />
                {!onlyCreates && (!newParent || parentName) ? <IconButton testID="project-deployments.platform.chooseExisting" iconName="x" variant="plain"
                  size={FIELD_INLINE_ACTION_SIZE_PX} accessibilityLabel={t('projects.deployments.platformLink.chooseExisting', { resource: title })}
                  tooltip={t('projects.deployments.platformLink.chooseExisting', { resource: title })}
                  disabled={!editable} onPress={() => chooseMode('existing')} /> : null}
              </View>} />
          ) : newName ? (
            <View style={styles.createName}>
              {input}
              {getValueAtPath(values, field.path) ? <StatusPill
                variant="neutral" size="compact" hideDot label={t('projects.deployments.platformLink.modeCreate')}
              /> : null}
              {onlyCreates ? null : <SectionActionButton title={t('projects.deployments.platformLink.modeExisting')}
                disabled={busy !== null || reviewingCreate} onPress={() => chooseMode('existing')} />}
            </View>
          ) : input}
        />
        {more || back ? (
          <View style={styles.paging}>
            {back ? (
              <SectionActionButton
                testID={`project-deployments.platform.previous:${field.path}`}
                title={t('projects.deployments.pagePrevious')}
                icon="caret-left"
                onPress={() => page(field, 'previous')}
              />
            ) : null}
            {more ? (
              <SectionActionButton
                testID={`project-deployments.platform.next:${field.path}`}
                title={t('projects.deployments.pageNext')}
                icon="caret-right"
                onPress={() => page(field, 'next')}
              />
            ) : null}
          </View>
        ) : null}
      </React.Fragment>
    );
  }
  const chooseHostedCredential = useEventCallback((next: DeploymentHostedCredentialPin) => {
    // The same key, now shared with the Team, still reads the same platform account: what was chosen there stays.
    const sameKey = hostedCredential?.resourceId === next.resourceId && hostedCredential.resourceRevision === next.resourceRevision;
    setHostedCredential(next);
    if (!sameKey) {
      resetValues();
      setCursors({});
    }
    resetFrom();
  });
  const accountChooser = needsMachine && target ? (
    <SurfaceStateCard testID="project-deployments.platform.needsMachine" size="line" kind="unavailable"
      title={t('projects.deployments.platformLink.needsMachine', { platform: target.title })} />
  ) : connectionNeeded || !target || (privateCustody && (!brokerTarget || !projectSourceId)) ? null : privateCustody && projectSourceId ? (
      privateCheckUnavailable === null ? (
        <SectionActionButton testID="project-deployments.platform.private-inspection" icon="lock"
          disabled={busy !== null} title={privateCheck} onPress={() => {
            setLinkRefused(null);
            setLinkSettlement(null);
            showDeploymentSheet({ component: DeploymentPrivateVercelSheet, testID: 'project-deployments.broker',
              title: t('projects.deployments.platformLink.brokerPilot.title'),
              props: { lifetime: props.lifetime, projectSourceId,
                ...(props.environment.id ? { environmentId: props.environment.id } : {}),
                check: actions.checkPlatformTarget, platform: target.title,
                target: { pluginId: target.pluginId, localId: target.targetId }, onInspected: applyInspection } });
          }} />
      ) : <SurfaceStateCard size="line" kind="unavailable" title={privateCheckUnavailable} />
  ) : hosted ? (
    <DeploymentHostedCredentialField key={target.key} lifetime={props.lifetime} platform={target.title}
      value={hostedCredential} onChange={chooseHostedCredential} disabled={busy !== null || reviewingCreate}
      teamId={props.teamId} brokerCustody={signedSavedSecrets} checkRefused={outcome?.kind === 'refused' || outcome?.kind === 'needsGitAccess'} />
  ) : (
    <ConnectedAccountPurposeTargetChooser
      key={`${target.key}:${buildQualifiedPluginContributionKey(form!.service)}`}
      testID="project-deployments.platform.account"
      localizedTextPluginId={form!.service.pluginId}
      declaration={{
        purpose: form!.purpose,
        service: form!.service,
        // The credential this link uses; the provider's own account or team is a choice below it.
        title: t(card ? 'projects.deployments.platformLink.account' : 'projects.deployments.platformLink.connection'),
        required: true,
      }}
      value={account ? { kind: 'account', account } : null}
      teamResourceValue={teamResource}
      {...(teamResourcesEnabled ? { teamCredentialCatalog } : {})}
      // Create new says once what the connection means for deploys, as this row's description, instead of a
      // "Deploys use this connection" row restating the same account (PAGE-ACCEPT-176 R8-D4).
      {...(create && draft && !disclosedProvider && !card ? { description: t(draft.credentialPrincipal.kind === 'team'
        ? 'projects.deployments.platformLink.connectionTeamNote'
        : 'projects.deployments.platformLink.connectionPersonalNote') } : {})}
      accountsOnly
      addAccount={{ label: card ? t('projects.deployments.platformLink.connectAnother')
        : t('projects.deployments.platformLink.connectAction', { platform: target.title }), onPress: connect }}
      disabled={busy !== null || reviewingCreate}
      onChange={(next, nextTeamResource) => {
        if (nextTeamResource) {
          setAccount(null);
          setTeamResource(nextTeamResource);
        } else {
          setTeamResource(null);
          setAccount(next?.kind === 'account' ? next.account : null);
        }
        resetValues();
        setCursors({});
        resetFrom();
      }}
      // The only eligible connection is chosen for the person, as Add domain does (PAGE-ACCEPT-176 R7-D2).
      onSelectSingleEligible={selectSoleConnection}
    />
  );
  // Deploy an app (lab deploy-flow-final-1203 f-c7–c9): the host draws the place's rows (status, connection, account,
  // resource and their check) in its Where row, and keeps what a press leaves (recovery, link outcome) in Setup.
  const placeApart = Boolean(props.placeSlot);
  const inlineCredential = target && !needsMachine && !connectionNeeded && !privateCustody;
  const hasInlineKeyRecovery = (code: string | undefined) => inlineCredential && code === DEPLOYMENT_PLATFORM_KEY_REFUSED;
  const createRecoveryRows = <>
    <SurfaceStateCard testID="project-deployments.platform.createRecovery" size="line" kind="unavailable"
      title={readRefusalRemedy(outcome) ?? t('projects.deployments.platformLink.refused')} />
    {recoveryDrawn.fields.map(field => (
      <Item key={`recovery:${field.path}`} testID={`project-deployments.platform.row:${field.path}`}
        title={field.title ?? field.path} showChevron={false} accessoryLayout="adaptive"
        rightElement={<ActionInputFields fields={[field]} input={(recoveryValues ?? EMPTY_VALUES) as Record<string, unknown>}
          editable={busy === null} busy={busy !== null} frame="none" resolveFieldOptions={resolveOptions}
          presentMarkedOptions={props.presentation === 'card'}
          resolveFieldTestID={entry => `project-deployments.platform.field:${entry.path}`} onPatch={patchRecovery} />} />
    ))}
    {recoveryDrawn.failure ? <SurfaceStateCard testID="project-deployments.platform.createRecoveryFailed" size="line" kind="error"
      title={recoveryDrawn.failure.field.title ?? recoveryDrawn.failure.field.path}
      reason={readDeploymentReadRefusalRecovery(recoveryDrawn.failure.code, recoveryDrawn.failure)?.remedy
        ?? t('projects.deployments.platformLink.choicesFailedBody')}
      diagnosticCode={recoveryDrawn.failure.diagnostic?.reason ?? recoveryDrawn.failure.code}
      action={hasInlineKeyRecovery(recoveryDrawn.failure.code) ? undefined : { label: t('common.retry'), onPress: () => options.retry() }} /> : null}
  </>;
  const createdBranchState = createdBranchOutcome ? <SurfaceStateCard testID="project-deployments.platform.productionBranch" size="line"
    kind={createdBranchOutcome.status === 'set' ? 'success' : 'warning'}
    title={t('projects.deployments.platformLink.created')}
    reason={createdBranchOutcome.status === 'set' ? t('projects.deployments.platformLink.branchSet', createdBranchOutcome)
      : [createdBranchOutcome.status === 'defaultKept' ? t('projects.deployments.platformLink.branchDefaultKept', createdBranchOutcome)
        : t('projects.deployments.platformLink.branchUnconfirmed', createdBranchOutcome),
      readDeploymentConnectionPermissionRemedy(createdBranchOutcome.failureCause.errorCode ?? undefined, createdBranchOutcome.failureCause)]
        .filter(Boolean).join(' ')}
    {...(createdBranchOutcome.status === 'set' ? {} : { diagnosticCode: createdBranchOutcome.failureCause.errorCode ?? undefined })} /> : null;
  const repositoryAccessGrantUrl = linkRefused ? undefined : currentNotice?.repositoryAccessGrantUrl;
  const inspectState = drawn.failure || createRecovery || (autoCheck && outcome?.kind === 'ready' && createRefusal?.code !== DEPLOYMENT_PLATFORM_KEY_REFUSED) ? null : (
    <DeploymentPlatformInspectState platform={target?.title ?? ''} outcome={outcome}
      refusal={createRefusal} repositoryAccessGrantUrl={repositoryAccessGrantUrl}
      {...(props.onOpenRecoveryDestination && !hasInlineKeyRecovery(createRefusal?.code ?? (outcome?.kind === 'refused' ? outcome.code : undefined))
        ? { onOpenRecovery: (destination: DeploymentFailureRecoveryDestinationV1) => {
        onClose();
        props.onOpenRecoveryDestination?.(destination);
      } } : {})} />
  );
  const placeRows = (
      sourceRefusal ? (
      <SurfaceStateCard testID="project-deployments.platform.sourceRefused" size="line" kind="unavailable"
        title={t('common.unavailable')}
        reason={deploymentActionRefusalRemedy(sourceRefusal)} />
    ) : reviewingCreate && !target ? null : platformsState.status === 'loading' ? (
      <SurfaceStateCard
        testID="project-deployments.platform.loading"
        size="line"
        kind="loading"
        title={t('projects.deployments.platformLink.loading')}
      />
    ) : platformsState.status === 'failed' ? (
      <SurfaceStateCard
        testID="project-deployments.platform.failed"
        size="line"
        kind="error"
        title={t('projects.deployments.platformLink.failed')}
        diagnosticCode={platformsState.code}
        action={{ label: t('common.retry'), onPress: retryPlatforms }}
      />
    ) : !target ? (
      <SurfaceStateCard
        testID="project-deployments.platform.empty"
        size="line"
        kind="empty"
        title={t('projects.deployments.platformLink.empty')}
        reason={t('projects.deployments.platformLink.emptyBody')}
      />
    ) : (
      <>
        <PlatformRowsSection card={embedded && props.presentation === 'card'} group={embedded ? {
          title: t('projects.deployments.platformLink.onPlatformTitle', { platform: target.title }),
          // Create new says its consequence once, as the section's sentence, not as a bold row among the account rows
          // (PAGE-ACCEPT-176 R7-D2).
          ...(!privateCustody ? { description: t(create ? 'projects.deployments.platformLink.createConsequences'
            : hosted ? 'projects.deployments.platformLink.onPlatformBodyHome' : 'projects.deployments.platformLink.onPlatformBody') } : {}),
          // The section's Check stands only once it can run (an account and its choices made); a disabled
          // header action that cannot succeed yet is not drawn (DESIGN-ACCEPT C1 follow-up).
          ...(primary && (!primary.disabled || primary.loading) ? { action: <SectionActionButton {...primary} /> } : {}),
        } : { header: 'none' as const }}>
          {connectionPending ? (
            <SurfaceStateCard testID="project-deployments.platform.connectionPending" size="line" kind="loading"
              title={t('common.loading')} />
          ) : firstConnection.awaitingPublication ? (
            <SurfaceStateCard testID="project-deployments.platform.connectionSaved" size="line" kind="success"
              title={t('status.connected')}
              action={{ label: t('common.refresh'), onPress: firstConnection.retry,
                testID: 'project-deployments.platform.connectionRetry' }} />
          ) : firstConnection.unavailable ? (
            <SurfaceStateCard testID="project-deployments.platform.connectionUnavailable" size="line" kind="unavailable"
              title={t('projects.deployments.platformLink.connection')} reason={t('errors.connectedAccountsUnavailable')}
              action={{ label: t('common.retry'), onPress: firstConnection.retry,
                testID: 'project-deployments.platform.connectionRetry' }} />
          ) : connectLabel ? (
            <SurfaceStateCard
              testID="project-deployments.platform.connect"
              size="line"
              kind="unavailable"
              title={t('projects.deployments.platformLink.connectTitle', { platform: target.title })}
              reason={t('projects.deployments.platformLink.connectBody', { platform: target.title })}
              action={{
                label: connectLabel,
                onPress: connect,
                testID: 'project-deployments.platform.connect.add',
              }}
            />
          ) : null}
          {/* Deploy an app's Where row reads who it deploys as first, then the resource (lab f-c7). */}
          {card ? accountChooser : null}
          {target.create && createAvailable && !connectionNeeded && (onlyCreates ? !create && optionRefusal : !resourceField || optionRefusal) ? <SegmentedChoiceItem<'existing' | 'create'>
            // The row names the choice; the project row below names the thing, so the two never share a title.
            testID="project-deployments.platform.mode" title={t('projects.deployments.platformLink.modeTitle')}
            value={mode === 'existing' ? 'existing' : 'create'} disabled={busy !== null || reviewingCreate}
            options={[{ id: 'existing', label: t('projects.deployments.platformLink.modeExisting') },
              { id: 'create', label: t('projects.deployments.platformLink.modeCreate') }]}
            onChange={chooseMode}
          /> : null}
          {create && !reviewingCreate && !embedded ? <Item title={reviewNotice ?? t('projects.deployments.platformLink.createConsequences')} showChevron={false} /> : null}
          {props.onPrepared ? null : <DropdownMenu
            testID="project-deployments.platform.choice"
            open={platformMenuOpen}
            onOpenChange={setPlatformMenuOpen}
            items={platformItems}
            selectedId={target.key}
            onSelect={choosePlatform}
            itemTrigger={{
              title: t('projects.deployments.platformLink.platform'),
              showSelectedSubtitle: false,
              itemProps: { disabled: busy !== null || reviewingCreate },
            }}
          />
          }
          {create && !outcomeUnknown && props.environment.controllerMachineId && !card ? <Item mode="info" testID="project-deployments.platform.controller"
            title={t(provisioned ? 'projects.deployments.platformLink.finishLinkingOnMachine' : 'projects.deployments.platformLink.createOnMachine')} detail={controllerLabel ?? props.environment.controllerMachineId} /> : null}
          {card && !privateCustody ? null : accountChooser}
          {!privateCustody && !create && !hostMethod && sourceMethods && sourceMethod && !connectionNeeded ? <DeploymentSourceMethodChoice
            methods={sourceMethods}
            value={sourceMethod}
            disabled={busy !== null || reviewingCreate}
            testID="project-deployments.platform.sourceMethod"
            onChange={(method) => { setSourceMethod(method); resetFrom(); }}
          /> : null}
          {!privateCustody && showFields ? primaryFields.map(renderField) : null}
          {privateCustody ? null : waitingFields.map(renderField)}
          {showFields && createRecovery && !placeApart ? createRecoveryRows : null}
          {/* Already deployed by another Environment (R6 D9): the place's stop line under the choice it is about, in
              the person's words; choosing another resource above clears it, and Use stays where the person is. */}
          {duplicate && !props.useAnswered ? <AlreadyLinkedStop serverId={props.lifetime.scope.serverId} environmentId={duplicate.environment.environmentId}
            onSaid={props.onStopChange}
            onUse={() => {
              if (props.onUseExistingEnvironment) {
                props.onUseExistingEnvironment({ environment: duplicate.environment, targetLinkId: duplicate.targetLinkId });
                return;
              }
              onClose(); router.push(deploymentEnvironmentRoute(duplicate.environment));
            }} /> : null}
          {draft && optionRefusal ? (
            <SurfaceStateCard testID="project-deployments.platform.choicesFailed"
              size="line" kind="error"
              title={optionRefusal.field.title ?? optionRefusal.field.path}
              reason={optionRecovery?.remedy ?? (missingOptionScope ? t('projects.deployments.platformLink.choicesMissingScope')
                : t('projects.deployments.platformLink.choicesFailedBody'))}
              diagnosticCode={optionRefusal.diagnostic?.reason ?? optionRefusal.code}
              action={hasInlineKeyRecovery(optionRefusal.code) ? undefined : optionRecovery && (props.onOpenRecoveryDestination || optionRecovery.nextAction.destination === 'machines') ? {
                label: optionRecovery.nextAction.label,
                onPress: () => {
                  if (props.onOpenRecoveryDestination) {
                    onClose();
                    props.onOpenRecoveryDestination(optionRecovery.nextAction.destination);
                  } else router.pushRetainingCurrent(SETTINGS_ROUTES.machines);
                },
              } : missingOptionScope ? undefined : { label: t('common.retry'), onPress: () => options.retry() }}
            />
          ) : null}
          {/* In a card the platform's Check closes its rows, as the section title's action would. */}
          {embedded && props.presentation === 'card' && (!autoCheck || outcome?.kind === 'refused')
            && primary && (!primary.disabled || primary.loading)
            ? <View style={styles.cardAction}><SectionActionButton {...primary} /></View> : null}
        </PlatformRowsSection>
        {/* In Setup's card the footer already says what is still needed; one message per state. */}
        {props.onPrepared && create && draft && !connectionNeeded && reviewMissing && !drawn.failure && !card ? (
          <SurfaceStateCard testID="project-deployments.platform.reviewMissing" size="line" kind="unavailable"
            title={reviewMissing} />
        ) : null}
        {/* One cause, one message: a failed choices read is the sheet's message, not a stale Check result too. */}
        {signedSavedSecrets && brokerTarget && outcome?.kind === 'ready' && outcome.provider.preparedNative?.gitBranch
          ? <Item mode="info" title={t('projects.deployments.branch')}
              detail={[outcome.provider.repositoryAccess?.repository.repository, outcome.provider.preparedNative.gitBranch].filter(Boolean).join(' · ')} />
          : null}
        {inspectState}
      </>
    )
  );
  const content = (
    <ListPresentationProvider value={embedded ? hostPresentation : 'page'} pageInsets={embedded ? hostInsets : 'contained'}>
      <View testID="project-deployments.platform" style={card ? styles.embeddedCard : embedded ? styles.embedded : deploymentSheetStyles.body}>
        {props.onPrepared || !target ? null : <Text testID="project-deployments.platform.lead" style={deploymentSheetStyles.lead}>
          {create ? t('projects.deployments.platformLink.leadCreate', { platform: target.title }) : t('projects.deployments.platformLink.lead')}
        </Text>}
        {createdBranchState ?? (placeApart ? null : placeRows)}
        {busy === 'variables' ? <SurfaceStateCard testID="project-deployments.platform.sendingVariables" size="line" kind="loading"
          title={t('projects.deployments.sendingVariables')} /> : null}
        {placeApart && showFields && createRecovery ? createRecoveryRows : null}
        {/* Setup's place card names the connection in its Account field; the recorded provider ids are the linked
            Environment's to show (its platform access section), never a group at rest in the card (R4 N6). */}
        {!createdBranchOutcome && disclosedProvider && !card ? <DeploymentPlatformCredentialDisclosure principal={disclosedProvider.credentialPrincipal}
          provider={disclosedProvider.providerIdentity} platform={target?.title ?? t('projects.deployments.platformLink.platform')} scope={props.lifetime.scope}
          lifetime={props.lifetime} serverId={props.lifetime.scope.serverId} testIDPrefix="project-deployments.platform.access" /> : null}
        {unresolvedLink && recoveryReadRefused ? <SurfaceStateCard testID="project-deployments.platform.recoveryUnavailable" size="line" kind="error"
          title={t('projects.deployments.platformLink.recoveryUnavailable')} diagnosticCode={recoveryReadRefused} /> : pendingLink || unresolvedLink ? <SurfaceStateCard testID="project-deployments.platform.pending" size="line" kind="loading"
          title={t('common.loading')} /> : null}
        {provisioned ? <SurfaceStateCard testID="project-deployments.platform.provisioned" size="line" kind="error"
          title={t('projects.deployments.platformLink.provisioned')}
          {...(provisionedSourceRefusal ? {} : { action: { label: createdResourceName
            ? t('projects.deployments.platformLink.useNamedResource', { name: createdResourceName })
            : t('projects.deployments.platformLink.finishLinking'),
            onPress: () => { void createOrFinish(); }, disabled: busy !== null } })} /> : null}
        {providerUrl ? <ItemGroup header="none">
          <Item testID="project-deployments.platform.openProvider" title={t('projects.deployments.platformLink.openProvider')}
            onPress={() => requestOpenExternalUrl(providerUrl, { serverId: props.lifetime.scope.serverId, expectedAccountId: props.lifetime.scope.accountId })} />
        </ItemGroup> : null}
        {outcomeUnknown ? <SurfaceStateCard testID="project-deployments.platform.outcomeUnknown" size="line" kind="error"
          title={t('projects.deployments.platformLink.outcomeUnknown')}
          reason={t('projects.deployments.platformLink.outcomeUnknownBody')} /> : null}
        {linkRefused?.code === 'needsGitAccess' ? (
          <DeploymentPlatformInspectState platform={target?.title ?? ''} outcome={null} refusal={linkRefused} />
        ) : linkRefused ? (
          <SurfaceStateCard
            testID="project-deployments.platform.linkRefused"
            size="line"
            kind="error"
            title={t('projects.deployments.platformLink.linkRefused')}
            reason={readDeploymentConnectionPermissionRemedy(linkRefused.code, linkRefused.details)
              ?? linkRefusalRecovery?.remedy
              ?? (linkRefused.code === DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION
                ? deploymentActionRefusalRemedy(linkRefused.code)
                : readDeploymentRefusal(linkRefused.code).reason === 'permission'
                  ? t('projects.deployments.platformLink.managersOnly') : t('projects.deployments.nothingChanged'))}
            diagnosticCode={linkRefused.code}
            action={!hasInlineKeyRecovery(linkRefused.code) && linkRefusalRecovery?.nextAction.destination === 'connectedAccounts' ? {
              label: linkRefusalRecovery.nextAction.label,
              onPress: () => router.pushRetainingCurrent(SETTINGS_ROUTES.connectedServices),
            } : undefined}
          />
        ) : null}
        {/* Without card chrome the section title carries the action; only a created branch's Done ends the body. */}
        {embedded && createdBranchOutcome ? footer : null}
      </View>
    </ListPresentationProvider>
  );
  // The place's rows keep this editor's presentation and stand as field cards wherever the host draws them.
  const place = placeApart && !createdBranchState ? (
    <ListPresentationProvider value={hostPresentation} pageInsets={hostInsets}>
      <FieldCardRowsContext.Provider value>
        <View testID="project-deployments.platform.place" style={styles.embeddedCard}>{placeRows}</View>
      </FieldCardRowsContext.Provider>
    </ListPresentationProvider>
  ) : null;
  // With the place drawn apart, Setup gets this body only when a press left something to say there.
  const pressOutcomeShown = Boolean(createdBranchState) || (showFields && Boolean(createRecovery)) || unresolvedLink || pendingLink
    || provisioned !== null || Boolean(providerUrl) || outcomeUnknown || linkRefused !== null;
  // Published after every commit, so the host's outlet shows this render's rows without re-rendering the host.
  const placeSlot = props.placeSlot;
  React.useLayoutEffect(() => { placeSlot?.set(place); });
  React.useLayoutEffect(() => () => placeSlot?.set(null), [placeSlot]);
  return props.renderSetup ? props.renderSetup(placeApart && !pressOutcomeShown ? null : content,
    privateCustody ? null : moreSettings.map(renderField), placeApart && repositoryAccessGrantUrl ? inspectState : null) : content;
}

/**
 * The platform's rows: its own section in a page or sheet, or bare rows inside a host card that already names the
 * platform (Deploy an app's Setup map), where they take that card's row insets.
 */
function PlatformRowsSection(props: Readonly<{ card: boolean; group: Omit<React.ComponentProps<typeof ItemGroup>, 'children'>; children: React.ReactNode }>) {
  return props.card ? <>{props.children}</> : <ItemGroup {...props.group}>{props.children}</ItemGroup>;
}

export function showDeploymentPlatformTargetSheet(
  input: DeploymentPlatformTargetSheetInput,
): void {
  if (!input.lifetime.isCurrent()) return;
  // This modal belongs to the Account overlay and may survive the route that opened it.
  const lifetime = readServerAccountScopeOwnerLifetime(input.lifetime);
  showDeploymentSheet({
    component: DeploymentPlatformTargetEditor,
    props: lifetime === input.lifetime ? input : {
      ...input, lifetime, actions: createDeploymentActions(lifetime, input.environment.projectSourceId),
    },
    title: t('projects.deployments.platformLink.title', { name: input.name }),
    testID: 'project-deployments.platform.modal',
  });
}

const styles = StyleSheet.create((theme) => ({
  embedded: { gap: theme.space.s16 },
  // Inside Setup's place card the rows keep the card's own rhythm, the one "Your code" beside it keeps (lab dt12).
  embeddedCard: { gap: theme.space.s12 },
  cardAction: { alignItems: 'flex-start', paddingTop: theme.space.s8 },
  createName: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  createNameTrailing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  createNameMark: { marginRight: theme.space.s8 },
  paging: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s8,
  },
}));

/** The resource already belongs to an Environment: named by that Environment, with Use as its one way on (R6 D9). */
function AlreadyLinkedStop(props: Readonly<{ serverId: string; environmentId: string; onUse: () => void;
  onSaid?: (line: string | null) => void }>) {
  const { name } = useEnvironmentName(props.serverId, props.environmentId);
  const environment = name ?? t('projects.deployments.platformLink.anotherEnvironment');
  const line = t('projects.deployments.platformLink.duplicate', { environment });
  const { onSaid } = props;
  React.useEffect(() => {
    if (!onSaid) return undefined;
    onSaid(line);
    return () => onSaid(null);
  }, [onSaid, line]);
  return <SurfaceStateCard testID="project-deployments.platform.duplicate" size="line" kind="unavailable" iconName="link"
    title={line}
    reason={t('projects.deployments.platformLink.duplicateBody')}
    action={{ label: t('projects.deployments.platformLink.useExisting', { environment }), onPress: props.onUse,
      testID: 'project-deployments.platform.duplicate.use' }} />;
}
