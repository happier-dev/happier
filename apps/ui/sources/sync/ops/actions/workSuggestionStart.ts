import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, isWorkSuggestionNoticeV1, readOwnedNoticeArtifactV1 }
    from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { WorkSuggestionDraftSource } from '@/sync/ops/sessionDrafts/workSuggestionDraftSource';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';
import { createMountedAccountNoticePort } from './mountedAccountNoticePort';
import { openSessionAuthoringSeed, type SessionAuthoringSeedInput } from './openSessionAuthoringSeed';
import { formatWorkSuggestionCopy } from './workSuggestionCopy';

type Linked = Readonly<{ kind: 'linked'; work: ActionSessionAddressV1 }>;
type Refused = Readonly<{ kind: 'refused'; errorCode: string }>;

function refused(errorCode: string): Refused {
    return { kind: 'refused', errorCode };
}

type NoticePort = ReturnType<typeof createMountedAccountNoticePort>;
async function readSuggestion(port: NoticePort, source: WorkSuggestionDraftSource) {
    const artifact = await port.read(source.artifactId);
    const notice = artifact && readOwnedNoticeArtifactV1(artifact, port.accountId);
    if (!artifact || artifact.artifactId !== source.artifactId || typeof artifact.body !== 'string'
        || notice?.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1 || !isWorkSuggestionNoticeV1(notice)) {
        return refused('usage_notice_unavailable');
    }
    const work = notice.suggestion.linkedWork;
    if (work) return { kind: 'linked', work } satisfies Linked;
    if (!sameStrictJsonValue(artifact.revision, source.revision)) return refused('usage_notice_changed');
    if (notice.status !== 'open' || notice.resolved) return refused('usage_notice_unavailable');
    return { kind: 'current' as const, artifact: { ...artifact, body: artifact.body }, notice };
}

async function withSuggestion<T>(source: WorkSuggestionDraftSource, signal: AbortSignal | undefined, apply: (
    result: Awaited<ReturnType<typeof readSuggestion>>, port: NoticePort, account: LazyActionAccountContext,
) => T | Promise<T>): Promise<T | Refused> {
    try {
        const account = await captureLazyActionAccountContext(source.scope.serverId, signal, undefined, source.scope);
        try {
            const port = createMountedAccountNoticePort(account, { ...source.scope, signal });
            return await apply(await readSuggestion(port, source), port, account);
        } finally {
            account.dispose();
        }
    } catch (error) {
        return refused(readActionErrorCodeV1(error) ?? 'usage_notice_unavailable');
    }
}

export function inspectWorkSuggestionForStart(source: WorkSuggestionDraftSource) {
    return withSuggestion(source, undefined, result => result.kind === 'current' ? { kind: 'current' as const } : result);
}

export async function openLinkedWorkSuggestion(source: WorkSuggestionDraftSource, work: ActionSessionAddressV1, signal?: AbortSignal): Promise<Linked | Refused> {
    try {
        const result = await createFrontDoorActionExecute()(SESSION_OPEN_ACTION_ID_V1, work, {
            surface: 'ui', authority: 'present_user', defaultSessionId: work.sessionId, serverId: work.serverId, signal,
            ...(areServerProfileIdentifiersEquivalent(source.scope.serverId, work.serverId) ? { expectedAccountId: source.scope.accountId } : {}),
        });
        if (!result.ok) return refused(result.errorCode);
        return { kind: 'linked', work };
    } catch (error) {
        return refused(readActionErrorCodeV1(error) ?? 'operation_unavailable');
    }
}

type SuggestionPresentation = Pick<SessionAuthoringSeedInput, 'isCurrent' | 'signal' | 'createDraftId' | 'navigateToNewSession'>;

/** Starts authoring from one private Inbox revision, with the words the person left on its card. The normal composer owns Send. */
export function openWorkSuggestion(source: WorkSuggestionDraftSource, { prompt, ...presentation }: SuggestionPresentation & Readonly<{ prompt?: string }>) {
    return withSuggestion(source, presentation.signal, async (result, _port, account) => {
        if (!presentation.isCurrent()) return refused('action_account_scope_changed');
        if (result.kind === 'refused') return result;
        if (result.kind === 'linked') return openLinkedWorkSuggestion(source, result.work, presentation.signal);
        const { target } = result.notice.source.operation;
        return openSessionAuthoringSeed({
            ...presentation,
            scope: source.scope,
            accountLifetime: account.accountLifetime,
            workSuggestion: source,
            seed: {
                prompt: prompt ?? formatWorkSuggestionCopy(result.notice.suggestion).prompt,
                ...(target.machineId === undefined ? target.directory === undefined ? {} : {
                    directoryIntent: { kind: 'path', path: target.directory },
                } : {
                    placement: { kind: 'exactTarget', serverId: target.serverId, machineId: target.machineId,
                        ...(target.directory === undefined ? {} : { directory: target.directory }) },
                }),
            },
        });
    });
}

/** Records the address established by ordinary first-input acceptance. */
export function linkStartedWorkSuggestion(source: WorkSuggestionDraftSource, work: ActionSessionAddressV1) {
    return withSuggestion(source, undefined, async (result, port): Promise<Linked | Refused> => {
        if (result.kind === 'linked' && !sameStrictJsonValue(result.work, work)) return refused('usage_notice_changed');
        if (result.kind !== 'current') return result;
        const { artifact, notice } = result;
        const suggestion = { ...notice.suggestion, linkedWork: work };
        // Preserve the admitted paired content, including presentation known to another client.
        const rawBody: Readonly<Record<string, unknown>> = JSON.parse(artifact.body);
        await port.write({
            artifactId: source.artifactId,
            retry: 'none',
            header: { ...artifact.header, ...notice, suggestion },
            body: JSON.stringify({ ...rawBody, suggestion }),
        });
        return { kind: 'linked', work };
    });
}

/** A presentation retry retains the accepted address and can only run the notice mutation. */
export async function settleStartedWorkSuggestion(source: WorkSuggestionDraftSource, work: ActionSessionAddressV1): Promise<void> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const isCurrent = () => lifetime?.isCurrent() === true && areServerAccountScopesEqual(lifetime.scope, source.scope);
    const key = `work-suggestion-link:${serverAccountScopedResourceKey(source.scope, source.artifactId)}`;
    const settle = async (): Promise<void> => {
        const result = await linkStartedWorkSuggestion(source, work);
        if (!isCurrent()) return;
        if (result.kind === 'linked') {
            retirePresentationNotice(key);
            return;
        }
        publishPresentationNotice({
            key,
            code: result.errorCode,
            message: t('inbox.actionOperations.followUpNeedsAttention'),
            severity: 'warning',
            sticky: true,
            action: { label: t('common.retry'), run: () => { if (isCurrent()) void settle(); } },
        });
    };
    await settle();
}
