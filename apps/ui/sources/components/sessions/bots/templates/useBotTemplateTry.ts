import * as React from 'react';
import { parseActionExecuteFailure, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { runLlmTaskInWorkspace } from '@/execution/llmTasks/runLlmTaskInWorkspace';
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

export function useBotTemplateTry({ templateKey, instructions, target, getSignal }: Readonly<{
    templateKey: string | null;
    instructions: string;
    target: BotTemplateTryTarget | undefined;
    getSignal?: () => AbortSignal;
}>): BotTemplateTryModel | undefined {
    const [current, setCurrent] = React.useState<{ templateKey: string; state: TryState }>();
    const pending = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        setCurrent(undefined);
        return () => {
            pending.current?.abort();
            pending.current = null;
        };
    }, [templateKey]);

    const ask = React.useCallback((question: string) => {
        if (templateKey === null || !target || !question.trim() || pending.current) return;
        const controller = new AbortController();
        const { signal, dispose } = mergeAbortSignals([controller.signal, getSignal?.()]);
        if (signal.aborted) {
            dispose();
            return;
        }
        pending.current = controller;
        const show = (state: TryState) => {
            if (!signal.aborted) setCurrent({ templateKey, state });
        };
        show({ kind: 'asking', question });
        const { serverId, accountId, machineId, rootPath, agentTargetKey } = target;
        void runLlmTaskInWorkspace({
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
        }).then(result => {
            if (!result.ok) {
                show({ kind: 'failed', question, reason: result.runError?.code ?? result.errorCode ?? result.error });
                return;
            }
            const answer = result.terminal.latestToolResult;
            show(typeof answer === 'string'
                ? { kind: 'answered', question, answer }
                : { kind: 'failed', question, reason: 'invalid_output' });
        }).catch((error: unknown) => {
            show({ kind: 'failed', question, reason: parseActionExecuteFailure(error)?.errorCode
                ?? readActionErrorCodeV1(error) ?? 'execution_run_failed' });
        }).finally(() => {
            if (pending.current === controller) pending.current = null;
            dispose();
        });
    }, [getSignal, instructions, target, templateKey]);

    return target && templateKey !== null
        ? { agentName: target.agentName, state: current?.templateKey === templateKey ? current.state : idle, ask }
        : undefined;
}
