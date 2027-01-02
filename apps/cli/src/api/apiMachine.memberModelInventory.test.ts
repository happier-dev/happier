import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { createAgentIsolationMemberPreparationBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

type MemberInput = Parameters<NonNullable<HostAgentIsolationLaunchContext['readMember']>>[0];

const AGENTS = [
  ['built-in Agent', 'cli.claude', undefined, 'claude-opus-4-8'],
  ['built-in Agent with default-only catalog', 'cli.codex', undefined, 'default'],
  ['custom Agent', 'cli.custom-acp', { kind: 'configuredAcpBackend', backendId: 'member-own-agent' }, 'default'],
] as const;

afterEach(() => { vi.restoreAllMocks(); });

// Installed Machine receiver, real admission, capability service, requester placement and
// member setup owner. Home HTTP and native OS setup are the only substituted boundaries.
async function installed(policy: () => ReturnType<HostAgentIsolationLaunchContext['read']>) {
  let member: ReturnType<typeof createAgentIsolationMemberPreparationBoundary> | undefined;
  let prepareCalls = 0;
  const getMember = (input: MemberInput): ReturnType<typeof createAgentIsolationMemberPreparationBoundary> => member ??=
    createAgentIsolationMemberPreparationBoundary({ activeServerDir: fixture.directory,
      requesterIdentity: input.requesterIdentity, custodianAccountId: 'requester', encryptionMode: 'plain', uid: 2402 });
  const fixture = await createInstalledFilesystemMachineFixture({ agentIsolation: {
    managedHappierBinaryPath: '/opt/happier/cli/current/happier',
    read: policy,
    readMember: input => getMember(input).members.read(input),
    // Same projection as ApiMachineClient.prepareAgentIsolationMember.
    prepareMember: async input => {
      prepareCalls++;
      const result = await getMember(input).members.prepare(input);
      if (result.kind !== 'ready') throw Object.assign(new Error('Member execution requires owner setup'), {
        code: 'agent_isolation_unavailable', details: { reason: 'member_setup_required' } });
      return result;
    },
  } });
  return { fixture, prepareCalls: () => prepareCalls, createdUsers: () => [...(member?.installed ?? [])] };
}

const separateUsers = () => ({ enabled: true, memberProvisioning: 'linuxUsersV1' as const,
  status: { kind: 'effective' as const, platform: 'linux' as const }, workspaceRoots: [] });

it.skipIf(process.platform !== 'linux').each(AGENTS)(
  'answers the model list of a member not set up yet without setting them up (%s)', async (_label, id, backendTarget, modelId) => {
    const machine = await installed(separateUsers);
    const answer = await machine.fixture.invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id, method: 'probeModels',
      params: { timeoutMs: 2_000, ...(backendTarget ? { backendTarget } : {}),
        ...(id === 'cli.claude' ? { runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } } : {}) },
    }, { actorAccountId: 'member', role: 'use' });
    const seen = { answer, prepareCalls: machine.prepareCalls(), createdUsers: machine.createdUsers() };
    expect.soft(seen.prepareCalls, JSON.stringify(seen)).toBe(0);
    expect.soft(seen.createdUsers, JSON.stringify(seen)).toEqual([]);
    expect(answer, JSON.stringify(seen)).toMatchObject({ ok: true, result: { source: 'static',
      cacheable: false, availableModels: expect.arrayContaining([expect.objectContaining({ id: modelId })]) } });
    if (id === 'cli.claude') expect(answer).toMatchObject({ result: { runtimeDescriptorV1Accepted: true } });
  });

it.skipIf(process.platform !== 'linux').each(AGENTS)(
  'names a member not set up yet while the owner is still applying separate users (%s)', async (_label, id, backendTarget, modelId) => {
    const machine = await installed(() => ({ ...separateUsers(), status: { kind: 'applying', phase: 'account' } }));
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const ownerApply = machineNativeEffectAdmission.run({ operation: { operationId: 'owner-apply', kind: 'agentIsolation' },
      keys: [{ kind: 'machineSetup' }] }, async () => { await held; });
    try {
      const answer = await machine.fixture.invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id, method: 'probeModels',
        params: { timeoutMs: 2_000, ...(backendTarget ? { backendTarget } : {}) } }, { actorAccountId: 'member', role: 'use' });
      expect(answer, JSON.stringify({ answer, prepareCalls: machine.prepareCalls(), createdUsers: machine.createdUsers() }))
        .toMatchObject({ ok: true, result: { source: 'static', cacheable: false,
          availableModels: expect.arrayContaining([expect.objectContaining({ id: modelId })]) } });
      expect(machine.prepareCalls()).toBe(0);
      expect(machine.createdUsers()).toEqual([]);
    } finally { release(); await ownerApply; }
  });

it.skipIf(process.platform !== 'linux').each(AGENTS)(
  'answers New Session inventory reads without preparing a cold member (%s)', async (_label, id, backendTarget) => {
    const params = { timeoutMs: 2_000, ...(backendTarget ? { backendTarget } : {}) };
    // These are the machine reads issued by New Session's Availability, Models,
    // Modes and Config Options Actions. Start each with an absent member so one
    // read cannot prepare the member on behalf of another.
    const probes = [
      ['probeModels', 'availableModels'],
      ['probeModes', 'availableModes'],
      ['probeConfigOptions', 'configOptions'],
    ] as const;
    for (const [method, field] of probes) {
      const machine = await installed(separateUsers);
      const answer = await machine.fixture.invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id, method, params },
        { actorAccountId: 'member', role: 'use' });
      expect.soft(machine.prepareCalls(), method).toBe(0);
      expect.soft(machine.createdUsers(), method).toEqual([]);
      expect.soft(answer, method).toMatchObject({ ok: true, result: { source: 'static', [field]: expect.any(Array) } });
    }
    // Typing "/" asks for commands and skills. A made-up empty answer would stay, so this one is refused.
    const catalogs = await installed(separateUsers);
    await expect(catalogs.fixture.invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id, method: 'probeCatalogs', params },
      { actorAccountId: 'member', role: 'use' }).then(answer => {
      if (answer && typeof answer === 'object' && Reflect.get(answer, 'ok') === true) return 'answered';
      return 'refused';
    }, () => 'refused')).resolves.toBe('refused');
    expect.soft(catalogs.prepareCalls(), 'probeCatalogs').toBe(0);
    expect.soft(catalogs.createdUsers(), 'probeCatalogs').toEqual([]);

    const machine = await installed(separateUsers);
    const answer = await machine.fixture.invoke(RPC_METHODS.CAPABILITIES_DETECT, {
      requests: backendTarget?.kind === 'configuredAcpBackend'
        ? [{ id: 'tool.acpAgentInventory', params: { definitions: [{ definitionId: backendTarget.backendId,
          title: 'Custom Agent', launch: { kind: 'command', command: process.execPath, args: [] } }] } }]
        : [{ id }],
    }, { actorAccountId: 'member', role: 'use' });
    expect(machine.prepareCalls()).toBe(0);
    expect(machine.createdUsers()).toEqual([]);
    const detectId = backendTarget ? 'tool.acpAgentInventory' : id;
    expect(answer).toMatchObject({ results: { [detectId]: { ok: true } } });
  });
