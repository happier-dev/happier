import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { connectUiSignedInActionClient } from '@happier-tests/ui-action-client';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { MessageReactionChangeV1, SessionMessageReactionActionResultV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import { isSessionReactionWakeLocalIdV1, readSessionReactionWakeMetaV1, type SessionReactionTargetPositionV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { afterEach, expect, it } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { releaseFakeClaudeRuntimeContinuityTurn, waitForFakeClaudeRuntimeContinuityEffect } from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

// The App keeps its own compiler alias program; only this structural port crosses it.
const reactionActionPath = '../../../../apps/ui/sources/components/sessions/transcript/reactions/executeSessionMessageReactionAction';
type ExecuteReaction = (input: Readonly<{
    serverId: string; accountId: string; sessionId: string; messageId: string;
    change: MessageReactionChangeV1; targetPosition: SessionReactionTargetPositionV1;
}>) => Promise<ReturnType<typeof SessionMessageReactionActionResultV1Schema.parse> | Readonly<{ kind: 'failed'; errorCode: string }>>;
const { executeSessionMessageReactionAction } = await import(reactionActionPath) as { executeSessionMessageReactionAction: ExecuteReaction };

const run = createRunDirs({ runLabel: 'session-reaction-wake' });
let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
type SignedClient = Awaited<ReturnType<typeof connectUiSignedInActionClient>>;
let client: SignedClient | undefined;

afterEach(async () => {
    try { await client?.close(); } finally { await home?.stop(); }
}, 0);

it('keeps a shared viewer reaction fact-only and preserves it when the owner undoes a delivered wake', async () => {
    const startedAt = performance.now();
    // These fixed labels survive exact-tree cleanup even if an awaited step leaves no fixture logs.
    const phase = (name: string) => console.info(`[session-reaction-wake] ${name} (+${Math.round(performance.now() - startedAt)}ms)`);

    phase('prepare fake vendor');
    const testDir = run.testDir('signed-reaction');
    const releaseFilePath = join(testDir, 'release-active-turn');
    const vendor = await createIsolatedFakeClaudeControlShim({
        testDir, scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFilePath,
        captureEnvironmentKeys: [], logFullStdin: true,
    });
    phase('start Home');
    const fixture = home = await startProjectDaemonFixture({
        testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
        serverEnv: {
            HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        },
    });
    phase('create signed owner and outsider');
    const owner = await fixture.createAccount('reaction-owner');
    const outsider = await fixture.createAccount('non-member');
    const accountId = readAccountIdFromToken(owner.auth.token);
    if (!accountId) throw new Error('Signed owner Account unavailable');
    const outsiderId = readAccountIdFromToken(outsider.auth.token);
    if (!outsiderId) throw new Error('Second signed Account unavailable');
    expect(outsiderId).not.toBe(accountId);
    phase('create signed view-only recipient');
    const viewer = await fixture.createAccount('reaction-viewer');
    const viewerId = readAccountIdFromToken(viewer.auth.token);
    if (!viewerId) throw new Error('Signed viewer Account unavailable');
    expect(new Set([accountId, viewerId, outsiderId]).size).toBe(3);
    phase('enroll Machine through terminal approval');
    const machine = await fixture.enrollDaemon(owner, {
        env: { HAPPIER_CLAUDE_PATH: vendor.executablePath },
        beforeDaemonSpawn: async () => { phase('start enrolled daemon'); },
    });
    const { machineId } = machine.target;
    const signIn = async (accountSecret: Uint8Array) => {
        await client?.close();
        client = undefined;
        const signedIn = await connectUiSignedInActionClient({ ...fixture.personActionConnection, accountSecret });
        client = signedIn;
        await waitFor(() => signedIn.isAccountReady(), { context: 'signed in and ready on the reaction test Home' });
        return signedIn;
    };
    phase('sign in to App and bootstrap Account');
    let person = await signIn(owner.auth.accountSigningSeed);

    const actionAs = async (actor: SignedClient, actorId: string, id: ActionId, input: unknown,
        sessionId?: string, defaultMachineId?: string) => {
        const result = await actor.executeConfirmed(id, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: actor.serverId, expectedAccountId: actorId,
            ...(defaultMachineId ? { defaultSessionMachineId: defaultMachineId } : {}),
            ...(sessionId ? { defaultSessionId: sessionId } : {}),
        });
        if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
        return result.result;
    };
    const action = (id: ActionId, input: unknown, sessionId?: string) =>
        actionAs(person, accountId, id, input, sessionId, machineId);
    phase('spawn E2EE Session');
    const born = SessionSpawnNewActionResultV1Schema.parse(await action('session.spawn_new', {
        executionTarget: { serverId: person.serverId, machineId },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    }));
    if (born.type !== 'success') throw new Error(`Session spawn settled as ${born.type}`);
    const { sessionId } = born;
    const baseUrl = fixture.server.baseUrl;
    const sessionAccess = { baseUrl, token: owner.auth.token, sessionId };
    const transcript = async () => SessionTranscriptGetSemanticSuccessSchema.parse(await action(
        'session.transcript.get', { sessionId, scope: 'main', includeRaw: true, limit: 40 }, sessionId,
    )).items;
    const pending = async () => {
        const result = await listPendingQueueV2(sessionAccess);
        expect(result.status).toBe(200);
        return (result.data.pending ?? []).filter(row => row.status === 'queued').map(row => row.localId);
    };

    const seed = `RETAINED_ASSISTANT_${randomUUID()}`;
    const send = (message: string) => action('session.message.send', { sessionId, message, reply: 'none' }, sessionId);
    phase('admit seed input');
    expect(await send(seed)).toMatchObject({ status: 'accepted' });
    phase('wait for seed input at vendor');
    const seedInput = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(seed));
    const firstReply = fakeClaudeEchoResponseText(seedInput);
    phase('read committed seed reply from signed transcript');
    await waitFor(async () => (await transcript()).some(row => row.role === 'assistant' && row.text?.includes(firstReply)),
        { context: 'the actual vendor reply commits before reacting to it' });
    const target = (await transcript()).find(row => row.role === 'assistant' && row.text?.includes(firstReply));
    if (!target || target.seq === undefined) throw new Error('Retained vendor reply is unavailable');
    const exactPath = buildSessionMessagesPath({ sessionId, scope: 'main', messageId: target.id });
    const readExact = (token: string) => fetchJson<unknown>(`${baseUrl}${exactPath}`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    phase('establish friendship through signed Home');
    await setUsername(baseUrl, owner.auth.token, 'reaction_owner');
    await setUsername(baseUrl, viewer.auth.token, 'reaction_viewer');
    await addFriend(baseUrl, owner.auth.token, viewerId);
    await addFriend(baseUrl, viewer.auth.token, accountId);
    phase('confirm encrypted Session view grant through owner App');
    expect(await action('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId: viewerId },
        accessLevel: 'view', canApprovePermissions: false,
    })).toMatchObject({ changed: true });
    phase('read exact message with signed outsider');
    const refused = await readExact(outsider.auth.token);
    expect(refused.status).toBe(404);
    expect(refused.data).not.toHaveProperty('messages');

    phase('read effective access and ciphertext with signed viewer');
    const viewerSession = await fetchJson<unknown>(`${baseUrl}/v2/sessions/${sessionId}?accessProjectionVersion=1`, {
        headers: {
            Authorization: `Bearer ${viewer.auth.token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        },
    });
    expect(viewerSession.status).toBe(200);
    expect(V2SessionByIdResponseSchema.parse(viewerSession.data).session).toMatchObject({
        id: sessionId, encryptionMode: 'e2ee',
        effectiveAccess: { level: 'view', capabilities: { readTranscript: true, submitAgentInput: false } },
    });
    const viewerOriginal = await readExact(viewer.auth.token);
    expect(viewerOriginal.status).toBe(200);
    expect(SessionMessagesPageV1Schema.parse(viewerOriginal.data).messages).toMatchObject([
        { id: target.id, seq: target.seq, content: { t: 'encrypted' } },
    ]);
    phase('sign in independently and open exact viewer transcript');
    const viewerApp = await signIn(viewer.auth.accountSigningSeed);
    const viewerTranscript = SessionTranscriptGetSemanticSuccessSchema.parse(await actionAs(
        viewerApp, viewerId, 'session.transcript.get', { sessionId, scope: 'main', messageId: target.id }, sessionId,
    ));
    expect(viewerTranscript.items).toMatchObject([
        { id: target.id, seq: target.seq, role: 'assistant', text: expect.stringContaining(firstReply) },
    ]);

    const reactAs = (actor: SignedClient, actorId: string,
        change: Parameters<typeof executeSessionMessageReactionAction>[0]['change']) =>
        executeSessionMessageReactionAction({ accountId: actorId, serverId: actor.serverId, sessionId, messageId: target.id,
            targetPosition: { seq: target.seq, createdAt: target.createdAt }, change });
    type VendorLogEvent = Awaited<ReturnType<typeof readFakeClaudeLogEvents>>[number];
    const isUserInput = (event: VendorLogEvent) => event.type === 'sdk_stdin' && event.hasUserText === true;
    const terminal = (event: VendorLogEvent) =>
        event.type === 'sdk_stdout' && event.messageType === 'result' && event.messageSubtype === 'success';
    phase('verify vendor completed the seed before the viewer reaction');
    await waitFor(async () => (await fetchSessionV2(baseUrl, owner.auth.token, sessionId)).latestTurnStatus === 'completed'
        && (await readFakeClaudeLogEvents(vendor.logPath)).some(terminal), { context: 'seed completes before reacting as viewer' });
    expect(await pending()).toEqual([]);
    phase('add signed viewer reaction and verify no queue or vendor turn');
    const viewerEmoji = '🎉';
    const viewed = await reactAs(viewerApp, viewerId, { operation: 'add', reaction: { kind: 'unicode', emoji: viewerEmoji } });
    expect(viewed).toMatchObject({ kind: 'succeeded', wakeStatus: 'fact_only',
        value: [{ actorId: viewerId, reaction: { kind: 'unicode', emoji: viewerEmoji } }] });
    if (viewed.kind !== 'succeeded' || !viewed.value[0]) throw new Error('Viewer reaction fact unavailable');
    const [viewerFact] = viewed.value;
    expect(await pending()).toEqual([]);
    const viewerEvents = await readFakeClaudeLogEvents(vendor.logPath);
    expect(viewerEvents.filter(isUserInput)).toHaveLength(1);
    expect(viewerEvents.filter(terminal)).toHaveLength(1);
    phase('restore signed owner App on the same Home');
    person = await signIn(owner.auth.accountSigningSeed);

    const hold = `DAEMON_RUNTIME_CONTINUITY_HOLD_${randomUUID()}`;
    const olderText = `OLDER_ORDINARY_INPUT_${randomUUID()}`;
    const olderLocalId = randomUUID();
    const emoji = '👍';
    const react = (change: Parameters<typeof executeSessionMessageReactionAction>[0]['change']) =>
        reactAs(person, accountId, change);
    let equalityToken: string;
    try {
        phase('admit turn to hold at vendor');
        expect(await send(hold)).toMatchObject({ status: 'accepted' });
        phase('wait for vendor hold');
        await waitForFakeClaudeRuntimeContinuityEffect({ logPath: vendor.logPath, promptMarker: hold });
        phase('enqueue older input during held turn');
        expect(await action('session.message.send', {
            sessionId, message: olderText, localId: olderLocalId, reply: 'none', requestedAction: { v: 1, kind: 'enqueue' },
        }, sessionId)).toMatchObject({ status: 'accepted' });
        expect(await pending()).toEqual([olderLocalId]);

        phase('add signed reaction and read pending queue');
        const added = await react({ operation: 'add', reaction: { kind: 'unicode', emoji } });
        expect(added).toMatchObject({ kind: 'succeeded', wakeStatus: 'queued' });
        if (added.kind !== 'succeeded') throw new Error('Owner reaction fact unavailable');
        const ownerFact = added.value.find(fact => fact.actorId === accountId);
        if (!ownerFact) throw new Error('Owner reaction fact unavailable');
        expect(ownerFact.reaction).toEqual({ kind: 'unicode', emoji });
        expect(added.value).toHaveLength(2);
        expect(added.value).toContainEqual(viewerFact);
        equalityToken = ownerFact.equalityToken;
        const queued = await pending();
        const wakeLocalId = queued.find(isSessionReactionWakeLocalIdV1);
        if (!wakeLocalId) throw new Error('The admitted reaction wake was not queued');
        expect(queued).toEqual([olderLocalId, wakeLocalId]);
    } finally {
        phase('release held vendor turn');
        await releaseFakeClaudeRuntimeContinuityTurn(releaseFilePath);
    }

    const reactionText = (text: string) => /^<happier_reaction [^\r\n]+>$/m.test(text);
    phase('wait for admitted reaction at vendor');
    const wakeInput = await waitForFakeClaudeUserText(vendor.logPath, reactionText);
    expect(wakeInput).toContain(`emoji="${emoji}"`);
    expect(wakeInput).toContain(`actor_account_id="${accountId}"`);
    const wakeReply = fakeClaudeEchoResponseText(wakeInput);
    phase('read committed reaction reply from signed transcript');
    await waitFor(async () => (await transcript()).some(row => row.role === 'assistant' && row.text?.includes(wakeReply)),
        { context: 'the reply caused by the reaction wake commits to the Session' });
    const settled = await transcript();
    const committedWakeReply = settled.find(row => row.id !== target.id && row.role === 'assistant'
        && row.text?.includes(wakeReply));
    if (!committedWakeReply) throw new Error('The reaction wake reply did not commit separately');
    const reactionRows = settled.flatMap(item => {
        if (item.role !== 'user' || !item.raw || typeof item.raw !== 'object' || !('meta' in item.raw)) return [];
        const reaction = readSessionReactionWakeMetaV1(item.raw.meta);
        return reaction ? [reaction] : [];
    });
    expect(reactionRows).toMatchObject([{ emoji, target: { messageId: target.id, equalityToken } }]);
    expect(settled.filter(row => row.role === 'user' && row.text === olderText)).toHaveLength(1);
    expect(await pending()).toEqual([]);

    const isWakeInput = (event: VendorLogEvent) =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string' && reactionText(event.userText);
    phase('read terminal vendor success and delivery order');
    await waitFor(async () => {
        const events = await readFakeClaudeLogEvents(vendor.logPath);
        const wakeIndex = events.findIndex(isWakeInput);
        return wakeIndex >= 0 && events.slice(wakeIndex + 1).some(terminal);
    }, { context: 'the native vendor reports terminal success for the reaction turn' });
    const events = await readFakeClaudeLogEvents(vendor.logPath);
    const olderEvents = events.filter(event => event.type === 'sdk_stdin' &&
        typeof event.userText === 'string' && event.userText.includes(olderText));
    const wakeEvents = events.filter(isWakeInput);
    expect(olderEvents).toHaveLength(1);
    expect(wakeEvents).toHaveLength(1);
    const olderIndex = events.indexOf(olderEvents[0]!);
    const wakeIndex = events.indexOf(wakeEvents[0]!);
    expect(wakeIndex).toBeGreaterThan(olderIndex);
    expect(events.slice(olderIndex + 1, wakeIndex).some(terminal)).toBe(true);

    phase('undo delivered reaction');
    expect(await react({ operation: 'remove', equalityToken })).toEqual({
        kind: 'succeeded', wakeStatus: 'already_delivered', value: [viewerFact],
    });
    phase('read surviving message and replies after Undo');
    const survivingViewerFact = { actorId: viewerId, equalityToken: viewerFact.equalityToken,
        targetId: target.id, encryptedPayload: { t: 'encrypted' } };
    for (const token of [owner.auth.token, viewer.auth.token]) {
        const original = await readExact(token);
        expect(original.status).toBe(200);
        expect(SessionMessagesPageV1Schema.parse(original.data).messages).toMatchObject([
            { id: target.id, seq: target.seq, content: { t: 'encrypted' }, reactions: [survivingViewerFact] },
        ]);
    }
    expect(await pending()).toEqual([]);
    const afterUndo = await transcript();
    expect(afterUndo).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: target.id, role: 'assistant', text: expect.stringContaining(firstReply) }),
        expect.objectContaining({ id: committedWakeReply.id, role: 'assistant', text: expect.stringContaining(wakeReply) }),
    ]));
    phase('journey assertions complete');
});
