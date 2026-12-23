import { join } from 'node:path';
import type { createSdkExecFixture } from '../../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';

/** Recorded Claude SDK allowance wording recognized by the real provider diagnostic. */
export async function emitRecordedClaudeSessionLimit(process: ReturnType<typeof createSdkExecFixture>['processes'][number], providerSessionId: string): Promise<void> {
    await process.emit({ type: 'assistant', uuid: 'quota-error', session_id: providerSessionId,
        isApiErrorMessage: true, error: 'rate_limit',
        message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text',
            text: "You've hit your session limit · resets 4pm (UTC)" }] } });
}

/** Keep the real selector and recovery owner over simulated Home and vendor boundaries. */
export function createClaudeModelPoolRecoveryFixture({ runId, cwd }: Readonly<{ runId: string; cwd: string }>) {
    const serviceId = 'happier.agent.claude/claude-subscription';
    const groupId = 'claude-model-pool';
    const primary = 'primary';
    const backup = 'backup';
    const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    let pool: ConnectedServiceAuthGroupSwitchState = {
        serviceId, groupId, activeProfileId: primary, generation: 1,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
        members: [primary, backup].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: new Map(),
    };
    const initialSelection = { kind: 'group', serviceId, groupId, activeProfileId: primary,
        fallbackProfileId: backup, generation: pool.generation, credentialRevision, policy: pool.policy } as const;
    const registry = new ConnectedServiceRuntimeRegistry();
    const target = registry.registerRunTarget({
        runKey: runId, pid: process.pid, agentId: 'claude',
        connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([initialSelection]),
    });
    const nowMs = Date.now;
    const storedRepeats = new Map<string, unknown>();
    const temporaryThrottleScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs, store: { read: key => storedRepeats.get(key) ?? null, write: (key, value) => { storedRepeats.set(key, value); } },
        resume: async () => { throw new Error('An exhausted pool member should rotate immediately'); },
    });
    const commits: string[] = [];
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
        // Home persistence and vendor allowance are the external boundaries.
        loadState: async () => pool,
        commitSwitch: async ({ toProfileId }) => {
            commits.push(toProfileId);
            return (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 });
        },
        probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
            pool = { ...pool, memberStatesByProfileId: new Map([primary, backup].map(profileId => [
                profileId, { quotaSnapshot: { capturedAtMs: nowMs(), staleAfterMs: 60_000,
                    effectiveRemainingPercent: profileId === primary ? 0 : 100 } },
            ])) };
            return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
        },
        applyGeneration: async ({ activeProfileId }) => {
            if (activeProfileId !== backup) throw new Error('Expected the backup account');
            return { ok: true, mode: 'restart_resume' };
        },
    });
    const accountEnvironment = (profileId: string) => ({ CLAUDE_CONFIG_DIR: join(cwd, profileId) });
    const prepareRuntimeFailureRecovery: NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']> = async ({ diagnostic, interruptedOriginId, signal }) => {
        const classification = await classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic });
        if (!classification) throw new Error('Expected Claude to report quota against the admitted pool');
        const result = await recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId }, selection: initialSelection, classification,
            switchCoordinator, temporaryThrottleScheduler, signal, nowMs, isCurrent: () => !signal.aborted,
            continuation: { interruptedOriginId, resumePromptMode: 'standard', customResumePrompt: null,
                recoveryKind: classification.kind },
        });
        if (result.status !== 'continue') return { status: 'failed' };
        return { status: 'continue', input: result.input, async prepareResume() {
            if (!result.rematerialize) throw new Error('Changing members requires new account material');
            return { values: accountEnvironment(pool.activeProfileId), unset: [] };
        } };
    };
    return {
        backup, commits, nowMs, prepareRuntimeFailureRecovery,
        primaryEnvironment: accountEnvironment(primary), backupEnvironment: accountEnvironment(backup),
        dispose: () => temporaryThrottleScheduler.dispose(),
    };
}
