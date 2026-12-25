import type { ActionExecutorContext } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { describe, expect, it, vi } from 'vitest';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { CliSessionActionTransport } from '../../transport/cliActionTransport';
import { createCliReviewSessionSetupReader } from './reviewSessionSetup';

const sessionId = 'c111111111111111111111111';
const CODEX = 'agent:happier.agent.codex/codex';
const CLAUDE = 'agent:happier.agent.claude/claude';
const applied = { status: 'applied' as const, backendTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  modelId: 'session-model', modelSelection: { agentTargetKey: CODEX, providerConnectionId: 'session-provider', modelId: 'session-model' },
  connectedServices: null };
const own: ActionExecutorContext = { surface: 'cli', actionCaller: { kind: 'host' }, authority: 'present_user' };
const machine = { custodianAccountId: 'installed-account', machineId: 'machine', installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };

const role = (modelId: string | null) => ({ name: 'Reviewer', instructions: [], runsAs: { kind: 'background_run' as const, intent: 'review' as const }, enabled: true,
  workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, ...(modelId ? { engine: { agentTargetKey: CODEX, modelId } } : {}) });

/** Home and the Session's own host are the boundaries: one Session, stopped or running, and what it answers. */
function createSessionHost(options: Readonly<{ active?: boolean; level?: 'owner' | 'edit'; selection?: unknown; resumeFails?: true;
  roles?: Readonly<Record<string, string | null>>; frozenRole?: string; changedRole?: string }> = {}) {
  const rawSession = createSessionRecordFixture({ id: sessionId, active: options.active ?? true, encryptionMode: 'plain',
    metadata: JSON.stringify({ path: '/repo', machineId: 'machine', flavor: 'codex' }) });
  let running = rawSession.active;
  const asked: unknown[] = [];
  const readReadyAccountRoleOverrides = vi.fn(async () => ({ status: 'ready' as const, overrides: {} }));
  const resolveTransportForSession = vi.fn(async () => ({ ok: true, sessionId, mode: 'plain', ctx: null, homeServerIdentityId: 'home',
    accountEncryptionCurrentness: { mode: 'plain' }, rawSession: { ...rawSession, effectiveAccess: { level: options.level ?? 'owner' } },
  }) as unknown as Awaited<ReturnType<CliSessionActionTransport['resolveTransportForSession']>>);
  const read = createCliReviewSessionSetupReader({ sessionId: 'caller-session' }, {
    resolveTransportForSession,
    readTransportSessionOwnerMetadata: () => ({ flavor: 'codex', work: { sessionRolesV1: { notes: '',
      sessionRoles: options.frozenRole ? { [options.frozenRole]: { ...role('session-model'), roleId: options.frozenRole } } : {},
      overrides: options.changedRole ? { [options.changedRole]: { roleId: options.changedRole, engine: { agentTargetKey: CODEX, modelId: 'chosen-here' } } } : {},
    } } }),
    readRoleSources: async (_signal, scope) => ({ status: 'ready', diagnostics: [], entries: (scope?.roleIds ?? []).map(roleId => ({
      roleId, role: role(options.roles?.[roleId] ?? null), shared: false, viewOnly: false, migratedFromV0_2: false })) }),
    readReadyAccountRoleOverrides,
    resumeInactiveSessionTransport: async () => {
      if (options.resumeFails) return { ok: false, code: 'machine_offline', message: 'The computer is offline',
        failureCause: { errorCode: 'machine_offline' } } as Awaited<ReturnType<CliSessionActionTransport['resumeInactiveSessionTransport']>>;
      running = true;
      return { ok: true };
    },
    callSessionRpcForTransport: async (_transport, method, request) => {
      if (!running || method !== SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1) return { ok: false, errorCode: 'session_rpc_failed' };
      asked.push(request);
      const { turnId } = request as { turnId: string };
      return { sessionId, turnId, selection: options.selection ?? applied };
    },
  });
  return { read, asked, resolveTransportForSession, readReadyAccountRoleOverrides };
}

describe('the setup a Review takes from its Session', () => {
  it.each([true, false])('reads what the Session runs on from its own host (running: %s)', async active => {
    const host = createSessionHost({ active });
    await expect(host.read({ sessionId, reviewers: [{ agentTargetKey: CLAUDE }, { agentTargetKey: CODEX }] }, own))
      .resolves.toEqual({ agentTargetKey: CODEX, roleIds: [], selection: applied });
    expect(host.asked).toHaveLength(1);
  });
  it('asks the Session nothing for reviewers on another Agent', async () => {
    const host = createSessionHost();
    await expect(host.read({ sessionId, reviewers: [{ agentTargetKey: CLAUDE }] }, own)).resolves.toBeNull();
    expect(host.asked).toEqual([]);
  });
  it('counts only a Role with an engine of its own as a setup of the reviewer', async () => {
    const roles = { follows: null, names: 'role-model' };
    const reviewers = Object.keys(roles).map(roleId => ({ agentTargetKey: CODEX, roleId }));
    const host = createSessionHost({ roles });
    await expect(host.read({ sessionId, reviewers }, own)).resolves.toMatchObject({ roleIds: ['follows'], selection: applied });
    expect(host.readReadyAccountRoleOverrides).toHaveBeenCalledTimes(1);
    // A Session writes its own Agent and model into a Role that names none; that is no choice for the Role.
    await expect(createSessionHost({ roles, frozenRole: 'follows' }).read({ sessionId, reviewers }, own)).resolves.toMatchObject({ roleIds: ['follows'], selection: applied });
    // A stopped Session is not started for reviewers that run on their Role's own engine.
    for (const host of [createSessionHost({ active: false, roles }), createSessionHost({ active: false, changedRole: 'names' })]) {
      await expect(host.read({ sessionId, reviewers: [{ agentTargetKey: CODEX, roleId: 'names' }] }, own)).resolves.toBeNull();
      expect(host.asked).toEqual([]);
    }
  });
  it.each<[string, ActionExecutorContext]>([
    ['a computer request', { ...own, machineAdmission: { ...machine, actorAccountId: 'other-account' } }],
    ['a Workflow', { ...own, admittedHostWorkflowRequester: { ...machine, actorAccountId: 'other-account' } }],
  ])("reads nothing for another person's start through %s", async (_name, context) => {
    const host = createSessionHost();
    await expect(host.read({ sessionId, reviewers: [{ agentTargetKey: CODEX }] }, context)).resolves.toBeNull();
    expect(host.resolveTransportForSession).not.toHaveBeenCalled();
  });
  it('reads nothing from a Session shared by another person', async () => {
    const host = createSessionHost({ level: 'edit' });
    await expect(host.read({ sessionId, reviewers: [{ agentTargetKey: CODEX }] }, own)).resolves.toBeNull();
    expect(host.asked).toEqual([]);
  });
  it.each([
    ['an answer for another Agent', { selection: { ...applied, backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }],
    ['an answer it cannot read', { selection: { status: 'applied', modelId: 7 } }],
  ])('reports an unconfirmed setup for %s', async (_name, options) => {
    await expect(createSessionHost(options).read({ sessionId, reviewers: [{ agentTargetKey: CODEX }] }, own))
      .resolves.toEqual({ agentTargetKey: CODEX, roleIds: [], selection: { status: 'unavailable' } });
  });
  it('carries why a stopped Session could not start', async () => {
    await expect(createSessionHost({ active: false, resumeFails: true }).read({ sessionId, reviewers: [{ agentTargetKey: CODEX }] }, own))
      .resolves.toMatchObject({ agentTargetKey: CODEX, selection: { status: 'unavailable', failureCause: { errorCode: 'machine_offline' } } });
  });
});
