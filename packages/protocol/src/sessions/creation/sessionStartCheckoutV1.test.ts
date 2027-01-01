import { describe, expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';
import { readSessionStartCheckoutChoiceV1 } from './resolveSessionStartV1.js';
import { ManagedAcquireAgentStartV1Schema, projectManagedAgentStartActionInputV1 } from '../../machines/managed/agentStartV1.js';
import { SessionCreationTargetPreparationRequestV1Schema, needsSessionCreationDirectoryApprovalPreflightV1 } from './sessionCreationTargetPreparationV1.js';
import { admitSessionSpawnNewActionInputV2 } from './sessionSpawnNewInputV2.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const key = buildBackendTargetKeyV2(target);
const folder = { agentTarget: target, directory: { kind: 'path', path: '/repo' }, executionTarget: { serverId: 'home', machineId: 'machine' } } as const;
const presetWith = (checkout?: 'create_worktree' | 'reuse_workspace' | 'ask') => LaunchProfileV2Schema.parse({
  v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1, ...(checkout ? { checkout } : {}),
});
function start(input: Parameters<typeof projectSessionSpawnStartV1>[0], documents?: Parameters<typeof projectSessionSpawnStartV1>[1]['documents']) {
  const decision = projectSessionSpawnStartV1(input, { documents, managed: {}, routingFor: candidate => candidate === key ? { target, key } : undefined });
  if (!decision.ok) throw new Error('start refused');
  return decision.input;
}

describe('the worktree of a new Session', () => {
  it('follows the start, then its Preset, then the Project, then the Account', () => {
    const own = 'create_worktree', same = 'reuse_workspace';
    expect(readSessionStartCheckoutChoiceV1({ composer: same, preset: own, project: own, account: own })).toEqual({ value: same, source: 'composer' });
    expect(readSessionStartCheckoutChoiceV1({ preset: own, project: same, account: same })).toEqual({ value: own, source: 'preset' });
    expect(readSessionStartCheckoutChoiceV1({ row: own, project: same })).toEqual({ value: own, source: 'row' });
    expect(readSessionStartCheckoutChoiceV1({ project: same, account: own })).toEqual({ value: same, source: 'project' });
    expect(readSessionStartCheckoutChoiceV1({ account: own })).toEqual({ value: own, source: 'account' });
    expect(readSessionStartCheckoutChoiceV1({})).toBeUndefined();
  });

  it('is made for a start that names a Preset or a Crew row saying New worktree', () => {
    for (const documents of [{ preset: presetWith('create_worktree') }, { row: { checkout: 'create_worktree' as const } }]) {
      const input = start(folder, documents);
      expect(input.checkoutCreationDraft).toMatchObject({ kind: 'git_worktree', baseRef: null, branchMode: 'new', automatic: true });
      // The same start prepared twice asks for the same thing, so a retry is no second creation.
      expect(start(folder, documents).checkoutCreationDraft).toEqual(input.checkoutCreationDraft);
      expect(() => admitSessionSpawnNewActionInputV2(input)).not.toThrow();
    }
  });

  it('stays the named folder without such a choice, or when the start says so itself', () => {
    expect(start(folder).checkoutCreationDraft).toBeUndefined();
    for (const checkout of ['reuse_workspace', 'ask', undefined] as const) {
      expect(start(folder, { preset: presetWith(checkout) }).checkoutCreationDraft).toBeUndefined();
    }
    expect(start({ ...folder, checkoutCreationDraft: null }, { preset: presetWith('create_worktree') }).checkoutCreationDraft).toBeNull();
    const chosen = { kind: 'git_worktree', displayName: 'mine', baseRef: 'main', branchMode: 'new' } as const;
    expect(start({ ...folder, checkoutCreationDraft: chosen }, { preset: presetWith('create_worktree') }).checkoutCreationDraft).toEqual(chosen);
  });

  it('uses the checkout admitted for Fix and keeps the ordinary Session start default', () => {
    const automatic = { ...folder, fixCheckout: 'unattended' as const };
    const manual = { ...folder, fixCheckout: 'pressed' as const };
    expect(start(automatic).checkoutCreationDraft).toMatchObject({ kind: 'git_worktree', automatic: true });
    expect(start(manual).checkoutCreationDraft).toBeUndefined();
    expect(start(automatic, { projectCheckout: 'reuse_workspace', accountCheckout: 'create_worktree' }).checkoutCreationDraft).toBeUndefined();
    expect(start(manual, { accountCheckout: 'create_worktree' }).checkoutCreationDraft).toMatchObject({ kind: 'git_worktree', automatic: true });
    expect(start({ ...automatic, checkoutCreationDraft: null }).checkoutCreationDraft).toBeNull();
    expect(start(automatic, { preset: presetWith('reuse_workspace'), projectCheckout: null }).checkoutCreationDraft).toBeUndefined();
  });

  it.each([
    { documents: { preset: presetWith('ask') }, code: 'session_checkout_choice_required' },
    { documents: { projectCheckout: null }, code: 'session_checkout_choice_unavailable' },
  ])('refuses Fix before Session creation with $code', ({ documents, code }) => {
    const decision = projectSessionSpawnStartV1({ ...folder, fixCheckout: 'unattended' },
      { documents, managed: {}, routingFor: candidate => candidate === key ? { target, key } : undefined });
    expect(decision).toMatchObject({ ok: false, refusal: { code } });
  });

  it('is left out where a Session has no folder of its own to branch from', () => {
    const documents = { preset: presetWith('create_worktree') };
    expect(start({ ...folder, directory: { kind: 'managed' } }, documents).checkoutCreationDraft).toBeUndefined();
    expect(start({ ...folder, sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'other', forkPoint: { type: 'latest' } } }, documents)
      .checkoutCreationDraft).toBeUndefined();
  });
});

describe('a Start that uses the Dev Container project folder', () => {
  it('carries the choice from the controller to the receiving preparation without a concrete path or checkout', () => {
    const acquired = ManagedAcquireAgentStartV1Schema.parse({
      agentTarget: target, directory: { kind: 'devcontainerWorkspace' },
    });
    const input = admitSessionSpawnNewActionInputV2(projectManagedAgentStartActionInputV1(acquired, {
      executionTarget: folder.executionTarget,
      managedCreation: { homeId: 'home', managedId: 'container', controller: { machineId: 'controller', installationId: 'controller-installation' } },
    }));
    expect(input.directory).toEqual({ kind: 'devcontainerWorkspace' });
    expect(needsSessionCreationDirectoryApprovalPreflightV1(input)).toBe(false);
    expect(SessionCreationTargetPreparationRequestV1Schema.safeParse({ directory: input.directory }).success).toBe(true);
    expect(SessionCreationTargetPreparationRequestV1Schema.safeParse({
      directory: input.directory, checkoutCreationDraft: { kind: 'git_worktree', displayName: 'mine', baseRef: 'main', branchMode: 'new' },
    }).success).toBe(false);
  });
});
