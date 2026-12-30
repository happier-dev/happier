import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { isOwnComputerDefaultCandidate, listPreferredMachineIds } from '@/components/settings/pickers/resolvePreferredMachineId';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTargetKey } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

import { readLlmTaskRunnerResolutionForMachine } from './llmTaskRunnerResolution';

type RunnerChoice = AccountSettings['sideQuestionRunnerV1'];

/**
 * Where a question about another person's Session runs: an online computer of the asker, then a cloud computer
 * of theirs, then one another person lets them use. That one never holds the asker's keys, so it can't open an
 * encrypted Session. A deployed App's machine serves only its App.
 */
export function chooseSharedSessionQuestionMachine(params: Readonly<{
    session: Pick<Session, 'encryptionMode'>;
    scope: ServerAccountScope;
    machines: readonly Machine[];
    recentMachinePaths: ReadonlyArray<Readonly<{ machineId?: string | null }>>;
}>): string | null {
    const usable = params.machines.filter(machine => !machine.deploymentApp
        && (!machine.isShared || (params.session.encryptionMode === 'plain' && machine.access?.accessState === 'ready')));
    const online = listPreferredMachineIds({ scope: params.scope, machines: usable,
        recentMachinePaths: params.recentMachinePaths, onlineOnly: true });
    const byId = new Map(usable.map(machine => [machine.id, machine] as const));
    return online.find(id => isOwnComputerDefaultCandidate(byId.get(id)!))
        ?? online.find(id => !byId.get(id)!.isShared)
        ?? online[0] ?? null;
}

/**
 * Who answers there. "Same as this session" would name an Agent signed in by the Session's owner, so the
 * asker's computer picks one of its ready Agents and prefers the Session's own when it has it.
 */
export async function resolveSharedSessionQuestionRunner(params: Readonly<{
    account: Parameters<typeof readLlmTaskRunnerResolutionForMachine>[0];
    machineId: string;
    session: Session;
    choice: RunnerChoice;
    signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; runner: RunnerChoice }> | ActionExecuteFailure> {
    const { choice } = params;
    if (!('mode' in choice)) return { ok: true, runner: choice };
    const resolution = await readLlmTaskRunnerResolutionForMachine(params.account, {
        machineId: params.machineId, task: 'side_question',
        choice: { v: 1, mode: 'auto', ...(choice.permissionMode ? { permissionMode: choice.permissionMode } : {}) },
        sessionAgentTargetKey: resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session: params.session })),
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if (isActionExecuteFailure(resolution)) return resolution;
    if (resolution?.ok) return { ok: true, runner: resolution.runner };
    const errorCode = resolution?.errorCode ?? 'machine_unavailable';
    return { ok: false, errorCode, error: errorCode, ...(resolution ? { details: resolution } : {}) };
}
