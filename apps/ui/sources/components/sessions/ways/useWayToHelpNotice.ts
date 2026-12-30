import * as React from 'react';
import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { INBOX_NOTICE_DISMISS_ACTION_ID_V1, INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { AccountNoticeDismissActionResultV1Schema } from '@happier-dev/protocol/activity/accountNoticeDismissalV1';

import { inboxNoticeLaterChoices } from '@/components/inbox/inboxLaterChoices';
import { alertInboxNoticeDismissalFailure } from '@/components/inbox/noticeDismissalFailure';
import { showLaterChoices } from '@/components/reminders/laterMenu/showLaterChoices';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { openLinkedWorkSuggestion, openWorkSuggestion } from '@/sync/ops/actions/workSuggestionStart';
import { formatWorkSuggestionCopy } from '@/sync/ops/actions/workSuggestionCopy';
import { t } from '@/text';
import type { WayToHelpCardProps } from './WayToHelpCard';
import { readWayToHelp } from './wayToHelp';

const execute = createFrontDoorActionExecute();

function settled(result: ActionExecuteResult): unknown {
    if (!result.ok) throw createActionExecuteFailureError(result);
    return result.result;
}

/** What the one card does, wherever it stands (its window, the Inbox, Home, the Run): each answer goes to the notice's own Action. */
export function useWayToHelpNotice(entry: AccountNoticeArtifact | null, scope: ServerAccountScope | null, onDone?: () => void):
    Omit<WayToHelpCardProps, 'testID' | 'titled'> | null {
    const [pending, setPending] = React.useState<WayToHelpCardProps['pending']>(null);
    const [written, setWritten] = React.useState<string | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const way = React.useMemo(() => entry && readWayToHelp(entry.header), [entry]);
    if (!entry || !way || !scope) return null;
    const { artifact, header } = entry;
    const revision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion ?? 0 };
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
    const message = written ?? formatWorkSuggestionCopy(way).prompt;
    const remind = async (remindAt: number | null, signal?: AbortSignal) => {
        settled(await execute(INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1, { artifactId: artifact.id, remindAt, ...(remindAt === null ? {} : { expectedRevision: revision }) }, { ...context, signal }));
    };
    const attempt = async (kind: NonNullable<typeof pending>, run: () => Promise<void>) => {
        setPending(kind);
        try { await run(); } catch (error) { alertInboxNoticeDismissalFailure(error); } finally { if (mounted.current) setPending(null); }
    };
    // One place for "that is done, take it back": the same key, so a second answer replaces the first.
    const offerUndo = (text: string, undo: () => Promise<void>) => publishPresentationNotice({ key: `way-to-help:${artifact.id}`, severity: 'info', message: text, emphasis: way.itemTitle,
        undo: { label: t('common.undo'), run: () => void undo().catch(() => publishPresentationNotice({ key: `way-to-help:${artifact.id}`, severity: 'error', message: t('waysToHelp.undoFailed') })) } });
    const open = async (start: () => ReturnType<typeof openWorkSuggestion>) => {
        const outcome = await start();
        if (outcome.kind === 'refused') throw createActionExecuteFailureError({ ok: false, errorCode: outcome.errorCode, error: outcome.errorCode });
        if (outcome.kind === 'opened' || outcome.kind === 'linked') onDone?.();
    };
    return {
        way, message, onChangeMessage: setWritten, pending,
        onStart: () => void attempt('start', () => open(() => openWorkSuggestion({ scope, artifactId: artifact.id, revision }, { isCurrent: () => mounted.current, prompt: message }))),
        onOpenWork: () => {
            const work = header.suggestion?.linkedWork;
            if (work) void attempt('open', () => open(() => openLinkedWorkSuggestion({ scope, artifactId: artifact.id, revision }, work)));
        },
        onLater: () => void showLaterChoices(inboxNoticeLaterChoices({ entry, onSetReminder: remind })).then((written) => {
            if (!written) return;
            offerUndo(t('waysToHelp.laterDone', { item: way.itemTitle }), () => remind(null));
            onDone?.();
        }),
        onNotAgain: reason => void attempt('dismiss', async () => {
            const result = AccountNoticeDismissActionResultV1Schema.parse(settled(await execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1,
                { artifactId: artifact.id, expectedRevision: revision, operation: 'dismiss', ...(reason ? { reason } : {}) }, context)));
            if (result.status === 'dismissed' && 'revision' in result) offerUndo(t('waysToHelp.notAgainDone', { item: way.itemTitle }), async () => {
                settled(await execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, { artifactId: artifact.id, expectedRevision: result.revision, operation: 'undo' }, context));
            });
            onDone?.();
        }),
    };
}
