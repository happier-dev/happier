import { createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { configuration } from '@/configuration';
import type { AgentIsolationEffectDependencies, ApplyAgentIsolationMemberEffectsResult } from '@/daemon/agentIsolation/agentIsolationProvisioner';
import type { AgentIsolationMemberRequester } from '@/daemon/agentIsolation/provisioning';
import { readAgentIsolationMemberLaunchIdentity } from './memberBindings';
import { readAgentIsolationMemberWorkspaceRoot } from './agentIsolationNativeIdentity';
import { isAgentIsolationMemberCliCurrent } from './memberCliRuntime';
import { observeAgentIsolationMemberLaunchReadiness } from './agentIsolationReadiness';

const VERIFIED_MEMBER_READINESS_CACHE_MAX = 256;
const verifiedMemberReadiness = new Map<string, string>(); // cacheKey -> accountId

function memberReadinessCacheKey(input: Readonly<{
  installationId: string;
  activeServerDir: string;
  homeServerIdentityId: string;
  accountId: string;
  agentUid: number;
  agentGid: number;
  home: string;
  workspaceRoot: string;
  installedCli: string;
  cliVersion: string;
}>): string {
  return [
    input.installationId,
    input.activeServerDir,
    input.homeServerIdentityId,
    input.accountId,
    String(input.agentUid),
    String(input.agentGid),
    input.home,
    input.workspaceRoot,
    input.installedCli,
    input.cliVersion,
  ].join('\0');
}

function rememberVerifiedMemberReadiness(key: string, accountId: string): void {
  if (verifiedMemberReadiness.has(key)) return;
  if (verifiedMemberReadiness.size >= VERIFIED_MEMBER_READINESS_CACHE_MAX) {
    const oldest = verifiedMemberReadiness.keys().next().value;
    if (oldest !== undefined) verifiedMemberReadiness.delete(oldest);
  }
  verifiedMemberReadiness.set(key, accountId);
}

/**
 * Invalidate cached linuxUsersV1 member readiness on any launch/isolation error,
 * retirement, or repair so the next prepare re-runs the full RunAs probe.
 */
export function invalidateVerifiedAgentIsolationMemberReadiness(filter?: Readonly<{ accountId?: string }>): void {
  if (!filter?.accountId) {
    verifiedMemberReadiness.clear();
    return;
  }
  for (const [key, accountId] of verifiedMemberReadiness) {
    if (accountId === filter.accountId) verifiedMemberReadiness.delete(key);
  }
}

export type EnsureAgentIsolationMemberInput = Readonly<{
  /** Selected by verified admission before this operation. Profile ids do not qualify Home. */
  requesterIdentity: AgentIsolationMemberRequester;
  activeServerDir: string;
  signal?: AbortSignal;
  /** Local operation/installation/cancellation custody only. No repeated Home admission. */
  verifyLocalCustody(): Promise<boolean>;
  /** Bound only by createAgentIsolationMemberOperations to its existing Action,
   * setup task, transient prompt and machineSetup native admission. Every
   * failed native qualification idempotently repairs state before payload dispatch. */
  setup(): Promise<EnsureAgentIsolationMemberResult>;
}>;
export type EnsureAgentIsolationMemberResult = (Extract<ApplyAgentIsolationMemberEffectsResult, { kind: 'not_ready' }> & Readonly<{
    operationErrorCode?: 'machine_setup_operation_unavailable';
  }>)
  | (Extract<ApplyAgentIsolationMemberEffectsResult, { kind: 'ready' }> & Readonly<{
    repaired?: true;
  }>);

/** Existing P11 provisioner owner, re-exported from agentIsolationProvisioner.
 * A ready result is one observed native identity; effective launch still
 * belongs to the fixed RunAs/agent-launch boundary.
 */
export async function ensureAgentIsolationMember(input: EnsureAgentIsolationMemberInput,
  effects: AgentIsolationEffectDependencies): Promise<EnsureAgentIsolationMemberResult> {
  const refused = (reasonCode: 'cancelled' | 'plan_stale' | 'denied' | 'mode_none'): Extract<EnsureAgentIsolationMemberResult, { kind: 'not_ready' }> =>
    ({ kind: 'not_ready', result: { outcome: 'not_applied', reasonCode } });
  try {
    const { requesterIdentity } = input;
    if (requesterIdentity.requester.installationId !== effects.elevation.installationId) return refused('plan_stale');
    if (input.signal?.aborted) return refused('cancelled');
    if (!await input.verifyLocalCustody()) return refused('plan_stale');
    if (effects.platform !== 'linux') return { kind: 'not_ready', result: { outcome: 'not_applied', reasonCode: 'platform_unsupported' } };
    const daemonObservation = effects.readDaemonObservation?.();
    const accountId = requesterIdentity.requester.accountId;
    const effectiveCli = effects.memberCliRuntime?.executable ?? effects.installedCli;
    const cliVersion = configuration.currentCliVersion ?? '';
    if (daemonObservation) {
      try {
        const backend = effects.backend ?? createMachineSetupNativeBackend({ signal: input.signal });
        const identity = await readAgentIsolationMemberLaunchIdentity({ requesterIdentity,
          activeServerDir: input.activeServerDir, signal: input.signal }, backend);
        await readAgentIsolationMemberWorkspaceRoot(identity, backend, { daemonObservation, signal: input.signal });
        const cacheKey = memberReadinessCacheKey({
          installationId: effects.elevation.installationId,
          activeServerDir: input.activeServerDir,
          homeServerIdentityId: requesterIdentity.homeServerIdentityId,
          accountId,
          agentUid: identity.agentUid,
          agentGid: identity.agentGid,
          home: identity.home,
          workspaceRoot: identity.workspaceRoot,
          installedCli: effectiveCli,
          cliVersion,
        });
        if (verifiedMemberReadiness.has(cacheKey)) {
          if (!effects.memberCliRuntime || await isAgentIsolationMemberCliCurrent(effects.memberCliRuntime)) {
            return { kind: 'ready', identity, daemonObservation };
          }
          verifiedMemberReadiness.delete(cacheKey);
        }
        const readiness = await observeAgentIsolationMemberLaunchReadiness({ installedCli: effects.installedCli,
          memberCliRuntime: effects.memberCliRuntime,
          memberIdentity: identity, signal: input.signal, system: effects.nativeReadiness?.system });
        if (readiness.kind === 'member_native_ready') {
          rememberVerifiedMemberReadiness(cacheKey, accountId);
          return { kind: 'ready', identity, daemonObservation };
        }
        invalidateVerifiedAgentIsolationMemberReadiness({ accountId });
      } catch {
        invalidateVerifiedAgentIsolationMemberReadiness({ accountId });
        if (input.signal?.aborted) return refused('cancelled');
        // Missing identity/binding/workspace or effective RunAs permission uses
        // the existing P10 mutation owner, never a separate repair path.
      }
    }
    if (input.signal?.aborted) return refused('cancelled');
    invalidateVerifiedAgentIsolationMemberReadiness({ accountId });
    const prepared = await input.setup();
    if (prepared.kind !== 'ready') return prepared;
    const readiness = await observeAgentIsolationMemberLaunchReadiness({ installedCli: effects.installedCli,
      memberCliRuntime: effects.memberCliRuntime,
      memberIdentity: prepared.identity, signal: input.signal, system: effects.nativeReadiness?.system });
    if (readiness.kind === 'member_native_ready') {
      const cacheKey = memberReadinessCacheKey({
        installationId: effects.elevation.installationId,
        activeServerDir: input.activeServerDir,
        homeServerIdentityId: requesterIdentity.homeServerIdentityId,
        accountId,
        agentUid: prepared.identity.agentUid,
        agentGid: prepared.identity.agentGid,
        home: prepared.identity.home,
        workspaceRoot: prepared.identity.workspaceRoot,
        installedCli: effectiveCli,
        cliVersion,
      });
      rememberVerifiedMemberReadiness(cacheKey, accountId);
      return { ...prepared, repaired: true };
    }
    return { ...refused('denied'), readinessCode: readiness.code,
      ...(readiness.probeFailure ? { probeFailure: readiness.probeFailure } : {}) };
  } catch { return refused(input.signal?.aborted ? 'cancelled' : 'denied'); }
}
