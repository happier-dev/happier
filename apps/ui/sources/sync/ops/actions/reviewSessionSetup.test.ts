import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionAgentStartSelectionV1Schema } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { describe, expect, it } from 'vitest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createReviewSessionSetupReader } from './reviewSessionSetup';

const CODEX = 'agent:happier.agent.codex/codex';
const applied = { status: 'applied', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  modelId: 'session-model', modelSelection: { agentTargetKey: CODEX, providerConnectionId: 'session-provider', modelId: 'session-model' },
  connectedServices: null };

/** Home's Session row and the Session's own computer are the boundaries. */
function createReader(input: Readonly<{ accessLevel?: 'view' | 'edit'; answer?: () => unknown; stopped?: 'starts' | 'cannot_start'; failureCause?: ActionFailureCauseV1; roles?: Readonly<Record<string, string | null>>;
  frozenRole?: string; changedRole?: string }> = {}) {
  const asked: string[] = [];
  let running = !input.stopped;
  const read = createReviewSessionSetupReader({
    readTarget: async sessionId => ({ target: null, session: createSessionFixture({ id: sessionId, active: running,
      metadata: { path: '/repo', host: 'computer', flavor: 'codex', work: { sessionRolesV1: { notes: '',
        sessionRoles: input.frozenRole ? { [input.frozenRole]: { roleId: input.frozenRole, name: 'Reviewer', instructions: [], enabled: true,
          runsAs: { kind: 'background_run', intent: 'review' }, workspaceWrites: 'allow', secondOpinion: 'off',
          engine: { agentTargetKey: CODEX, modelId: 'session-model' } } } : {},
        overrides: input.changedRole ? { [input.changedRole]: { roleId: input.changedRole, engine: { agentTargetKey: CODEX, modelId: 'chosen-here' } } } : {} } } }, ...(input.accessLevel ? { accessLevel: input.accessLevel } : {}) }) }),
    startStoppedSession: async ({ session }) => {
      if (session.active !== false) return null;
      if (input.stopped === 'cannot_start') return { ok: false, errorCode: 'machine_offline', error: 'The computer is offline', ...(input.failureCause ? { failureCause: input.failureCause } : {}) };
      running = true;
      return null;
    },
    readRoleSelection: async roleIds => ({ settingsRoles: Object.fromEntries(roleIds.map(roleId => [roleId, { name: 'Reviewer', instructions: [], enabled: true,
      runsAs: { kind: 'background_run', intent: 'review' }, workspaceWrites: 'allow', secondOpinion: 'off',
      ...(input.roles?.[roleId] ? { engine: { agentTargetKey: CODEX, modelId: input.roles[roleId] } } : {}) }])) }),
    callSession: async ({ sessionId, method, payload }) => {
      if (!running) throw new Error('No computer answers for a stopped Session');
      asked.push(method);
      return { sessionId, ...payload as { turnId: string }, selection: input.answer ? input.answer() : applied };
    },
  });
  return { asked, read: (agentTargetKeys: readonly string[], roleIds: readonly (string | undefined)[] = [undefined]) => read({ sessionId: 'session',
    reviewers: agentTargetKeys.flatMap(agentTargetKey => roleIds.map(roleId => ({ agentTargetKey, ...(roleId ? { roleId } : {}) }))) }, { surface: 'ui' }) };
}

describe('the setup a Review started in the App takes from its Session', () => {
  it.each([undefined, 'starts'] as const)('reads what the Session runs on from its own computer (stopped: %s)', async stopped => {
    const { read, asked } = createReader(stopped ? { stopped } : {});
    await expect(read(['agent:happier.agent.claude/claude', CODEX])).resolves.toEqual({ agentTargetKey: CODEX, roleIds: [], selection: applied });
    expect(asked).toEqual([SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1]);
  });
  it.each([
    ['reviewers on another Agent', {}, 'agent:happier.agent.claude/claude'],
    ["another person's Session", { accessLevel: 'edit' as const }, CODEX],
  ])('asks nothing for %s', async (_name, input, agentTargetKey) => {
    const { read, asked } = createReader(input);
    await expect(read([agentTargetKey])).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
  it('counts only a Role with an engine of its own as a setup of the reviewer', async () => {
    const roles = { follows: null, names: 'role-model' };
    await expect(createReader({ roles }).read([CODEX], ['follows', 'names'])).resolves.toMatchObject({ roleIds: ['follows'], selection: applied });
    // A Session writes its own Agent and model into a Role that names none; that is no choice for the Role.
    await expect(createReader({ roles, frozenRole: 'follows' }).read([CODEX], ['follows', 'names'])).resolves.toMatchObject({ roleIds: ['follows'], selection: applied });
    for (const { read, asked } of [createReader({ roles, stopped: 'cannot_start' }), createReader({ stopped: 'cannot_start', changedRole: 'names' })]) {
      await expect(read([CODEX], ['names'])).resolves.toBeNull();
      expect(asked).toEqual([]);
    }
  });
  it('carries why a stopped Session could not start', async () => {
    const unnamed = await createReader({ stopped: 'cannot_start' }).read([CODEX]);
    expect(unnamed).toMatchObject({ agentTargetKey: CODEX, roleIds: [], selection: { status: 'unavailable', failureCause: { errorCode: 'machine_offline' } } });
    expect(SessionAgentStartSelectionV1Schema.parse(unnamed?.selection)).toEqual(unnamed?.selection);
    const failureCause = { phase: 'providers.runtime_start', errorClass: 'HttpStatusError', errorCode: 're_link_required', httpStatus: 503 } as const;
    await expect(createReader({ stopped: 'cannot_start', failureCause }).read([CODEX])).resolves.toMatchObject({ selection: { status: 'unavailable', failureCause } });
  });
  it.each([
    ['cannot be reached', () => { throw new Error('offline'); }],
    ['answers for another Agent', () => ({ ...applied, backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } })],
  ])('reports an unconfirmed setup when the Session %s', async (_name, answer) => {
    await expect(createReader({ answer }).read([CODEX])).resolves.toEqual({ agentTargetKey: CODEX, roleIds: [], selection: { status: 'unavailable' } });
  });
});
