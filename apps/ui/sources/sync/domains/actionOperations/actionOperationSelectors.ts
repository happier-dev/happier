import { isMachineSetupCombinedActionIdV1, isMachineSetupOperationActionIdV1, MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, SESSION_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { readActionOperationInterventionV1, readActionOperationTaskQuestionV1, type ActionOperationSudoQuestionV1,
    type ActionOperationTaskQuestionV1 } from '@happier-dev/protocol/actions/operations/taskQuestionV1';
import { inputOptionValueKey } from '@happier-dev/protocol/inputs';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { MachineSetupApplyResultV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupOperationV1';
import { areServerProfileIdentifiersEquivalent } from '../server/serverProfiles';

import { isActionOperationTerminal, resolveActionOperationObservation, type ActionOperationObservation, type ActionOperationStoreSnapshot } from './actionOperationStore';
import { managedMachineReceiptKeys } from './managedMachineReceipts';
import { isManagedMachineBootstrapIncomplete, isManagedMachineRetentionWaitOperation, managedMachineOperationMatchesResource } from './managedMachineOperation';
import {
    actionOperationAddressKey,
    actionOperationMachineAddressKey,
    actionOperationRequestAddressKey,
    actionOperationSessionAddressKey,
    normalizeActionOperationServerId,
    type ActionOperationAddress,
    type ActionOperationSessionAddress,
    type ActionOperationProjectWorkspaceQuery,
    type ActionOperationProjectSourceQuery,
    type ActionOperationProjectScriptQuery,
    type ActionOperationManagedMachineQuery,
    type ActionOperationMachineSetupRunQuery,
    type ActionOperationMachineSetupQuery,
    type ActionOperationProjectServicesQuery,
    type QualifiedActionOperation,
} from './qualifiedActionOperation';

export type ActionOperationProjection = Readonly<{
    serverId: string;
    snapshot: ActionOperationSnapshotV1;
    observation: ActionOperationObservation;
    isUnavailableProjection: boolean;
    snapshotComplete?: true;
    followUpAttention?: string | null;
    agentIsolationRecovery?: QualifiedActionOperation['agentIsolationRecovery'];
}>;

/** The combined root publishes the Run link in its accepted result, before native effects settle. */
export function readCombinedMachineSetupRunId(snapshot: ActionOperationSnapshotV1 | undefined): string | undefined {
    if (!snapshot || !isMachineSetupCombinedActionIdV1(snapshot.actionId)) return undefined;
    const receipt = MachineSetupApplyResultV1Schema.safeParse(snapshot.result);
    return receipt.success ? receipt.data.runId : undefined;
}

export type InboxActionOperationReason = 'failed' | 'status_unavailable' | 'setup_needs_attention' | 'review_required' | 'attendance_required';

export type ActionOperationSudoPrompt = ActionOperationSudoQuestionV1;

/** Only the current owning operation may expose a transient Machine question. */
export function readActionOperationSudoPrompt(snapshot: ActionOperationSnapshotV1): ActionOperationSudoPrompt | null {
    const question = readActionOperationTaskQuestionV1(snapshot);
    return question?.taskKind === 'remote.ssh.bootstrapMachine.v1' ? null : question;
}

export type ActionOperationTaskQuestion = ActionOperationTaskQuestionV1;

/** Consume the finite task's current question through its operation, without inventing a managed resource. */
export function readActionOperationTaskQuestion(snapshot: ActionOperationSnapshotV1): ActionOperationTaskQuestion | null {
    return readActionOperationTaskQuestionV1(snapshot);
}

export type ActionOperationSection = 'inProgress' | 'needsAttention' | 'recent';

/** The Session this operation started, also while the start runs the Project's setup. */
export function readActionOperationStartedSessionId(snapshot: ActionOperationSnapshotV1): string | undefined {
    return snapshot.domainRef && 'destinationSessionId' in snapshot.domainRef ? snapshot.domainRef.destinationSessionId : undefined;
}

export function isProjectSetupResultUnconfirmed(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.state === 'failed' && snapshot.error?.errorCode === 'project_setup_success_unavailable';
}

/** The setup itself ended with a failed step or an unconfirmed checkpoint, whichever start ran it. */
export function isFailedProjectSetup(snapshot: ActionOperationSnapshotV1): boolean {
    const { state, domainRef } = snapshot;
    return state === 'failed' && domainRef?.kind === 'projectCommand' && domainRef.purpose === 'setup'
        && domainRef.script === undefined
        && (isProjectSetupResultUnconfirmed(snapshot) || domainRef.steps?.some(step => step.state === 'failed') === true);
}

/** Another operation, such as a Session start, that ended after running this setup through. Its own result isn't the setup's. */
function isEndedStartWithRunSetup(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.actionId !== 'projects.prepare' && isActionOperationTerminal(snapshot.state) && snapshot.domainRef?.kind === 'projectCommand'
        && snapshot.domainRef.steps?.length !== undefined && snapshot.domainRef.steps.length > 0
        && snapshot.domainRef.steps.every(step => step.state === 'succeeded');
}

function isLiveStartOf(snapshot: ActionOperationSnapshotV1, sessionId: string | undefined): boolean {
    return sessionId !== undefined && !isActionOperationTerminal(snapshot.state) && readActionOperationStartedSessionId(snapshot) === sessionId;
}

export const readActionOperationIntervention = readActionOperationInterventionV1;

/** Activity rows and the closed launcher share the same lifecycle classification. */
export function classifyActionOperationSection(
    snapshot: ActionOperationSnapshotV1,
    observation: ActionOperationObservation = 'available',
    followUpAttention?: string | null,
): ActionOperationSection {
    if (followUpAttention || readActionOperationIntervention(snapshot)) return 'needsAttention';
    if (snapshot.actionId.startsWith('sessions.external.') && snapshot.progress?.kind === 'phase'
        && ['awaiting_user_resume', 'failed', 'reconciliation_required'].includes(snapshot.progress.phase)) return 'needsAttention';
    if (!isActionOperationTerminal(snapshot.state)) {
        return resolveActionOperationObservation(snapshot, observation) === 'unavailable' ? 'needsAttention' : 'inProgress';
    }
    // A stopped operation did what its person asked for.
    return snapshot.state === 'failed' ? 'needsAttention' : 'recent';
}

export type InboxActionOperationEntry = Readonly<{
    operation: ActionOperationProjection;
    reason: InboxActionOperationReason;
    /** A failure's unseen attempts of the same work item, newest first; `operation` is the first. */
    attempts?: readonly ActionOperationProjection[];
}>;

function encodeWorkItemKeyPart(value: string | null | undefined): string {
    return value == null ? '-' : `${value.length}:${value}`;
}

/** The Environment a deployment operation is about, once its admission named one. */
export function readActionOperationEnvironmentId(snapshot: Pick<ActionOperationSnapshotV1, 'domainRef'>): string | null {
    const domain = snapshot.domainRef;
    return domain && 'environmentId' in domain ? domain.environmentId : null;
}

/** A later success of the same work item answers its earlier failures: the Environment is deployed, the Session did start. */
function isAnsweredByLaterSuccess(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.actionId === 'session.spawn_new' || readActionOperationEnvironmentId(snapshot) !== null;
}

/**
 * One work item: the same Action on the same Machine, Session, Environment and Workflow cause. Its repeated failures are one
 * Needs you row ("Failed 3×", UI refinements ruling 2026-11-21), counted once by the Inbox and its badge.
 */
export function readActionOperationWorkItemKey(operation: Pick<ActionOperationProjection, 'serverId' | 'snapshot'>): string {
    const { snapshot } = operation;
    const script = readProjectScriptSelectionKey(snapshot);
    const workspace = script === null ? null : readProjectOperationWorkspace(operation, snapshot.scope.accountId);
    const scriptKey = workspace ? projectOperationWorkspaceKey(workspace) : null;
    const identity = scriptKey === null ? '' : `|${encodeWorkItemKeyPart(scriptKey)}|${encodeWorkItemKeyPart(script)}`;
    return `${encodeWorkItemKeyPart(operation.serverId)}|${encodeWorkItemKeyPart(snapshot.scope.accountId)}|${encodeWorkItemKeyPart(snapshot.scope.machineId)}|${encodeWorkItemKeyPart(snapshot.scope.sessionId)}|${encodeWorkItemKeyPart(snapshot.actionId)}|${encodeWorkItemKeyPart(snapshot.originRunId)}|${encodeWorkItemKeyPart(readActionOperationEnvironmentId(snapshot))}${identity}`;
}

export type ActionOperationActivitySummary = Readonly<{
    activeCount: number;
    hasAttention: boolean;
}>;

export type InboxActionOperationSummary = Readonly<{
    count: number;
    hasAttention: boolean;
}>;

/** The Runs of one Home that tell their own ending in the Inbox. A Run and the operation that started it share one id. */
export type RunsWithOwnNotice = Readonly<{ serverId: string | null; runIds: ReadonlySet<string> }>;
export const NO_RUNS_WITH_OWN_NOTICE: RunsWithOwnNotice = Object.freeze({ serverId: null, runIds: new Set<string>() });

export type ActionOperationSelectors = Readonly<{
    selectAll(state: ActionOperationStoreSnapshot): readonly ActionOperationProjection[];
    selectById(state: ActionOperationStoreSnapshot, address: ActionOperationAddress): ActionOperationProjection | null;
    selectSnapshotByRequestId(
        state: ActionOperationStoreSnapshot,
        requestId: string,
        serverId: string | null,
        accountId?: string | null,
        /** One request can go on in a second Action, as a new computer's Session start does; only this one's is read then. */
        actionId?: string,
    ): ActionOperationSnapshotV1 | null;
    selectActive(state: ActionOperationStoreSnapshot): readonly ActionOperationProjection[];
    selectMachineReboots(state: ActionOperationStoreSnapshot, scope: Readonly<{ serverId: string; accountId: string }> | null): readonly ActionOperationProjection[];
    selectDeploymentTargetLinks(state: ActionOperationStoreSnapshot, query: DeploymentTargetLinkOperationQuery): readonly ActionOperationProjection[];
    selectForSession(state: ActionOperationStoreSnapshot, address: ActionOperationSessionAddress): readonly ActionOperationProjection[];
    selectLatestUnseenSessionHandoffFailure(state: ActionOperationStoreSnapshot, address: ActionOperationSessionAddress & { accountId: string }): ActionOperationSnapshotV1 | null;
    selectForProjectScript(state: ActionOperationStoreSnapshot, query: ActionOperationProjectScriptQuery): ActionOperationProjection | null;
    selectLatestProjectScript(state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery): ActionOperationProjection | null;
    selectForProjectSetup(state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery): ActionOperationProjection | null;
    selectForProjectOpen(state: ActionOperationStoreSnapshot, query: ActionOperationProjectSourceQuery): ActionOperationProjection | null;
    selectHeldProjectSetupReview(state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery): ActionOperationProjection | null;
    selectHeldProjectSetupReviews(state: ActionOperationStoreSnapshot, accountId: string, workspaces: readonly WorkspaceAddressV1[]): readonly ActionOperationProjection[];
    selectForManagedMachine(state: ActionOperationStoreSnapshot, query: ActionOperationManagedMachineQuery): ActionOperationProjection | null;
    selectForMachineSetup(state: ActionOperationStoreSnapshot, query: ActionOperationMachineSetupQuery): ActionOperationProjection | null;
    selectForMachineSetupRun(state: ActionOperationStoreSnapshot, query: ActionOperationMachineSetupRunQuery): ActionOperationProjection | null;
    selectForProjectServices(state: ActionOperationStoreSnapshot, query: ActionOperationProjectServicesQuery): readonly ActionOperationProjection[];
    selectInbox(state: ActionOperationStoreSnapshot, runsWithOwnNotice?: RunsWithOwnNotice): readonly InboxActionOperationEntry[];
    selectActivitySummary(state: ActionOperationStoreSnapshot): ActionOperationActivitySummary;
    selectInboxSummary(state: ActionOperationStoreSnapshot, runsWithOwnNotice?: RunsWithOwnNotice): InboxActionOperationSummary;
    /** Every failed attempt of the addressed operation's work item, newest first (the Inbox row's detail). */
    selectFailedAttempts(state: ActionOperationStoreSnapshot, address: ActionOperationAddress): readonly ActionOperationProjection[];
    selectHasUnseenTerminal(state: ActionOperationStoreSnapshot): boolean;
    selectHasAttention(state: ActionOperationStoreSnapshot): boolean;
}>;

const EMPTY_OPERATIONS: readonly ActionOperationProjection[] = Object.freeze([]);
const EMPTY_INBOX_OPERATIONS: readonly InboxActionOperationEntry[] = Object.freeze([]);

function projectOperationWorkspaceKey(workspace: WorkspaceAddressV1): string | null {
    const rootPath = normalizeWorkspaceRootPathV1(workspace.rootPath);
    return rootPath ? JSON.stringify([workspace.serverId, workspace.machineId, workspace.workspaceId, rootPath]) : null;
}

function readProjectOperationWorkspace(operation: QualifiedActionOperation, accountId: string): WorkspaceAddressV1 | null {
    const { snapshot } = operation;
    const attachment = snapshot.domainRef;
    if (snapshot.scope.accountId !== accountId || attachment?.kind !== 'projectCommand') return null;
    const source = attachment.sourceWorkspace;
    return source?.serverId === operation.serverId ? source : null;
}

function projectScriptSelectionKey(selection: ActionOperationProjectScriptQuery['selection']): string {
    return selection.kind === 'named' ? `name:${selection.name}` : `source:${inputOptionValueKey(selection.source)}`;
}

function readProjectScriptSelectionKey(snapshot: ActionOperationSnapshotV1): string | null {
    if (snapshot.actionId !== PROJECT_SCRIPT_RUN_ACTION_ID_V1 || snapshot.domainRef?.kind !== 'projectCommand') return null;
    const script = snapshot.domainRef.script;
    if (!script) return null;
    if (script.name !== undefined) return projectScriptSelectionKey({ kind: 'named', name: script.name });
    return script.source.kind === 'command' ? null : projectScriptSelectionKey({ kind: 'native', source: script.source });
}

function isProjectSetupReviewHeld(snapshot: ActionOperationSnapshotV1): boolean {
    return !isActionOperationTerminal(snapshot.state) && snapshot.setupReview !== undefined;
}

export type DeploymentTargetLinkOperationQuery = Readonly<{
    serverId: string | null;
    accountId: string | null;
    /** Undefined recovers the Environment across its original controllers; null is unresolved. */
    machineId: string | null | undefined;
    environmentId: string | null;
}>;

export type TerminalActionOperationQuery = Readonly<{
    serverId: string | null;
    accountId: string | null;
    machineId: string | null;
    terminalId: string | null;
}>;

/** Custody may live at the Source; match the PTY's actual execution target. */
export function selectTerminalActionOperationState(state: ActionOperationStoreSnapshot, query: TerminalActionOperationQuery): ActionOperationSnapshotV1['state'] | null {
    return selectTerminalActionOperation(state, query)?.snapshot.state ?? null;
}

export function selectTerminalActionOperation(state: ActionOperationStoreSnapshot, query: TerminalActionOperationQuery): QualifiedActionOperation | null {
    if (!query.serverId || !query.accountId || !query.machineId || !query.terminalId) return null;
    for (const operation of state.operationsByKey.values()) {
        const { snapshot } = operation;
        const output = snapshot.domainRef;
        if ((output?.kind === 'projectCommand' || output?.kind === 'machineSetup')
            && snapshot.scope.accountId === query.accountId
            && areServerProfileIdentifiersEquivalent(output.serverId, query.serverId)
            && output.machineId === query.machineId && output.terminalId === query.terminalId) return operation;
    }
    return null;
}

function hasSameItems<T>(current: readonly T[], next: readonly T[]): boolean {
    return current.length === next.length && current.every((item, index) => item === next[index]);
}

function compareOperations(a: ActionOperationProjection, b: ActionOperationProjection): number {
    const aActive = !isActionOperationTerminal(a.snapshot.state);
    const bActive = !isActionOperationTerminal(b.snapshot.state);
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive) return b.snapshot.createdAt - a.snapshot.createdAt;
    return (b.snapshot.settledAt ?? b.snapshot.createdAt) - (a.snapshot.settledAt ?? a.snapshot.createdAt);
}

/** An active Move owns its nested native Start and the Service's recovery controls. */
export function compareProjectServiceActionOperations(a: ActionOperationProjection, b: ActionOperationProjection): number {
    if (!isActionOperationTerminal(a.snapshot.state) && !isActionOperationTerminal(b.snapshot.state)) {
        const aMove = a.snapshot.actionId === 'projects.service.relocate';
        const bMove = b.snapshot.actionId === 'projects.service.relocate';
        if (aMove !== bMove) return aMove ? -1 : 1;
    }
    return compareOperations(a, b);
}

function isUnseen(
    state: ActionOperationStoreSnapshot,
    operation: Pick<ActionOperationProjection, 'serverId' | 'snapshot'>,
    operationKey?: string,
): boolean {
    if (!isActionOperationTerminal(operation.snapshot.state)) return false;
    if (state.seenAtByOperationKey.size === 0) return true;
    const key = operationKey ?? actionOperationAddressKey({ serverId: operation.serverId, operationId: operation.snapshot.operationId });
    const seen = state.seenAtByOperationKey.get(key);
    // Setup attempts have distinct operation IDs. A correction to an acknowledged receipt stays acknowledged.
    if (seen && operation.snapshot.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1) return false;
    return seen === undefined || operation.snapshot.revision > seen.revision;
}

function shouldIncludeOperation(
    state: ActionOperationStoreSnapshot,
    key: string,
    operation: QualifiedActionOperation,
): boolean {
    // A Run with setup steps is an operation here only until it ends. How it ended is told by the Run itself, as for every Run.
    if (operation.snapshot.actionId === 'execution.run.start' && operation.snapshot.domainRef?.kind === 'projectCommand'
        && isActionOperationTerminal(operation.snapshot.state)) return false;
    return !(
        (isActionOperationTerminal(operation.snapshot.state)
            && state.dismissedRecentOperationKeys.has(key)
            && readFollowUpAttention(state, operation) === null)
        || (state.unavailableOperationKeys.has(key) && state.dismissedUnavailableOperationKeys.has(key))
    );
}

function readOperationObservation(
    state: ActionOperationStoreSnapshot,
    key: string,
    operation: QualifiedActionOperation,
): ActionOperationObservation {
    if (state.unavailableOperationKeys.has(key)) return 'unavailable';
    return resolveActionOperationObservation(operation.snapshot, state.machineObservationByKey.get(actionOperationMachineAddressKey({
        serverId: operation.serverId,
        machineId: operation.snapshot.scope.machineId,
    })) ?? 'unavailable');
}

function readFollowUpAttention(
    state: ActionOperationStoreSnapshot,
    operation: QualifiedActionOperation,
): string | null {
    const snapshot = operation.snapshot;
    return snapshot.requestId
        ? state.followUpAttentionByRequestKey.get(actionOperationRequestAddressKey({
            serverId: operation.serverId,
            accountId: snapshot.scope.accountId,
            requestId: snapshot.requestId,
        })) ?? null
        : null;
}

type OperationSnapshotIndex = Readonly<{
    byServerAndRequest: ReadonlyMap<string, ActionOperationSnapshotV1 | null>;
    byServerAccountAndRequest: ReadonlyMap<string, ActionOperationSnapshotV1 | null>;
    byServerAccountRequestAndAction: ReadonlyMap<string, ActionOperationSnapshotV1 | null>;
    latestHandoffBySession: ReadonlyMap<string, QualifiedActionOperation>;
}>;

const operationSnapshotIndexCache = new WeakMap<ActionOperationStoreSnapshot['operationsByKey'], OperationSnapshotIndex>();

function readOperationSnapshotIndex(operations: ActionOperationStoreSnapshot['operationsByKey']): OperationSnapshotIndex {
    const cached = operationSnapshotIndexCache.get(operations);
    if (cached) return cached;
    const byServerAndRequest = new Map<string, ActionOperationSnapshotV1 | null>();
    const byServerAccountAndRequest = new Map<string, ActionOperationSnapshotV1 | null>();
    const byServerAccountRequestAndAction = new Map<string, ActionOperationSnapshotV1 | null>();
    const latestHandoffBySession = new Map<string, QualifiedActionOperation>();
    for (const operation of operations.values()) {
        const snapshot = operation.snapshot;
        const { sessionId, accountId } = snapshot.scope;
        if (snapshot.actionId === SESSION_HANDOFF_ACTION_ID_V1 && sessionId) {
            const key = actionOperationSessionAddressKey({ serverId: operation.serverId, accountId, sessionId });
            const latest = latestHandoffBySession.get(key)?.snapshot;
            if (!latest || snapshot.createdAt > latest.createdAt
                || (snapshot.createdAt === latest.createdAt && snapshot.operationId < latest.operationId)) {
                latestHandoffBySession.set(key, operation);
            }
        }
        if (!snapshot.requestId) continue;
        const serverReqKey = `${operation.serverId}\0${snapshot.requestId}`;
        byServerAndRequest.set(serverReqKey, byServerAndRequest.has(serverReqKey) ? null : snapshot);
        const scopedReqKey = `${operation.serverId}\0${snapshot.scope.accountId}\0${snapshot.requestId}`;
        byServerAccountAndRequest.set(scopedReqKey, byServerAccountAndRequest.has(scopedReqKey) ? null : snapshot);
        const actionReqKey = `${scopedReqKey}\0${snapshot.actionId}`;
        byServerAccountRequestAndAction.set(actionReqKey, byServerAccountRequestAndAction.has(actionReqKey) ? null : snapshot);
    }
    const index: OperationSnapshotIndex = { byServerAndRequest, byServerAccountAndRequest, byServerAccountRequestAndAction, latestHandoffBySession };
    operationSnapshotIndexCache.set(operations, index);
    return index;
}

export function createActionOperationSelectors(): ActionOperationSelectors {
    let previousState: ActionOperationStoreSnapshot | null = null;
    let previousAll: readonly ActionOperationProjection[] = EMPTY_OPERATIONS;
    let previousActive: readonly ActionOperationProjection[] = EMPTY_OPERATIONS;
    let previousMachineReboots: readonly ActionOperationProjection[] = EMPTY_OPERATIONS;
    let previousMachineRebootsState: ActionOperationStoreSnapshot | null = null;
    let previousMachineRebootScope: Readonly<{ serverId: string; accountId: string }> | null = null;
    let previousDeploymentTargetLinks: readonly ActionOperationProjection[] = EMPTY_OPERATIONS;
    let previousDeploymentTargetLinksState: ActionOperationStoreSnapshot | null = null;
    let previousDeploymentTargetLinkQuery: DeploymentTargetLinkOperationQuery | null = null;
    let previousWorkItemSuccessesState: ActionOperationStoreSnapshot | null = null;
    let previousWorkItemSuccesses: ReadonlyMap<string, number> = new Map();
    const inboxByRunNotices = new WeakMap<RunsWithOwnNotice, Readonly<{ state: ActionOperationStoreSnapshot; entries: readonly InboxActionOperationEntry[] }>>();
    let previousActivitySummaryState: ActionOperationStoreSnapshot | null = null;
    let previousActivitySummary: ActionOperationActivitySummary = Object.freeze({ activeCount: 0, hasAttention: false });
    const inboxSummaryByRunNotices = new WeakMap<RunsWithOwnNotice, Readonly<{ state: ActionOperationStoreSnapshot; summary: InboxActionOperationSummary }>>();
    const projectionCache = new WeakMap<QualifiedActionOperation, ActionOperationProjection>();
    const createScopedListCache = () => {
        let currentState: ActionOperationStoreSnapshot | null = null;
        let current = new Map<string, readonly ActionOperationProjection[]>();
        let previous = new Map<string, readonly ActionOperationProjection[]>();
        return {
            read(
                state: ActionOperationStoreSnapshot,
                key: string,
                compute: () => readonly ActionOperationProjection[],
            ): readonly ActionOperationProjection[] {
                if (state !== currentState) {
                    previous = state.operationsByKey.size === 0 ? new Map() : current;
                    current = new Map();
                    currentState = state;
                }
                if (state.operationsByKey.size === 0) return EMPTY_OPERATIONS;
                const hit = current.get(key);
                if (hit !== undefined) return hit;
                const next = compute();
                const prior = previous.get(key) ?? EMPTY_OPERATIONS;
                const stable = next.length === 0
                    ? EMPTY_OPERATIONS
                    : hasSameItems(prior, next) ? prior : Object.freeze(next);
                current.set(key, stable);
                return stable;
            },
            clear() {
                currentState = null;
                current.clear();
                previous.clear();
            },
        };
    };
    const sessionCache = createScopedListCache();
    const attemptsCache = createScopedListCache();
    const serviceCache = createScopedListCache();
    let sessionIndexState: ActionOperationStoreSnapshot | null = null;
    let sessionIndexByServerAndSession: Map<string, ActionOperationProjection[]> | null = null;
    let sessionIndexByServerAccountAndSession: Map<string, ActionOperationProjection[]> | null = null;

    const ensureSessionIndex = (state: ActionOperationStoreSnapshot) => {
        if (sessionIndexState === state && sessionIndexByServerAndSession && sessionIndexByServerAccountAndSession) {
            return { byServer: sessionIndexByServerAndSession, byServerAccount: sessionIndexByServerAccountAndSession };
        }
        const byServer = new Map<string, ActionOperationProjection[]>();
        const byServerAccount = new Map<string, ActionOperationProjection[]>();
        const append = (map: Map<string, ActionOperationProjection[]>, key: string, operation: ActionOperationProjection) => {
            const list = map.get(key);
            if (list) list.push(operation);
            else map.set(key, [operation]);
        };
        const all = selectAll(state);
        for (let i = 0; i < all.length; i += 1) {
            const operation = all[i]!;
            const { snapshot } = operation;
            const scopeSessionId = snapshot.scope.sessionId;
            const spawnSessionId = readActionOperationStartedSessionId(snapshot);
            if (scopeSessionId) {
                const serverKey = `${encodeWorkItemKeyPart(operation.serverId)}|${encodeWorkItemKeyPart(scopeSessionId)}`;
                append(byServer, serverKey, operation);
                append(byServerAccount, `${serverKey}|${encodeWorkItemKeyPart(snapshot.scope.accountId)}`, operation);
            }
            if (spawnSessionId && spawnSessionId !== scopeSessionId) {
                const serverKey = `${encodeWorkItemKeyPart(operation.serverId)}|${encodeWorkItemKeyPart(spawnSessionId)}`;
                append(byServer, serverKey, operation);
                append(byServerAccount, `${serverKey}|${encodeWorkItemKeyPart(snapshot.scope.accountId)}`, operation);
            }
        }
        sessionIndexState = state;
        sessionIndexByServerAndSession = byServer;
        sessionIndexByServerAccountAndSession = byServerAccount;
        return { byServer, byServerAccount };
    };

    const readProjection = (state: ActionOperationStoreSnapshot, key: string, operation: QualifiedActionOperation): ActionOperationProjection => {
        const displayTitle = state.displayTitleByOperationKey.get(key);
        const effectiveTitle = displayTitle ?? operation.snapshot.title;
        const isUnavailableProjection = state.unavailableOperationKeys.has(key);
        const observation = readOperationObservation(state, key, operation);
        const followUpAttention = readFollowUpAttention(state, operation);
        const cached = projectionCache.get(operation);
        if (
            cached
            && cached.snapshot.title === effectiveTitle
            && cached.serverId === operation.serverId
            && cached.observation === observation
            && cached.isUnavailableProjection === isUnavailableProjection
            && cached.followUpAttention === followUpAttention
        ) return cached;
        let snapshot = displayTitle && displayTitle !== operation.snapshot.title
            ? Object.freeze({ ...operation.snapshot, title: displayTitle })
            : operation.snapshot;
        // The computer no longer has it, so there is nothing left to answer.
        if (isUnavailableProjection && readActionOperationIntervention(snapshot) === 'review') {
            snapshot = Object.freeze({ ...snapshot, setupReview: undefined, observation: undefined });
        }
        const projection = Object.freeze({ serverId: operation.serverId, snapshot, observation, isUnavailableProjection, followUpAttention,
            ...(operation.snapshotComplete ? { snapshotComplete: operation.snapshotComplete } : {}),
            ...(operation.agentIsolationRecovery ? { agentIsolationRecovery: operation.agentIsolationRecovery } : {}) });
        projectionCache.set(operation, projection);
        return projection;
    };

    const selectAll = (state: ActionOperationStoreSnapshot): readonly ActionOperationProjection[] => {
        if (state === previousState) return previousAll;
        const next: ActionOperationProjection[] = [];
        for (const [key, operation] of state.operationsByKey) {
            if (shouldIncludeOperation(state, key, operation)) {
                next.push(readProjection(state, key, operation));
            }
        }
        next.sort(compareOperations);
        const nextAll = next.length === 0
            ? EMPTY_OPERATIONS
            : hasSameItems(previousAll, next) ? previousAll : Object.freeze(next);
        const active: ActionOperationProjection[] = [];
        for (let i = 0; i < nextAll.length; i += 1) {
            const operation = nextAll[i]!;
            if (!isActionOperationTerminal(operation.snapshot.state)) active.push(operation);
        }
        if (state.operationsByKey.size === 0) {
            sessionCache.clear();
            attemptsCache.clear();
            serviceCache.clear();
            sessionIndexState = null;
            sessionIndexByServerAndSession = null;
            sessionIndexByServerAccountAndSession = null;
        }
        previousState = state;
        previousAll = nextAll;
        previousActive = active.length === 0
            ? EMPTY_OPERATIONS
            : hasSameItems(previousActive, active) ? previousActive : Object.freeze(active);
        return previousAll;
    };

    const selectMachineReboots = (state: ActionOperationStoreSnapshot, scope: Readonly<{ serverId: string; accountId: string }> | null): readonly ActionOperationProjection[] => {
        if (state === previousMachineRebootsState && scope === previousMachineRebootScope) return previousMachineReboots;
        // Dismissal affects Activity visibility, not a retained operation's subject.
        const next = [...state.operationsByKey.entries()]
            .filter(([, operation]) => scope && operation.snapshot.actionId === 'machines.reboot'
                && operation.snapshot.scope.accountId === scope.accountId
                && areServerProfileIdentifiersEquivalent(operation.serverId, scope.serverId))
            .map(([key, operation]) => readProjection(state, key, operation))
            .sort(compareOperations);
        previousMachineRebootsState = state;
        previousMachineRebootScope = scope;
        if (!hasSameItems(previousMachineReboots, next)) previousMachineReboots = Object.freeze(next);
        return previousMachineReboots;
    };

    const selectDeploymentTargetLinks = (state: ActionOperationStoreSnapshot, query: DeploymentTargetLinkOperationQuery): readonly ActionOperationProjection[] => {
        if (state === previousDeploymentTargetLinksState && query === previousDeploymentTargetLinkQuery) return previousDeploymentTargetLinks;
        const next: ActionOperationProjection[] = [];
        if (query.serverId && query.accountId && query.machineId !== null && query.machineId !== '' && query.environmentId) {
            for (const [key, operation] of state.operationsByKey) {
                const { snapshot } = operation;
                const domain = snapshot.domainRef;
                if (domain?.kind !== 'deploymentTargetLink'
                    || !areServerProfileIdentifiersEquivalent(operation.serverId, query.serverId)
                    || !areServerProfileIdentifiersEquivalent(domain.serverId, query.serverId)
                    || snapshot.scope.accountId !== query.accountId
                    || query.machineId !== undefined && snapshot.scope.machineId !== query.machineId
                    || domain.environmentId !== query.environmentId) continue;
                // Activity dismissal does not discard an Environment's retained Link result.
                next.push(readProjection(state, key, operation));
            }
            next.sort(compareOperations);
        }
        previousDeploymentTargetLinksState = state;
        previousDeploymentTargetLinkQuery = query;
        if (!hasSameItems(previousDeploymentTargetLinks, next)) previousDeploymentTargetLinks = Object.freeze(next);
        return previousDeploymentTargetLinks;
    };

    const selectById = (state: ActionOperationStoreSnapshot, address: ActionOperationAddress) => {
        const serverId = normalizeActionOperationServerId(address.serverId);
        if (!serverId) return null;
        const key = actionOperationAddressKey({ ...address, serverId });
        const operation = state.operationsByKey.get(key);
        // Dismissal changes Activity visibility, not an explicit qualified record lookup.
        return operation ? readProjection(state, key, operation) : null;
    };

    const selectForMachineSetup = (state: ActionOperationStoreSnapshot, query: ActionOperationMachineSetupQuery): ActionOperationProjection | null => {
        if (!query.serverId || !query.accountId || !query.machineId) return null;
        let selected: ActionOperationProjection | null = null;
        for (const [key, operation] of state.operationsByKey) {
            const { snapshot } = operation;
            if (!areServerProfileIdentifiersEquivalent(operation.serverId, query.serverId)
                || snapshot.scope.accountId !== query.accountId || snapshot.scope.machineId !== query.machineId
                || snapshot.originRunId !== undefined || !isMachineSetupOperationActionIdV1(snapshot.actionId)) continue;
            const projection = readProjection(state, key, operation);
            if (!selected || compareOperations(projection, selected) < 0) selected = projection;
        }
        return selected;
    };

    const selectForMachineSetupRun = (state: ActionOperationStoreSnapshot, query: ActionOperationMachineSetupRunQuery): ActionOperationProjection | null => {
        if (!query.serverId || !query.accountId || !query.machineId || !query.runId) return null;
        let selected: ActionOperationProjection | null = null;
        for (const [key, operation] of state.operationsByKey) {
            const { snapshot } = operation;
            const domain = snapshot.domainRef;
            if (!areServerProfileIdentifiersEquivalent(operation.serverId, query.serverId)
                || snapshot.scope.accountId !== query.accountId || snapshot.scope.machineId !== query.machineId
                || snapshot.originRunId !== query.runId || domain?.kind !== 'machineSetup'
                || domain.machineId !== query.machineId
                || !areServerProfileIdentifiersEquivalent(domain.serverId, query.serverId)) continue;
            const projection = readProjection(state, key, operation);
            if (!selected || compareOperations(projection, selected) < 0) selected = projection;
        }
        return selected;
    };

    const selectProjectOperation = (
        state: ActionOperationStoreSnapshot,
        query: ActionOperationProjectWorkspaceQuery,
        matches: (snapshot: ActionOperationSnapshotV1) => boolean,
        compare = compareOperations,
    ): ActionOperationProjection | null => {
        const serverId = normalizeActionOperationServerId(query.workspace.serverId);
        if (!serverId || !query.accountId) return null;
        const workspaceKey = projectOperationWorkspaceKey({ ...query.workspace, serverId });
        if (!workspaceKey) return null;
        let selected: ActionOperationProjection | null = null;
        for (const [key, operation] of state.operationsByKey) {
            if (operation.serverId !== serverId) continue;
            const source = readProjectOperationWorkspace(operation, query.accountId);
            if (!source || projectOperationWorkspaceKey(source) !== workspaceKey) continue;
            // Activity dismissal affects Activity, not the checkout's last/current run.
            const projection = readProjection(state, key, operation);
            if (!matches(projection.snapshot)) continue;
            const order = selected ? compare(projection, selected) : -1;
            if (!selected || order < 0 || (order === 0 && key < actionOperationAddressKey({ serverId: selected.serverId, operationId: selected.snapshot.operationId }))) selected = projection;
        }
        return selected;
    };

    const selectForProjectOpen = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectSourceQuery): ActionOperationProjection | null => {
        const serverId = normalizeActionOperationServerId(query.serverId);
        if (!serverId || !query.accountId || !query.machineId || !query.sourceId) return null;
        let selected: ActionOperationProjection | null = null;
        for (const [key, operation] of state.operationsByKey) {
            const { snapshot } = operation;
            if (operation.serverId !== serverId || snapshot.scope.accountId !== query.accountId
                || snapshot.scope.machineId !== query.machineId || snapshot.actionId !== 'projects.open'
                || (query.requestId !== undefined && snapshot.requestId !== query.requestId)) continue;
            // Native Open on an adopted folder has no Source reference. Its admitted request still identifies it.
            const matchesSource = snapshot.domainRef?.kind === 'projectOpen' && snapshot.domainRef.sourceId === query.sourceId;
            if (!matchesSource && (query.requestId === undefined || snapshot.domainRef !== undefined)) continue;
            const projection = readProjection(state, key, operation);
            const order = selected ? compareOperations(projection, selected) : -1;
            if (!selected || order < 0 || (order === 0 && key < actionOperationAddressKey({ serverId: selected.serverId, operationId: selected.snapshot.operationId }))) selected = projection;
        }
        return selected;
    };

    const selectForProjectScript = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectScriptQuery) => {
        const key = projectScriptSelectionKey(query.selection);
        return selectProjectOperation(state, query, snapshot => readProjectScriptSelectionKey(snapshot) === key);
    };

    const selectLatestProjectScript = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery) => selectProjectOperation(state, query, snapshot => (
        snapshot.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && snapshot.domainRef?.kind === 'projectCommand' && snapshot.domainRef.script !== undefined
    ), (a, b) => b.snapshot.createdAt - a.snapshot.createdAt);

    const selectForProjectSetup = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery) => {
        const latest = selectProjectOperation(state, query, snapshot => (
            // Other operations, such as a Session start, run the same setup. An ended one counts for what its setup did.
            (snapshot.actionId === 'projects.prepare' || !isActionOperationTerminal(snapshot.state)
                || isFailedProjectSetup(snapshot) || isEndedStartWithRunSetup(snapshot))
            && snapshot.domainRef?.kind === 'projectCommand' && snapshot.domainRef.purpose === 'setup' && snapshot.domainRef.script === undefined
        ), (a, b) => Number(isLiveStartOf(b.snapshot, query.sessionId)) - Number(isLiveStartOf(a.snapshot, query.sessionId)) || compareOperations(a, b));
        // A setup that worked is read from the checkout's readiness, never from the start around it.
        return latest && !isFailedProjectSetup(latest.snapshot) && isEndedStartWithRunSetup(latest.snapshot) ? null : latest;
    };

    /** The setup review this checkout is waiting on, whichever standalone preparation or Script run holds it. */
    const selectHeldProjectSetupReview = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectWorkspaceQuery) => {
        const own = query.sessionId ? selectForProjectSetup(state, query) : null;
        if (own && isLiveStartOf(own.snapshot, query.sessionId)) return isProjectSetupReviewHeld(own.snapshot) ? own : null;
        return selectProjectOperation(state, query, isProjectSetupReviewHeld);
    };

    const selectHeldProjectSetupReviews = (state: ActionOperationStoreSnapshot, accountId: string, workspaces: readonly WorkspaceAddressV1[]) => {
        if (!accountId || workspaces.length === 0) return EMPTY_OPERATIONS;
        const workspaceKeys = new Set(workspaces.map(projectOperationWorkspaceKey).filter(key => key !== null));
        const reviews: ActionOperationProjection[] = [];
        for (const [key, operation] of state.operationsByKey) {
            const source = readProjectOperationWorkspace(operation, accountId);
            const workspaceKey = source && projectOperationWorkspaceKey(source);
            if (!workspaceKey || !workspaceKeys.has(workspaceKey)) continue;
            const projection = readProjection(state, key, operation);
            if (isProjectSetupReviewHeld(projection.snapshot)) reviews.push(projection);
        }
        return reviews.sort(compareOperations);
    };

    const selectForProjectServices = (state: ActionOperationStoreSnapshot, query: ActionOperationProjectServicesQuery) => {
        const serverId = normalizeActionOperationServerId(query.serverId);
        if (!serverId || !query.accountId) return EMPTY_OPERATIONS;
        const key = JSON.stringify([serverId, query.accountId, query.machineId, query.refId]);
        return serviceCache.read(state, key, () => {
            const services = new Map<string, ActionOperationProjection>();
            for (const operation of selectAll(state)) {
                const { snapshot } = operation;
                const domain = snapshot.domainRef;
                if (operation.serverId !== serverId || snapshot.scope.accountId !== query.accountId
                    || (snapshot.actionId !== 'projects.service.relocate' && snapshot.actionId !== 'localServices.launcher.start')
                    || (snapshot.actionId === 'projects.service.relocate' && snapshot.scope.machineId !== query.machineId)
                    || domain?.kind !== 'projectService' || domain.declaration.selection.kind !== 'manifest') continue;
                const sourceMatches = domain.sourceWorkspace
                    ? areServerProfileIdentifiersEquivalent(domain.sourceWorkspace.serverId, serverId) && domain.sourceWorkspace.refId === query.refId
                    : areServerProfileIdentifiersEquivalent(domain.workspace.serverId, serverId) && domain.workspace.machineId === query.machineId
                        && domain.workspace.workspaceId === query.refId;
                if (!sourceMatches) continue;
                const name = domain.declaration.selection.name;
                const selected = services.get(name);
                if (!selected || compareProjectServiceActionOperations(operation, selected) < 0) services.set(name, operation);
            }
            return [...services.values()];
        });
    };

    const selectForManagedMachine = (state: ActionOperationStoreSnapshot, query: ActionOperationManagedMachineQuery) => {
        let winner: QualifiedActionOperation | undefined;
        let winnerKey = '';
        const machine = query.managedMachine;
        const incompleteMachine = machine && isManagedMachineBootstrapIncomplete(machine) ? machine : null;
        for (const receiptKey of managedMachineReceiptKeys(query)) {
            for (const key of state.managedMachineReceiptIndex.get(receiptKey) ?? []) {
                const operation = state.operationsByKey.get(key);
                if (!operation) continue;
                const { snapshot } = operation;
                if (query.actionId && snapshot.actionId !== query.actionId) continue;
                if (incompleteMachine) {
                    if (snapshot.domainRef?.kind === 'managedMachine' && !managedMachineOperationMatchesResource(incompleteMachine, snapshot)) continue;
                    // Retention waiting for idle stays in Activity while the creation receipt owns bootstrap recovery.
                    if (snapshot.state === 'running' && isManagedMachineRetentionWaitOperation(snapshot)) continue;
                }
                if (!winner || snapshot.createdAt > winner.snapshot.createdAt
                    || snapshot.createdAt === winner.snapshot.createdAt && snapshot.operationId < winner.snapshot.operationId) {
                    winner = operation;
                    winnerKey = key;
                }
            }
        }
        // Explicit resource detail retains its observed operation after Activity dismissal.
        return winner ? readProjection(state, winnerKey, winner) : null;
    };

    const selectSnapshotByRequestId = (
        state: ActionOperationStoreSnapshot,
        requestId: string,
        serverId: string | null,
        accountId?: string | null,
        actionId?: string,
    ): ActionOperationSnapshotV1 | null => {
        const normalizedRequestId = requestId.trim();
        const normalizedServerId = normalizeActionOperationServerId(serverId);
        const normalizedAccountId = typeof accountId === 'string' ? accountId.trim() : '';
        if (!normalizedRequestId || !normalizedServerId || state.operationsByKey.size === 0) return null;
        const index = readOperationSnapshotIndex(state.operationsByKey);
        if (normalizedAccountId && actionId) return index.byServerAccountRequestAndAction
            .get(`${normalizedServerId}\0${normalizedAccountId}\0${normalizedRequestId}\0${actionId}`) ?? null;
        return normalizedAccountId
            ? index.byServerAccountAndRequest.get(`${normalizedServerId}\0${normalizedAccountId}\0${normalizedRequestId}`) ?? null
            : index.byServerAndRequest.get(`${normalizedServerId}\0${normalizedRequestId}`) ?? null;
    };

    const selectActive = (state: ActionOperationStoreSnapshot) => {
        selectAll(state);
        return previousActive;
    };

    const selectForSession = (state: ActionOperationStoreSnapshot, address: ActionOperationSessionAddress) => {
        const normalizedServerId = normalizeActionOperationServerId(address.serverId);
        if (!normalizedServerId || address.accountId === null || address.accountId === '') return EMPTY_OPERATIONS;
        const baseKey = `${encodeWorkItemKeyPart(normalizedServerId)}|${encodeWorkItemKeyPart(address.sessionId)}`;
        const cacheKey = address.accountId === undefined
            ? `${baseKey}|*`
            : `${baseKey}|${encodeWorkItemKeyPart(address.accountId)}`;
        return sessionCache.read(state, cacheKey, () => {
            const index = ensureSessionIndex(state);
            return (address.accountId === undefined
                ? index.byServer.get(baseKey)
                : index.byServerAccount.get(cacheKey)) ?? EMPTY_OPERATIONS;
        });
    };

    const selectLatestUnseenSessionHandoffFailure = (state: ActionOperationStoreSnapshot, address: ActionOperationSessionAddress & { accountId: string }) => {
        // A newer attempt still supersedes an earlier failure after its receipt is dismissed from Activity.
        const latest = readOperationSnapshotIndex(state.operationsByKey).latestHandoffBySession.get(actionOperationSessionAddressKey(address));
        return latest?.snapshot.state === 'failed' && isUnseen(state, latest) ? latest.snapshot : null;
    };

    /** When each work item whose success answers its failures last succeeded. A dismissed success still settled its earlier failures. */
    const readWorkItemSuccesses = (state: ActionOperationStoreSnapshot): ReadonlyMap<string, number> => {
        if (state === previousWorkItemSuccessesState) return previousWorkItemSuccesses;
        const successes = new Map<string, number>();
        for (const operation of state.operationsByKey.values()) {
            const { snapshot } = operation;
            if (snapshot.state !== 'succeeded' || !isAnsweredByLaterSuccess(snapshot)) continue;
            const key = readActionOperationWorkItemKey(operation);
            successes.set(key, Math.max(successes.get(key) ?? 0, snapshot.settledAt ?? snapshot.createdAt));
        }
        previousWorkItemSuccessesState = state;
        previousWorkItemSuccesses = successes;
        return successes;
    };

    const isSettledByLaterSuccess = (state: ActionOperationStoreSnapshot, operation: Pick<ActionOperationProjection, 'serverId' | 'snapshot'>): boolean =>
        isAnsweredByLaterSuccess(operation.snapshot)
        && (readWorkItemSuccesses(state).get(readActionOperationWorkItemKey(operation)) ?? 0) > (operation.snapshot.settledAt ?? operation.snapshot.createdAt);

    /** A failed Run is listed once: by its Workflow Run, by its own notice, or else by the operation that started it. */
    const isRunFailureToldElsewhere = ({ serverId, snapshot }: Pick<ActionOperationProjection, 'serverId' | 'snapshot'>, runsWithOwnNotice: RunsWithOwnNotice): boolean =>
        snapshot.state === 'failed' && snapshot.actionId === EXECUTION_RUN_START_ACTION_ID_V1
        && (snapshot.originRunId !== undefined || serverId === runsWithOwnNotice.serverId && runsWithOwnNotice.runIds.has(snapshot.operationId));

    const selectInbox = (state: ActionOperationStoreSnapshot, runsWithOwnNotice = NO_RUNS_WITH_OWN_NOTICE): readonly InboxActionOperationEntry[] => {
        const previous = inboxByRunNotices.get(runsWithOwnNotice);
        if (previous?.state === state) return previous.entries;
        const previousInbox = previous?.entries ?? EMPTY_INBOX_OPERATIONS;
        const keep = (entries: readonly InboxActionOperationEntry[]) => {
            inboxByRunNotices.set(runsWithOwnNotice, { state, entries });
            return entries;
        };
        // selectAll orders settled operations newest first, so a work item's first failure is its latest attempt.
        const failuresByWorkItem = new Map<string, ActionOperationProjection[]>();
        const next = selectAll(state).flatMap((operation): readonly InboxActionOperationEntry[] => {
            if (isRunFailureToldElsewhere(operation, runsWithOwnNotice)) return [];
            if (operation.snapshot.state === 'failed' && isUnseen(state, operation)) {
                if (isSettledByLaterSuccess(state, operation)) return [];
                const key = readActionOperationWorkItemKey(operation);
                const attempts = failuresByWorkItem.get(key);
                if (attempts) {
                    attempts.push(operation);
                    return [];
                }
                const first = [operation];
                failuresByWorkItem.set(key, first);
                return [{ operation, reason: 'failed', attempts: first }];
            }
            if (
                operation.snapshot.state === 'succeeded'
                && operation.followUpAttention !== null
            ) {
                return [{ operation, reason: 'setup_needs_attention' }];
            }
            if (readActionOperationIntervention(operation.snapshot) === 'review') {
                return [{ operation, reason: 'review_required' }];
            }
            if (readActionOperationTaskQuestion(operation.snapshot)) return [{ operation, reason: 'attendance_required' }];
            if (
                (operation.snapshot.state === 'accepted' || operation.snapshot.state === 'running')
                && operation.isUnavailableProjection
            ) {
                return [{ operation, reason: 'status_unavailable' }];
            }
            return [];
        });
        if (next.length === 0) return keep(EMPTY_INBOX_OPERATIONS);
        if (
            previousInbox.length === next.length
            && previousInbox.every((entry, index) => (
                entry.operation === next[index]?.operation && entry.reason === next[index]?.reason
                && hasSameItems(entry.attempts ?? EMPTY_OPERATIONS, next[index]?.attempts ?? EMPTY_OPERATIONS)
            ))
        ) return keep(previousInbox);
        return keep(Object.freeze(next.map((entry) => Object.freeze(entry))));
    };

    const selectFailedAttempts = (state: ActionOperationStoreSnapshot, address: ActionOperationAddress): readonly ActionOperationProjection[] => {
        if (state.operationsByKey.size === 0) {
            attemptsCache.clear();
            return EMPTY_OPERATIONS;
        }
        const addressed = selectById(state, address);
        if (!addressed || addressed.snapshot.state !== 'failed') return EMPTY_OPERATIONS;
        const workItem = readActionOperationWorkItemKey(addressed);
        return attemptsCache.read(state, workItem, () => selectAll(state).filter(operation => operation.snapshot.state === 'failed'
            && readActionOperationWorkItemKey(operation) === workItem));
    };

    const selectHasUnseenTerminal = (state: ActionOperationStoreSnapshot) => selectAll(state).some((operation) => isUnseen(state, operation));
    const selectActivitySummary = (state: ActionOperationStoreSnapshot): ActionOperationActivitySummary => {
        if (state === previousActivitySummaryState) return previousActivitySummary;
        let activeCount = 0;
        let hasAttention = false;
        for (const [key, operation] of state.operationsByKey) {
            if (!shouldIncludeOperation(state, key, operation)) continue;
            const snapshot = operation.snapshot;
            const observation = readOperationObservation(state, key, operation);
            const section = classifyActionOperationSection(snapshot, observation, readFollowUpAttention(state, operation));
            if (section === 'inProgress' && observation === 'available') activeCount += 1;
            if (section !== 'recent' || isUnseen(state, operation, key)) hasAttention = true;
        }
        previousActivitySummaryState = state;
        if (
            previousActivitySummary.activeCount !== activeCount
            || previousActivitySummary.hasAttention !== hasAttention
        ) {
            previousActivitySummary = Object.freeze({ activeCount, hasAttention });
        }
        return previousActivitySummary;
    };

    const selectInboxSummary = (state: ActionOperationStoreSnapshot, runsWithOwnNotice = NO_RUNS_WITH_OWN_NOTICE): InboxActionOperationSummary => {
        const previous = inboxSummaryByRunNotices.get(runsWithOwnNotice);
        if (previous?.state === state) return previous.summary;
        let count = 0;
        const failedWorkItems = new Set<string>();
        for (const [key, operation] of state.operationsByKey) {
            if (!shouldIncludeOperation(state, key, operation)) continue;
            const snapshot = operation.snapshot;
            if (isRunFailureToldElsewhere(operation, runsWithOwnNotice)) continue;
            if (snapshot.state === 'failed' && isUnseen(state, operation, key)) {
                if (!isSettledByLaterSuccess(state, operation)) failedWorkItems.add(readActionOperationWorkItemKey(operation));
            } else if (
                (snapshot.state === 'succeeded' && readFollowUpAttention(state, operation) !== null)
                || readActionOperationIntervention(snapshot) === 'review'
                || readActionOperationTaskQuestion(snapshot) !== null
                || (!isActionOperationTerminal(snapshot.state) && state.unavailableOperationKeys.has(key))
            ) {
                count += 1;
            }
        }
        count += failedWorkItems.size;
        const summary = previous?.summary.count === count ? previous.summary : Object.freeze({ count, hasAttention: count > 0 });
        inboxSummaryByRunNotices.set(runsWithOwnNotice, { state, summary });
        return summary;
    };

    return {
        selectAll,
        selectById,
        selectSnapshotByRequestId,
        selectActive,
        selectMachineReboots,
        selectDeploymentTargetLinks,
        selectForSession,
        selectLatestUnseenSessionHandoffFailure,
        selectForProjectScript,
        selectLatestProjectScript,
        selectForProjectSetup,
        selectForProjectOpen,
        selectHeldProjectSetupReview,
        selectHeldProjectSetupReviews,
        selectForManagedMachine,
        selectForMachineSetup,
        selectForMachineSetupRun,
        selectForProjectServices,
        selectInbox,
        selectActivitySummary,
        selectInboxSummary,
        selectFailedAttempts,
        selectHasUnseenTerminal,
        selectHasAttention: state => selectActivitySummary(state).hasAttention,
    };
}

export const actionOperationSelectors = createActionOperationSelectors();
