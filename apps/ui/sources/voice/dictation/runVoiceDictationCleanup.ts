import type { LlmTaskHostV1 } from '@/execution/llmTasks/runLlmTaskInWorkspace';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import type { FinalizedDictationCleanup, VoiceDictationCleanupResult } from './VoiceDictationController';

/** Only the finalized text is sent. The mounted command supplies the admitted invocation and its Account. */
export async function runVoiceDictationCleanup(
    { text, sessionId, executionMachineId, signal, invocation }: Parameters<FinalizedDictationCleanup>[0],
): Promise<VoiceDictationCleanupResult> {
    if (!invocation || signal.aborted) return null;
    const account = captureActiveServerAccountScopeLifetime();
    const expectedAccountId = invocation.expectedAccountId ?? invocation.runtimeAccountId;
    if (!account || !expectedAccountId || expectedAccountId !== account.scope.accountId || !account.isCurrent()) return null;
    const { serverId } = account.scope;
    if (!invocation.serverId || !areServerProfileIdentifiersEquivalent(invocation.serverId, serverId)) return null;
    const state = storage.getState();

    const requester = { expectedAccountId, surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.actionCaller,
        callerPermissionMode: invocation.callerPermissionMode, causalPermissionAuthority: invocation.causalPermissionAuthority };
    let host: LlmTaskHostV1;
    if (sessionId !== null) {
        const session = state.sessions[sessionId];
        const target = readMachineControlTargetForSession({ serverId, sessionId });
        if (!session || !target) return null;
        host = { kind: 'session', serverId, sessionId, machineId: target.machineId, requester };
    } else {
        const rootPath = executionMachineId ? resolveServerScopedMachine(state, serverId, executionMachineId)?.metadata?.homeDir : null;
        if (!executionMachineId || !rootPath) return null;
        host = { kind: 'workspace', workspace: { serverId, machineId: executionMachineId, rootPath }, requester };
    }

    const { runLlmTaskInWorkspace } = await import('@/execution/llmTasks/runLlmTaskInWorkspace');
    if (signal.aborted || !account.isCurrent()) return null;
    const run = await runLlmTaskInWorkspace({ host, signal, task: 'voice_cleanup', intent: 'task',
        intentInput: { taskId: 'voice_cleanup', input: { transcript: text } },
    });
    if (signal.aborted || !account.isCurrent()) return null;
    if (!run.ok) {
        const { errorCode, failureCause, runError } = run;
        return {
            ...(errorCode ? { errorCode } : {}),
            ...(failureCause ? { failureCause } : {}),
            ...(runError?.providerError ? { providerError: runError.providerError } : {}),
        };
    }
    const result = run.terminal.latestToolResult ?? run.terminal.structuredMeta?.payload;
    return result && typeof result === 'object' && 'text' in result && typeof result.text === 'string' ? result.text : null;
}
