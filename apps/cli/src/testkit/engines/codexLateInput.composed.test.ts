import { randomUUID } from 'node:crypto';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { expect, it, vi } from 'vitest';

import { OTHER_DEVICE_HEADER, withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { auth } from '../../../../server/sources/app/auth/auth';
import { enrollE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession } from './host';

type Vendor = Parameters<Parameters<typeof withCodexEngine>[0]>[0]['vendor'];
const firstInput = 'Explain the change';
const nextInput = 'Add a test';
const firstAnswer = 'The change is explained';
const nextAnswer = 'The test is added';

async function finishWhileSteerWaits(vendor: Vendor, send: () => Promise<void>, answer: string) {
  const release = Promise.withResolvers<void>();
  const received = vendor.holdSteerBeforeHandling(release.promise);
  try {
    await send();
    await received;
    await vendor.say(answer);
    await vendor.finishTurn();
  } finally {
    release.resolve();
  }
}

async function expectNextTurn(vendor: Vendor) {
  await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
    expect.stringContaining(firstInput), expect.stringContaining(nextInput),
  ]), { timeout: 5_000 });
  expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]);
}

it('sends an unread addition in its own Session turn', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
    try {
      const session = await openSession(engine, null, undefined, undefined, stored);
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        await finishWhileSteerWaits(vendor, async () => {
          await stored.enqueueOwnerInput(nextInput, undefined, undefined, { v: 1, kind: 'steer_if_active' });
        }, firstAnswer);
        await expectNextTurn(vendor);
        await vendor.say(nextAnswer);
        await vendor.finishTurn();
        await vi.waitFor(async () => {
          const transcript = JSON.stringify(await stored.readTranscript(), (_key, value) => typeof value === 'bigint' ? String(value) : value);
          expect(transcript).toContain(firstAnswer);
          expect(transcript).toContain(nextAnswer);
          expect(await stored.readPending()).toEqual([]);
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
        }, { timeout: 5_000 });
        expect(vendor.prompts).toHaveLength(2);
      } finally {
        await session.dispose();
      }
    } finally {
      await stored.close();
    }
  } finally {
    await home.close();
  }
}), 30_000);

const addToAnswer = { v: 1, kind: 'steer_if_active' } as const;

type StoredSession = Awaited<ReturnType<Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>['createSession']>>;

async function createToken({ accountId, credentials }: StoredSession, permissionModes: ['read-only'] | null) {
  const tokenId = randomUUID();
  const { encryption } = credentials;
  // Home accepts an encrypted Account's token only with a label sealed for its enrolled key.
  if (encryption?.type === 'legacy') await enrollE2eeFixtureAccount(accountId, encryption.secret);
  const { token } = await auth.createApiToken({
    accountId, tokenId,
    label: encryption
      ? await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Pending input')
      : await preparePlainAccountApiTokenLabel(accountId, 'Pending input'),
    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, permissionModes }),
  });
  return token;
}

function expectYoloStart(vendor: Vendor) {
  expect(vendor.permissionRequests('turn/start')).toEqual([
    expect.objectContaining({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }),
  ]);
}

async function expectWaitingAddition(vendor: Vendor, readWaiting: () => Promise<boolean>) {
  await vi.waitFor(async () => {
    expect(vendor.steers.length > 0 || await readWaiting()).toBe(true);
  }, { timeout: 5_000 });
  expect(vendor.permissionRequests('turn/steer')).toEqual([]);
  expect(await readWaiting()).toBe(true);
  expectYoloStart(vendor);
}

async function expectReadOnlyTurn(vendor: Vendor) {
  await vi.waitFor(() => {
    expect(vendor.prompts.map(prompt => [prompt.text, prompt.readOnlyWorkspace])).toEqual([
      [expect.stringContaining(firstInput), false], [expect.stringContaining(nextInput), true],
    ]);
  }, { timeout: 5_000 });
  expect(vendor.steers).toEqual([]);
}

it.each([
  { sender: 'limited sender', outcome: 'completion' },
  { sender: 'present owner', outcome: 'completion' },
  { sender: 'present owner', outcome: 'completion', steerNow: true },
  { sender: 'limited sender', outcome: 'Stop' },
  { sender: 'limited sender', outcome: 'completion', textOnly: true },
  { sender: 'limited sender', outcome: 'Stop', textOnly: true },
  { sender: 'limited sender', outcome: 'completion', textOnly: true, encrypted: true },
  { sender: 'limited sender', outcome: 'Stop', textOnly: true, encrypted: true },
  { sender: 'unlimited sender', outcome: 'completion', textOnly: true },
  { sender: 'unlimited sender', outcome: 'completion', textOnly: true, encrypted: true },
] as const)('delivers a Session addition from a $sender with $outcome of the active turn (text only: $textOnly, encrypted: $encrypted, Steer now: $steerNow)', ({ sender, outcome, ...variant }) =>
  withCodexEngine(async engine => {
    const { vendor } = engine;
    const home = await createProtectedFirstInputHomeHarness();
    const textOnly = 'textOnly' in variant;
    const encrypted = 'encrypted' in variant;
    try {
      const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, encrypted, metadata: {
        path: engine.cwd, flavor: 'codex', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
      } });
      try {
        const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null,
          undefined, undefined, stored, 'yolo');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          expectYoloStart(vendor);
          await session.choosePermission('read-only');
          await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('read-only'));
          if (sender === 'present owner') {
            const inputId = await stored.enqueueOwnerInput(nextInput, undefined, undefined, 'steerNow' in variant ? undefined : addToAnswer);
            if ('steerNow' in variant) {
              expect(vendor.steers).toEqual([]);
              await stored.sendOwnerInputNow(inputId);
            }
            await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]), { timeout: 5_000 });
          } else if (sender === 'unlimited sender') {
            const token = await createToken(stored, null);
            const receipt = await stored.enqueueApiTokenInput(nextInput, token, addToAnswer, textOnly);
            expect(receipt).toMatchObject({ actorAccountId: stored.accountId });
            expect(receipt).not.toHaveProperty('callerInputConstraints');
            await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]), { timeout: 5_000 });
          } else {
            const token = await createToken(stored, ['read-only']);
            expect(await stored.enqueueApiTokenInput(nextInput, token, addToAnswer, textOnly)).toMatchObject({
              actorAccountId: stored.accountId, callerInputConstraints: { permissionModes: ['read-only'] },
            });
            // The first message keeps its own row here, so the addition is named by what was settled for it.
            await expectWaitingAddition(vendor, async () => (await stored.readPending()).some(row =>
              row.deliveryState === null && row.deliveryBlockedReason === 'conditional_steer_unavailable'));
          }
          if (outcome === 'Stop') {
            await session.stop();
          } else {
            await vendor.say(firstAnswer);
            await vendor.finishTurn();
          }
          if (sender === 'limited sender') {
            await expectReadOnlyTurn(vendor);
            await vendor.say(nextAnswer);
            await vendor.finishTurn();
          }
          await vi.waitFor(async () => {
            expect(await stored.readPending()).toEqual([]);
            const projection = await stored.client.readSessionTurnsProjection();
            expect(projection?.turns.map(turn => turn.status)).toEqual(
              sender === 'limited sender'
                ? [outcome === 'Stop' ? 'cancelled' : 'completed', 'completed']
                : ['completed']);
          }, { timeout: 5_000 });
          expect(vendor.stops).toBe(outcome === 'Stop' ? 1 : 0);
          expect(vendor.prompts).toHaveLength(sender === 'limited sender' ? 2 : 1);
        } finally {
          await session.dispose();
        }
      } finally {
        await stored.close();
      }
    } finally {
      await home.close();
    }
  }), 30_000);

it('runs a limited addition after a Goal turn whose settings reply was lost', () => {
  let dropSettingsReply = false;
  const observePermission = vi.fn();
  return withCodexEngine(async engine => {
    const { vendor } = engine;
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: {
        path: engine.cwd, flavor: 'codex', permissionMode: 'read-only', permissionModeUpdatedAt: 1,
      } });
      try {
        const session = await openSession({
          ...engine, nativePendingPresentOwner: true,
          env: { ...engine.env, HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '500' },
        }, null, undefined, undefined, stored, 'read-only');
        try {
          const latestTurn = async () => (await stored.client.readSessionTurnsProjection())?.turns.at(-1);
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.readOnlyWorkspace)).toEqual([true]));
          await vi.waitFor(async () => expect((await latestTurn())?.status).toBe('in_progress'), { timeout: 5_000 });
          await vendor.finishTurn();
          await vi.waitFor(async () => expect((await latestTurn())?.status).toBe('completed'), { timeout: 5_000 });
          expect(await session.setGoal('Continue the Goal.', { status: 'active' })).toMatchObject({ status: 'applied' });
          expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
          expect(vendor.permissionRequests('thread/settings/update').at(-1)).toMatchObject({ sandboxPolicy: { type: 'readOnly' } });

          dropSettingsReply = true;
          expect(await session.updateConfiguration({ permissionMode: 'yolo' })).toMatchObject({
            status: 'failed', diagnostic: { code: 'codex_configuration_update_failed' },
          });
          dropSettingsReply = false;
          const goal = await vendor.startGoalTurn();
          expect(goal.settings).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } });
          await vi.waitFor(async () => expect(await latestTurn()).toMatchObject({
            agentTurnId: goal.turnId, status: 'in_progress',
          }), { timeout: 5_000 });

          // Read-only settings now apply to future turns. The running Goal's settings are still unconfirmed.
          observePermission.mockClear();
          expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
          expect.soft(observePermission).not.toHaveBeenCalled();

          const { token } = await auth.createApiToken({
            accountId: stored.accountId,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(stored.accountId, 'Pending input'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['read-only'] }),
          });
          expect(await stored.enqueueApiTokenInput(nextInput, token, addToAnswer)).toMatchObject({
            actorAccountId: stored.accountId, callerInputConstraints: { permissionModes: ['read-only'] },
          });
          expect(await stored.readPending()).toHaveLength(1);
          expect(vendor.steers).toEqual([]);
          expect(vendor.prompts).toHaveLength(1);

          await goal.finish();
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => [prompt.text, prompt.readOnlyWorkspace])).toEqual([
            [expect.stringContaining(firstInput), true], [expect.stringContaining(nextInput), true],
          ]), { timeout: 5_000 });
          await vendor.say(nextAnswer);
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            expect(await stored.readPending()).toEqual([]);
            const projection = await stored.client.readSessionTurnsProjection();
            expect(projection?.turns.map(turn => turn.status)).toEqual(['completed', 'completed', 'completed']);
          }, { timeout: 5_000 });
          expect(vendor.steers).toEqual([]);
          expect(vendor.prompts).toHaveLength(2);
        } finally {
          await session.dispose();
        }
      } finally {
        await stored.close();
      }
    } finally {
      await home.close();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    get dropSuccessfulThreadSettingsUpdateResponse() { return dropSettingsReply; },
    observeSessionEvent(event) {
      if (event.kind === 'turn-permission-observed') observePermission(event);
    },
  });
}, 30_000);

it.each([
  { kind: 'background Run', input: 'an unread addition' },
  { kind: 'kept Run', input: 'an unread addition' },
  { kind: 'background Run', input: 'a read-only addition' },
  { kind: 'kept Run', input: 'a read-only addition' },
] as const)('sends $input in its own turn in a $kind', ({ kind, input }) => withCodexEngine(async engine => {
  const { vendor } = engine;
  const kept = kind === 'kept Run';
  const narrower = input === 'a read-only addition';
  const transcript: unknown[] = [];
  await withAdmittedSessionRun({
    parentRuntime: true, directOwner: true, steer: true, resume: kept,
    verifiedRunPendingSender: 'authenticatedAccount',
    parentPermissionMode: 'yolo',
    parentMetadata: { permissionMode: 'yolo', permissionModeUpdatedAt: 1 },
    observeTranscriptObservation: row => transcript.push(row),
    observeLiveTranscript: () => {},
    async run({ bridge, credentials, nativeOpen, requesterWorkAttributionV1, serverHttpBaseUrl, session, start }) {
      if (!bridge) throw new Error('Missing Run host');
      nativeOpen.mockImplementation(async (request, context) => engine.runtime.sessions!.open({
        ...request, cwd: engine.cwd, launchEnvironment: { unset: request.launchEnvironment?.unset ?? [], values: { ...engine.env } },
      }, { ...context, services: { ...context.services, ...engine.services } as typeof context.services }));

      const unsubscribe = session.subscribeExecutionRunPendingTarget(target => bridge.reconcilePendingExecutionRunTarget(target));
      const { runId } = await start({
        instructions: kept ? '' : firstInput, intent: 'delegate', ioMode: 'streaming', permissionMode: 'full_access',
        ...(kept ? { runClass: 'long_lived', retentionPolicy: 'resumable' } : {
          runClass: 'bounded', retentionPolicy: 'ephemeral',
          actionRequestAttributionV1: {
            requestRef: 'start', requester: { serverId: 'srv_admitted_home', accountId: 'alice' },
            persona: { serverId: 'srv_admitted_home', sessionId: session.sessionId }, origin: null,
          },
        }),
      });
      const url = `${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`;
      const headers = { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' };
      async function send(text: string, kind: 'enqueue' | 'steer_if_active', requestedPermissionCeiling?: 'read-only' | 'yolo') {
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
          v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind },
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: { requestedPermissionCeiling } }),
          } },
        }) });
        expect(response.status).toBe(200);
      }
      const answer = (summary: string) => kept ? summary : JSON.stringify({ summary, deliverables: [] });
      try {
        if (kept) await send(firstInput, 'enqueue');
        await vi.waitFor(() => {
          expect(vendor.prompts).toHaveLength(1);
          expect(bridge.getPublic(runId)?.turnInFlight).toBe(true);
        }, { timeout: 5_000 });
        expectYoloStart(vendor);
        if (narrower) {
          await send(nextInput, 'steer_if_active', 'read-only');
          await expectWaitingAddition(vendor, async () => {
            const response = await fetch(url, { headers });
            const { pending } = await response.json() as { pending: Array<{
              localId: string; requestedAction: { kind: string }; deliveryStatus: { status: string };
            }> };
            return pending.some(row => row.localId === nextInput && row.requestedAction.kind === 'enqueue'
              && row.deliveryStatus.status === 'queued');
          });
          await vendor.say(answer(firstAnswer));
          await vendor.finishTurn();
          await expectReadOnlyTurn(vendor);
          expect(vendor.stops).toBe(0);
        } else {
          await finishWhileSteerWaits(vendor, () => send(nextInput, 'steer_if_active', 'yolo'), answer(firstAnswer));
          await expectNextTurn(vendor);
        }
        await vendor.say(answer(nextAnswer));
        await vendor.finishTurn();
        await vi.waitFor(() => {
          const state = bridge.getPublic(runId);
          expect(state).toMatchObject(kept ? {
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
          } : { status: 'succeeded' });
          const stored = JSON.stringify(transcript);
          expect(stored).toContain(firstAnswer);
          expect(stored).toContain(nextAnswer);
        }, { timeout: 5_000 });
        const pending = await fetch(url, { headers });
        expect(await pending.json()).toMatchObject({ pending: [] });
        expect(vendor.prompts).toHaveLength(2);
      } finally {
        unsubscribe();
        vendor.endConnection();
        await bridge.stop(runId);
      }
    },
  });
}), 30_000);

it('returns a text-only addition whose own settings do not include the Session mode', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: {
      path: engine.cwd, flavor: 'codex', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
    } });
    try {
      const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null, undefined, undefined, stored, 'yolo');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        expectYoloStart(vendor);
        await stored.enqueueApiTokenInput(nextInput, await createToken(stored, ['read-only']), addToAnswer, true);
        await vi.waitFor(async () => expect(JSON.stringify(await stored.readPending(),
          (_key, value) => typeof value === 'bigint' ? String(value) : value)).toContain('permission_mode_not_granted'), { timeout: 5_000 });
        await vendor.say(firstAnswer);
        await vendor.finishTurn();
        await vi.waitFor(async () => expect((await stored.client.readSessionTurnsProjection())?.turns.map(turn => turn.status))
          .toEqual(['completed']), { timeout: 5_000 });
        expect(vendor.steers).toEqual([]);
        expect(vendor.prompts).toHaveLength(1);
      } finally { await session.dispose(); }
    } finally { await stored.close(); }
  } finally { await home.close(); }
}), 30_000);

it.each([
  { textOnly: false },
  { textOnly: true },
] as const)('keeps the writer\'s own settings for a Claude addition (text only: $textOnly)', ({ textOnly }) =>
  withClaudeEngine(async engine => {
    const { vendor } = engine;
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: {
        path: engine.cwd, flavor: 'claude', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
      } });
      try {
        const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null, undefined, undefined, stored, 'yolo');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
          await session.choosePermission('read-only');
          await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('read-only'));
          const token = await createToken(stored, ['read-only']);
          await stored.enqueueApiTokenInput(nextInput, token, addToAnswer, textOnly);
          await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]), { timeout: 5_000 });
          await session.choosePermission('yolo');
          await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('yolo'));
          expect(await vendor.readToolApproval('Bash', { command: 'touch made.txt' })).toMatchObject({ behavior: 'deny' });
          await vendor.say(nextAnswer);
          await vendor.finishTurn();
        } finally { await session.dispose(); }
      } finally { await stored.close(); }
    } finally { await home.close(); }
  }), 30_000);
