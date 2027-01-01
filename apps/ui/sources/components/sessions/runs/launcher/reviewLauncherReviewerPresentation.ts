import { buildBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { normalizeConnectedServiceSelectionInput } from '@happier-dev/protocol/connect/normalizeConnectedServiceSelectionInput';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { isSessionModelRefSourceBound } from '@happier-dev/protocol/providers/selection/v2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { getAgentModelConfig, resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import type { ReviewEngineInventory } from '@happier-dev/protocol/reviews/reviewEngines';
import type { ReviewEngineReviewerSelectionV1, ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { backendTargetKeysMatch } from '@/agents/backendCatalog/backendTargetKeyV2';
import { resolveRunNativeModelLabel } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { formatMachineAgentExecutionState } from '@/components/machines/agents/machineAgentCopy';
import { resolveBundledStaticModelDisplayName } from '@/sync/domains/models/modelOptions';
import { t } from '@/text';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { choiceRunsAgent, isFreshExecutionRunBackendChoice, type ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { decideReviewLauncherChoiceWrites, isReviewLauncherReviewerUnavailable, readReviewLauncherReviewers } from './reviewLauncherSelection';

/** What an attached reviewer takes from its Session when it chooses nothing itself. */
export type ReviewLauncherInheritedModel = Readonly<{
    /** The Session's own Agent, known also when its model isn't. */
    agentTargetKey?: string | null;
    selection: NonNullable<ReviewEngineReviewerSelectionV1['modelSelection']> | null;
    label: string | null;
    connectedServices?: ConnectedServiceBindingsV2 | null;
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
    /** What the Machine offers, with its answer for each chosen Profile. */
    inventory?: ReviewEngineInventory;
    /** The Roles that name an engine of their own, with its label. Any other Role runs on the Session's. */
    engineRoles?: ReadonlyMap<string, string | undefined>;
    /** A composed Review starts such a Role without the Session's account too. */
    rolesStartApart?: boolean;
}>;

/** Only a reviewer that chooses nothing takes the Session's route. */
function inheritsSessionRoute(reviewer: ReviewEngineReviewerSelectionV1, inherited: ReviewLauncherInheritedModel | undefined): boolean {
    return reviewer.connectedServices === undefined && reviewer.childSelection !== 'agentDefault'
        && !(inherited?.rolesStartApart && reviewer.roleId && inherited.engineRoles?.has(reviewer.roleId));
}

function readReviewerConnectedServices(reviewer: ReviewEngineReviewerSelectionV1, inherited: ReviewLauncherInheritedModel | undefined) {
    const authored = normalizeConnectedServiceSelectionInput(reviewer.connectedServices);
    return authored.ok && inheritsSessionRoute(reviewer, inherited) ? { ...authored, bindings: inherited?.connectedServices } : authored;
}

/** Whether the reviewer runs on an account (its own, a pool's or a Team's) or on the Agent's own sign-in. */
function readReviewerSignInRoute(reviewer: ReviewEngineReviewerSelectionV1, agent: ExecutionRunLauncherBackendChoice | null,
    inherited: ReviewLauncherInheritedModel | undefined): 'account' | 'native' | 'unknown' {
    const route = readReviewerConnectedServices(reviewer, inherited);
    if (!route.ok) return 'unknown';
    if (route.defaultServiceIds.length > 0) return 'account';
    const { bindings } = route;
    return agent?.agentCatalogEntry?.connectedAccounts.some(declaration => {
        const binding = bindings?.bindingsByServiceId[buildQualifiedPluginContributionKey(declaration.service)];
        return binding !== undefined && binding.source !== 'native';
    }) ? 'account' : 'native';
}

/**
 * The inventory says the engine's own sign-in is missing on the Machine, and this reviewer would start on it.
 * A connected account, a Provider or a Team credential replaces that sign-in, so there is nothing to say.
 */
export function reviewLauncherReviewerNeedsSignIn(reviewer: ReviewEngineReviewerSelectionV1,
    choice: ExecutionRunLauncherBackendChoice, inherited?: ReviewLauncherInheritedModel): boolean {
    const item = choice.reviewInventoryItem;
    // An engine that works through a runner Agent has no sign-in of its own to report.
    if (!item?.enabled || item.readiness !== 'needsSignIn' || item.runnerAgents?.length) return false;
    // A model source can stand in for the sign-in only where the engine takes a model: the daemon re-targets or
    // refuses a Session model under an account-only engine, and neither signs that engine in.
    if (getAgentModelConfig(choice.agentId)?.supportsSelection !== false) {
        const session = inheritsSessionRoute(reviewer, inherited) && !reviewer.modelSelection ? inherited : undefined;
        const model = reviewer.modelSelection ?? session?.selection;
        if (reviewer.teamCredentialModel || session?.teamCredentialModel || (model && isSessionModelRefSourceBound(model))) return false;
    }
    return readReviewerSignInRoute(reviewer, choice, inherited) === 'native';
}

/** Why a reviewer cannot start, or what it still needs; every Who row and folded step says this one reason. */
export function readReviewLauncherReviewerReason(reviewer: ReviewEngineReviewerSelectionV1,
    choice: ExecutionRunLauncherBackendChoice, inherited?: ReviewLauncherInheritedModel): string | undefined {
    return choice.unavailableReason ?? (isReviewLauncherReviewerUnavailable(inherited?.inventory, reviewer) ? t('common.unavailable') : undefined)
        ?? (reviewLauncherReviewerNeedsSignIn(reviewer, choice, inherited)
        ? formatMachineAgentExecutionState('needsSignIn') : undefined);
}

/**
 * A Role's named Agent takes precedence. For Hands-off Roles without a named Agent, prefer one that can block writes.
 * A review tool without Sessions of its own has no separate Role row.
 */
export function resolveReviewLauncherRoleChoice(role: RoleRailItem, choices: readonly ExecutionRunLauncherBackendChoice[],
    preferredTargetKey: string | null, inherited?: ReviewLauncherInheritedModel): ExecutionRunLauncherBackendChoice | null {
    const ready = choices.flatMap(choice => {
        if (!isFreshExecutionRunBackendChoice(choice) || !choice.agentCatalogEntry?.capabilities?.sessions
            || readReviewLauncherReviewerReason({ kind: 'engine', engineId: choice.reviewEngineId ?? choice.backendId, roleId: role.roleId }, choice, inherited)) return [];
        const writes = decideReviewLauncherChoiceWrites(choice, role);
        return writes === 'refused' ? [] : [{ choice, writes }];
    });
    const { agentTargetKey } = role;
    if (agentTargetKey) return ready.find(({ choice }) => choiceRunsAgent(choice, agentTargetKey))?.choice ?? null;
    const restricted = role.workspaceWrites === 'deny' ? ready.filter(({ writes }) => writes === 'as_role') : [];
    const candidates = restricted.length > 0 ? restricted : ready;
    return (candidates.find(({ choice }) => choice.targetKey === preferredTargetKey) ?? candidates[0])?.choice ?? null;
}

/** What a reviewer that names no model takes from its Session. */
function readReviewerSessionModel(reviewer: ReviewEngineReviewerSelectionV1, target: PersistedBackendTargetRefV2 | undefined,
    inheritedModel: ReviewLauncherInheritedModel | undefined) {
    const namesNoModel = reviewer.childSelection !== 'agentDefault'
        && reviewer.modelSelection === undefined && reviewer.teamCredentialModel === undefined && reviewer.modelId === undefined;
    const roleNamesEngine = namesNoModel && reviewer.roleId !== undefined && inheritedModel?.engineRoles?.has(reviewer.roleId) === true;
    const session = target && namesNoModel && !roleNamesEngine ? inheritedModel : undefined;
    const sessionModel = session?.teamCredentialModel ?? session?.selection;
    const sessionTargetKey = session?.agentTargetKey ?? sessionModel?.agentTargetKey;
    const runsSessionAgent = Boolean(target && sessionTargetKey && backendTargetKeysMatch(sessionTargetKey, target));
    // An attached reviewer on another Agent still takes a model that comes with its own source; a composed Review starts it apart.
    const inherited = sessionModel && (runsSessionAgent || !session?.rolesStartApart && reviewer.connectedServices === undefined
        && ('kind' in sessionModel || isSessionModelRefSourceBound(sessionModel))) ? session : null;
    const teamCredentialModel = reviewer.teamCredentialModel ?? inherited?.teamCredentialModel;
    const modelSelection = teamCredentialModel ? undefined : reviewer.modelSelection ?? inherited?.selection;
    return { roleNamesEngine, inherited, runsSessionAgent, teamCredentialModel, modelSelection,
        /** Its Session's model is no use to it, so it starts on its own Agent's default, as its row says. */
        startsOnAgentDefault: session?.agentTargetKey != null && !runsSessionAgent && !inherited && !session.rolesStartApart
            && reviewer.connectedServices === undefined };
}

/** The detail shows the same effective choices as the row without authoring them into the draft. */
export function readReviewLauncherReviewerPickerSelection(reviewer: ReviewEngineReviewerSelectionV1,
    choice: ExecutionRunLauncherBackendChoice, inherited: ReviewLauncherInheritedModel | undefined) {
    const target = reviewer.runnerAgentTarget ?? choice.backendTarget;
    const model = readReviewerSessionModel(reviewer, target, inherited);
    const route = readReviewerConnectedServices(reviewer, inherited);
    const selected = model.inherited && model.modelSelection
        ? { ...model.modelSelection, agentTargetKey: buildBackendTargetKeyV2(target) } : model.modelSelection ?? null;
    return {
        selected,
        inheritedTeamCredentialModel: model.inherited?.teamCredentialModel ?? null,
        connectedServices: route.ok ? route.bindings : undefined,
    };
}

/** Count uses the current reviewer's model route, with the engine's settings as the implicit fallback. */
export function readReviewLauncherEstimateReviewer(reviewer: ReviewEngineReviewerSelectionV1,
    choice: ExecutionRunLauncherBackendChoice, inventoryItem: NonNullable<ExecutionRunLauncherBackendChoice['reviewInventoryItem']>,
    inherited: ReviewLauncherInheritedModel | undefined) {
    const target = reviewer.runnerAgentTarget ?? (!inventoryItem.runnerAgents?.length ? choice.backendTarget : undefined);
    const identity = target?.kind === 'agent' && 'identity' in target ? target.identity : undefined;
    const agentId = identity ? resolveBundledAgentIdFromContributionIdentity(identity)
        ?? buildQualifiedPluginContributionKey(identity) : undefined;
    const { teamCredentialModel, modelSelection } = readReviewerSessionModel(reviewer, target, inherited);
    const modelId = teamCredentialModel?.modelId ?? modelSelection?.modelId ?? reviewer.modelId;
    return agentId || modelId ? { ...(agentId ? { agentId } : {}), ...(modelId ? { modelId } : {}) } : undefined;
}

/** A start says the default its rows name, so the Machine has nothing left to ask. */
export function nameReviewLauncherAgentDefaults(input: Record<string, unknown>, choices: readonly ExecutionRunLauncherBackendChoice[],
    inherited: ReviewLauncherInheritedModel | undefined): Record<string, unknown> {
    return { ...input, reviewers: readReviewLauncherReviewers(input).map(reviewer => {
        if (reviewer.kind !== 'engine' || reviewer.runnerAgentTarget) return reviewer;
        const choice = choices.find(item => (item.reviewEngineId ?? item.backendId) === reviewer.engineId);
        // A review tool has no model of its Session's to leave behind.
        if (!choice?.agentCatalogEntry?.capabilities?.sessions || choice.reviewInventoryItem?.runnerAgents?.length
            || getAgentModelConfig(choice.agentId)?.supportsSelection === false) return reviewer;
        return readReviewerSessionModel(reviewer, choice.backendTarget, inherited).startsOnAgentDefault
            ? { ...reviewer, childSelection: 'agentDefault' as const } : reviewer;
    }) };
}

/** The Who row and its open detail identify the same intentional invocation. */
export function presentReviewLauncherReviewer(reviewer: ReviewEngineReviewerSelectionV1, index: number,
    reviewers: readonly ReviewReviewerSelectionV1[], choice: ExecutionRunLauncherBackendChoice,
    inheritedModel?: ReviewLauncherInheritedModel): Readonly<{ label: string; subtitle: string }> {
    const members = reviewers.flatMap((member, position) => member.kind === 'engine' && member.engineId === reviewer.engineId && member.roleId === reviewer.roleId ? [position] : []);
    const label = members.length > 1 ? `${choice.title} ${members.indexOf(index) + 1}` : choice.title;
    const reason = readReviewLauncherReviewerReason(reviewer, choice, inheritedModel);
    const runnerKey = reviewer.runnerAgentTarget ? buildBackendTargetKeyV2(reviewer.runnerAgentTarget) : null;
    const runner = runnerKey ? choice.reviewRunnerChoices
        ?.find(candidate => candidate.choice.targetKey === runnerKey)?.choice : null;
    if (!runnerKey && reviewer.modelSelection === null && reviewer.connectedServices === null
        && choice.reviewInventoryItem?.runnerAgents?.length) {
        return { label, subtitle: reason ?? t('profiles.machineLogin.title') };
    }
    const agent = runner ?? (choice.reviewInventoryItem?.runnerAgents?.length ? null : choice);
    const agentId = agent?.agentId ?? (reviewer.runnerAgentTarget
        ? resolveBundledAgentIdFromContributionIdentity(reviewer.runnerAgentTarget.identity) : null);
    const runnerTitle = agent?.title ?? (reviewer.runnerAgentTarget ? resolveAgentCatalogTitle(
        agentId ?? buildQualifiedPluginContributionKey(reviewer.runnerAgentTarget.identity),
    ) : null);
    if (agentId && getAgentModelConfig(agentId)?.supportsSelection === false) {
        return { label, subtitle: reason ?? (readReviewerSignInRoute(reviewer, agent, inheritedModel) === 'account'
            ? t('settings.connectedAccounts') : t('connectedServices.authModal.nativeAuthTitle')) };
    }
    const target = reviewer.runnerAgentTarget ?? agent?.backendTarget;
    const { roleNamesEngine, inherited, runsSessionAgent, teamCredentialModel, modelSelection } =
        readReviewerSessionModel(reviewer, target, inheritedModel);
    const modelId = teamCredentialModel?.modelId ?? modelSelection?.modelId ?? reviewer.modelId;
    const model = modelId ? inherited?.label ?? resolveBundledStaticModelDisplayName(modelId, resolveRunNativeModelLabel(target, undefined, {
            modelSelection: modelSelection ?? null, teamCredentialModel: teamCredentialModel ?? null,
        })(modelId)) : (roleNamesEngine && inheritedModel?.engineRoles?.get(reviewer.roleId!))
            || t(runsSessionAgent ? 'agentInput.agent.sameAsSession' : 'agentInput.model.useCliSettings');
    // A missing sign-in still leaves the chosen model in force, so the row keeps naming it after the reason.
    return { label, subtitle: choice.unavailableReason ?? [reason ?? runnerTitle, model].filter(Boolean).join(' · ') };
}
