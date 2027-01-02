import { isProjectSourceAccountChangeEntityIdV1, isProjectSourceRowOnlyWakeV1, type ProjectSourceRowChangeHintV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readSessionDraftAccountChangeEntityIdV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { ReviewChangeScopeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ChangeKindSchema, HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, SESSION_ORGANIZATION_ROW_CHANGE_ENTITY_IDS, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, changeRowsAlreadyHeld, isAccountCurrentnessEntityIdV1, projectPushedChangesPageAt, readAutomationRunSummaryAutomationIdV1, readPushedAccountChangesPageV1, type PushedAccountChangesPageV1, type ChangeEntry, type WorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import { isProviderAccountUsageChangeEntityIdV1, readProviderAccountUsageChangeRecordIdV1,
    type ProviderAccountUsageDayChangeV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { readPluginDomainAccountChangeIdentity } from '@happier-dev/protocol/changes/pluginDomain';
import { decodeArtifactKindV1, deriveArtifactTeamResourceKindV1, type ArtifactTeamResourceKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { EphemeralUpdate } from '@happier-dev/protocol/updates';
import type { SessionSystemRecordInvalidationV1 } from '@happier-dev/protocol/sessions/board/changeHint';
import { TurnTerminalStatusV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isSessionAllowedActionEventLocalId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { UpdateBody, UpdateContainer } from '@happier-dev/protocol/updates';
import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentReceiptCompletionWakeV1, type DeploymentReceiptCompletionV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { WorkflowDefinitionIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { readSavedSecretDisclosureActivityEntityIdV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { parseProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { SessionListRowMembershipFacets } from '@/sync/domains/session/listing/sessionListQuerySelection';
import {
    areCredentialsEqual,
    subscribeHomeCredentialMutations,
    type AuthCredentials,
    type HomeCredentialMutationEvent,
} from '@/auth/storage/tokenStorage';
import { isSameAuthBearerSignIn, resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { parseToken, parseTokenPayload } from '@/utils/auth/parseToken';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    accountChangeKindsAffectMachineResources,
    homeAccountChangeAffectsArtifactKinds,
    isConnectedMetadataAccountRow,
    accountChangeKindsAffectManagedMachineInventory,
    accountChangeKindsAffectWorkflowTriggers,
    accountChangeKindsAffectWorkflowDefinitions,
    accountChangeKindsAffectWorkflowPluginSources,
    planSyncActionsFromChanges,
    type PlannedChangeActions,
    type WorkflowSectionChanges,
    planSyncActionsFromHomeWake,
    plannedChangesAffectProfileCatalog,
    plannedChangesAffectMachineResources,
    plannedChangesAffectTeamSharedResources,
    plannedChangesAffectManagedMachineInventory,
    plannedChangesAffectSessionListQuery,
    plannedChangesAffectUsageQuery,
    plannedChangesAffectUsageAccounting,
    plannedChangesAffectWorkflowTriggers,
    plannedChangesAffectWorkflowDefinitions,
    plannedChangesAffectWorkflowPluginSources,
    plannedChangesAffectAutomationRuns,
    plannedWorkflowDefinitionAutomationIds,
    plannedSessionReadinessChanges,
    plannedSessionFollowSourceIds,
    plannedReviewCommentChanges,
    planSessionReadinessWake,
    readWorkflowRunAccountChangeRunId,
    type SessionReadinessChanges,
    type ReviewCommentChange,
} from './changesPlanner';
import { log } from '@/log';

type HomeProjectSourceChanges = Readonly<{
    accountId: string;
    rows: readonly ProjectSourceRowChangeHintV1['projectSourceChange'][];
}>;

type HomeDeploymentReceiptCompletion = Readonly<{
    projectSourceId: string;
    environmentId: string;
    deploymentId: string;
    completion: DeploymentReceiptCompletionV1;
}>;

/**
 * A focused Home's Artifact socket push precedes its classified `/v2/changes`
 * feed page, which carries exact `artifactKinds`. Consumers that classify by
 * Artifact kind wait for that feed page instead of firing on the raw socket push.
 */
export function isArtifactWakeAwaitingClassifiedFeed(
    event: Pick<HomeAccountChangeEvent, 'source' | 'changesCatchUp' | 'changeKinds'>,
): boolean {
    return event.source === 'socket'
        && event.changesCatchUp === true
        && event.changeKinds?.length === 1
        && event.changeKinds[0] === 'artifact';
}

/**
 * Observers of the content-free Account-change wake this owner already receives
 * on each Home socket.
 *
 * This is an observation seam over the existing wake, not a second
 * synchronization system: visible observers may demand the incumbent Home
 * connection, but start no cursor and replay no domain events. It promises no
 * delivery or ordering beyond the wake itself.
 * Account-scoped projections that are fully reconstructible (Home governance,
 * Teams, Follow preferences) use it to invalidate the exact Home and refetch.
 */
export type HomeAccountChangeEvent = Readonly<{
    serverId: string;
    sessionRecordHistory?: Readonly<{
        accountId: string;
        change: Readonly<
            | { kind: 'created'; associationKey: string; sessionId: string; createdAt: number }
            | { kind: 'deleted'; sessionId: string }
        >;
    }>;
    sessionWorkTimeline?: Readonly<{ accountId: string; sessionId: string }>;
    sessionAllowedActionChange?: Readonly<{ accountId: string; sessionId: string; kind: 'message' | 'access' }>;
    /** Transport/early wake, or a real snapshot repair whose changed keys are unknown. */
    source?: 'connected' | 'catch-up-pending' | 'socket' | 'snapshot';
    /** Account carried by the connected socket; absent for endpoint-only readiness. */
    socketAccountId?: string;
    /**
     * A `connected` wake or Artifact socket receipt whose publisher owns this Home's changes catch-up.
     * Absent (a secondary transport with no changes cursor): readers re-read.
     */
    changesCatchUp?: true;
    /**
     * That `connected` wake is the transport's first connect: there was no earlier connection to
     * catch up from, so only readers whose read is not current (failed before it) re-read.
     */
    firstConnect?: true;
    /** Advisory committed ids are routing facts, not proof that a feed page was consumed. */
    entityIds?: readonly string[];
    /** Exact Teams and saved-check Environments addressed by this publication. */
    teamIds?: readonly string[];
    deploymentSavedCheckEnvironmentIds?: readonly string[];
    /** Omission keeps unknown plugin changes conservative. */
    webhookPluginChanges?: Readonly<{ webhook: boolean; availabilityPluginIds: ReadonlySet<string> }>;
    /** Exact receipt completions from the server wake, including mixed-domain commits. */
    deploymentReceiptCompletions?: readonly HomeDeploymentReceiptCompletion[];
    /** Follow receiver demand selected by the Account change planner. */
    sessionFollowSourceIds?: readonly string[];
    /** A socket wake addresses the Account row holding reminder standings. */
    sessionAttentionStandingsChanged?: true;
    /** The detailed page passed planner dispatch, not a cursor checkpoint or materialization proof. */
    feedPageConsumed?: true;
    /** A classified page whose only effects are these admitted Source row changes. */
    sourceChanges?: HomeProjectSourceChanges;
    /** Revision hints from the consumed change page; never inferred from a socket wake. */
    entityRevisions?: Readonly<Record<string, number>>;
    /** The focused change applier has already published these exact Run summaries to the shared store. */
    workflowRunsMaterialized?: true;
    workflowRunChanges?: ReadonlyMap<string, WorkflowRunChangeHintV1>;
    /** The focused applier has already fenced material and owns its awaited refresh. */
    savedSecretResourcesRefreshStarted?: true;
    /** Present when the publisher knows the changed domains; omitted wakes remain conservative. */
    changeKinds?: readonly ChangeEntry['kind'][];
    /** Complete server-visible encoded Artifact kinds; omission keeps readers conservative. */
    artifactKinds?: readonly string[];
    /** Exact Session assignments or a folder structure change admitted by the change planner. */
    sessionFolderChanges?: readonly string[] | 'all';
    /** Folder structure and exact Workflow assignments admitted by the change planner. */
    workflowSectionChanges?: WorkflowSectionChanges;
    /** Exact personal collection spaces changed by the organization owner. */
    resourceSpaceMembershipSpaceIds?: readonly string[];
    /** Parsed committed Review comment routing, supplied only by the consumed change page. */
    reviewCommentChanges?: readonly ReviewCommentChange[];
    /** Complete scoped Review changes on a contiguous consumed page. */
    reviewChangeScopes?: readonly ReviewChangeScopeV1[];
    /** Exact content-free record/access routing; an empty list excludes record changes. */
    sessionSystemRecords?: readonly SessionSystemRecordInvalidationV1[];
    /**
     * Detailed focused-Home catch-up may publish the incumbent change planner's
     * exact Session-list decision. Secondary wakes can use that same planner
     * when the wake gives it enough information.
     * `'structural'` means only row-level Session writes: a
     * corpus the ordinary list can answer is unaffected, a structural filter may move.
     */
    sessionListQueryAffects?: boolean | 'structural';
    /** Exact rows admitted by the secondary wake planner; absent retains snapshot recovery. */
    sessionRowRefreshIds?: readonly string[];
    /** With `'structural'`: the membership inputs those row writes can move. Absent stays conservative. */
    sessionListRowFacets?: SessionListRowMembershipFacets;
    /** False when the producer establishes a cursor baseline without an access change. */
    sessionAccessAffects?: false;
    /** Producer-selected readiness inputs; ordinary Session content is observed through admitted keys. */
    sessionReadinessChanges?: SessionReadinessChanges;
    /** Exact focused-page Profile/Artifact/source decision; content-free wakes omit it. */
    profileCatalogAffects?: boolean;
    /** Producer-selected publication/visible Account identity relevance, independent of private catalogs and Usage. */
    publicProfileAffects?: boolean;
    /** Whether the Account profile's Connected Account or pool inventory may have changed. */
    connectedAccountProfileAffects?: boolean;
    /** Addressed socket wakes can rule out metadata even when other observers need coarse recovery. */
    connectedMetadataAffects?: false;
    /** The focused planner's settings decision; unknown/coarse wakes remain conservative. */
    accountSettingsAffects?: boolean;
    /** Producer-admitted resource/source/access relevance; absent events remain conservative. */
    machineResourcesAffect?: boolean;
    /** Summary count relevance from the incumbent planner; absence retains recovery. */
    teamSharedResourcesAffect?: boolean;
    /** Retained managed list membership/content; ordinary Machine presence does not alter it. */
    managedMachineInventoryAffect?: boolean;
    /** Canonical planner row ids; absent remains a full inventory recovery. */
    managedMachineChangedIds?: readonly string[];
    /** Every reported change is an addressed managed row, with no preset or authority changes mixed in. */
    managedMachineRowsOnly?: true;
    /** Exact settings invalidation from a secondary Home's Account wake. */
    discussionSettingsChangedIds?: readonly string[];
    discussionAppend?: Readonly<NonNullable<UpdateContainer['discussionAppend']>>;
    /** Discussion relevance survives coarsening of mixed Account wakes. */
    discussionAffects?: boolean;
    /** Exact resource/source/access producer fact; absence stays conservative. */
    savedSecretCatalogAffects?: boolean;
    /** A known Settings document change, optionally alongside other addressed changes. */
    settingsDocumentChange?: 'only' | 'mixed';
    /** Exact top-level Account Settings keys changed on an observed consecutive version transition. */
    changedAccountSettingsKeys?: readonly string[];
    /** Machine-only focused pages are covered by the Usage store's material-input subscription. */
    usageQueryAffects?: boolean;
    /** Exact material record scope from a consumed page; absence retains full quota recovery. */
    providerAccountUsageRecordIds?: readonly string[];
    providerAccountUsageBindingServiceKeys?: readonly string[];
    /** Known accepted-history and summary changes for the paired quota record. */
    providerAccountUsageDayChange?: ProviderAccountUsageDayChangeV1;
    /** False only when the focused planner proves no server accounting change since its page cursor. */
    usageAccountingAffects?: boolean;
    /** Producer-selected accounting scope; missing/native facts remain conservative. */
    usageAccountingChange?: Extract<EphemeralUpdate, { type: 'usage' }>['accountingChange'];
    /** Exact capture/status invalidation from the Machine source producer. */
    usageSourcesMachineIds?: readonly string[];
    /** The canonical planner's private trigger-read decision; status is not definition content. */
    workflowTriggersAffect?: boolean;
    /** Canonical saved-definition/trigger/access query relevance. */
    workflowDefinitionsAffect?: boolean;
    /** Machine-contributed Workflow sources; true whenever saved definitions are affected, and for Machine rows. */
    workflowPluginSourcesAffect?: boolean;
    /** False when the canonical planner proves no Automation Run window (attention or latest) can change. */
    automationRunsAffect?: boolean;
    /** Exact saved-definition candidates; the definition owner decides Artifact membership. */
    changedWorkflowDefinitionIds?: readonly string[];
    /** Present when Automation rows are the only saved-definition change: the rows showing them re-read. */
    workflowDefinitionAutomationIds?: readonly string[];
    /** Positive opened-header or explicit Workflow-delete evidence, never inferred from generic ids. */
    deletedWorkflowDefinitionIds?: readonly string[];
    /** Already-readable titles for client-local feedback only; never sent to the server. */
    deletedArtifactTitles?: Readonly<Record<string, string>>;
}>;

type HomeAccountChangeDetails = Readonly<{
    teamIds?: readonly string[];
    deploymentSavedCheckEnvironmentIds?: readonly string[];
    reviewCommentChanges?: readonly ReviewCommentChange[];
    reviewChangeScopes?: readonly ReviewChangeScopeV1[];
    entityRevisions?: Readonly<Record<string, number>>;
    sessionFollowSourceIds?: readonly string[];
    workflowRunsMaterialized?: true;
    workflowRunChanges?: ReadonlyMap<string, WorkflowRunChangeHintV1>;
    savedSecretResourcesRefreshStarted?: true;
    source?: 'connected' | 'catch-up-pending' | 'socket' | 'snapshot';
    /** Account carried by the connected socket; absent for endpoint-only readiness. */
    socketAccountId?: string;
    changesCatchUp?: true;
    firstConnect?: true;
    feedPageConsumed?: true;
    sourceChanges?: HomeProjectSourceChanges;
    changeKinds?: readonly ChangeEntry['kind'][];
    artifactKinds?: readonly string[];
    resourceSpaceMembershipSpaceIds?: readonly string[];
    sessionSystemRecords?: readonly SessionSystemRecordInvalidationV1[];
    deploymentReceiptCompletions?: HomeAccountChangeEvent['deploymentReceiptCompletions'];
    sessionListQueryAffects?: boolean | 'structural';
    sessionListRowFacets?: SessionListRowMembershipFacets | null;
    sessionAccessAffects?: HomeAccountChangeEvent['sessionAccessAffects'];
    sessionReadinessChanges?: SessionReadinessChanges;
    profileCatalogAffects?: boolean;
    publicProfileAffects?: boolean;
    connectedAccountProfileAffects?: boolean;
    accountSettingsAffects?: boolean;
    machineResourcesAffect?: boolean;
    teamSharedResourcesAffect?: boolean;
    managedMachineInventoryAffect?: boolean;
    /** Canonical planner row ids; absent remains a full inventory recovery. */
    managedMachineChangedIds?: readonly string[];
    discussionSettingsChangedIds?: readonly string[];
    discussionAppend?: HomeAccountChangeEvent['discussionAppend'];
    discussionAffects?: boolean;
    savedSecretCatalogAffects?: boolean;
    /** A known Settings document change, optionally alongside other addressed changes. */
    settingsDocumentChange?: 'only' | 'mixed';
    /** Exact top-level Account Settings keys changed on an observed consecutive version transition. */
    changedAccountSettingsKeys?: readonly string[];
    usageQueryAffects?: boolean;
    providerAccountUsageRecordIds?: readonly string[];
    providerAccountUsageBindingServiceKeys?: readonly string[];
    providerAccountUsageDayChange?: ProviderAccountUsageDayChangeV1;
    /** False only when the focused planner proves no server accounting change since its page cursor. */
    usageAccountingAffects?: boolean;
    usageAccountingChange?: Extract<EphemeralUpdate, { type: 'usage' }>['accountingChange'];
    usageSourcesMachineIds?: readonly string[];
    workflowSectionChanges?: WorkflowSectionChanges;
    workflowTriggersAffect?: boolean;
    workflowDefinitionsAffect?: boolean;
    workflowPluginSourcesAffect?: boolean;
    automationRunsAffect?: HomeAccountChangeEvent['automationRunsAffect'];
    workflowDefinitionAutomationIds?: readonly string[];
    deletedWorkflowDefinitionIds?: readonly string[];
    deletedArtifactTitles?: Readonly<Record<string, string>>;
}>;

/** An Artifact receipt wakes its readers, without invalidating unrelated mutable domain work. */
export function isArtifactOnlyHomeAccountChange(event: HomeAccountChangeEvent): boolean {
    return event.changeKinds !== undefined && event.changeKinds.length > 0
        && event.changeKinds.every(kind => kind === 'artifact');
}

/** Artifact-only pages carry enough information to exclude disjoint Team buckets. */
export function homeAccountChangeAffectsTeamArtifactBucket(
    event: HomeAccountChangeEvent,
    bucket: ArtifactTeamResourceKindV1,
): boolean {
    if (event.teamSharedResourcesAffect === false) return false;
    // Source references, membership and unclassified recovery can change the projection.
    if (!isArtifactOnlyHomeAccountChange(event)) return true;
    if (isArtifactWakeAwaitingClassifiedFeed(event)) return false;
    return event.artifactKinds?.some(storedKind => !decodeArtifactKindV1(storedKind).classified
        || deriveArtifactTeamResourceKindV1({ storedKind, sourceContextDocument: bucket === 'projectDocuments' }) === bucket) ?? true;
}

/** Focused changes that can alter Home administration eligibility or rows. */
export function isHomeAdministrationAccountChange(event: HomeAccountChangeEvent): boolean {
    return event.entityIds === undefined
        || event.entityIds.includes(HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1)
        || event.entityIds.some(isAccountCurrentnessEntityIdV1);
}

export function isTeamHomeAccountChange(event: HomeAccountChangeEvent, teamId: string): boolean {
    return event.entityIds === undefined || (event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
        && (event.teamIds === undefined || event.teamIds.includes(teamId)));
}

/** Webhook status covers the Account's endpoints and the availability of their target plugins. */
export function isWebhookAdministrationHomeAccountChange(
    event: HomeAccountChangeEvent,
    observedEndpoints: readonly Readonly<{ contribution: Readonly<{ pluginId: string }> }>[] | undefined,
): boolean {
    if (!event.entityIds || !event.changeKinds) return true;
    if (!event.changeKinds.includes('pluginDomain')) return false;
    const changes = event.webhookPluginChanges;
    return !changes || changes.webhook || (observedEndpoints === undefined
        ? changes.availabilityPluginIds.size > 0
        : observedEndpoints.some(endpoint => changes.availabilityPluginIds.has(endpoint.contribution.pluginId)));
}

function readWebhookPluginChanges(
    ids: readonly string[] | undefined,
    kinds: readonly ChangeEntry['kind'][] | undefined,
): HomeAccountChangeEvent['webhookPluginChanges'] {
    if (!ids || !kinds?.includes('pluginDomain')) return undefined;
    let known = false;
    let webhook = false;
    const availabilityPluginIds = new Set<string>();
    for (const id of ids) {
        const identity = readPluginDomainAccountChangeIdentity(id);
        if (!identity) {
            if (identity === null || kinds.every(kind => kind === 'pluginDomain')) return undefined;
            continue;
        }
        known = true;
        if (identity.domain === 'webhook') webhook = true;
        if (identity.domain === 'availability') availabilityPluginIds.add(identity.pluginId);
    }
    return known ? { webhook, availabilityPluginIds } : undefined;
}

type HomeAccountChangeObserver = (event: HomeAccountChangeEvent) => void;

/**
 * How an observer treats a primary-Home reconnect wake (`connected` + `changesCatchUp`). That Home's
 * changes catch-up delivers what changed while away through its own exact publications, so a reconnect
 * is not "everything changed":
 * - omitted: the observer's data is in the changes feed; it does not hear the reconnect wake.
 * - `'refresh'`: its data can change while away outside the feed (live/runtime state); it re-reads,
 *   except on a first connect (`firstConnect`), which has no away period behind it.
 * - `readNotCurrent`: its data is in the feed, but the reconnect is its only retry after a read that
 *   failed during the outage; it hears the wake only while its own existing read state is not current.
 * A `connected` wake without a catch-up (a secondary Home transport) and every other wake reach all.
 */
export type HomeAccountReconnectClass = 'refresh' | Readonly<{ readNotCurrent: (event: HomeAccountChangeEvent) => boolean }>;

function hearsHomeAccountChange(event: HomeAccountChangeEvent, reconnect: HomeAccountReconnectClass | undefined): boolean {
    if (event.source !== 'connected' || event.changesCatchUp !== true) return true;
    if (reconnect === undefined) return false;
    return reconnect === 'refresh' ? event.firstConnect !== true : reconnect.readNotCurrent(event);
}

const homeAccountChangeObservers = new Map<HomeAccountChangeObserver, Readonly<{
    includeCatchUpPending: boolean | 'recovery';
    serverIds: readonly string[];
    machineInventory?: true;
    sessionListRows?: true;
    usageSourcesMachineIds?: readonly string[];
    reconnect?: HomeAccountReconnectClass;
    artifactKinds?: readonly string[];
    projectAccountRows?: true;
    sessionRecordHistory?: true;
    sessionWorkTimeline?: true;
    sessionAllowedActionChange?: true;
}>>();
const homeAccountChangeDemandListeners = new Set<() => void>();

/** Connection demand is derived from the existing live subscriptions, never retained separately. */
export function getHomeAccountChangeDemandedServerIds(topic?: 'machines' | 'sessionListRows'): readonly string[] {
    return [...new Set([...homeAccountChangeObservers.values()].flatMap(observer => {
        if (topic === 'machines' && !observer.machineInventory) return [];
        if (topic === 'sessionListRows' && !observer.sessionListRows) return [];
        return observer.serverIds;
    }))];
}

/** The canonical Home connection owner reconciles when visible observers mount or retire. */
export function subscribeHomeAccountChangeDemand(listener: () => void): () => void {
    homeAccountChangeDemandListeners.add(listener);
    return () => { homeAccountChangeDemandListeners.delete(listener); };
}

// This fences pending raw reads only; it is not an Account cursor or a currentness fact.
const homeAccountReadRevisions = new Map<string, number>();

export function readHomeAccountReadRevision(serverId: string): number {
    return homeAccountReadRevisions.get(resolveServerProfileScopeIdForIdentifier(serverId)) ?? 0;
}

/**
 * A consumed feed page names rows by revision. True when every row this reader owns is
 * already held at that revision or later (its own acknowledged write), so the wake
 * carries nothing new for it. Unknown, coarse and Settings ('self') wakes never qualify.
 */
export function homeAccountChangeRowsAlreadyHeld(event: HomeAccountChangeEvent,
    owns: (entityId: string) => boolean, heldRevision: (entityId: string) => number | undefined): boolean {
    if (event.settingsDocumentChange || !event.feedPageConsumed || !event.entityIds || !event.entityRevisions) return false;
    return changeRowsAlreadyHeld(event.entityIds, event.entityRevisions, owns, heldRevision);
}

/** Forget raw read joins without asserting that a domain mutation committed. */
export function invalidateHomeAccountReadJoins(serverId: string): void {
    homeAccountReadRevisions.set(resolveServerProfileScopeIdForIdentifier(serverId), readHomeAccountReadRevision(serverId) + 1);
}

/** A credential read can prove continuity only by retaining the same signed scope and material. */
export function retainsHomeAccountCredential(original: AuthCredentials | null, next: AuthCredentials | null | undefined): boolean {
    if (!original || !next) return false;
    return areCredentialsEqual(original, next)
        || resolveAuthCredentialsScopeKey(original) === resolveAuthCredentialsScopeKey(next)
            && (!original.refreshCredential || Boolean(next.refreshCredential));
}

function retainsProvenKeyChallengeRenewal(original: AuthCredentials | null, next: AuthCredentials | null | undefined,
    exchangedFrom: AuthCredentials | null | undefined): boolean {
    if (!original || !next || !exchangedFrom || !areCredentialsEqual(original, exchangedFrom)
        || !('secret' in original) || readCredentialAuthorityKind(original.token) !== 'account'
        || readCredentialAuthorityKind(next.token) !== 'account') return false;
    try {
        // A Home that switched key sign-in off renews the same sign-in without the evidence of that method.
        const { sid } = parseTokenPayload(original.token);
        return (sid === undefined || sid === parseTokenPayload(next.token).sid)
            && parseToken(original.token) === parseToken(next.token)
            && areCredentialsEqual({ ...original, token: next.token }, next);
    } catch {
        return false;
    }
}

/** A local mutation also carries proof when the storage writer conditionally committed a key exchange. */
export function retainsObservedHomeCredential(original: AuthCredentials, event: HomeCredentialMutationEvent): boolean {
    return retainsHomeAccountCredential(original, event.credentials)
        || event.keyChallengeRenewal === true
            && retainsProvenKeyChallengeRenewal(original, event.credentials, event.previousCredentials);
}

/** Whether this mutation renewed the sign-in and material already admitted for a read. */
export function retainsHomeReadOnCredentialRenewal(credential: AuthCredentials, event: HomeCredentialMutationEvent): boolean {
    const previous = event.previousCredentials;
    const next = event.credentials;
    return Boolean(previous && next && !areCredentialsEqual(previous, next)
        && retainsHomeAccountCredential(credential, previous)
        && retainsObservedHomeCredential(previous, event));
}

/**
 * What one credential mutation means for its Home, decided once here for every observer:
 * `accountLeft` is sign-out, another Account or replaced keys; a same-Account bearer refresh is not.
 */
export type HomeCredentialChange = Readonly<{
    accountLeft: boolean;
    /** A storage mutation notice, including one received from another window. */
    storageMutation?: true;
    appliedAuthorityRetired?: true;
}>;
type HomeCredentialChangeObserver = (event: HomeCredentialMutationEvent, change: HomeCredentialChange) => void;
type RetireAppliedAuthority = (event: HomeCredentialMutationEvent, change: HomeCredentialChange) => boolean;
const homeCredentialChangeObservers = new Set<HomeCredentialChangeObserver>();
let retireAppliedAuthority: RetireAppliedAuthority | undefined;

/**
 * The credential each Home holds, as this process last saw it. A Home holds one credential at a time,
 * so whatever was read through it belongs to that credential until this record stops retaining it.
 * `departures` counts Account departures: a read that cannot name its Account captures it before
 * issuing and refuses to land once it moved.
 */
const homeCredentialRecords = new Map<string, { credentials: AuthCredentials | null; departures: number }>();
let homeAccountDepartures = 0;
let homeCredentialMutationsObserved = false;

function recordHomeCredential(serverId: string, next: AuthCredentials | null,
    previousIfUnseen: AuthCredentials | null, exchangedFrom?: AuthCredentials | null): boolean {
    const record = homeCredentialRecords.get(serverId);
    const previous = record ? record.credentials : previousIfUnseen;
    const accountLeft = !retainsHomeAccountCredential(previous, next)
        && !retainsProvenKeyChallengeRenewal(previous, next, exchangedFrom);
    if (!record) homeCredentialRecords.set(serverId, { credentials: next, departures: accountLeft ? 1 : 0 });
    else {
        record.credentials = next;
        if (accountLeft) record.departures += 1;
    }
    if (accountLeft) homeAccountDepartures += 1;
    return accountLeft;
}

function publishHomeCredentialChange(event: HomeCredentialMutationEvent, change: HomeCredentialChange): void {
    let published = change;
    try {
        if (retireAppliedAuthority?.(event, change)) published = { ...change, appliedAuthorityRetired: true };
    } catch {
        // Applied-runtime cleanup cannot suppress the credential change.
    }
    for (const current of [...homeCredentialChangeObservers]) {
        try {
            current(event, published);
        } catch {
            // One projection cannot suppress credential retirement for its siblings.
        }
    }
}

// The record must see every mutation once anything relies on it, so this one watcher stays installed.
function observeHomeCredentialMutations(): void {
    if (homeCredentialMutationsObserved) return;
    homeCredentialMutationsObserved = true;
    subscribeHomeCredentialMutations((event) => {
        const scopeId = resolveServerProfileScopeIdForIdentifier(event.serverId);
        const previous = homeCredentialRecords.get(scopeId)?.credentials;
        const replaced = event.previousCredentials ?? null;
        const next = event.kind === 'credentials_set' ? event.credentials ?? null : null;
        const accountLeft = recordHomeCredential(scopeId, next, replaced, event.keyChallengeRenewal ? replaced : undefined);
        const change: HomeCredentialChange = { accountLeft, storageMutation: true };
        if (!accountLeft && previous && replaced && next && !areCredentialsEqual(previous, replaced)
            && retainsHomeAccountCredential(previous, replaced)) {
            // Retry can renew a vault bearer issued elsewhere before this Home observed it.
            publishObservedHomeCredential(event.serverId, next, change, previous, event.serverUrl);
            return;
        }
        publishHomeCredentialChange(event, change);
    });
}

/** Retire applied authority before notifying projections, even when Auth has not mounted. */
export function registerAppliedActiveServerCredentialAuthorityRetirer(handler: RetireAppliedAuthority): void {
    retireAppliedAuthority = handler;
    observeHomeCredentialMutations();
}

/**
 * The one credential-mutation fan-out for reconstructible Home projections. Domains decide whether
 * to retain signed-out rows or clear replaced-Account rows; none installs its own watcher. Rows that
 * belong to an Account but not to its bearer drop only on `accountLeft`.
 */
export function subscribeHomeCredentialChange(observer: HomeCredentialChangeObserver): () => void {
    observeHomeCredentialMutations();
    homeCredentialChangeObservers.add(observer);
    return () => { homeCredentialChangeObservers.delete(observer); };
}

function publishObservedHomeCredential(
    serverId: string,
    credentials: AuthCredentials | null,
    change: HomeCredentialChange,
    previousCredentials?: AuthCredentials,
    serverUrl = getServerProfileById(serverId)?.serverUrl ?? '',
): void {
    const event: HomeCredentialMutationEvent = {
        kind: credentials ? 'credentials_set' : 'credentials_removed',
        serverId,
        serverUrl,
    };
    if (credentials) Object.defineProperty(event, 'credentials', { value: credentials, enumerable: false });
    if (previousCredentials) {
        Object.defineProperty(event, 'previousCredentials', { value: previousCredentials, enumerable: false });
    }
    publishHomeCredentialChange(event, change);
}

/** Adopt a successor discovered while recovering a captured Home request. */
export function publishRecoveredHomeCredential(
    serverId: string,
    previous: AuthCredentials,
    recovered: AuthCredentials,
    admittedDepartures?: number,
): boolean {
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const record = homeCredentialRecords.get(scopeId);
    if (admittedDepartures !== undefined && (record?.departures ?? 0) !== admittedDepartures) return false;
    const alreadyObserved = Boolean(record && areCredentialsEqual(record.credentials, recovered));
    // A delayed read cannot supersede the winner of a later write.
    if (record && !alreadyObserved && !areCredentialsEqual(record.credentials, previous)) return false;
    // A storage read carries no exchange proof. Only a Home that already observed the
    // exact successor without leaving the admitted credential can prove a legacy exchange.
    if (!retainsHomeAccountCredential(previous, recovered)) return admittedDepartures !== undefined && alreadyObserved;
    if (areCredentialsEqual(previous, recovered)) return true;

    if (record) record.credentials = recovered;
    else homeCredentialRecords.set(scopeId, { credentials: recovered, departures: 0 });
    publishObservedHomeCredential(scopeId, recovered, { accountLeft: false }, previous);
    return true;
}

/** Bind recovery to the admitted Home credential or to a caller's explicit bearer. */
export function captureHomeCredentialRecovery(serverId: string, original: AuthCredentials | string, followCurrentCredential: boolean) {
    observeHomeCredentialMutations();
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const record = homeCredentialRecords.get(scopeId);
    const observed = record?.credentials;
    const originalBearer = typeof original === 'string' ? original : original.token;
    const credentials = typeof original !== 'string' ? original :
        observed?.token === originalBearer ? observed : null;
    if (!credentials) {
        // A bearer-only holder can recover its signed sign-in without adopting full Account custody.
        const admitted = !record || Boolean(observed && isSameAuthBearerSignIn(originalBearer, observed.token));
        const departures = record?.departures ?? 0;
        return {
            readCurrentCredentials: undefined,
            onRecoveredCredentials(recovered: AuthCredentials, issuedToken: string): boolean {
                return admitted && issuedToken === originalBearer
                    && (homeCredentialRecords.get(scopeId)?.departures ?? 0) === departures
                    && isSameAuthBearerSignIn(originalBearer, recovered.token);
            },
        };
    }
    const admittedDepartures = record && areCredentialsEqual(record.credentials, credentials) ? record.departures : undefined;
    const readCurrentCredentials = followCurrentCredential ? () => {
        if (admittedDepartures === undefined) return credentials;
        return record && record.departures === admittedDepartures ? record.credentials : null;
    } : undefined;
    return {
        readCurrentCredentials,
        onRecoveredCredentials(recovered: AuthCredentials, issuedToken: string): boolean {
            const previous = issuedToken === credentials.token ? credentials : readCurrentCredentials?.();
            if (previous?.token === issuedToken) {
                return publishRecoveredHomeCredential(scopeId, previous, recovered, admittedDepartures);
            }
            // A live read may have issued an intermediate bearer. Only use the
            // exact observed successor from its still-admitted sign-in.
            return admittedDepartures !== undefined && areCredentialsEqual(previous ?? null, recovered);
        },
    };
}

/** Bind a successful vault read, including confirmed absence, to its observed Home. */
export function admitHomeCredential(
    serverId: string,
    credentials: AuthCredentials | null,
    options?: Readonly<{ onlyIfUnseen: true }>,
): void {
    observeHomeCredentialMutations();
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const record = homeCredentialRecords.get(scopeId);
    if (!record) {
        if (credentials) homeCredentialRecords.set(scopeId, { credentials, departures: 0 });
        return;
    }
    // A prepared holder can initialize the observation; a newer observation, including sign-out, wins.
    if (options?.onlyIfUnseen) return;
    const previous = record.credentials;
    if (credentials ? areCredentialsEqual(previous, credentials) : previous === null) return;
    const accountLeft = recordHomeCredential(scopeId, credentials, null);
    // Another realm can commit a replacement or a same-sign-in renewal without notifying this App.
    publishObservedHomeCredential(scopeId, credentials, { accountLeft }, accountLeft ? undefined : previous ?? undefined);
}

/** Read the observation that advanced this Home after a vault read started, if any. */
export function captureHomeCredentialReadSuccessor(serverId: string) {
    observeHomeCredentialMutations();
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const before = homeCredentialRecords.get(scopeId);
    const previousCredentials = before?.credentials ?? null;
    const departures = before?.departures ?? 0;
    return () => {
        const current = homeCredentialRecords.get(scopeId);
        if (!current) return;
        const accountLeft = current.departures !== departures;
        const credentialChanged = previousCredentials
            ? !areCredentialsEqual(current.credentials, previousCredentials)
            : current.credentials !== null;
        if (accountLeft || credentialChanged) return { credentials: current.credentials, accountLeft };
    };
}

/** Undefined means this process has not observed a credential or a departure for this Home. */
export function readHomeCredentialObservation(serverId: string): AuthCredentials | null | undefined {
    observeHomeCredentialMutations();
    return homeCredentialRecords.get(resolveServerProfileScopeIdForIdentifier(serverId))?.credentials;
}

/** Project a prepared holder onto the exact sign-in still admitted for its Home. */
export function readObservedHomeCredential(serverId: string, prepared: AuthCredentials): AuthCredentials | null {
    const current = readHomeCredentialObservation(serverId);
    if (current === undefined) return prepared;
    return retainsHomeAccountCredential(prepared, current) ? current : null;
}

/** Whether credentials an operation was issued with still hold for this Home. A refreshed bearer does. */
export function isHomeCredentialCurrent(serverId: string, credentials: AuthCredentials): boolean {
    return readObservedHomeCredential(serverId, credentials) !== null;
}

/**
 * Account departures on this Home; a read addressed to no Home (the focused one) counts every Home's.
 * Capture before issuing a read whose cache key names no Account.
 */
export function readHomeAccountDepartures(serverId: string | null | undefined): number {
    observeHomeCredentialMutations();
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    return scopeId ? homeCredentialRecords.get(scopeId)?.departures ?? 0 : homeAccountDepartures;
}

export type { HomeCredentialMutationEvent };

export function subscribeHomeAccountChange(
    observer: HomeAccountChangeObserver,
    // Most projections consume exact planned entities. Catalogs may opt into
    // early revalidation without making every observer refetch on every wake.
    options?: Readonly<{
        /** 'recovery' hears unscoped blocked-cursor recovery, leaving ordinary changes to the feed. */
        includeCatchUpPending?: boolean | 'recovery';
        /** Declares Home demand and scopes delivery; omitted or empty observes every Home. */
        serverIds?: readonly string[];
        /** Retain the Machine roster with this exact Home's connection. */
        machineInventory?: true;
        /** Keep the Home's exact Session rows current for a mounted list. */
        sessionListRows?: true;
        /** Select exact source facts and recovery within the subscribed Homes. */
        usageSourcesMachineIds?: readonly string[];
        /** Exact Artifact kind hints selected by this reader; recovery and absent hints stay coarse. */
        artifactKinds?: readonly string[];
        /** This reader consumes personal Project row changes. */
        projectAccountRows?: true;
        /** The mounted reader consumes bodyless Session birth and deletion facts. */
        sessionRecordHistory?: true;
        /** The mounted reader consumes changes to retained Work Timeline history. */
        sessionWorkTimeline?: true;
        sessionAllowedActionChange?: true;
        /** This observer's primary-reconnect class; omitted means its data is covered by the changes catch-up. */
        reconnect?: HomeAccountReconnectClass;
    }>,
): () => void {
    const subscription = {
        includeCatchUpPending: options?.includeCatchUpPending ?? false,
        serverIds: (options?.serverIds ?? []).map(resolveServerProfileScopeIdForIdentifier).filter(Boolean),
        ...(options?.machineInventory ? { machineInventory: true as const } : {}),
        ...(options?.sessionListRows ? { sessionListRows: true as const } : {}),
        ...(options?.usageSourcesMachineIds !== undefined
            ? { usageSourcesMachineIds: [...new Set(options.usageSourcesMachineIds)] } : {}),
        ...(options?.artifactKinds !== undefined ? { artifactKinds: [...new Set(options.artifactKinds)] } : {}),
        ...(options?.reconnect !== undefined ? { reconnect: options.reconnect } : {}),
        ...(options?.projectAccountRows ? { projectAccountRows: true as const } : {}),
        ...(options?.sessionRecordHistory ? { sessionRecordHistory: true as const } : {}),
        ...(options?.sessionWorkTimeline ? { sessionWorkTimeline: true as const } : {}),
        ...(options?.sessionAllowedActionChange ? { sessionAllowedActionChange: true as const } : {}),
    };
    homeAccountChangeObservers.set(observer, subscription);
    if (subscription.serverIds.length > 0) {
        for (const listener of homeAccountChangeDemandListeners) listener();
    }
    return () => {
        if (homeAccountChangeObservers.get(observer) !== subscription) return;
        homeAccountChangeObservers.delete(observer);
        if (subscription.serverIds.length > 0) {
            for (const listener of homeAccountChangeDemandListeners) listener();
        }
    };
}

export function publishHomeAccountChange(
    serverId: string,
    entityIds?: readonly string[],
    details?: HomeAccountChangeDetails,
): void {
    publishHomeAccountChangeForRouting(serverId, entityIds, details);
}

/** Project existing owner socket rows to their live record-history readers. */
export function publishSessionRecordHistorySocketUpdate(serverId: string, accountId: string, body: UpdateBody): void {
    const change = body.t === 'new-session' && body.recordAssociationKey !== undefined
        ? { kind: 'created' as const, associationKey: body.recordAssociationKey, sessionId: body.id, createdAt: body.createdAt }
        : body.t === 'delete-session' ? { kind: 'deleted' as const, sessionId: body.sid } : null;
    if (change) publishSessionRecordHistoryChange(serverId, accountId, change, 'socket');

    const timelineId = readSessionWorkTimelineChangedSession(body);
    const allowedActionChange = readSessionAllowedActionChange(body);
    if (!timelineId && !allowedActionChange) return;
    for (const [observer, { serverIds, sessionWorkTimeline, sessionAllowedActionChange }] of homeAccountChangeObservers) {
        const timeline = sessionWorkTimeline && timelineId;
        const change = sessionAllowedActionChange && allowedActionChange;
        if ((!timeline && !change) || !serverIds.some(id => areServerProfileIdentifiersEquivalent(id, serverId))) continue;
        try {
            observer({ serverId, source: 'socket',
                ...(timeline ? { sessionWorkTimeline: { accountId, sessionId: timeline } } : {}),
                ...(change ? { sessionAllowedActionChange: { accountId, ...change } } : {}),
            });
        } catch (error) {
            log.log(`[home-account-change] Session history observer failed reason=${error instanceof Error ? error.name : typeof error}`);
        }
    }
}

function readSessionAllowedActionChange(body: UpdateBody): Readonly<{ sessionId: string; kind: 'message' | 'access' }> | null {
    switch (body.t) {
        case 'new-message':
        case 'message-updated':
            return body.message.messageRole === 'event' && isSessionAllowedActionEventLocalId(body.message.localId ?? null)
                ? { sessionId: body.sid, kind: 'message' } : null;
        case 'session-shared':
        case 'session-share-updated':
        case 'session-share-revoked':
            return { sessionId: body.sessionId, kind: 'access' };
        case 'delete-session':
            return { sessionId: body.sid, kind: 'access' };
        default:
            return null;
    }
}

function readSessionWorkTimelineChangedSession(body: UpdateBody): string | null {
    switch (body.t) {
        case 'update-session':
            return body.archivedAt !== undefined || (body.latestTurnStatus != null
                && TurnTerminalStatusV1Schema.safeParse(body.latestTurnStatus).success) ? body.id : null;
        case 'new-message':
            return body.message.messageRole === 'user' && body.message.sidechainId == null ? body.sid : null;
        case 'session-shared':
        case 'session-share-updated':
        case 'session-share-revoked':
            return body.sessionId;
        case 'delete-session':
            return body.sid;
        default:
            return null;
    }
}

/** Deliver a Session history fact already admitted by the socket or Account changes applier. */
export function publishSessionRecordHistoryChange(
    serverId: string,
    accountId: string,
    change: NonNullable<HomeAccountChangeEvent['sessionRecordHistory']>['change'],
    source?: 'socket',
): void {
    for (const [observer, { serverIds, sessionRecordHistory }] of homeAccountChangeObservers) {
        if (!sessionRecordHistory || !serverIds.some(id => areServerProfileIdentifiersEquivalent(id, serverId))) continue;
        try {
            observer({ serverId, ...(source ? { source } : {}), sessionRecordHistory: { accountId, change } });
        } catch (error) {
            log.log(`[home-account-change] Record Session history observer failed reason=${error instanceof Error ? error.name : typeof error}`);
        }
    }
}

export type HomeAccountChangeWake = Extract<UpdateBody, { t: 'account-change' | 'account-settings-changed' }>;

function readDeploymentReceiptCompletions(entityIds: readonly string[] | undefined): readonly HomeDeploymentReceiptCompletion[] | undefined {
    const completions = entityIds?.flatMap(entityId => {
        const receipt = readDeploymentReceiptCompletionWakeV1(entityId);
        return receipt?.completion ? [{ ...receipt, completion: receipt.completion }] : [];
    });
    if (!entityIds || !completions?.length) return undefined;

    // The outcome and exact Source address are companions from the same transaction.
    const sourcesByReceipt = new Map<string, string>();
    for (const entityId of entityIds) {
        const address = readDeploymentAccountChangeV1({ kind: 'account', entityId });
        if (address?.deploymentId && address.projectSourceId) {
            sourcesByReceipt.set(JSON.stringify([address.environmentId, address.deploymentId]), address.projectSourceId);
        }
    }
    const receipts = completions.flatMap(receipt => {
        const projectSourceId = sourcesByReceipt.get(JSON.stringify([receipt.environmentId, receipt.deploymentId]));
        return projectSourceId === undefined ? [] : [{ ...receipt, projectSourceId }];
    });
    return receipts.length === 0 ? undefined : Object.freeze(receipts);
}

function buildAccountSettingsChangeDetails(
    settingsVersion: number,
    changedAccountSettingsKeys?: readonly string[],
): HomeAccountChangeDetails {
    const planned = planSyncActionsFromChanges([{ kind: 'account', entityId: 'self', cursor: 0, changedAt: 0,
        hint: { settingsVersion } }]);
    return {
        changeKinds: ['account'],
        sessionSystemRecords: [],
        sessionReadinessChanges: plannedSessionReadinessChanges(planned),
        sessionListQueryAffects: plannedChangesAffectSessionListQuery(planned),
        accountSettingsAffects: planned.invalidate.settings,
        settingsDocumentChange: 'only',
        ...(changedAccountSettingsKeys !== undefined ? { changedAccountSettingsKeys } : {}),
        machineResourcesAffect: plannedChangesAffectMachineResources(planned),
        teamSharedResourcesAffect: plannedChangesAffectTeamSharedResources(planned),
        managedMachineInventoryAffect: plannedChangesAffectManagedMachineInventory(planned),
        profileCatalogAffects: plannedChangesAffectProfileCatalog(planned, undefined, changedAccountSettingsKeys),
        publicProfileAffects: planned.invalidate.publicProfile,
        connectedAccountProfileAffects: planned.connectedAccountProfileAffects === true,
        usageQueryAffects: plannedChangesAffectUsageQuery(planned),
        usageAccountingAffects: plannedChangesAffectUsageAccounting(planned),
        workflowTriggersAffect: plannedChangesAffectWorkflowTriggers(planned, undefined, changedAccountSettingsKeys),
        workflowDefinitionsAffect: plannedChangesAffectWorkflowDefinitions(planned),
        workflowPluginSourcesAffect: plannedChangesAffectWorkflowPluginSources(planned, undefined, changedAccountSettingsKeys),
        automationRunsAffect: plannedChangesAffectAutomationRuns(planned),
        workflowSectionChanges: planned.workflowSectionChanges,
        sessionFollowSourceIds: plannedSessionFollowSourceIds(planned),
        reviewCommentChanges: plannedReviewCommentChanges(planned),
    };
}

/**
 * Publish a contiguous self-contained socket Account Settings document update whose cursor was
 * checkpointed directly without a redundant `/v2/changes` read.
 */
export function publishConsumedAccountSettingsChange(
    serverId: string,
    settingsVersion: number,
    options?: Readonly<{ changedAccountSettingsKeys?: readonly string[] }>,
): HomeAccountChangeEvent {
    return publishHomeAccountChangeForRouting(serverId, [], {
        feedPageConsumed: true,
        entityRevisions: {},
        ...buildAccountSettingsChangeDetails(settingsVersion, options?.changedAccountSettingsKeys),
    });
}

function readProjectSourcePushedChangesPage(
    wake: HomeAccountChangeWake,
): PushedAccountChangesPageV1 | undefined {
    return wake.t === 'account-change' && isProjectSourceRowOnlyWakeV1(wake.entityIds)
        ? readPushedAccountChangesPageV1(wake) ?? undefined
        : undefined;
}

export function readPushedChangesPageForAccountCatchUp(wake: HomeAccountChangeWake): PushedAccountChangesPageV1 | undefined {
    if (wake.t !== 'account-change' || !wake.rows) return;
    const { rows } = wake;
    if (isProjectSourceRowOnlyWakeV1(wake.entityIds)) return rows;
    if (rows.page.changes.length && rows.page.changes.every(row =>
        row.kind === 'account' && readSessionDraftAccountChangeEntityIdV2(row.entityId) !== null)) return rows;
}

export function projectContiguousPushedAccountChangesPage(
    pushed: PushedAccountChangesPageV1, cursor: number,
): ReturnType<typeof projectPushedChangesPageAt> {
    const projected = projectPushedChangesPageAt(pushed, cursor);
    // A socket requesting Account rows may omit other change kinds.
    return projected && projected.page.changes.length === projected.page.nextCursor - cursor
        && projected.page.changes.every((row, index) => row.cursor === cursor + index + 1)
        ? projected : null;
}

function readSecondarySourceWakePlan(wake: HomeAccountChangeWake, cursor: number): PlannedChangeActions | undefined {
    if (wake.t !== 'account-change' || wake.changeKinds?.length !== 1 || wake.changeKinds[0] !== 'account') return;
    const pushed = readProjectSourcePushedChangesPage(wake);
    if (!pushed || pushed.page.nextCursor !== cursor) return;
    const projected = projectContiguousPushedAccountChangesPage(pushed, pushed.after);
    if (!projected || projected.full || !projected.page.changes.every(row =>
        row.kind === 'account' && isProjectSourceAccountChangeEntityIdV1(row.entityId))) return;
    const plan = planSyncActionsFromChanges(projected.page.changes);
    if (plan.projectSourceChanges && !plan.projectSourceChanges.needsRefresh) return plan;
}

function planMixedRunWake(changeKinds: readonly string[] | undefined, entityIds: readonly string[] | undefined): PlannedChangeActions | undefined {
    if (changeKinds?.length !== 2 || !changeKinds.includes('account') || !changeKinds.includes('automation') || !entityIds?.length) return;
    const rows: ChangeEntry[] = [];
    for (const entityId of entityIds) {
        const kind = readWorkflowRunAccountChangeRunId(entityId) ? 'account'
            : readAutomationRunSummaryAutomationIdV1(entityId) ? 'automation' : undefined;
        if (!kind) return;
        rows.push({ kind, entityId, cursor: 0, changedAt: 0 });
    }
    if (rows.some(row => row.kind === 'account') && rows.some(row => row.kind === 'automation')) {
        return planSyncActionsFromChanges(rows);
    }
}

/** Both Home ingress paths retain producer facts without claiming feed materialization. */
export function publishHomeAccountChangeWake(
    serverId: string,
    wake: HomeAccountChangeWake,
    source: 'socket' | 'catch-up-pending',
    isSessionListMember?: (sessionId: string) => boolean,
    routing?: Readonly<Pick<UpdateContainer, 'discussionSettingsChangedIds' | 'discussionAppend' | 'teamSharedResourcesAffect' | 'managedMachineChanges' | 'teamIds' | 'deploymentSavedCheckEnvironmentIds'>>,
    options?: Readonly<{
        changedAccountSettingsKeys?: readonly string[];
        socketAccountChange?: Readonly<{ accountId: string; cursor: number }>;
    }>,
): HomeAccountChangeEvent {
    if (wake.t === 'account-change') {
        // A secondary Home applies a self-contained change to its held rows without
        // owning the durable cursor. Gaps and incomplete hints keep the normal wake.
        const recipient = source === 'socket' ? options?.socketAccountChange : undefined;
        const sourcePlan = recipient ? readSecondarySourceWakePlan(wake, recipient.cursor) : undefined;
        const sourceChanges = recipient && sourcePlan?.projectSourceChanges
            ? { accountId: recipient.accountId, rows: sourcePlan.projectSourceChanges.rows }
            : undefined;
        // The focused Home reads durable changes. A named secondary wake already has the address.
        const quotaOnly = source === 'socket'
            && wake.changeKinds?.length === 1 && wake.changeKinds[0] === 'account'
            && wake.entityIds?.every(isProviderAccountUsageChangeEntityIdV1);
        const recordIds = quotaOnly ? wake.entityIds?.flatMap(entityId => {
            const id = readProviderAccountUsageChangeRecordIdV1(entityId);
            return id === null ? [] : [id];
        }) : undefined;
        // Even a content-free focused push has a feed page to consume.
        // Reserve an unaddressed catch-up publication for cursor recovery.
        const entityIds = source === 'catch-up-pending' ? wake.entityIds ?? [] : wake.entityIds;
        const managedMachineChanges = source === 'socket' ? routing?.managedMachineChanges : undefined;
        return publishHomeAccountChangeForRouting(serverId, entityIds, {
            ...(managedMachineChanges === true ? { managedMachineInventoryAffect: true }
                : managedMachineChanges?.length ? { managedMachineChangedIds: managedMachineChanges }
                    : managedMachineChanges ? { managedMachineInventoryAffect: false } : {}),
            teamIds: routing?.teamIds,
            deploymentSavedCheckEnvironmentIds: routing?.deploymentSavedCheckEnvironmentIds,
            source, changeKinds: wake.changeKinds, artifactKinds: wake.artifactKinds, sessionSystemRecords: wake.sessionSystemRecords,
            ...(sourceChanges ? { sourceChanges } : {}),
            deploymentReceiptCompletions: wake.changeKinds?.includes('account') ? readDeploymentReceiptCompletions(wake.entityIds) : undefined,
            ...(source === 'socket' && routing?.discussionSettingsChangedIds ? {
                discussionSettingsChangedIds: routing.discussionSettingsChangedIds,
            } : {}),
            ...(source === 'socket' && routing?.discussionAppend ? { discussionAppend: routing.discussionAppend } : {}),
            ...(routing?.teamSharedResourcesAffect === false && wake.changeKinds?.length === 1
                && wake.changeKinds[0] === 'session' ? { teamSharedResourcesAffect: false } : {}),
            ...(recordIds?.length ? { providerAccountUsageRecordIds: recordIds } : {}),
        }, isSessionListMember, sourcePlan);
    }
    // This synthetic row routes an admitted socket fact through the incumbent
    // planner only. It advances no cursor and is never checkpoint evidence.
    return publishHomeAccountChangeForRouting(serverId, [], {
        source,
        ...buildAccountSettingsChangeDetails(wake.settingsVersion, options?.changedAccountSettingsKeys),
    });
}

/** Secondary-Home routing consumes the same admitted event sent to observers. */
export function publishHomeAccountChangeForRouting(
    serverId: string,
    entityIds?: readonly string[],
    details?: HomeAccountChangeDetails,
    isSessionListMember?: (sessionId: string) => boolean,
    admittedAccountWakePlan?: PlannedChangeActions,
): HomeAccountChangeEvent {
    // Advance before any consumer can synchronously start its refresh. An adapter
    // listener would depend on insertion order and could join a pre-wake read.
    // A first connect changes nothing a read in flight could have missed.
    if (!details?.firstConnect) invalidateHomeAccountReadJoins(serverId);
    // Admit routing once for every observer. Legacy, unknown and unqualified Account wakes
    // cannot narrow relevance before the detailed feed supplies its decisions.
    const rawKinds = details?.changeKinds;
    const unknownKinds = rawKinds !== undefined && (rawKinds.length === 0
        || rawKinds.some(kind => !ChangeKindSchema.safeParse(kind).success));
    const advisory = details?.source !== undefined;
    const disclosureOnly = rawKinds?.length === 1 && rawKinds[0] === 'account'
        && entityIds !== undefined && entityIds.length > 0
        && entityIds.every(id => readSavedSecretDisclosureActivityEntityIdV1(id) !== null);
    const discussionAffects = details?.discussionAffects ?? (rawKinds?.includes('discussion') ? true : undefined);
    // Only a single-kind Account delivery pairs every id with its kind. A
    // Project row's address is sufficient for routing. Its durable hint is
    // still required before the feed can read the row or checkpoint it.
    const accountEntityIds = rawKinds?.length && rawKinds.every(kind => kind === 'account')
        && entityIds?.length ? entityIds : undefined;
    const otherAccountEntityIds = accountEntityIds?.filter(id => parseProjectAccountRowPhysicalKeyV1(id) === null);
    const projectAccountRowsOnly = otherAccountEntityIds?.length === 0 && !details?.settingsDocumentChange
        && details?.source !== 'connected' && details?.source !== 'snapshot';
    const accountWakePlan = admittedAccountWakePlan ?? (
        details?.source === 'catch-up-pending' || details?.source === 'socket'
            ? otherAccountEntityIds
                ? planSyncActionsFromChanges(otherAccountEntityIds.map(entityId => ({ kind: 'account', entityId, cursor: 0, changedAt: 0 })),
                    details.source === 'socket' && details.managedMachineInventoryAffect === undefined && details.managedMachineChangedIds === undefined
                        ? { legacyAccountWake: true } : undefined)
                : planMixedRunWake(rawKinds, entityIds) ?? null
            : null);
    // An addressed Account row uses the planner's recovery for the projections
    // it can affect. Session and Account access changes keep the broad wake.
    const accountSessionListUnaffected = accountWakePlan !== null
        && accountWakePlan.unsupportedChanges.length === 0
        && plannedChangesAffectSessionListQuery(accountWakePlan) === false;
    const scopedAccountPlan = accountSessionListUnaffected ? accountWakePlan : null;
    // Known non-Account domains can exclude unrelated catalogs by kind. Reuse
    // the planner with conservative missing hints rather than widening every
    // Session publication into a Profile/Settings/Workflow refresh.
    const kindWakePlan = (details?.source === 'catch-up-pending' || details?.source === 'socket')
        && !unknownKinds && rawKinds?.length === 1 && rawKinds[0] !== 'account' && entityIds?.length
        // An Artifact wake's kind hints cover all of its ids; each id carries them as a feed row would.
        ? planSyncActionsFromHomeWake(entityIds.map(entityId => ({ kind: rawKinds[0]!, entityId, cursor: 0, changedAt: 0,
            ...(rawKinds[0] === 'artifact' && details?.artifactKinds !== undefined ? { hint: { artifactKinds: [...details.artifactKinds] } } : {}) })), details?.sessionSystemRecords?.length === 0, isSessionListMember) : null;
    const routingPlan = scopedAccountPlan ?? (kindWakePlan?.unsupportedChanges.length === 0 ? kindWakePlan : null);
    const readinessWakePlan = accountWakePlan ?? kindWakePlan;
    const publicProfileAffects = details?.source === 'connected' || details?.source === 'snapshot'
        || (details?.publicProfileAffects ?? (unknownKinds || rawKinds === undefined
            || (rawKinds.includes('account') && (!accountWakePlan || accountWakePlan.invalidate.publicProfile))));
    const sessionListQueryAffects = details?.sessionListQueryAffects
        ?? (accountSessionListUnaffected ? false : routingPlan ? plannedChangesAffectSessionListQuery(routingPlan) : undefined);
    const profileCatalogAffects = details?.profileCatalogAffects
        ?? (routingPlan ? plannedChangesAffectProfileCatalog(routingPlan) : undefined);
    const accountSettingsAffects = details?.accountSettingsAffects ?? routingPlan?.invalidate.settings;
    const usageQueryAffects = details?.usageQueryAffects
        ?? (routingPlan ? plannedChangesAffectUsageQuery(routingPlan) : undefined);
    // Accounting relevance does not require record materialization: an Account
    // wake can name private records without carrying their detailed feed hints.
    const accountingPlan = accountWakePlan ?? routingPlan;
    const usageAccountingAffects = details?.usageAccountingAffects
        ?? (accountingPlan ? plannedChangesAffectUsageAccounting(accountingPlan) : undefined);
    const workflowTriggersAffect = details?.workflowTriggersAffect
        ?? (routingPlan ? plannedChangesAffectWorkflowTriggers(routingPlan) : undefined);
    const workflowDefinitionsAffect = details?.workflowDefinitionsAffect
        ?? (routingPlan ? plannedChangesAffectWorkflowDefinitions(routingPlan) : undefined);
    const workflowPluginSourcesAffect = details?.workflowPluginSourcesAffect
        ?? (routingPlan ? plannedChangesAffectWorkflowPluginSources(routingPlan) : undefined);
    const automationRunsAffect = details?.automationRunsAffect
        ?? (routingPlan ? plannedChangesAffectAutomationRuns(routingPlan) : undefined);
    const workflowDefinitionAutomationIds = details?.workflowDefinitionsAffect !== undefined ? details.workflowDefinitionAutomationIds
        : routingPlan ? plannedWorkflowDefinitionAutomationIds(routingPlan) : undefined;
    // Explicit record routing is produced only when no unknown Account fact
    // joined this wake. Retain its Session ids too: legacy workflow readers on
    // a secondary Home have no detailed feed cursor to recover a mixed wake.
    const isUnscopedCatchUpRecovery = details?.source === 'catch-up-pending'
        && entityIds === undefined && rawKinds === undefined;
    // Bounded mixed ['artifact', 'account'] wakes for targeted deployment
    // receipt/environment/activity updates retain their exact kinds and
    // entityIds so each subscriber scopes itself instead of triggering
    // unrelated coarse refreshes. Any account-wide entityId ('self', 'teams',
    // 'linked-identities', etc.) or non-artifact kind (e.g. 'session', 'share')
    // stays coarse so syncEngine and workflowRunListInvalidation recover fully.
    const isAccountWideEntityId = (id: string): boolean =>
        isAccountCurrentnessEntityIdV1(id)
        || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
        || id === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1
        || id === 'public-profile'
        || id === 'connected-services'
        || id === 'connected-services-source'
        || id.startsWith('connected-service:')
        || id.startsWith('connected-service-source:');
    const mixedKnownAccountWake = !unknownKinds
        && rawKinds !== undefined && rawKinds.length === 2
        && rawKinds.includes('account') && rawKinds.includes('artifact')
        && entityIds !== undefined && entityIds.length > 0
        && entityIds.some(id => readDeploymentAccountChangeV1({ kind: 'account', entityId: id }) !== null)
        && !entityIds.some(isAccountWideEntityId);
    const coarse = unknownKinds || (advisory && (rawKinds === undefined
        || (rawKinds.includes('account') && details?.sessionSystemRecords === undefined && !disclosureOnly && !scopedAccountPlan && !mixedKnownAccountWake)));
    // Metadata owns two addressed rows and their legacy Settings source. Even
    // when other readers need coarse recovery, an addressed socket wake can
    // exclude both sources. Unknown keys and Account admission remain observable.
    const excludesConnectedMetadata = coarse && details?.source === 'socket'
        && !unknownKinds && rawKinds !== undefined && !rawKinds.includes('kv')
        && entityIds !== undefined && entityIds.length > 0 && !details.settingsDocumentChange
        && !entityIds.some(id => isAccountCurrentnessEntityIdV1(id) || isConnectedMetadataAccountRow(id));
    const changeKinds = coarse ? undefined : rawKinds;
    const admittedIds = coarse || (advisory && entityIds?.length === 0 && !details?.settingsDocumentChange)
        ? undefined : entityIds;
    // Pair identities once at publication; consumers use these typed routing facts.
    const sessionReadinessChanges = details?.source === 'connected' || details?.source === 'snapshot'
        ? 'all' : details?.sessionReadinessChanges ?? (unknownKinds ? 'all' : readinessWakePlan
            ? plannedSessionReadinessChanges(readinessWakePlan) : planSessionReadinessWake(rawKinds, entityIds));
    // A focused Home's Artifact notification precedes the classified feed page
    // that decides which Artifact-kind readers need to refresh.
    const artifactChangeAwaitingFeed = isArtifactWakeAwaitingClassifiedFeed({
        source: details?.source,
        changesCatchUp: details?.changesCatchUp,
        changeKinds: rawKinds,
    });
    const definitionsAffect = details?.source === 'connected' || details?.source === 'snapshot'
        || (!disclosureOnly && !artifactChangeAwaitingFeed && (coarse
            || (workflowDefinitionsAffect ?? accountChangeKindsAffectWorkflowDefinitions(changeKinds))));
    const managedMachineChangedIds = details?.source !== 'connected' && details?.source !== 'snapshot' && !unknownKinds
        && details?.managedMachineChangedIds !== undefined ? new Set(details.managedMachineChangedIds) : undefined;
    const managedMachineRowsOnly = managedMachineChangedIds?.size && rawKinds?.length && rawKinds.every(kind => kind === 'account')
        && entityIds?.length && entityIds.every(id => managedMachineChangedIds.has(id));
    const connectedAccountProfileAffects = details?.source === 'connected' || details?.source === 'snapshot'
        || unknownKinds || (details?.connectedAccountProfileAffects ?? (!managedMachineRowsOnly && (accountWakePlan
            ? accountWakePlan.connectedAccountProfileAffects === true
            : rawKinds?.includes('account') !== false)));
    const sessionFollowSourceIds = details?.sessionFollowSourceIds ?? (routingPlan ? plannedSessionFollowSourceIds(routingPlan) : undefined);
    const sessionFolderChanges = accountWakePlan?.workflowSectionChanges === 'all'
        ? 'all' as const
        : accountWakePlan?.invalidate.sessionFolderAssignments
            ? (accountWakePlan.sessionFolderAssignmentSessionIds.length > 0
                ? Object.freeze([...accountWakePlan.sessionFolderAssignmentSessionIds]) : 'all' as const)
            : undefined;
    const event = Object.freeze({
        serverId,
        publicProfileAffects,
        connectedAccountProfileAffects,
        ...(excludesConnectedMetadata ? { connectedMetadataAffects: false as const } : {}),
        sessionReadinessChanges: sessionReadinessChanges === 'all' ? 'all' as const : Object.freeze({
            sessionIds: Object.freeze([...sessionReadinessChanges.sessionIds]),
            machineIds: Object.freeze([...sessionReadinessChanges.machineIds]),
        }),
        ...(details?.source ? { source: details.source } : {}),
        ...(details?.source === 'connected' && details.socketAccountId ? { socketAccountId: details.socketAccountId } : {}),
        ...((details?.source === 'connected' || details?.source === 'socket') && details.changesCatchUp
            ? { changesCatchUp: true as const } : {}),
        ...(details?.source === 'connected' && details.changesCatchUp && details.firstConnect
            ? { firstConnect: true as const } : {}),
        ...(details?.source === 'socket' && rawKinds?.includes('account')
            && entityIds?.includes(SESSION_ORGANIZATION_ROW_CHANGE_ENTITY_IDS.attentionStandings)
            ? { sessionAttentionStandingsChanged: true as const } : {}),
        ...(admittedIds ? { entityIds: Object.freeze([...new Set(admittedIds)]) } : {}),
        teamIds: admittedIds !== undefined ? details?.teamIds : undefined,
        deploymentSavedCheckEnvironmentIds: admittedIds !== undefined ? details?.deploymentSavedCheckEnvironmentIds : undefined,
        webhookPluginChanges: readWebhookPluginChanges(admittedIds, changeKinds),
        ...(details?.deploymentReceiptCompletions ? { deploymentReceiptCompletions: details.deploymentReceiptCompletions } : {}),
        ...(sessionFollowSourceIds ? { sessionFollowSourceIds: Object.freeze([...sessionFollowSourceIds]) } : {}),
        ...(admittedIds?.length && changeKinds?.includes('artifact')
            ? { changedWorkflowDefinitionIds: Object.freeze([...new Set(admittedIds)]
                .filter(id => readDeploymentAccountChangeV1({ kind: 'account', entityId: id }) === null
                    && WorkflowDefinitionIdV1Schema.safeParse(id).success)) } : {}),
        ...(sessionFolderChanges ? { sessionFolderChanges } : {}),
        workflowSectionChanges: details?.workflowSectionChanges ?? accountWakePlan?.workflowSectionChanges,
        ...(details?.feedPageConsumed ? { feedPageConsumed: true as const } : {}),
        ...(details?.sourceChanges ? { sourceChanges: details.sourceChanges } : {}),
        ...(details?.entityRevisions ? { entityRevisions: Object.freeze({ ...details.entityRevisions }) } : {}),
        ...(details?.reviewCommentChanges !== undefined
            ? { reviewCommentChanges: Object.freeze([...details.reviewCommentChanges]) } : {}),
        ...(details?.reviewChangeScopes !== undefined
            ? { reviewChangeScopes: Object.freeze([...details.reviewChangeScopes]) } : {}),
        ...(details?.workflowRunsMaterialized ? { workflowRunsMaterialized: true as const } : {}),
        ...(!coarse && details?.workflowRunChanges ? { workflowRunChanges: details.workflowRunChanges } : {}),
        ...(details?.savedSecretResourcesRefreshStarted ? { savedSecretResourcesRefreshStarted: true as const } : {}),
        ...(changeKinds ? { changeKinds: Object.freeze([...new Set(changeKinds)]) } : {}),
        ...(!coarse && details?.artifactKinds !== undefined
            ? { artifactKinds: Object.freeze([...details.artifactKinds]) } : {}),
        ...(details?.resourceSpaceMembershipSpaceIds !== undefined
            ? { resourceSpaceMembershipSpaceIds: Object.freeze([...details.resourceSpaceMembershipSpaceIds]) } : {}),
        ...(details?.sessionAccessAffects === false ? { sessionAccessAffects: false as const } : {}),
        ...(details?.sessionSystemRecords !== undefined
            ? { sessionSystemRecords: Object.freeze([...details.sessionSystemRecords]) } : {}),
        ...((!coarse || accountSessionListUnaffected) && sessionListQueryAffects !== undefined
            ? { sessionListQueryAffects }
            : {}),
        ...(!coarse && routingPlan?.sessionRowRefreshIds.length
            ? { sessionRowRefreshIds: Object.freeze([...routingPlan.sessionRowRefreshIds]) } : {}),
        ...(!coarse && sessionListQueryAffects === 'structural' && details?.sessionListRowFacets
            ? { sessionListRowFacets: Object.freeze({ ...details.sessionListRowFacets }) }
            : {}),
        ...(disclosureOnly ? { profileCatalogAffects: false } : !coarse && profileCatalogAffects !== undefined ? { profileCatalogAffects } : {}),
        accountSettingsAffects: !disclosureOnly && (coarse || (accountSettingsAffects ?? (changeKinds === undefined
            || changeKinds.includes('account')))),
        machineResourcesAffect: details?.source === 'connected' || details?.source === 'snapshot'
            || (details?.machineResourcesAffect ?? accountChangeKindsAffectMachineResources(rawKinds, entityIds)),
        teamSharedResourcesAffect: details?.source === 'connected' || details?.source === 'snapshot'
            || (details?.teamSharedResourcesAffect ?? (readinessWakePlan
                ? plannedChangesAffectTeamSharedResources(readinessWakePlan) : true)),
        managedMachineInventoryAffect: details?.source === 'connected' || details?.source === 'snapshot'
            || (managedMachineChangedIds ? managedMachineChangedIds.size > 0
                : details?.managedMachineInventoryAffect ?? (details?.machineResourcesAffect === false ? false
                    : readinessWakePlan ? plannedChangesAffectManagedMachineInventory(readinessWakePlan)
                        : accountChangeKindsAffectManagedMachineInventory(rawKinds, entityIds))),
        ...(managedMachineChangedIds ? { managedMachineChangedIds: Object.freeze([...managedMachineChangedIds]) } : {}),
        ...(managedMachineRowsOnly ? { managedMachineRowsOnly: true as const } : {}),
        ...(details?.discussionSettingsChangedIds
            ? { discussionSettingsChangedIds: Object.freeze([...details.discussionSettingsChangedIds]) } : {}),
        ...(details?.discussionAppend ? { discussionAppend: Object.freeze({ ...details.discussionAppend }) } : {}),
        ...(discussionAffects !== undefined ? { discussionAffects } : {}),
        ...(details?.savedSecretCatalogAffects !== undefined ? { savedSecretCatalogAffects: details.savedSecretCatalogAffects } : {}),
        ...(!coarse && details?.settingsDocumentChange ? { settingsDocumentChange: details.settingsDocumentChange } : {}),
        ...(!coarse && details?.changedAccountSettingsKeys !== undefined
            ? { changedAccountSettingsKeys: Object.freeze([...details.changedAccountSettingsKeys]) } : {}),
        ...(!coarse && usageQueryAffects !== undefined ? { usageQueryAffects } : {}),
        ...(!coarse && details?.providerAccountUsageRecordIds !== undefined
            ? { providerAccountUsageRecordIds: Object.freeze([...details.providerAccountUsageRecordIds]) } : {}),
        ...(!coarse && details?.providerAccountUsageBindingServiceKeys?.length
            ? { providerAccountUsageBindingServiceKeys: Object.freeze([...details.providerAccountUsageBindingServiceKeys]) } : {}),
        ...(!coarse && details?.providerAccountUsageDayChange !== undefined
            ? { providerAccountUsageDayChange: details.providerAccountUsageDayChange } : {}),
        ...(usageAccountingAffects !== undefined ? { usageAccountingAffects } : {}),
        ...(details?.usageAccountingChange !== undefined
            ? { usageAccountingChange: Object.freeze({ ...details.usageAccountingChange }) } : {}),
        ...(details?.usageSourcesMachineIds !== undefined
            ? { usageSourcesMachineIds: Object.freeze([...new Set(details.usageSourcesMachineIds)]) } : {}),
        workflowTriggersAffect: !disclosureOnly && !artifactChangeAwaitingFeed && (details?.source === 'connected' || coarse
            || (workflowTriggersAffect ?? accountChangeKindsAffectWorkflowTriggers(changeKinds))),
        workflowDefinitionsAffect: definitionsAffect,
        // Saved definitions carry their plugin sources; a Machine row can change only the sources.
        workflowPluginSourcesAffect: definitionsAffect || (!disclosureOnly && !artifactChangeAwaitingFeed
            && (workflowPluginSourcesAffect ?? accountChangeKindsAffectWorkflowPluginSources(changeKinds))),
        ...(!coarse && automationRunsAffect !== undefined ? { automationRunsAffect } : {}),
        ...(definitionsAffect && !coarse && details?.source !== 'connected' && details?.source !== 'snapshot'
            && workflowDefinitionAutomationIds?.length
            ? { workflowDefinitionAutomationIds: Object.freeze([...new Set(workflowDefinitionAutomationIds)]) } : {}),
        ...(details?.deletedWorkflowDefinitionIds ? { deletedWorkflowDefinitionIds: Object.freeze([...new Set(details.deletedWorkflowDefinitionIds)]) } : {}),
        ...(details?.deletedArtifactTitles ? { deletedArtifactTitles: Object.freeze({ ...details.deletedArtifactTitles }) } : {}),
    });
    for (const [observer, { includeCatchUpPending, serverIds, usageSourcesMachineIds, reconnect, artifactKinds, projectAccountRows }] of [...homeAccountChangeObservers]) {
        if (projectAccountRowsOnly && !projectAccountRows) continue;
        if (serverIds.length > 0 && !serverIds.some(serverId => areServerProfileIdentifiersEquivalent(serverId, event.serverId))) continue;
        if (event.source === 'catch-up-pending' && !includeCatchUpPending) continue;
        if (includeCatchUpPending === 'recovery' && ((event.source === 'catch-up-pending' && !isUnscopedCatchUpRecovery)
            || (event.source === 'socket' && event.changesCatchUp === true))) continue;
        if (artifactKinds !== undefined && !homeAccountChangeAffectsArtifactKinds(event, artifactKinds)) continue;
        if (usageSourcesMachineIds !== undefined) {
            if (event.source !== 'connected' && event.source !== 'snapshot'
                && !event.usageSourcesMachineIds?.some(machineId => usageSourcesMachineIds.includes(machineId))) continue;
        }
        try {
            if (!hearsHomeAccountChange(event, reconnect)) continue;
            observer(event);
        } catch (error) {
            // One observer cannot suppress the wake for its siblings or for
            // this owner's own session-cache refresh, but its failure is visible.
            log.log(`[home-account-change] Account change observer failed reason=${error instanceof Error ? error.name : typeof error}`);
        }
    }
    return event;
}
