import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { accountSettingsParse, API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, FeaturesResponseSchema, SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { auth } from '../../../../server/sources/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession } from './host';
import { withMuseEngine } from './muse';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import type { VendorTool, WithSimulatedEngine } from './types';

it('lets the Agent enter native Plan in an open Claude SDK Session', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'Plan before implementing');
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
  const runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings: accountSettingsParse({}), credentials });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(await runtime.executeTool({
      toolName: 'action_execute', args: { actionId: 'session.mode.set', input: { modeId: 'plan' } },
    })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(engine.vendor.readLivePermissionModes()).toContain('plan'));
    expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
  } finally {
    await runtime.mcp.close();
    await conversation.dispose();
  }
}), 20_000);

it('goes by the permission the person names when answering a plan that replaced Ask first', () => withClaudeEngine(async engine => {
  const conversation = await openSession({ ...engine, acpSessionModeId: 'ask-first' }, 'Plan before implementing');
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
  const runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings: accountSettingsParse({}), credentials });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(resolveSessionModeKind(conversation.readMetadata())).toBe('ask-first');
    expect(await runtime.executeTool({
      toolName: 'action_execute', args: { actionId: 'session.mode.set', input: { modeId: 'plan' } },
    })).toMatchObject({ ok: true });
    const exit = engine.vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
    void exit.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answerNativeChoice('approve:acceptEdits');
    await exit;
    expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
    expect(conversation.readMetadata()).toMatchObject({ permissionMode: 'safe-yolo' });
  } finally {
    await runtime.mcp.close();
    await conversation.dispose();
  }
}), 20_000);

it('holds Claude in person-selected Plan and releases it on the person’s mode change', () =>
  withPiEngine(pi => withClaudeEngine(async engine => {
    const unrelated = await openSession({ ...pi, fixtureSessionId: 'independent-session' }, 'Continue the existing work');
    const conversation = await openSession(engine, 'Plan the change');
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
    const accountSettings = accountSettingsParse({});
    const client = conversation.readSessionClient();
    client.getServerFeaturesSnapshot = () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } }, capabilities: {} }) });
    client.sessionWakeControl = async () => { throw new Error('Work reached the wake scheduler'); };
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: client.sessionId,
      agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
      execute: async () => { throw new Error('Work reached the destination'); },
    });
    const runtime = createHappierMcpServer(client, { accountSettings, credentials });
    const call = (actionId: string, input: unknown) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await vi.waitFor(() => expect(pi.vendor.prompts).toHaveLength(1));
      await conversation.chooseMode('plan');
      await vi.waitFor(() => expect(engine.vendor.readLivePermissionModes()).toContain('plan'));
      expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
      for (const [actionId, input] of [
        ['session.mode.set', { modeId: 'default' }],
        ['execution.run.start', { prompt: 'Implement it' }],
        ['session.spawn_new', { prompt: 'Implement it' }],
        ['session.message.send', { sessionId: 'independent-session', message: 'Implement it' }],
        ['workflow.run.start', { workflowId: 'implementation' }],
        ['session.wake.schedule', { inMinutes: 5 }],
        ['session.goal.set', { objective: 'Implement it' }],
      ] as const) {
        expect.soft(await call(actionId, input), actionId).toMatchObject({
          ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('wait for the person'),
        });
      }
      expect(engine.vendor.prompts).toHaveLength(1);
      expect(daemon.actionRequestCount).toBe(0);
      expect(unrelated.working).toBe(true);
      await pi.vendor.say('The existing work continued');
      await pi.vendor.finishTurn();
      expect(await unrelated.outcome()).toMatchObject({ status: 'completed' });
      expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
      await conversation.chooseMode('');
      expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
      await engine.vendor.say('Here is the plan');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await unrelated.dispose();
      await runtime.mcp.close();
      await daemon.close();
      await conversation.dispose();
    }
  })), 20_000);

it.each<{ agent: string; withEngine: WithSimulatedEngine }>([
  { agent: 'Pi', withEngine: withPiEngine },
  { agent: 'Muse', withEngine: withMuseEngine },
])('refuses Plan in $agent without a native Plan mode', ({ withEngine }) => withEngine(async engine => {
  const conversation = await openSession(engine, 'Plan without writing', undefined, undefined, undefined, 'read-only');
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
  const runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings: accountSettingsParse({}), credentials });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const result = await runtime.executeTool({ toolName: 'action_execute', args: { actionId: 'session.mode.set', input: { modeId: 'plan' } } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'session_plan_confinement_unavailable' });
    expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
    await engine.vendor.say('Here is the read-only plan');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally {
    await runtime.mcp.close();
    await conversation.dispose();
  }
}), 20_000);

it.each<{ agent: string; withEngine: WithSimulatedEngine }>([
  { agent: 'Codex', withEngine: withCodexEngine },
  { agent: 'OpenCode', withEngine: withOpenCodeEngine },
])('$agent continues planning under confinement after entering Plan mid-turn', ({ withEngine }) => withEngine(async engine => {
  const conversation = await openSession(engine, 'Show me the plan first');
  const client = conversation.readSessionClient();
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
  const accountSettings = accountSettingsParse({});
  const daemon = await createSessionDaemonAuthorityFixture({
    sessionId: client.sessionId,
    agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
    execute: async () => { throw new Error('Work reached the destination'); },
  });
  const runtime = createHappierMcpServer(client, { accountSettings, credentials });
  const call = (actionId: string, input: unknown) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.prompts[0]?.readOnlyWorkspace).toBe(false);
    const entered = await call('session.mode.set', { modeId: 'plan' });
    expect(entered, JSON.stringify(entered)).toMatchObject({ ok: true });
    expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 5_000 });
    expect(engine.vendor.stops).toBeGreaterThan(0);
    expect(engine.vendor.prompts[1]).toMatchObject({
      readOnlyWorkspace: true, mode: 'plan',
    });
    expect(await call('execution.run.start', { prompt: 'Implement it' })).toMatchObject({
      ok: false, errorCode: 'permission_exceeds_ceiling',
    });
    expect(daemon.actionRequestCount).toBe(0);
    await engine.vendor.say('Here is the confined plan');
    await engine.vendor.finishTurn();
    await vi.waitFor(() => expect(conversation.shown()).toContain('Here is the confined plan'));
    await conversation.chooseMode('');
    expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
    await conversation.send('Build it');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(3), { timeout: 5_000 });
    expect(engine.vendor.prompts[2]?.readOnlyWorkspace).toBe(false);
  } finally {
    await runtime.mcp.close();
    await daemon.close();
    await conversation.dispose();
  }
}), 20_000);

describe.each<{ agent: string; withEngine: WithSimulatedEngine }>([
  { agent: 'Codex', withEngine: withCodexEngine },
  { agent: 'OpenCode', withEngine: withOpenCodeEngine },
])('$agent person Stop during Plan entry', ({ withEngine }) => {
  it.each(['while entering', 'with a queued continuation', 'while entering before a new order'] as const)(
    'does not continue the stopped turn %s',
    moment => withEngine(async engine => {
      const queuedStop = Promise.withResolvers<void>();
      const newOrder = 'This is a new order from the person.';
      const nextOrder = 'This is the next order from the person.';
      let personInputWasQueued = false;
      let unsubscribeQueue: (() => void) | undefined;
      const conversation = await openSession({ ...engine, onRunnerInputQueue(queue) {
        if (moment !== 'with a queued continuation') return;
        unsubscribeQueue = queue.subscribeChanges(() => {
          if (!queue.hasMatching((_prompt, mode) => mode.suppressUserEcho === true && mode.providerPromptAlreadyResolved === true)) return;
          unsubscribeQueue?.();
          void conversation.send(nextOrder);
          personInputWasQueued = queue.hasMatching(prompt => prompt.text.includes(nextOrder));
          queuedStop.resolve(conversation.stop());
        });
      } }, 'Show me the plan first');
      const client = conversation.readSessionClient();
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
      const accountSettings = accountSettingsParse({});
      const daemon = await createSessionDaemonAuthorityFixture({
        sessionId: client.sessionId,
        agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
        execute: async () => { throw new Error('Work reached the destination'); },
      });
      const runtime = createHappierMcpServer(client, { accountSettings, credentials });
      const writeStarted = Promise.withResolvers<void>();
      const releaseWrite = Promise.withResolvers<void>();
      const { vendor } = engine;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        if (moment !== 'with a queued continuation') {
          // Pause the Home publisher write after the native mode has been requested.
          const write = client.updateMetadataAsCurrentPublisher.bind(client);
          vi.spyOn(client, 'updateMetadataAsCurrentPublisher').mockImplementationOnce(async handler => {
            writeStarted.resolve();
            await releaseWrite.promise;
            return write(handler);
          });
        }
        const entering = runtime.executeTool({
          toolName: 'action_execute', args: { actionId: 'session.mode.set', input: { modeId: 'plan' } },
        });
        if (moment === 'with a queued continuation') {
          expect(await entering).toMatchObject({ ok: true });
          await queuedStop.promise;
          expect(personInputWasQueued).toBe(true);
        } else {
          await writeStarted.promise;
          await conversation.stop();
          if (moment === 'while entering before a new order') {
            await conversation.send(newOrder);
            await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain(newOrder));
          }
          releaseWrite.resolve();
          expect(await entering).toMatchObject({ ok: true });
        }
        if (moment === 'while entering before a new order') {
          await vendor.say('The new order is still running.');
          await vendor.finishTurn();
          await vi.waitFor(() => expect(conversation.shown()).toContain('The new order is still running.'));
        }
        if (moment !== 'with a queued continuation') await conversation.send(nextOrder);
        const nextIndex = moment === 'while entering before a new order' ? 2 : 1;
        await vi.waitFor(() => expect(vendor.prompts[nextIndex]).toBeDefined());
        expect(vendor.prompts[nextIndex]?.text).toContain(nextOrder);
        expect(vendor.prompts).toHaveLength(nextIndex + 1);
      } finally {
        releaseWrite.resolve();
        unsubscribeQueue?.();
        await runtime.mcp.close();
        await daemon.close();
        await conversation.dispose();
      }
    }), 20_000,
  );
});

describe.each<{ agent: string; withEngine: WithSimulatedEngine; write: VendorTool }>([
  { agent: 'Codex', withEngine: withCodexEngine, write: { name: 'Patch', input: { path: 'sample' } } },
  { agent: 'OpenCode', withEngine: withOpenCodeEngine, write: { name: 'Write', input: { filePath: 'sample', content: 'one' } } },
])('$agent in the first turn of a Session with full rights', ({ withEngine, write }) => {
  it.each([
    { where: 'the own computer', plan: true, writes: 'refused' },
    { where: 'the own computer', plan: false, writes: 'allowed' },
    { where: "another person's computer", plan: true, writes: 'refused' },
    { where: "another person's computer", plan: false, writes: 'allowed' },
  ])('on $where with Plan chosen just before: $plan, the Agent starts read-only: $plan, and a write it asks about is $writes', ({ where, plan, writes }) => withEngine(async engine => {
    const conversation = await openSession(engine, null, undefined, undefined, undefined, 'yolo');
    const client = conversation.readSessionClient();
    const chosen = (modeId: string) => applyAcpSessionModeIntentSessionMetadata({ path: engine.cwd, flavor: engine.agentId }, { v: 1, modeId, updatedAt: 10 });
    let written = false;
    try {
      if (where === 'the own computer') {
        // Home already has the choice; this computer learns it with its next read of the Session.
        if (plan) Object.assign(client, { refreshSessionSnapshotFromServerBestEffort: () => conversation.chooseMode('plan', 10) });
        await conversation.send('Change the file');
      } else {
        // That computer never gets the owner's facts; the App puts the choice into the message.
        Object.assign(client, { hasOwnerMetadataAuthority: () => false });
        await conversation.send('Change the file', undefined, chosen(plan ? 'plan' : ''));
        expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
      }
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      let answered = false;
      const asked = engine.vendor.askForTool(write, async () => { written = true; }).finally(() => { answered = true; });
      if (!plan) {
        // Codex's own question still goes to the person; the write must be open to her yes.
        await vi.waitFor(() => { if (!answered && !conversation.openAsks) throw new Error('Nobody was asked'); });
        if (!answered) await conversation.answer('approved');
      }
      expect(await asked).toBe(writes);
      expect(written).toBe(!plan);
      // With full rights the Agent writes without asking, so only its own read-only limit holds those writes.
      expect(engine.vendor.prompts[0]?.readOnlyWorkspace).toBe(plan);
    } finally {
      await conversation.dispose();
    }
  }), 20_000);
});

describe.each<{ agent: string; withEngine: WithSimulatedEngine; write: VendorTool }>([
  { agent: 'Codex', withEngine: withCodexEngine, write: { name: 'Patch', input: { path: 'sample' } } },
  { agent: 'OpenCode', withEngine: withOpenCodeEngine, write: { name: 'Write', input: { filePath: 'sample', content: 'one' } } },
])('$agent with full rights while a turn is writing', ({ withEngine, write }) => {
  it.each([true, false])('sends a message under Plan as the next turn, once, and any other into the turn (Plan: %s)', plan => withEngine(async engine => {
    const { vendor } = engine;
    const message = 'Look at the other folder first';
    const conversation = await openSession(engine, 'Build it', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      let written = false;
      let answered = false;
      const asked = vendor.askForTool(write, async () => { written = true; }).finally(() => { answered = true; });
      await vi.waitFor(() => { if (!answered && !conversation.openAsks) throw new Error('Nobody was asked'); });
      if (!answered) await conversation.answer('approved');
      await asked;
      expect(written).toBe(true);
      if (!plan) {
        await conversation.sendWhileBusy(message, 'add to turn');
        await vi.waitFor(() => expect(vendor.steers.join()).toContain(message));
        return;
      }
      await conversation.chooseMode('plan');
      // Home keeps this one and hands it over again after the turn.
      await expect(conversation.sendWhileBusy(message, 'add to turn')).rejects.toThrow('conditional_steer_unavailable');
      await conversation.send(message);
      expect({ steers: vendor.steers, stops: vendor.stops, turns: vendor.prompts.length }).toEqual({ steers: [], stops: 0, turns: 1 });
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      expect(vendor.prompts[1]).toMatchObject({ text: expect.stringContaining(message), readOnlyWorkspace: true });
      await vendor.finishTurn();
      expect(vendor.prompts.filter(({ text }) => text.includes(message))).toHaveLength(1);
      expect(vendor.steers).toEqual([]);
    } finally {
      await conversation.dispose();
    }
  }), 20_000);
});

it.each<{ agent: string; withEngine: WithSimulatedEngine }>([
  { agent: 'Codex', withEngine: withCodexEngine },
  { agent: 'OpenCode', withEngine: withOpenCodeEngine },
])('$agent keeps a message out of a turn that may write when only the message knows of Plan', ({ withEngine }) => withEngine(async engine => {
  const { vendor } = engine;
  const message = 'Look at the other folder first';
  let isWaiting = () => false;
  const conversation = await openSession({ ...engine, onRunnerInputQueue(queue) {
    isWaiting = () => queue.hasMatching(prompt => prompt.text.includes(message));
  } }, 'Build it', undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await conversation.send(message, undefined, applyAcpSessionModeIntentSessionMetadata({ path: engine.cwd, flavor: engine.agentId }, { v: 1, modeId: 'plan', updatedAt: 10 }));
    // It is decided before this computer's copy of the Session learns of Plan.
    await vi.waitFor(() => expect({ waiting: isWaiting(), steers: vendor.steers }).toEqual({ waiting: true, steers: [] }));
    await conversation.chooseMode('plan', 10);
    await vendor.finishTurn();
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
    expect(vendor.steers).toEqual([]);
    expect(vendor.prompts[1]).toMatchObject({ text: expect.stringContaining(message), readOnlyWorkspace: true });
  } finally {
    await conversation.dispose();
  }
}), 20_000);

it('lets a message join a Codex turn that already plans in a Read only Session', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, null, undefined, undefined, undefined, 'read-only');
  try {
    await conversation.chooseMode('plan');
    await conversation.send('Plan it');
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ readOnlyWorkspace: true }), { timeout: 5_000 });
    await conversation.sendWhileBusy('Look at the other folder first', 'add to turn');
    await vi.waitFor(() => expect(vendor.steers.join()).toContain('Look at the other folder first'));
  } finally {
    await conversation.dispose();
  }
}), 20_000);

it('lets a message join the running turn of Claude, which takes Plan during the turn', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Build it', undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await conversation.chooseMode('plan');
    await vi.waitFor(() => expect(vendor.readLivePermissionModes()).toContain('plan'));
    await conversation.sendWhileBusy('Look at the other folder first', 'add to turn');
    await vi.waitFor(() => expect(vendor.steers.join()).toContain('Look at the other folder first'));
    expect(vendor.stops).toBe(0);
  } finally {
    await conversation.dispose();
  }
}), 20_000);

it.each([
  { sender: 'the owner', accountId: 'engine-account', localId: 'unknown-person-input', relayed: false },
  { sender: 'an unrelated Account', accountId: 'other-account', localId: 'plan-continuation:other-account', relayed: false },
  { sender: 'a shared editor', accountId: 'shared-editor', localId: 'plan-continuation:shared-editor', relayed: false },
  { sender: "another Session's Agent", accountId: 'foreign-account', localId: 'plan-continuation:foreign-agent', relayed: true },
])('refuses a protected input from $sender ($localId) with no Home original',
  ({ accountId, localId, relayed }) => withCodexEngine(async engine => {
    const sessionId = 'plan-admission-target';
    let enqueue!: () => void;
    const conversation = await openSession({ ...engine, fixtureSessionId: sessionId, onRunnerInputQueue(queue) {
      enqueue = () => queue.pushIsolate({
        text: 'Continue the previous request in Plan mode.',
        localId,
        ...(relayed ? { nobodyTyped: true as const } : {}),
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        actionRequestAttributionV1: {
          requestRef: localId,
          requester: { accountId },
          persona: { serverId: 'home', sessionId },
          origin: relayed ? { kind: 'session', session: { serverId: 'home', sessionId: 'foreign-session' }, messageId: 'foreign-message' } : null,
        },
      }, { permissionMode: 'default' });
    } }, null);
    const client = conversation.readSessionClient();
    const reconciled = vi.spyOn(client, 'reconcileSessionInputForProviderDispatch');
    const settlement = vi.spyOn(client, 'observeProviderInputSettlement');
    try {
      enqueue();
      await vi.waitFor(() => expect(settlement).toHaveBeenCalledWith(expect.objectContaining({
        localId, kind: 'rejected_before_effect',
        diagnostic: expect.objectContaining({ code: 'session_input_admission_unavailable' }),
      })));
      expect(reconciled.mock.calls.map(([input]) => input.localId)).toEqual([localId]);
      expect(engine.vendor.prompts).toHaveLength(0);
    } finally {
      settlement.mockRestore();
      reconciled.mockRestore();
      await conversation.dispose();
    }
  }), 20_000);

describe('encrypted Session Plan continuation on Home', () => {
  let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;

  beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); });
  afterAll(async () => { await home?.close(); });

  it.each([
    { agent: 'Codex', withEngine: withCodexEngine, requester: 'owner' },
    { agent: 'OpenCode', withEngine: withOpenCodeEngine, requester: 'owner' },
    { agent: 'Codex', withEngine: withCodexEngine, requester: 'shared editor' },
    { agent: 'OpenCode', withEngine: withOpenCodeEngine, requester: 'shared editor' },
  ] as const)('$agent continues the admitted request from the $requester', ({ withEngine, requester }) => withEngine(async engine => {
    const text = 'Show me the plan for the change';
    const stored = await home.createSession(text, {
      encrypted: true, advertiseHomeIdentity: true, enqueueViaAccountHttp: true, enqueueImmediately: false,
      metadata: { path: engine.cwd, flavor: engine.agentId },
    });
    try {
      const isOwner = requester === 'owner';
      const preferences = { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first' } };
      const localId = isOwner
        ? await stored.enqueueOwnerInput(text, undefined, preferences)
        : await stored.enqueueSharedInput(text);
      const admittedAccount = SessionInputAdmissionReceiptV1Schema.parse(
        (await stored.readPending()).find(row => row.localId === localId)?.inputAdmissionReceipt,
      ).actorAccountId;
      expect(admittedAccount).toEqual(expect.any(String));
      expect(admittedAccount === stored.accountId).toBe(isOwner);
      const reconciled = vi.spyOn(stored.client, 'reconcileSessionInputForProviderDispatch');
      const conversation = await openSession(engine, null, undefined, undefined, stored);
      const client = conversation.readSessionClient();
      const accountSettings = accountSettingsParse({});
      const runtime = createHappierMcpServer(client, { accountSettings, credentials: stored.credentials });
      const call = (actionId: string, input: unknown) =>
        runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
      const helper = { initialInput: { text: 'Verify the implementation' } };
      const helperId = randomUUID();
      const daemon = isOwner ? await createSessionDaemonAuthorityFixture({
        sessionId: client.sessionId,
        agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
        execute: async operation => {
          expect(operation.actionId).toBe('session.spawn_new');
          return { ok: true, result: { sessionId: helperId } };
        },
      }) : undefined;
      try {
        const first = await vi.waitFor(async () => {
          expect(engine.vendor.prompts).toHaveLength(1);
          const witness = conversation.readActiveTurnAdmissionWitness();
          expect(witness).toMatchObject({
            inputId: localId, causalPermissionAuthority: { kind: 'admittedSessionInputV1' },
            actionRequestAttributionV1: { requestRef: localId, requester: { accountId: admittedAccount } },
          });
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns).toEqual([
            expect.objectContaining({ turnId: witness?.turnId, status: 'in_progress' }),
          ]);
          return witness;
        }, { timeout: 5_000 });
        expect(reconciled.mock.calls.map(([input]) => input.localId)).toEqual([localId]);
        if (isOwner) {
          expect(first).toMatchObject(preferences);
          expect(await call('session.spawn_new', helper)).toMatchObject({
            ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('wait for the person'),
          });
          expect(daemon?.actionRequestCount).toBe(0);
        } else {
          expect(await call('session.mode.set', { modeId: 'plan' })).toMatchObject({
            ok: false, errorCode: 'permission_denied',
          });
          // Exercise the native host handoff with this editor's active turn. The Action
          // remains owner-only, as asserted above.
          const completeSwitch = await client.applySessionPlanConfinement?.('plan');
          if (typeof completeSwitch !== 'function') throw new Error('The active turn could not prepare a Plan continuation');
          await conversation.chooseMode('plan');
          completeSwitch();
        }
        await vi.waitFor(() => {
          expect(reconciled.mock.calls.map(([input]) => input.localId)).toEqual([localId]);
          expect(engine.vendor.prompts[1]).toMatchObject({ mode: 'plan', readOnlyWorkspace: true });
        }, { timeout: 5_000 });
        expect(engine.vendor.prompts).toHaveLength(2);
        expect(conversation.readActiveTurnAdmissionWitness()).toMatchObject({
          causalPermissionAuthority: first?.causalPermissionAuthority,
          actionRequestAttributionV1: first?.actionRequestAttributionV1,
        });
        await engine.vendor.say('Here is the confined plan for the request');
        if (isOwner) {
          await vi.waitFor(async () => {
            const transcript = await stored.readTranscript();
            expect(transcript.some(row => JSON.stringify(stored.openTranscriptContent(row.content)).includes('Here is the confined plan'))).toBe(true);
          });
          // These engines apply the chosen Build mode on the next provider input.
          // The person can release the held Happier work while this Plan turn is still active.
          await conversation.chooseMode('');
          expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
          expect(conversation.readActiveTurnAdmissionWitness()).toMatchObject(preferences);
          // The running answer keeps the read-only permission it began with.
          expect(await call('session.spawn_new', helper)).toMatchObject({
            ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('unavailable in read-only mode'),
          });
          expect(daemon?.actionRequestCount).toBe(0);
        }
        await engine.vendor.finishTurn();
        await vi.waitFor(async () => {
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns).toHaveLength(2);
          expect(projection?.turns.find(turn => turn.turnId === first?.turnId)?.terminalAt).toEqual(expect.any(Number));
          expect(projection?.turns.filter(turn => turn.status === 'completed')).toHaveLength(1);
          const transcript = await stored.readTranscript();
          expect(transcript.some(row => JSON.stringify(stored.openTranscriptContent(row.content)).includes('Here is the confined plan'))).toBe(true);
        }, { timeout: 5_000 });

        await conversation.chooseMode('');
        const start = 'Start implementing the plan';
        const nextId = await stored.enqueueOwnerInput(start, undefined, isOwner ? preferences : undefined);
        await vi.waitFor(() => {
          expect(reconciled.mock.calls.map(([input]) => input.localId)).toEqual([localId, nextId]);
          expect(engine.vendor.prompts[2]).toMatchObject({
            text: expect.stringContaining(start), readOnlyWorkspace: false,
          });
        });
        if (isOwner) {
          expect(await call('session.spawn_new', helper)).toMatchObject({ ok: true, result: { sessionId: helperId } });
          expect(daemon?.actionRequestCount).toBe(1);
          expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
        }
        await engine.vendor.finishTurn();
      } finally {
        await runtime.mcp.close();
        await daemon?.close();
        await conversation.dispose();
        reconciled.mockRestore();
      }
    } finally {
      await stored.close();
    }
  }), 30_000);
});

describe('limited API token input to a held Session', () => {
  let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;

  beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); });
  afterAll(async () => { await home?.close(); });

  it('releases plan-first work through later helper starts and a restarted publisher until the next person request',
    () => withClaudeEngine(async engine => {
      const text = 'Implement the new invoice export and delegate its verification.';
      const stored = await home.createSession(text, {
        enqueueImmediately: false, enqueueViaAccountHttp: true,
        metadata: { path: engine.cwd, flavor: engine.agentId },
      });
      const preferences = { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first' } };
      const accountSettings = accountSettingsParse({});
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: stored.accountId })).toString('base64url')}.signature`, encryption: null };
      const daemon = await createSessionDaemonAuthorityFixture({
        sessionId: stored.sessionId,
        agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
        execute: async operation => {
          expect(operation.actionId).toBe('session.spawn_new');
          return { ok: true, result: { sessionId: randomUUID() } };
        },
      });
      try {
        await stored.enqueueOwnerInput(text, undefined, preferences);
        let conversation = await openSession(engine, null, undefined, undefined, stored);
        let client = conversation.readSessionClient();
        let runtime = createHappierMcpServer(client, { accountSettings, credentials });
        const call = (actionId: string, input: unknown) =>
          runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
        const spawn = (prompt: string) => call('session.spawn_new', { initialInput: { text: prompt } });
        const held = { ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('wait for the person') };
        const finishTurn = async () => {
          await engine.vendor.finishTurn();
          await vi.waitFor(() => expect(conversation.readActiveTurnAdmissionWitness()).toBeNull());
        };
        try {
          const schedule = vi.fn(async () => ({ wakeId: 'approved-wake', scheduledAt: '2027-01-02T03:04:05.000Z' }));
          client.sessionWakeControl = schedule;
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
          expect(engine.vendor.prompts[0]?.readOnlyWorkspace).not.toBe(true);
          expect(engine.vendor.prompts[0]?.text).toContain('For big work, enter Plan mode');
          for (const [actionId, input] of [
            ['execution.run.start', {
              intent: 'task', instructions: 'Verify the invoice export',
              backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
              retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            }],
            ['session.message.send', { sessionId: 'independent-session', message: 'Verify the invoice export' }],
            ['session.wake.schedule', { inMinutes: 5 }],
          ] as const) {
            expect.soft(await call(actionId, input), actionId).toMatchObject(held);
          }
          expect(daemon.actionRequestCount).toBe(0);
          expect(schedule).not.toHaveBeenCalled();
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');

          const exit = engine.vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Delegate the export tests' } });
          void exit.catch(() => undefined);
          const { id, requirementId } = await vi.waitFor(() => {
            for (const [id, { nativeChoices }] of Object.entries(conversation.pendingAsks)) {
              if (nativeChoices?.choices.some(choice => choice.id === 'allow')) {
                return { id, requirementId: nativeChoices.requirementId };
              }
            }
            throw new Error('The App does not offer Start');
          });
          // The authenticated Home socket stamps the owner context at this RPC boundary.
          expect(await stored.client.rpcHandlerManager.handleRequest({
            method: `${stored.sessionId}:session.permission.respond`,
            params: { id, nativeChoice: { requirementId, choiceId: 'allow' } },
            authorization: {
              kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND, sessionId: stored.sessionId,
              actor: { kind: 'accountUser', accountId: stored.accountId, relationship: 'owner' },
            },
          })).toBeUndefined();
          await expect(exit).resolves.toBe('allowed from now on');
          await vi.waitFor(() => expect(conversation.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: null } }));
          const acceptedTurn = conversation.readActiveTurnAdmissionWitness();
          expect(acceptedTurn).toMatchObject(preferences);
          expect(await spawn('Verify the invoice export')).toMatchObject({ ok: true, result: { sessionId: expect.any(String) } });
          expect(await spawn('Review the export documentation')).toMatchObject({ ok: true, result: { sessionId: expect.any(String) } });
          expect(await call('session.wake.schedule', { inMinutes: 5 })).toMatchObject({ ok: true });
          expect(schedule).toHaveBeenCalledTimes(1);
          expect(conversation.readActiveTurnAdmissionWitness()?.turnId).toBe(acceptedTurn?.turnId);
          expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
          await finishTurn();

          await stored.enqueueOwnerAutomationInput('The verification is back. Check its findings.');
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
          expect(await spawn('Check the verification findings')).toMatchObject({ ok: true });
          expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
          await finishTurn();

          await runtime.mcp.close();
          await conversation.dispose();
          await stored.restartPublisher({ retireBeforeDispatch: true });
          await stored.client.refreshSessionSnapshotFromServerRequired({ reason: 'primaryTurnRuntimeState', afterCurrentRead: true });
          const persisted = stored.client.getMetadataSnapshot();
          expect(persisted).toMatchObject({ sessionModeOverrideV1: { modeId: null } });
          conversation = await openSession(engine, null, persisted ?? undefined, undefined, stored);
          client = conversation.readSessionClient();
          runtime = createHappierMcpServer(client, { accountSettings, credentials });

          await stored.enqueueOwnerAutomationInput('Continue checking the approved export.');
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(3));
          expect(await spawn('Check the last export example')).toMatchObject({ ok: true });
          expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
          await finishTurn();

          await stored.enqueueOwnerInput('Implement and verify the new billing export.', undefined, preferences);
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(4));
          expect(await spawn('Verify the billing export')).toMatchObject(held);
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
          expect(daemon.actionRequestCount).toBe(4);
        } finally {
          await runtime.mcp.close();
          await conversation.dispose();
        }
      } finally {
        await daemon.close();
        await stored.close();
      }
    }), 30_000);

  it.each([
    { input: 'Go ahead', nextPreferences: { v: 1, bigWork: 'show_plan_first' } },
    { input: 'Start on the plan card', nextPreferences: { v: 1, saveAsTasks: 'always', saveAsTasksSource: 'personal-project' } },
  ])('lets the first helper start after the person chooses Build and sends $input', ({ input, nextPreferences }) => withClaudeEngine(async engine => {
    const text = 'Prepare the spring sale with two helpers.';
    const stored = await home.createSession(text, {
      enqueueImmediately: false, enqueueViaAccountHttp: true, metadata: { path: engine.cwd, flavor: engine.agentId },
    });
    const preferences = { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first' } };
    const accountSettings = accountSettingsParse({});
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: stored.accountId })).toString('base64url')}.signature`, encryption: null };
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: stored.sessionId, agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
      execute: async () => ({ ok: true, result: { sessionId: randomUUID() } }),
    });
    try {
      await stored.enqueueOwnerInput(text, undefined, preferences);
      const conversation = await openSession(engine, null, undefined, undefined, stored);
      const runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings, credentials });
      const spawn = () => runtime.executeTool({ toolName: 'action_execute',
        args: { actionId: 'session.spawn_new', input: { initialInput: { text: 'Write the texts' } } } });
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        expect(await spawn()).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
        await engine.vendor.finishTurn();
        // The choice counts only when it is newer than the turn the Home has seen end.
        await vi.waitFor(async () => expect((await stored.client.readSessionTurnsProjection())?.turns?.at(-1)?.status).toBe('completed'), { timeout: 10_000 });

        // The App stores its Build as the mode "default".
        await conversation.chooseMode('default');
        expect(conversation.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: 'default' } });
        await stored.enqueueOwnerInput(input, undefined, { workStartPreferencesV1: nextPreferences });
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 10_000 });
        await vi.waitFor(() => expect(conversation.readActiveTurnAdmissionWitness()).not.toBeNull());
        expect(await spawn()).toMatchObject({ ok: true });
        expect(resolveSessionModeKind(conversation.readMetadata())).toBeNull();
        await engine.vendor.finishTurn();
      } finally {
        await runtime.mcp.close();
        await conversation.dispose();
      }
    } finally {
      await daemon.close();
      await stored.close();
    }
  }), 30_000);

  it.each([
    { entry: 'its big work must show the plan first', meanwhile: 'nothing happens' },
    { entry: 'its big work must show the plan first', meanwhile: 'the Session reopens' },
    { entry: 'the Agent asks for Plan', meanwhile: 'nothing happens' },
    { entry: 'the Agent asks for Plan', meanwhile: 'Plan is chosen again' },
    { entry: 'the person chooses Plan', meanwhile: 'nothing happens' },
    { entry: 'the person chooses Plan', meanwhile: 'the Session reopens' },
  ])('asks before every step again after Start when $entry and $meanwhile while the plan waits',
    ({ entry, meanwhile }) => withClaudeEngine(async engine => {
      const askedByAgent = entry === 'the Agent asks for Plan';
      const chosenByPerson = entry === 'the person chooses Plan';
      const text = 'Implement the new invoice export and delegate its verification.';
      const stored = await home.createSession(text, {
        enqueueImmediately: false, enqueueViaAccountHttp: true,
        metadata: applyAcpSessionModeIntentSessionMetadata({
          path: engine.cwd, flavor: engine.agentId, permissionMode: 'yolo', permissionModeUpdatedAt: 1,
        }, { v: 1, modeId: 'ask-first', updatedAt: 1 }),
      });
      const preferences = askedByAgent || chosenByPerson ? undefined : { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first' } };
      const accountSettings = accountSettingsParse({});
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: stored.accountId })).toString('base64url')}.signature`, encryption: null };
      const daemon = await createSessionDaemonAuthorityFixture({
        sessionId: stored.sessionId,
        agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
        execute: async () => ({ ok: true, result: { sessionId: randomUUID() } }),
      });
      try {
        await stored.enqueueOwnerInput(text, undefined, preferences);
        let conversation = await openSession(engine, null, undefined, undefined, stored, 'yolo');
        let runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings, credentials });
        const call = (actionId: string, input: unknown) =>
          runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
        const spawn = () => call('session.spawn_new', { initialInput: { text: 'Verify the invoice export' } });
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('ask-first');
          if (askedByAgent) expect(await call('session.mode.set', { modeId: 'plan' })).toMatchObject({ ok: true });
          else if (chosenByPerson) await conversation.chooseMode('plan');
          else expect(await spawn()).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');

          if (meanwhile === 'the Session reopens') {
            await engine.vendor.finishTurn();
            // Home gives the next message to a reopened Session once this turn has ended there too.
            await vi.waitFor(async () => expect((await stored.client.readSessionTurnsProjection())?.turns?.at(-1)?.status).toBe('completed'), { timeout: 10_000 });
            await runtime.mcp.close();
            await conversation.dispose();
            await stored.restartPublisher({ retireBeforeDispatch: true });
            await stored.client.refreshSessionSnapshotFromServerRequired({ reason: 'primaryTurnRuntimeState', afterCurrentRead: true });
            conversation = await openSession(engine, null, stored.client.getMetadataSnapshot() ?? undefined, undefined, stored, 'yolo');
            runtime = createHappierMcpServer(conversation.readSessionClient(), { accountSettings, credentials });
            await stored.enqueueOwnerInput('Show me the plan again', undefined, preferences);
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 10_000 });
            expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
          }

          const exit = engine.vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Delegate the export tests' } });
          void exit.catch(() => undefined);
          const { id, requirementId } = await vi.waitFor(() => {
            for (const [id, { nativeChoices }] of Object.entries(conversation.pendingAsks)) {
              if (nativeChoices?.choices.some(choice => choice.id === 'allow')) {
                return { id, requirementId: nativeChoices.requirementId };
              }
            }
            throw new Error('The App does not offer Start');
          });
          if (meanwhile === 'Plan is chosen again') await conversation.chooseMode('plan');
          expect(await stored.client.rpcHandlerManager.handleRequest({
            method: `${stored.sessionId}:session.permission.respond`,
            params: { id, nativeChoice: { requirementId, choiceId: 'allow' } },
            authorization: {
              kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND, sessionId: stored.sessionId,
              actor: { kind: 'accountUser', accountId: stored.accountId, relationship: 'owner' },
            },
          })).toBeUndefined();
          await exit;
          await vi.waitFor(() => expect(resolveSessionModeKind(conversation.readMetadata())).toBe('ask-first'));
          expect(conversation.readMetadata()).toMatchObject({ permissionMode: 'yolo' });

          // Work the person started is not put into Plan again.
          await spawn();
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('ask-first');

          const prompts = engine.vendor.prompts.length;
          await engine.vendor.finishTurn();
          await vi.waitFor(() => expect(conversation.readActiveTurnAdmissionWitness()).toBeNull());
          await stored.enqueueOwnerInput('Go on with the export', undefined, preferences);
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(prompts + 1), { timeout: 10_000 });
          for (const tool of [
            { name: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } },
            { name: 'Bash', input: { command: 'touch draft.txt' } },
          ]) {
            let ran = false;
            const step = engine.vendor.runWithNativePermissionMode(tool, async () => { ran = true; });
            void step.catch(() => undefined);
            await vi.waitFor(() => expect(conversation.openAsks > 0 || ran).toBe(true));
            expect(ran).toBe(false);
            await conversation.answer('approved');
            await step;
            expect(ran).toBe(true);
          }

          // A Mode the person chooses while Plan holds is the one that stays.
          await call('session.mode.set', { modeId: 'plan' });
          expect(resolveSessionModeKind(conversation.readMetadata())).toBe('plan');
          await conversation.chooseMode('');
          expect(conversation.readMetadata()?.sessionModeOverrideV1).toEqual({ v: 1, modeId: null, updatedAt: expect.any(Number) });
          await engine.vendor.finishTurn();
        } finally {
          await runtime.mcp.close();
          await conversation.dispose();
        }
      } finally {
        await daemon.close();
        await stored.close();
      }
    }), 30_000);

  it.each<{ agent: string; withEngine: WithSimulatedEngine }>([
    { agent: 'Codex', withEngine: withCodexEngine },
    { agent: 'OpenCode', withEngine: withOpenCodeEngine },
  ])('$agent confines the admitted turn', ({ withEngine }) => withEngine(async engine => {
    const text = 'Which files would the plan change?';
    const metadata = applyAcpSessionModeIntentSessionMetadata({ path: engine.cwd, flavor: engine.agentId },
      { v: 1, modeId: 'plan', updatedAt: 1 });
    const stored = await home.createSession(text, { enqueueImmediately: false, enqueueViaAccountHttp: true, metadata });
    try {
      expect(resolveSessionModeKind(stored.metadata)).toBe('plan');
      const { token } = await auth.createApiToken({
        accountId: stored.accountId,
        tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(stored.accountId, 'Plan input'),
        grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'] }),
      });
      expect(await stored.enqueueApiTokenInput(text, token)).toMatchObject({
        actorAccountId: stored.accountId,
        callerInputConstraints: { permissionModes: ['default'] },
      });
      const settlements = vi.spyOn(stored.client, 'observeProviderInputSettlement');
      const session = await openSession(engine, null, undefined, undefined, stored);
      try {
        await vi.waitFor(() => {
          const refusal = settlements.mock.calls.map(([outcome]) => outcome)
            .find(outcome => outcome.kind === 'rejected_before_effect');
          expect(engine.vendor.prompts[0], JSON.stringify(refusal)).toMatchObject({
            text: expect.stringContaining(text),
            mode: 'plan',
            readOnlyWorkspace: true,
          });
        }, { timeout: 5_000 });
        await engine.vendor.finishTurn();
      } finally {
        await session.dispose();
        settlements.mockRestore();
      }
    } finally {
      await stored.close();
    }
  }), 30_000);
});
