import * as React from 'react';
import { parseActionExecuteFailure, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { runLlmTaskInWorkspace } from '@/execution/llmTasks/runLlmTaskInWorkspace';
import {
    flushSessionDraftLocally, getSessionDraftSnapshot, prepareLocalSessionDraftScope,
    subscribeSessionDraft, writeNewSessionDraft, writeSessionDraftLocalSupplement,
    type SessionDraftLocalSupplement, type SessionDraftRepositoryScope,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import type { BotTemplateTryModel } from '../draft/botTemplateDraftModel';

export type BotTemplateTryTarget = Readonly<{
    serverId: string;
    accountId: string;
    machineId: string;
    rootPath: string;
    agentTargetKey: string;
    agentName: string;
}>;

type TryState = BotTemplateTryModel['state'];
const idle: TryState = { kind: 'idle' };

type TryDraft = Readonly<{
    scope: SessionDraftRepositoryScope;
    address: Readonly<{ kind: 'newSession'; draftId: string }>;
    releaseKey: string;
}>;
type HeldTry = NonNullable<SessionDraftLocalSupplement['botTemplateTry']>;

function readHeldTry(draft: TryDraft) {
    return getSessionDraftSnapshot(draft.scope, draft.address)?.localSupplement.botTemplateTry;
}

export function useBotTemplateTry({ templateKey, draft, instructions, target, getSignal }: Readonly<{
    templateKey: string | null;
    draft: TryDraft | null;
    instructions: string;
    target: BotTemplateTryTarget | undefined;
    getSignal?: () => AbortSignal;
}>): BotTemplateTryModel | undefined {
    const [current, setCurrent] = React.useState<{ templateKey: string; agentName: string; state: TryState }>();
    const pending = React.useRef<AbortController | null>(null);
    const preparedDraft = React.useRef<TryDraft | null>(null);
    const getSnapshot = React.useCallback(() => {
        if (!draft || preparedDraft.current !== draft) return undefined;
        const held = readHeldTry(draft);
        return held?.releaseKey === draft.releaseKey ? held : undefined;
    }, [draft]);
    const subscribe = React.useCallback((notify: () => void) => {
        if (!draft) return () => {};
        const unsubscribe = subscribeSessionDraft(draft.scope, draft.address, notify);
        let subscribed = true;
        fireAndForget(prepareLocalSessionDraftScope(draft.scope).then(() => {
            if (!subscribed) return;
            preparedDraft.current = draft;
            notify();
        }), { tag: 'botTemplateTry.loadDraft' });
        return () => {
            subscribed = false;
            unsubscribe();
        };
    }, [draft]);
    const held = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        setCurrent(undefined);
        return () => {
            pending.current?.abort();
            pending.current = null;
        };
    }, [templateKey]);

    const ask = React.useCallback((question: string) => {
        if (templateKey === null || !draft || !target || !question.trim() || pending.current) return;
        const controller = new AbortController();
        const { signal, dispose } = mergeAbortSignals([controller.signal, getSignal?.()]);
        if (signal.aborted) {
            dispose();
            return;
        }
        pending.current = controller;
        const { serverId, accountId, machineId, rootPath, agentTargetKey, agentName } = target;
        const marker: HeldTry = { releaseKey: draft.releaseKey, agentName, question, reason: 'app_closed' };
        const show = (state: TryState) => setCurrent({ templateKey, agentName, state });
        const settle = (state: TryState, observedOutcome = true) => {
            if (signal.aborted) return;
            show(state);
            // A lost wait leaves the question available on reopen. A stale completion cannot clear a later Ask.
            if (!observedOutcome || readHeldTry(draft) !== marker) return;
            const persist = async () => {
                writeSessionDraftLocalSupplement({ ...draft, patch: {
                    botTemplateTry: state.kind === 'interrupted' ? { ...marker, reason: state.reason } : null,
                } });
                await flushSessionDraftLocally(draft);
            };
            fireAndForget(persist(), { tag: 'botTemplateTry.settleDraft' });
        };
        const retainQuestion = async () => {
            await prepareLocalSessionDraftScope(draft.scope);
            if (signal.aborted) return;
            if (!getSessionDraftSnapshot(draft.scope, draft.address)) {
                writeNewSessionDraft({
                    scope: draft.scope, draftId: draft.address.draftId, patch: {}, materializationIntent: 'seededContext',
                });
            }
            writeSessionDraftLocalSupplement({ ...draft, patch: { botTemplateTry: marker } });
            await flushSessionDraftLocally(draft);
        };

        show({ kind: 'asking', question });
        void (async () => {
            try {
                await retainQuestion();
            } catch {
                if (!signal.aborted) show({ kind: 'failed', question, error: { code: 'session_draft_unavailable' } });
                return;
            }
            if (signal.aborted) return;
            const result = await runLlmTaskInWorkspace({
                host: { kind: 'workspace', workspace: { serverId, machineId, rootPath },
                    requester: { expectedAccountId: accountId, authority: 'present_user' } },
                task: 'side_question',
                intent: 'task',
                instructions,
                intentInput: { taskId: 'bot_template_try', input: { question } },
                resolvedRunner: {
                    v: 1, modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' },
                    permissionMode: 'read_only',
                },
                workspaceWrites: 'deny',
                continueObservationAfterTimeout: true,
                signal,
            });
            if (!result.ok) {
                const error = result.runError ?? { code: result.errorCode ?? result.error, failureCause: result.failureCause };
                if (error.code === 'execution_run_host_lost' && result.runId !== undefined) {
                    settle({ kind: 'interrupted', question, reason: 'computer_stopped' });
                } else {
                    settle({ kind: 'failed', question, error }, result.outcome !== 'unknown');
                }
                return;
            }
            const answer = result.terminal.latestToolResult;
            settle(typeof answer === 'string'
                ? { kind: 'answered', question, answer }
                : { kind: 'failed', question, error: { code: 'invalid_output' } });
        })().catch((error: unknown) => {
            const refusal = parseActionExecuteFailure(error);
            settle({ kind: 'failed', question, error: {
                code: refusal?.errorCode ?? readActionErrorCodeV1(error) ?? 'execution_run_failed',
                failureCause: refusal?.failureCause,
            } });
        }).finally(() => {
            if (pending.current === controller) pending.current = null;
            dispose();
        });
    }, [draft, getSignal, instructions, target, templateKey]);

    if (templateKey === null) return undefined;
    if (current?.templateKey === templateKey) return { agentName: current.agentName, state: current.state, ask };
    if (held) return { agentName: held.agentName, state: { kind: 'interrupted', question: held.question, reason: held.reason }, ask };
    return target ? { agentName: target.agentName, state: idle, ask } : undefined;
}
