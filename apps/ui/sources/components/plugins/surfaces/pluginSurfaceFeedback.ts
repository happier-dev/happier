import {
    DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_V1, DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1,
    DatabaseConnectionShareReadOnlyLoginInputV1Schema, DatabaseConnectionShareReadOnlyInAppInputV1Schema,
    databaseConnectionReadSharePrincipals,
} from '@happier-dev/database-protocol';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ReviewCommentPublicationPlanV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type {
    InteractionTransientRequesterV1} from '@happier-dev/protocol/plugins/interactions/transientV1';
import type {
    PluginActionCurrentIntentRequest,
    PluginActionCurrentIntentResult} from '@happier-dev/protocol/plugins/actions/invocation';
import type {
    PluginLocalizedStringV2} from '@happier-dev/protocol/plugins/contributions/public-types';
import type {
    PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type {
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginUiMountedActionReferenceV1Schema, type PluginUiMountedActionReferenceV1 } from '@happier-dev/protocol/plugins/ui';

import { InternalTaskDeleteInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { canSkipHeldTaskDeletionQuestion, readTaskDeletionQuestion } from '@/components/approvals/taskDeletionReview';
import { createAppShellTransientInteractions } from '@/components/appShell/plugins/appShellQuestionInteractions';
import { presentPluginActionApprovalDescription, resolvePluginActionConfirmationDecision } from '@/sync/domains/plugins/ui/actionPresentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readCurrentAppShellPluginUiTranslationRuntime } from '@/components/appShell/plugins/committedPluginUiProjection';
import { readConnectedAccountTargetName } from '@/components/settings/connectedServices/model/readConnectedAccountTargetName';
import { readArtifactTitleProjection } from '@/components/artifacts/useArtifactTitleProjections';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { sync } from '@/sync/sync';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { getPreferredLanguage, t } from '@/text';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { resolvePluginUiClientExecutablePlatform, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { readSourceTaskTransitionOperandFormatter } from '@/components/approvals/sourceTaskTransitionOperandNames';
import { formatWorkItemTransitionOperand, readWorkItemTransitionSubject } from '@/components/boards/model/workItemTransitionNames';
import {
    holdsPlace,
    publishPresentationNotice,
    readPresentationNotices,
    retirePresentationNotice,
    subscribePresentationNotices,
    type PresentationNoticeSeverity,
} from '@/components/sessions/presentation/presentationNotices';

import type {
    PluginSurfaceHostApiMethodHandler,
    PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';
import { createPluginSurfaceHostApiError } from './createPluginSurfaceHostApi';

/**
 * The mounted `notify` / `confirm` handlers (§3.4).
 *
 * Both delegate to Happier's existing owners rather than introducing a
 * plugin-only feedback, confirmation or approval concept (UI-T21):
 *
 * - `notify` publishes to the app's single presentation notice owner, the same
 *   one the daemon `PresentationService.notify` command stream drives;
 * - `confirm` presents through the app-scope transient Interaction owner; the
 *   host adapter only maps its typed settlement back to the public UI method.
 *
 * `confirm` deliberately does NOT call `Modal.confirm` directly. That was a
 * second confirmation lifecycle for one concept, and because it could only check
 * currentness before opening the dialog, a surface that retired while the user
 * was still deciding still received a boolean settlement (§3.5, r0.9).
 *
 * Ordinary confirmations are unconditional. An Action-bound confirmation for
 * a direct UI write consumes the same host-resolved Action policy as dispatch.
 */
const NOTIFY_SEVERITIES: readonly PresentationNoticeSeverity[] = Object.freeze([
    'info',
    'warning',
    'error',
]);

function readRecord(value: PluginUiJsonValueV1 | undefined): Readonly<Record<string, PluginUiJsonValueV1>> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, PluginUiJsonValueV1>>
        : null;
}

function readMessage(payload: Readonly<Record<string, PluginUiJsonValueV1>> | null): string | null {
    const message = payload?.message;
    return typeof message === 'string' && message.trim().length > 0 ? message : null;
}

function readSeverity(payload: Readonly<Record<string, PluginUiJsonValueV1>> | null): PresentationNoticeSeverity {
    const severity = payload?.severity;
    return typeof severity === 'string' && NOTIFY_SEVERITIES.includes(severity as PresentationNoticeSeverity)
        ? severity as PresentationNoticeSeverity
        : 'info';
}

function readTitle(payload: Readonly<Record<string, PluginUiJsonValueV1>> | null): string | null {
    const title = payload?.title;
    return typeof title === 'string' && title.trim().length > 0 ? title : null;
}

function invalidPayload(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('invalid_payload', [reason]);
}

function staleSurface(): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('stale_surface', ['plugin_ui_generation_retired']);
}

export type CreatePluginSurfaceFeedbackHandlersInput = Readonly<{
    /** The surface whose retirement retires this plugin's pending feedback. */
    surfaceId: string;
    accountScope?: ServerAccountScope;
    /** The Account the page belongs to; its notices never outlast it. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    /**
     * The mount's admitted UI projection, used only to resolve the author's
     * declared Action-confirmation wording for the current locale.
     */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** Exact mounted provenance; without it confirmation fails closed. */
    interactionRequester?: InteractionTransientRequesterV1;
    /** Host-owned currentness: a retired mount must not reach the user. */
    isCurrent?: () => boolean;
    resolveActionPolicy?: (reference: PluginUiMountedActionReferenceV1) => Readonly<{ enabled: boolean; approvalRequired: boolean }> | null;
}>;

export type PluginSurfaceFeedbackHandlers = Readonly<{
    notify: PluginSurfaceHostApiMethodHandler;
    confirm: PluginSurfaceHostApiMethodHandler;
    /**
     * The Action present-user gate consumes this exact incumbent interaction
     * owner; it is not a second confirmation lifecycle for client Actions.
     */
    requestCurrentIntent?: (
        request: PluginActionCurrentIntentRequest<PluginProjectedActionV2>,
    ) => Promise<PluginActionCurrentIntentResult>;
    /** Retire anything this surface put on screen. Idempotent. */
    dispose: () => void;
}>;

type ConfirmationOperandRow = ReturnType<typeof projectTargetActionApprovalOperandRows>[number];

/** Whatever names something reads by its name and a moment as a date; every other member by its own value. */
function readConfirmationMember({ value, reference, valueFormat }: Pick<ConfirmationOperandRow, 'value' | 'reference' | 'valueFormat'>): string {
    if (valueFormat === 'timestamp') return formatAsOfTime(Number(value));
    if (valueFormat === 'boolean') return t(value === 'true' ? 'common.yes' : 'common.no');
    const state = storage.getState();
    if (reference?.kind === 'connectedAccount') {
        return readConnectedAccountTargetName(state.profileScope, reference)?.accessibilityLabel ?? t('approvals.referenceNameUnavailable');
    }
    if (reference?.kind === 'machine') {
        const machine = resolveServerScopedMachine(state, reference.serverId ?? state.profileScope?.serverId, reference.id);
        return getSettledMachineDisplayName(machine) ?? t('approvals.referenceNameUnavailable');
    }
    if (reference?.kind === 'session') {
        const address = { sessionId: reference.id, serverId: reference.serverId ?? state.profileScope?.serverId ?? null };
        return (readSessionRecordingVisibility()(address) && readSessionDisplayTitle(address)?.trim()) || t('approvals.referenceNameUnavailable');
    }
    if (reference?.kind !== 'artifact') return value;
    return readArtifactTitleProjection(state, state.profileScope, reference.id)?.trim() || t('approvals.referenceNameUnavailable');
}

/**
 * One declared operand in a plain dialog: a structured value reads by its members. Every declared operand stays in the
 * dialog; one with nothing readable in it keeps its exact value.
 */
function readConfirmationOperand(row: ConfirmationOperandRow): string {
    const members = row.entries?.flatMap(({ label, value, technical, reference, valueFormat }) => technical || value === null ? []
        : [`${/^\d+$/.test(label) ? '' : `${label} `}${readConfirmationMember({ value, ...(reference ? { reference } : {}), ...(valueFormat ? { valueFormat } : {}) })}`]);
    return members?.length ? members.join(', ') : readConfirmationMember(row);
}

/**
 * The question a person answers after composing a review, the same for every service: the words of the button they
 * pressed, then where it goes and what it is. The publish step behind it shows the comments, the summary and the commit
 * in full; a spoken read-back and a retained approval still say all of it.
 */
function askComposedReviewPublication(input: unknown, rows: readonly ConfirmationOperandRow[]) {
    const plan = ReviewCommentPublicationPlanV1Schema.safeParse(
        input && typeof input === 'object' && 'publicationPlan' in input ? input.publicationPlan : undefined).data;
    if (!plan) return null;
    const count = plan.entries.length;
    const confirmLabel = count === 0 ? t('ui.pluginUi.reviewPublication.publishReview')
        : count === 1 ? t('ui.pluginUi.reviewPublication.publishOne')
        : t('ui.pluginUi.reviewPublication.publishMany', { count: String(count) });
    const remaining = [...rows];
    const take = (path: string) => {
        const index = remaining.findIndex(row => row.path === path || row.path.endsWith(`.${path}`));
        return index < 0 ? undefined : remaining.splice(index, 1)[0];
    };
    const say = (row: ConfirmationOperandRow | undefined) => row && `${row.title}: ${readConfirmationOperand(row)}`;
    const repository = take('routingToken');
    const item = take('localRef.entryId');
    const account = take('instance.locator.displayLabel');
    const comments = take('publicationPlan.entries.[].body');
    const verdict = take('publicationPlan.verdict.kind');
    take('publicationPlan.headRevision');
    take('publicationPlan.verdict.body');
    const where = [repository && readConfirmationOperand(repository), item && `#${readConfirmationOperand(item)}`].filter(Boolean).join(' ');
    return {
        title: t('ui.pluginUi.reviewPublication.publishQuestion', { action: confirmLabel }),
        confirmLabel,
        message: [
            [where, say(account)].filter(Boolean).join(' · '),
            [comments && `${comments.title}: ${count}`, say(verdict)].filter(Boolean).join(' · '),
            // Whatever else the service asks the person to decide stays in the question.
            ...remaining.map(say),
        ].filter(Boolean).join('\n'),
    };
}

/** A Team reads by its name: the one this App already shows, else the same authorized read as in an ordinary approval. */
async function nameTeamOperands(rows: readonly ConfirmationOperandRow[], input: Readonly<{ isCurrent: () => boolean }>,
    signal?: AbortSignal): Promise<readonly ConfirmationOperandRow[]> {
    const subjects = rows.flatMap(row => [row, ...(row.entries ?? [])]).flatMap(({ reference }) =>
        reference?.kind === 'team' ? [{ kind: 'team' as const, teamId: reference.id }] : []);
    const scope = storage.getState().profileScope;
    if (subjects.length === 0) return rows;
    const [{ readSharePrincipalNames }, { sharePrincipalKey }, { getTeamSnapshot, readTeamsDirectoryRow }] = await Promise.all([
        import('@/components/sharing/sharePrincipalNames'), import('@/components/sharing/sharePrincipalPresentation'),
        import('@/sync/store/teams/teamsSnapshots')]);
    const shownName = (teamId: string) => scope ? (getTeamSnapshot(scope, { serverId: scope.serverId, teamId })?.data
        ?? readTeamsDirectoryRow(scope, teamId))?.name : undefined;
    const unread = subjects.filter(({ teamId }) => !shownName(teamId));
    const names = scope && unread.length > 0 ? await readSharePrincipalNames(unread, scope, signal, input.isCurrent) : undefined;
    const name = <Member extends Pick<ConfirmationOperandRow, 'value' | 'reference'>>(member: Member): Member =>
        member.reference?.kind !== 'team' ? member : { ...member, reference: undefined,
            value: shownName(member.reference.id) ?? names?.get(sharePrincipalKey({ kind: 'team', teamId: member.reference.id })) ?? t('approvals.referenceNameUnavailable') };
    return rows.map(row => ({ ...name(row), ...(row.entries ? { entries: row.entries.map(entry => entry.value === null ? entry : name({ ...entry, value: entry.value })) } : {}) }));
}

/** A question about moving a Task names it as its card does. Any other Action keeps its own reading. */
async function readWorkItemOperandNames(projection: PluginUiProjectionModel | null | undefined,
    request: Pick<PluginActionCurrentIntentRequest<PluginProjectedActionV2>, 'action' | 'input' | 'signal'>) {
    const subject = readWorkItemTransitionSubject(projection, { pluginId: request.action.pluginId, localId: request.action.id }, request.input);
    if (!subject) return undefined;
    // The reader's own Action services come from this dispatcher.
    const { readBoardTaskItems } = await import('@/components/boards/model/boardTaskItems');
    const read = await readBoardTaskItems({ serverId: subject.ref.qualifiedId.serverId, refs: [subject.ref], sessions: [], sources: [subject.source],
        platform: resolvePluginUiClientExecutablePlatform(), signal: request.signal ?? new AbortController().signal,
        pluginUiProjection: projection }).catch(() => null);
    const item = read?.items.get(subject.key);
    return (path: string, value: unknown) => formatWorkItemTransitionOperand(item, path, value);
}

async function readDatabaseShareAudience(
    action: PluginProjectedActionV2, raw: unknown, scope: ServerAccountScope | undefined,
    isCurrent: () => boolean, signal?: AbortSignal,
): Promise<readonly string[]> {
    if (action.pluginId !== DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_V1.pluginId) return [];
    const contract = action.id === DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_V1.localId ? DatabaseConnectionShareReadOnlyLoginInputV1Schema
        : action.id === DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1.localId ? DatabaseConnectionShareReadOnlyInAppInputV1Schema : undefined;
    const review = contract?.safeParse(raw);
    if (!review?.success || !('principals' in review.data.audience)) return [];
    const principals = databaseConnectionReadSharePrincipals(review.data.audience);
    const [{ readShareGroupGuests, readSharePrincipalNames }, { sharePrincipalKey }] = await Promise.all([
        import('@/components/sharing/sharePrincipalNames'), import('@/components/sharing/sharePrincipalPresentation'),
    ]);
    const [names, guests] = await Promise.all([
        scope ? readSharePrincipalNames(principals, scope, signal, isCurrent) : undefined,
        scope ? readShareGroupGuests(principals, scope, signal) : undefined,
    ]);
    const nameOf = (principal: (typeof principals)[number]) =>
        names?.get(sharePrincipalKey(principal)) ?? t('approvals.referenceNameUnavailable');
    return [
        principals.map(nameOf).join(', '),
        ...principals.flatMap(principal => {
            if (principal.kind !== 'group') return [];
            const hasGuests = guests?.get(sharePrincipalKey(principal));
            return hasGuests === false ? [] : [t(hasGuests
                ? 'shareSheet.documents.chartParts.groupGuests' : 'shareSheet.documents.chartParts.groupGuestsUnknown',
            { name: nameOf(principal) })];
        }),
    ];
}

/** One localized disclosure for tap and spoken read-back, from the prepared operands. */
export async function preparePluginActionConfirmation(input: Readonly<{
    pluginUiProjection?: PluginUiProjectionModel | null;
    isCurrent: () => boolean;
    accountScope?: ServerAccountScope;
    /** The person asked for this from the form that showed the full content. */
    composedByPerson?: boolean;
    heldWithUndo?: true;
}>, request: Pick<PluginActionCurrentIntentRequest<PluginProjectedActionV2>, 'action' | 'input' | 'signal'>) {
    if (request.action.pluginId === INTERNAL_TASK_SOURCE_V1.pluginId && request.action.id === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1
        && request.input && typeof request.input === 'object' && 'v' in request.input) {
        const { v: _version, ...args } = request.input;
        const task = InternalTaskDeleteInputSchema.safeParse(args).data;
        if (task?.expected) {
            const scope = input.accountScope;
            let reading = { text: task.taskId, named: false };
            let skipQuestion = false;
            if (scope) {
                const [{ captureLazyActionAccountContext }, { readActionApprovalSubject }, { readApprovalReferenceForConfirmation, readApprovalTaskSnapshot }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'), import('@/components/approvals/actionApprovalPresentation'),
                    import('@/components/approvals/approvalReferenceReading'),
                ]);
                const account = await captureLazyActionAccountContext(scope.serverId, request.signal, undefined, scope).catch(() => null);
                if (account) {
                    try {
                        const reference = readActionApprovalSubject({ actionId: INTERNAL_TASK_DELETE_ACTION_ID_V1, actionArgs: task, serverId: scope.serverId });
                        if (input.heldWithUndo && reference?.kind === 'task') {
                            const snapshot = await readApprovalTaskSnapshot(reference, account, request.signal);
                            const title = snapshot?.title.trim();
                            if (title) reading = { text: title, named: true };
                            skipQuestion = await canSkipHeldTaskDeletionQuestion(task.expected, snapshot, async () => {
                                const { executeInternalTaskHostAction } = await import('@/sync/ops/actions/internalTaskAction');
                                const { taskId, ownerAccountId } = task;
                                const access = await executeInternalTaskHostAction({ actionId: 'tasks.internal.grants',
                                    input: { taskId, ...(ownerAccountId === undefined ? {} : { ownerAccountId }) },
                                    signal: request.signal }, account).catch(() => null);
                                return access?.status === 'access' && access.access === 'owner' && access.grants.length === 0;
                            });
                        } else {
                            reading = await readApprovalReferenceForConfirmation(reference, account, request.signal);
                        }
                    } finally { account.dispose(); }
                }
            }
            if (!input.isCurrent() || request.signal?.aborted) return null;
            return { ...readTaskDeletionQuestion(task.expected, reading, input.heldWithUndo), skipQuestion };
        }
    }
    const projection = input.pluginUiProjection;
    const owner = readCurrentAppShellPluginUiTranslationRuntime(projection);
    const scoped = owner && projection && !owner.matchesSource(projection, request.action.pluginId)
        ? owner.createScopedRuntime(projection) : null;
    const runtime = scoped ?? owner;
    const locale = getPreferredLanguage();
    if (runtime) {
        try { await runtime.demand(request.action.pluginId, locale); }
        catch { /* The admitted author's fallback remains available. */ }
    }
    if (!input.isCurrent() || request.signal?.aborted) {
        scoped?.dispose();
        return null;
    }
    const resolve = createPluginLocalizedTextResolver({ projection, runtime, locale });
    const readConfirmationText = (value: PluginLocalizedStringV2) => resolve(request.action.pluginId, value);
    // A non-safe Action always declares its own wording. An Action asked
    // about only because of the person's Ask-first setting may not, so it
    // is presented by its own title and description.
    const declaredConfirmation = request.action.confirmation;
    const reviewedInput = declaredConfirmation?.inputFields?.length || declaredConfirmation?.numberedTitle || declaredConfirmation?.variant
        ? projectTargetActionApprovalInput(request.input,
            readActionSecretInputPaths(request.action, request.input, { includeInactive: true }))
        : null;
    const declaredPresentation = resolveTargetActionConfirmationPresentation(declaredConfirmation, reviewedInput);
    const confirmation = declaredPresentation ?? { title: request.action.title };
    const title = readConfirmationText(confirmation.title);
    // The description is all that says what an undeclared confirmation does: shown as the plugin's own words, whoever
    // they were written for.
    const body = declaredPresentation ? declaredPresentation.body ? readConfirmationText(declaredPresentation.body) : null
        : presentPluginActionApprovalDescription(request.action.description ? readConfirmationText(request.action.description) : null);
    const fields = 'inputFields' in confirmation ? confirmation.inputFields ?? [] : [];
    const formatOperand = fields.length > 0
        ? await readWorkItemOperandNames(projection, request)
            ?? readSourceTaskTransitionOperandFormatter(request.action.pluginId, request.input)
        : undefined;
    if (!input.isCurrent() || request.signal?.aborted) {
        scoped?.dispose();
        return null;
    }
    const rows = await nameTeamOperands(reviewedInput
        ? projectTargetActionApprovalOperandRows(reviewedInput, fields, readConfirmationText, formatOperand) : [], input, request.signal);
    if (!input.isCurrent() || request.signal?.aborted) {
        scoped?.dispose();
        return null;
    }
    // Saved content this App hasn't opened yet (a design drawn a moment ago) is read first, so the question can name it.
    const state = storage.getState();
    const unread = rows.flatMap(row => [row, ...(row.entries ?? [])]).flatMap(({ reference }) => reference?.kind === 'artifact'
        && readArtifactTitleProjection(state, state.profileScope, reference.id) === undefined ? [reference.id] : []);
    if (unread.length > 0) {
        try { await sync.refreshArtifactsByIds(unread, request.signal ? { signal: request.signal } : undefined); }
        catch { /* The question still says that the name can't be shown. */ }
        if (!input.isCurrent() || request.signal?.aborted) {
            scoped?.dispose();
            return null;
        }
    }
    const decision = resolvePluginActionConfirmationDecision(request.action, declaredPresentation, readConfirmationText);
    const composed = input.composedByPerson ? askComposedReviewPublication(reviewedInput?.input, rows) : null;
    if (composed) {
        scoped?.dispose();
        return { ...decision, ...composed, message: composed.message || composed.title };
    }
    const audience = await readDatabaseShareAudience(request.action, request.input, input.accountScope, input.isCurrent, request.signal);
    if (!input.isCurrent() || request.signal?.aborted) {
        scoped?.dispose();
        return null;
    }
    const operands = rows.map(row => `${row.title}: ${readConfirmationOperand(row)}`);
    // A title-only confirmation is not repeated above its reviewed fields; with neither, the
    // app-shell confirmation drops a body equal to its title.
    const message = [body, [...operands, ...audience].join('\n')].filter(Boolean).join('\n\n') || title;
    scoped?.dispose();
    return { title, message, ...decision };
}

export function createPluginActionCurrentIntentHandler(input: Readonly<{
    requester: InteractionTransientRequesterV1;
    signal?: AbortSignal;
    isCurrent: () => boolean;
    accountScope?: ServerAccountScope;
    /**
     * The caller's admitted UI projection. Absent means no translation
     * authority is reachable here and the author's declared fallback wording is
     * shown; every caller that owns a projection must supply it.
     */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** The mounted surface that asks showed the person the full content. */
    composedByPerson?: boolean;
    /** Another person wrote the button that was pressed. */
    fromAnotherPerson?: boolean;
}>): (
    request: PluginActionCurrentIntentRequest<PluginProjectedActionV2>,
    options?: Readonly<{ heldWithUndo?: true }>,
) => Promise<PluginActionCurrentIntentResult> {
    const interactions = createAppShellTransientInteractions({
        requester: input.requester,
        signal: input.signal ?? new AbortController().signal,
        isCurrent: input.isCurrent,
    });
    return async (request, options) => {
        if (!input.isCurrent()) {
            return Object.freeze({
                status: 'unavailable' as const,
                code: 'plugin_action_generation_retired',
            });
        }
        const presentation = await preparePluginActionConfirmation(options ? { ...input, ...options } : input, request);
        if (!presentation) return { status: 'unavailable', code: 'plugin_action_generation_retired' };
        if ('skipQuestion' in presentation && presentation.skipQuestion) {
            return { status: 'approved', fingerprint: request.fingerprint };
        }
        const { title, confirmLabel, destructive } = presentation;
        const message = input.fromAnotherPerson
            ? [t('actionConfirmations.buttonFromAnotherPerson'), presentation.message].join('\n\n') : presentation.message;
        const outcome = await interactions.confirm({
            kind: 'confirmation',
            title,
            message,
        }, {
            ...(request.signal ? { signal: request.signal } : {}),
            presentationContext: {
                title,
                ...(confirmLabel === undefined ? {} : { confirmLabel }),
                ...(destructive ? { destructive: true } : {}),
                ...('question' in presentation && presentation.question ? { question: true } : {}),
            },
        });
        if (!input.isCurrent()) {
            return Object.freeze({
                status: 'unavailable' as const,
                code: 'plugin_action_generation_retired',
            });
        }
        if (outcome.status === 'approved') {
            return Object.freeze({
                status: 'approved' as const,
                fingerprint: request.fingerprint,
            });
        }
        if (outcome.status === 'declined' || outcome.status === 'userCancelled') {
            return Object.freeze({
                status: 'rejected' as const,
                code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE,
            });
        }
        return Object.freeze({
            status: 'unavailable' as const,
            code: 'plugin_action_current_intent_unavailable',
            data: { details: { currentIntentPresentation: {
                status: outcome.status,
                requestId: outcome.requestId,
            } } },
        });
    };
}

// Two pages of one contribution share a surface id, and a notice can outlast its page.
let noticeSequence = 0;

export function createPluginSurfaceFeedbackHandlers(
    input: CreatePluginSurfaceFeedbackHandlersInput,
): PluginSurfaceFeedbackHandlers {
    const accountLifetime = input.accountLifetime ? readServerAccountScopeOwnerLifetime(input.accountLifetime) : null;
    let disposed = false;
    const publishedKeys = new Set<string>();
    const isCurrent = (): boolean => !disposed && input.isCurrent?.() !== false;
    /**
     * Retirement of this surface. Disposal aborts it, which is how a confirmation
     * that is still on screen gets dismissed rather than left waiting for an
     * answer nobody can act on.
     */
    const retirement = new AbortController();
    const interactions = input.interactionRequester
        ? createAppShellTransientInteractions({
            requester: input.interactionRequester,
            signal: retirement.signal,
            isCurrent,
        })
        : null;

    const notify: PluginSurfaceHostApiMethodHandler = (
        request: PluginUiHostApiRequestEnvelopeV1,
    ): PluginUiJsonValueV1 => {
        const payload = readRecord(request.payload);
        const message = readMessage(payload);
        if (!message) return invalidPayload('plugin_surface_notify_message_invalid');
        if (!isCurrent()) return staleSurface();
        noticeSequence += 1;
        const key = `plugin-surface:${input.surfaceId}:${noticeSequence}`;
        publishedKeys.add(key);
        publishPresentationNotice({ key, message, severity: readSeverity(payload) });
        if (accountLifetime) {
            const retirement = accountLifetime.onRetire(() => retirePresentationNotice(key));
            const unsubscribe = subscribePresentationNotices(() => {
                if (readPresentationNotices().some((notice) => notice.key === key)) return;
                unsubscribe();
                retirement.dispose();
            });
        }
        return null;
    };

    const confirm: PluginSurfaceHostApiMethodHandler = async (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const payload = readRecord(request.payload);
        const message = readMessage(payload);
        if (!message) return invalidPayload('plugin_surface_confirm_message_invalid');
        if (!isCurrent()) return staleSurface();
        const title = readTitle(payload);
        if (payload?.action !== undefined) {
            const action = PluginUiMountedActionReferenceV1Schema.safeParse(payload.action);
            if (!action.success) return invalidPayload('plugin_surface_confirm_action_invalid');
            const policy = input.resolveActionPolicy?.(action.data);
            if (!policy) {
                return createPluginSurfaceHostApiError('unavailable', ['plugin_surface_confirm_action_unavailable']);
            }
            if (!policy.enabled) return createPluginSurfaceHostApiError('denied', ['plugin_action_disabled'], undefined,
                { details: { reason: 'plugin_action_disabled' } });
            if (!policy.approvalRequired) return { confirmed: true };
        }
        if (!interactions) {
            return createPluginSurfaceHostApiError(
                'unavailable',
                ['plugin_surface_confirm_requester_unavailable'],
            );
        }
        const outcome = await interactions.confirm({
            kind: 'confirmation',
            message,
            ...(title ? { title } : {}),
        }, {
            // The author's own cancellation is requester cancellation for the
            // whole in-flight window, including a dialog already on screen.
            ...(options?.signal ? { signal: options.signal } : {}),
            presentationContext: { title },
        });
        // `unavailable` is not a decline. The author must be able to tell "the
        // user said no" from "the UI could never deliver an answer", which a bare
        // boolean destroys — so the second becomes a typed host error, stale when
        // this surface retired and plainly unavailable when the app could not
        // present the dialog at all.
        if (outcome.status !== 'approved' && outcome.status !== 'declined' && outcome.status !== 'userCancelled') {
            return isCurrent()
                ? createPluginSurfaceHostApiError(
                    'unavailable',
                    ['plugin_surface_confirm_unavailable'],
                )
                : staleSurface();
        }
        return { confirmed: outcome.status === 'approved' };
    };

    const requestCurrentIntent = interactions && input.interactionRequester
        ? createPluginActionCurrentIntentHandler({
            requester: input.interactionRequester,
            signal: retirement.signal,
            isCurrent,
            accountScope: input.accountScope,
            pluginUiProjection: input.pluginUiProjection,
            composedByPerson: true,
        })
        : undefined;

    return Object.freeze({
        notify,
        confirm,
        ...(requestCurrentIntent === undefined ? {} : { requestCurrentIntent }),
        dispose: () => {
            if (disposed) return;
            // Ordered deliberately: `disposed` first, so the confirmation owner
            // already reads this surface as non-current when the abort reaches
            // it and settles `unavailable` rather than a decline the user never
            // made. Then abort, which dismisses a dialog still on screen.
            disposed = true;
            retirement.abort();
            // A plain notice keeps its usual short time after the page, as long as its Account is the current one.
            const staysAfterPage = accountLifetime?.isCurrent() === true;
            for (const notice of readPresentationNotices()) {
                if (publishedKeys.has(notice.key) && (!staysAfterPage || holdsPlace(notice))) retirePresentationNotice(notice.key);
            }
            publishedKeys.clear();
        },
    });
}
