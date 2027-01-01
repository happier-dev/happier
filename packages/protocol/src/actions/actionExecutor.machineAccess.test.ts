import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';


import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { listActionSpecsForCatalogSurface } from './actionCatalog.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { isApprovalRequiredByActionsSettings, resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { createActionAutomationPortV1 } from './executor/actionAutomationAdmission.js';
import type { ActionExecutorContext } from './executor/types.js';
import { MachineAccessGrantsListInputV1Schema, MachineAccessGrantsListResponseV1Schema } from '../machines/machineAccessV1.js';
import { bindMachineAccessActionHttpRequestV1 } from './machineAccessActionFamily.js';

const target = { serverId: 'home', machineId: 'machine' };
const principal = { kind: 'account', accountId: 'bob' } as const;
const saved = { kind: 'saved', grant: { machineId: 'machine', principal, level: 'view' }, readiness: 'ready', canPrepareKeys: false } as const;
const currentAccess = MachineAccessGrantsListResponseV1Schema.parse({ machineId: 'machine',
  custodian: { accountId: 'alice', displayName: 'Alice' },
  access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
  canManage: true, ownDirectGrant: false, ownAccessSources: [], grants: [],
});
const cases = [
  ['machines.access.grants.list', target, { kind: 'refused', code: 'access_denied' }],
  ['machines.access.grant.set', { ...target, principal, level: 'view' }, saved],
  ['machines.access.grant.remove', { ...target, principal }, { kind: 'removed', effectiveAccess: 'manage' }],
  ['machines.access.leave', target, { kind: 'inherited_access_remains', role: 'use' }],
  ['machines.access.prepareKeys', target, { kind: 'pending_holder' }],
] as const;

describe('Machine access Action front door', () => {
  it('uses the host-established Home identity for every qualified access operation and refuses unknown Homes', async () => {
    const resolveServerProfileScopeId = (id: string) => ['creator', 'decider', 'srv_same_home'].includes(id) ? 'srv_same_home' : null;
    for (const [id, input, output] of cases) {
      let dispatches = 0;
      const executor = createActionExecutor({
        resolveServerProfileScopeId,
        machineAccessAction: async (args: Parameters<NonNullable<ActionExecutorDeps['machineAccessAction']>>[0]) => {
          if (args.actionId === 'machines.access.grants.list' && id !== args.actionId) return currentAccess;
          dispatches++;
          return output;
        },

      } as unknown as ActionExecutorDeps);
      const context = { surface: 'ui', authority: 'present_user', serverId: 'decider', serverIdentityId: 'srv_same_home',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [id]: ['ui'] } }) } as const;
      expect(await executor.execute(id, { ...input, serverId: 'creator' }, context)).toEqual({ ok: true, result: output });
      expect(await executor.execute(id, { ...input, serverId: 'unknown' }, context))
        .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
      expect(dispatches).toBe(1);
    }
  });
  it('applies the same Home admission to neighboring qualified Machine families', async () => {
    const unavailable = async () => ({ ok: false as const, errorCode: 'machine_unavailable', error: 'machine_unavailable' });
    const executor = createActionExecutor({
      machineWorkSummaryGet: unavailable, machineProcessesAction: unavailable, machineStorageAction: unavailable,
      machineGuardAction: unavailable, machineResourcesPolicyAction: unavailable, machineVitalsAction: unavailable,
      machineTerminalAction: unavailable, machinePageAction: unavailable, machinesList: unavailable,

    } as unknown as ActionExecutorDeps);
    const neighbors = [
      ['machines.work.summary.get', {}], ['machines.processes.list', {}], ['machines.storage.summary.get', {}],
      ['machines.guard.idleStop.keepRunning', { sessionId: 'session' }], ['machines.resources.policy.get', {}],
      ['machines.vitals.get', { view: 'summary' }], ['machines.terminal.list', {}],
      ['machines.metadata.update', { patch: { displayName: 'alias' } }],
    ] as const;
    for (const [id, input] of neighbors) {
      const context = { surface: 'cli', authority: 'present_user', serverId: 'local-profile', serverIdentityId: 'srv_same_home' } as const;
      const target = { ...input, serverId: 'srv_same_home', machineId: 'machine' };
      expect(await executor.execute(id, target, context)).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
      expect(await executor.execute(id, { ...target, serverId: 'foreign' }, context))
        .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    }
    const context = { surface: 'cli', serverId: 'local-profile', serverIdentityId: 'srv_same_home' } as const;
    expect(await executor.execute('machines.list', { serverId: 'srv_same_home' }, context))
      .toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
    expect(await executor.execute('machines.list', { serverId: 'foreign' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  });
  it('refuses a qualified inventory target different from its captured Home', async () => {
    let reachedInventory = false;
    const executor = createActionExecutor({ machinesList: async () => { reachedInventory = true; return { items: [] }; } } as unknown as ActionExecutorDeps);
    expect(await executor.execute('machines.list', { serverId: 'foreign' }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(reachedInventory).toBe(false);
  });
  it('advertises and executes the actual access operations on every answering surface', async () => {
    for (const surface of ['ui', 'cli', 'agent', 'mcp', 'voice'] as const) {
      for (const [rawId, input, output] of cases) {
        const id = ActionIdSchema.parse(rawId);
        expect(listActionSpecsForCatalogSurface({ surface }).some(spec => spec.id === id)).toBe(true);
        // The family port is the authenticated server/crypto transport boundary.
        const executor = createActionExecutor({
          machineAccessAction: async (args: { actionId: string; input: unknown }) => {
            if (args.actionId === 'machines.access.grants.list' && id !== args.actionId) {
              expect(args.input).toEqual(target);
              return currentAccess;
            }
            expect(args.input).toEqual(input);
            return output;
          },

        } as unknown as ActionExecutorDeps);
        expect(await executor.execute(id, input, { surface, authority: 'present_user', serverId: 'home',
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [id]: [surface] } }) }))
          .toEqual({ ok: true, result: output });
      }
    }
  });

  it('binds grant class writes and a recipient’s own setting without accepting role edits', () => {
    const team = { kind: 'team', teamId: 'team' };
    const grant = { principal: team, level: 'view', accessClass: 'restricted' };
    const narrow = { principal: team, restrictSelf: true };
    expect(bindMachineAccessActionHttpRequestV1('machines.access.grants.list', { ...target, includeAccessClass: true }))
      .toEqual({ method: 'GET', path: '/v1/machines/machine/access?includeAccessClass=1' });
    const allClasses = bindMachineAccessActionHttpRequestV1('machines.access.grants.list',
      { ...target, includeAccessClass: true, includeGrantAccessClass: true });
    const query = new URL(allClasses.path, 'https://home.test').searchParams;
    expect(Object.fromEntries(query)).toEqual({ includeAccessClass: '1', includeGrantAccessClass: '1' });
    for (const recipient of [team, principal, { kind: 'group', teamId: 'team', groupId: 'group' }]) {
      for (const write of [{ ...grant, principal: recipient }, { ...narrow, principal: recipient }, { principal: recipient, restrictSelf: false }]) {
        expect(bindMachineAccessActionHttpRequestV1('machines.access.grant.set', { ...target, ...write })).toMatchObject({ body: write });
      }
    }
    const spec = getActionSpec(ActionIdSchema.parse('machines.access.grant.set'));
    for (const invalid of [{ principal }, { ...narrow, level: 'admin' }, { ...narrow, restrictSelf: false, level: 'admin' },
      { ...narrow, principal, accessClass: 'full' }]) {
      expect(spec.inputSchema.safeParse({ ...target, ...invalid }).success).toBe(false);
    }
  });

  it('distinguishes a focused requester lookup, including empty demand, from the grant roster', () => {
    const read = (input: unknown) => bindMachineAccessActionHttpRequestV1('machines.access.grants.list', input).path;
    expect(read(target)).toBe('/v1/machines/machine/access');
    const emptyDemand = { ...target, requesterAccountIds: [] };
    expect(MachineAccessGrantsListInputV1Schema.safeParse(emptyDemand).success).toBe(true);
    expect(read(emptyDemand)).toBe('/v1/machines/machine/access?requesterAccountIds=');
    const lookup = new URL(read({ ...target, requesterAccountIds: ['one&two', 'three'] }), 'https://home.test');
    expect(lookup.searchParams.getAll('requesterAccountIds')).toEqual(['one&two', 'three']);
  });

  it('refuses raw proof/envelope authority and unknown machine roles at the public boundary', () => {
    const spec = getActionSpec(ActionIdSchema.parse('machines.access.grant.set'));
    const input = { ...target, principal, level: 'view' };
    for (const patch of [
      { level: 'edit' }, { requesterAccountId: 'alice' }, { admission: { role: 'manage' } },
      { encryptedDataKey: 'key' }, { recipientKeyEnvelopes: [] }, { expectedCallerDataEncryptionKey: 'proof' },
    ]) expect(spec.inputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ machineId: 'machine', principal, level: 'view' }).success).toBe(false);
    expect(getActionSpec(ActionIdSchema.parse('machines.access.leave')).inputSchema.safeParse({ ...target, principal }).success).toBe(false);
  });

  it('keeps exposure confirmation while reversible UI access removals apply directly, and honors explicit waivers', () => {
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const dangerActions = cases.filter(([id]) => id !== 'machines.access.grants.list').map(([id]) => id);
    const waived = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: Object.fromEntries(
      dangerActions.map(id => [id, ['ui', 'cli', 'agent', 'mcp', 'voice']]),
    ) });
    for (const surface of ['ui', 'cli', 'agent', 'mcp', 'voice'] as const) {
      for (const id of dangerActions) {
        const direct = surface === 'ui' && (id === 'machines.access.grant.remove' || id === 'machines.access.leave');
        expect(isApprovalRequiredByActionsSettings(id, settings, { surface, authority: 'present_user' }))
          .toBe(surface === 'cli' ? id !== 'machines.access.prepareKeys' : surface !== 'ui');
        const routing = resolveActionApprovalRouting({ actionId: id, spec: getActionSpec(id), settings, context: { surface, authority: 'present_user' } });
        expect(routing.uiConfirmationRequired === true).toBe(surface === 'ui' && !direct);
        expect(isApprovalRequiredByActionsSettings(id, waived, { surface, authority: 'present_user' })).toBe(false);
      }
    }
  });

  it('presents host-owned exposure disclosure when asking, and executes a waived grant without acknowledgement state', async () => {
    const actionId = ActionIdSchema.parse('machines.access.grant.set');
    const input = { ...target, principal, level: 'view' };
    let approval: ApprovalRequest | undefined;
    let savedCount = 0;
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const deps = {
      machineAccessAction: async () => { savedCount++; return saved; },
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }: { request: ApprovalRequest }) => { approval = request; return { artifactId: 'approval' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }: { request: ApprovalRequest }) => { approval = request; return { ok: true }; },
      approvalsWaitForDecision: async ({ request }: { request: ApprovalRequest }) => ({
        decision: 'reject', request: { ...request, status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } },
      }),
      readActionsSettings: () => (settings),
    };
    const context = { surface: 'voice', authority: 'present_user', serverId: 'home', runtimeAccountId: 'alice',
      actionRequestId: 'share-request', actionCaller: { kind: 'host' } } as const;
    const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
    expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' } });
    expect(approval?.preview).toMatchObject({ machineAccessDisclosure: { machineId: 'machine',
      ownerCanInspectDeliveredMaterial: true, sharedAgentUidExposesSelectedMaterial: true,
      isolationRequiresObservedReadiness: true, trustedAdministrationCanDefeatIsolation: true,
      dedicatedMachineRecommended: true } });
    expect(await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'reject' }, { surface: 'ui', authority: 'present_user', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { status: 'rejected' } });
    expect(savedCount).toBe(0);
    expect(approval?.preview).toBeUndefined();
    const waived = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['voice'] } });
    const waivedExecutor = createActionExecutor({ ...deps,
      readActionsSettings: () => (waived),
    } as unknown as ActionExecutorDeps);
    expect(await waivedExecutor.execute(actionId, input, context)).toEqual({ ok: true, result: saved });
    expect(savedCount).toBe(1);
  });

  // The Home admits this change only from an app sign-in. A refused approval is not an answer to the request.
  describe('when the Home refuses the deciding sign-in', () => {
    const actionId = ActionIdSchema.parse('machines.access.grant.remove');
    const person = { authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
      serverIdentityId: 'srv_home', runtimeAccountId: 'alice' } as const;
    const terminal: ActionExecutorContext = { ...person, surface: 'cli', actionRequestId: 'remove-share' };
    const app: ActionExecutorContext = { ...person, surface: 'ui', actionRequestId: 'app-decision' };

    async function ask(refusal: Readonly<Record<string, unknown>> = {}) {
      let stored: ApprovalRequest | undefined;
      let removed = 0;
      const executor = createActionExecutor({
        actionAutomations: createActionAutomationPortV1({ accountId: 'alice', seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'approval.request.decide': ['agent'] } }),
        isApprovalExecutionOriginCurrent: async () => true,
        admitOpenApprovalDecision: () => ({ kind: 'local' }),
        approvalsCreate: async ({ request }: { request: ApprovalRequest }) => {
          stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
          return { artifactId: 'approval' };
        },
        approvalsGet: async () => structuredClone(stored) ?? null,
        approvalsUpdate: async ({ request, expectedStatus }: Parameters<NonNullable<ActionExecutorDeps['approvalsUpdate']>>[0]) => {
          const transition = decideApprovalRequestTransition(stored!, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
          return { ok: true };
        },
        // The Home route is the boundary: it admits an app sign-in and refuses a terminal one.
        machineAccessAction: async ({ context }: Parameters<NonNullable<ActionExecutorDeps['machineAccessAction']>>[0]) => {
          if (context.surface !== 'ui') return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false, ...refusal };
          removed++;
          return { kind: 'removed', effectiveAccess: 'none' };
        },
      } as unknown as ActionExecutorDeps);
      expect(await executor.execute(actionId, { ...target, principal }, terminal))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' } });
      const decide = (decision: 'approve' | 'reject', context: ActionExecutorContext) =>
        executor.execute('approval.request.decide', { artifactId: 'approval', decision }, context);
      const store = (patch: Readonly<Record<string, unknown>>) => { stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify({ ...stored, ...patch }))); };
      return { decide, store, read: () => structuredClone(stored), removals: () => removed };
    }

    it.each([['approve', 1, 'executed'], ['reject', 0, 'rejected']] as const)(
      'keeps the request open for the person to %s in the app', async (decision, removals, status) => {
        const request = await ask();
        const asked = request.read();
        for (let attempt = 0; attempt < 2; attempt++) {
          expect(await request.decide('approve', terminal))
            .toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
          expect({ ...request.read(), updatedAtMs: asked?.updatedAtMs }).toEqual(asked);
          expect(request.removals()).toBe(0);
        }
        expect(await request.decide(decision, app)).toMatchObject({ ok: true, result: { status } });
        expect(request.removals()).toBe(removals);
      });

    it('keeps the request open when the computer misses the Account key proof', async () => {
      const code = 'account_key_proof_required';
      const request = await ask({ errorCode: code, error: code });
      const asked = request.read();
      expect(await request.decide('approve', terminal)).toMatchObject({ ok: false, errorCode: code, effectAttempted: false });
      expect({ ...request.read(), updatedAtMs: asked?.updatedAtMs }).toEqual(asked);
      expect(request.removals()).toBe(0);
      expect(await request.decide('approve', app)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(request.removals()).toBe(1);
    });

    it('does not let an agent that may decide end the request', async () => {
      const request = await ask();
      const asked = request.read();
      const agent: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', defaultSessionId: 'other-session',
        actionCaller: { kind: 'session', sessionId: 'other-session', starterDepth: 0, turnDepth: 0 }, serverId: 'home',
        serverIdentityId: 'srv_home', runtimeAccountId: 'alice', actionRequestId: 'agent-decision' };
      expect(await request.decide('approve', agent)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect({ ...request.read(), updatedAtMs: asked?.updatedAtMs }).toEqual(asked);
      expect(request.removals()).toBe(0);
    });

    it('asks again when the refused call spent an approval stored earlier', async () => {
      const request = await ask();
      const asked = request.read();
      request.store({ status: 'approved', automaticChecks: undefined,
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: Date.now() } });
      expect(await request.decide('approve', terminal)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.read()).toMatchObject({ status: 'open', actionArgs: asked?.actionArgs });
      expect(request.read()?.decision).toBeUndefined();
      expect(await request.decide('approve', app)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(request.removals()).toBe(1);
    });

    it.each([
      ['the Action failed for another reason', { errorCode: 'machine_unavailable', error: 'machine_unavailable' }],
      ['part of the change already happened', { effectAttempted: true }],
      ['nothing proves that the change did not happen', { effectAttempted: undefined }],
    ])('still ends the request when %s', async (_reason, refusal) => {
      const request = await ask(refusal);
      expect(await request.decide('approve', terminal)).toMatchObject({ ok: true, result: { status: 'failed' } });
      expect(request.read()).toMatchObject({ status: 'failed', decision: { kind: 'approve' } });
    });
  });
});
