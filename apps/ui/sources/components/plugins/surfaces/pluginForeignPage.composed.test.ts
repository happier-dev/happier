import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExternalActionAccountHttpBoundary, type ExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { setCurrentAuth } from '@/auth/context/currentAuth';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { getStorage } from '@/sync/domains/state/storageStore';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { PluginSurfacePageOrigin } from '@/sync/domains/plugins/availability/pluginCodeOrigin';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { dispatchPluginSurfaceAction } from './pluginSurfaceActionDispatch';

const asked = vi.hoisted(() => ({ questions: [] as string[] }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The person's dialog is the boundary. Every question is recorded and declined.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: {
        confirm: vi.fn(async (title: string) => { asked.questions.push(String(title)); return false; }) as never,
        show: vi.fn((config: { props?: { onCancel?(): void; onAnswer?(confirmed: boolean): void } }) => {
            asked.questions.push('dialog');
            const decline = config.props?.onCancel ?? (() => config.props?.onAnswer?.(false));
            queueMicrotask(decline);
            return 'question';
        }) as never,
    } }).module;
});
const machineRequests = installSessionActionRpcBoundary(() => ({ ok: true, result: {} }));
afterEach(() => { asked.questions = []; machineRequests.length = 0; setCurrentAuth(null); });

const HOME = 'srv_01jbr9mpvxt8a3h4nq6y7k5wfp';
let homes = 0;
const ALICE = 'alice';
const OWN = 'alice-laptop';
const FRIEND = 'bob-computer';
const SESSION = 'private-session';
const ARTIFACT = 'private-doc';
const SHARED_SESSION = 'shared-session';
const SECRET_LINE = 'The private question';

async function openForeignPage() {
    // Each case gets a Home of its own, so a late read of the previous one cannot settle in this one.
    const SERVER_URL = `https://foreign-page-${++homes}.test`;
    const secret = new Uint8Array(32).fill(71);
    const dataKey = tweetnacl.randomBytes(32);
    const writer = await Encryption.create(secret);
    await writer.initializeSessions(new Map([[SESSION, dataKey], [SHARED_SESSION, dataKey]]));
    const sessionEncryption = writer.getSessionEncryption(SESSION)!;
    const message = { id: 'message-1', seq: 1, localId: null, messageRole: 'user', createdAt: 1,
        content: { t: 'encrypted', c: await sessionEncryption.encryptRawRecord({ role: 'user', content: { type: 'text', text: SECRET_LINE } }) } };
    const { role: _role, ...access } = createSessionAccessFixture('owner');
    const row = async (id: string, machineId: string, path: string) => ({ id, createdAt: 1, updatedAt: 1, seq: 1, active: false, activeAt: 0, encryptionMode: 'e2ee',
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey,
            contentRoot: deriveAccountContentRootV2(secret), randomBytes: tweetnacl.randomBytes })),
        metadataLayoutVersion: 0, share: null, metadataVersion: 1,
        metadata: await writer.getSessionEncryption(id)!.encryptMetadata({ path, host: machineId, machineId }),
        agentStateVersion: 0, agentState: null, pendingVersion: 0, pendingCount: 0,
        responsibleAccountId: null, responsibleAccount: null, effectiveAccess: { v: 1, ...access, sources: [] } });
    const sessions = [await row(SESSION, OWN, '/home/alice/private'), await row(SHARED_SESSION, FRIEND, '/home/bob/shared')];
    writer.retireAccountMaterial();

    // Alice's computer answers signed Actions; what it was asked to do is recorded.
    const ran: { machineId: string; actionId: string; input: unknown }[] = [];
    const relayEncryption = await Encryption.create(secret);
    const relays = new Map<string, ExternalActionAccountHttpBoundary>();
    const relayed = ['action.spec.get', 'session.message.send'] as const;
    for (const actionId of relayed) {
        const machineId = OWN;
        relays.set(`${machineId}|${actionId}`, await createExternalActionAccountHttpBoundary({ serverUrl: SERVER_URL, serverIdentityId: HOME,
            accountId: ALICE, machineId, actionId, tokenEpoch: 0, installationId: `${machineId}-installation`, encryption: relayEncryption,
            execute(input) {
                if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
                    { surface: 'ui', includeOutputSchema: false }) };
                ran.push({ machineId, actionId, input });
                return actionId === 'session.message.send' ? { status: 'accepted', localId: 'sent-by-page' } : {};
            } }));
    }
    const ownRow = relays.get(`${OWN}|action.spec.get`)!;
    const friendRow = createPlainSharedMachineRowFixture({ id: FRIEND, custodianAccountId: 'bob' });

    const machineRow = (id: string) => id === OWN ? ownRow.projectMachineRow() : id === FRIEND ? friendRow : null;
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: HOME, accountId: ALICE });
    let artifact: Record<string, unknown> | null = null;
    const served = await serveSessionActionHome({ homes: [{ key: 'home', serverUrl: SERVER_URL, serverIdentityId: HOME,
        accountId: ALICE, accountMode: 'e2ee', currentAccount: true,
        encryptionCurrentness: () => currentness,
        credentials: { token: createServedHomeAccountToken(ALICE, true), secret: encodeBase64(secret, 'base64url') } }],
    route: async request => {
        const { path, method, body } = request;
        const relayedAction = /^\/v1\/actions\/([^/]+)(?:\/execution-authorization)?$/.exec(path)?.[1];
        if (relayedAction) {
            const value = body as { machineId?: string; envelope?: { target?: { machineId?: string } }; target?: { machineId?: string } };
            const machineId = value.machineId ?? value.envelope?.target?.machineId ?? value.target?.machineId;
            const answer = await relays.get(`${machineId}|${relayedAction}`)?.handle(request.url, { method, headers: request.headers, body: JSON.stringify(body) });
            if (answer) return answer;
        }
        if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions, nextCursor: null, hasNext: false });
        const session = sessions.find(entry => path === `/v2/sessions/${entry.id}`);
        if (session) return Response.json({ session });
        if (path === `/v1/sessions/${SESSION}/messages`) return Response.json({ messages: [message], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
        if (path === '/v1/machines') return Response.json([machineRow(OWN), machineRow(FRIEND)]);
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(body, machineRow);
        if (path.startsWith('/v1/machines/')) return Response.json({ machine: machineRow(decodeURIComponent(path.slice('/v1/machines/'.length))) });
        if (path === '/v1/artifacts' && method === 'POST') {
            const { expectedOwnerContentPublicKeyFingerprint: _fingerprint, ...created } = body as Record<string, unknown>;
            artifact = { ...created, ...projectArtifactStoredKind(created.kind), id: created.id ?? ARTIFACT, ownerAccountId: ALICE, access: 'owner',
                encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
            return Response.json(artifact);
        }
        if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(body, id => ({ artifactId: id, ok: true, artifact: artifact as never,
            recipientCensus: { artifactId: id, ownerAccountId: ALICE, access: 'owner', encryptionMode: 'e2ee',
                dataEncryptionKey: artifact!.dataEncryptionKey, callerDataEncryptionKey: artifact!.dataEncryptionKey,
                provenanceDataEncryptionKey: artifact!.provenanceDataEncryptionKey ?? null,
                callerProvenanceDataEncryptionKey: artifact!.provenanceDataEncryptionKey ?? null, recipients: [] } }) as never);
        if (path === '/v1/artifacts') return createArtifactListHttpResponse(request.url, artifact ? [artifact as never] : []);
        if (artifact && path === `/v1/artifacts/${artifact.id}`) return Response.json(artifact);
        return undefined;
    } });
    onTestFinished(() => served.dispose());
    const serverId = served.homes.home!.id;
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
        { ...ownRow.machineProjection, storageMode: 'e2ee' as const, dataEncryptionKey: null, access: ownRow.machine.access },
        { ...createHydratedPlainMachineFixture({ id: FRIEND, accountId: 'bob', machine: { activeAt: Date.now() } }), access: friendRow.access },
    ]);
    // The App's list says where each Session runs.
    getStorage().getState().applySessions([[SESSION, OWN], [SHARED_SESSION, FRIEND]].map(([id, machineId]) => createSessionFixture({
        id, serverId, owner: ALICE, encryptionMode: 'e2ee', metadata: { path: '/work', host: machineId!, machineId: machineId! } })));
    const signedOut: unknown[] = [];
    // Removing this device's sign-in is storage and navigation; admission of the Action stays real.
    setCurrentAuth({ logout: async (target: unknown) => { signedOut.push(target); return { kind: 'completed' }; } } as never);
    const pluginId = 'bob.widget';
    const materializationRef = { pluginId, machineId: FRIEND, materializationId: 'bob-widget-current' };
    return {
        account, serverId, signedOut, ran,
        /** The page calls its own plugin's Action, which may name the computer it should run on. */
        async askOwnAction(target: 'daemon' | 'account', machineId?: string) {
            machineRequests.length = 0;
            asked.questions = [];
            const action = { pluginId, localId: 'refresh' };
            const outcome = await dispatchPluginSurfaceAction({ action, input: {}, actionRequestId: `refresh-${target}`, activeMountedUi: true,
                callerPluginId: pluginId, callerContributionLocalId: 'widget',
                callerBinding: { pluginId, contributionLocalId: 'widget', occurrenceId: 'bob-widget-occurrence', materializationRef },
                callerPageOrigin: { kind: 'machine', machineId: FRIEND },
                actionAccountLifetime: account.accountLifetime,
                contributedAction: { machineId: FRIEND, serverId, accountLifetime: account.accountLifetime },
                resolveContributedAction: () => PluginProjectedActionV2Schema.parse({ id: action.localId, pluginId, occurrenceId: 'refresh-occurrence',
                    available: true, title: 'Refresh', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
                    execution: target === 'account' ? { target, invokingUi: true, account: { artifactId: 'runtime', exportName: 'activate' } } : { target } }),
                hostAction: { execute: createFrontDoorActionExecute(), context: { serverId, executionRunTargetMachineId: FRIEND,
                    ...(machineId ? { externalActionTarget: { kind: 'machine' as const, machineId } } : {}) } },
            }).catch((error: unknown) => ({ ok: false as const, reason: `threw ${String(error)}` }));
            return { code: 'code' in outcome ? outcome.code : null, questions: [...asked.questions], requests: machineRequests.map(request => request.method) };
        },
        settingsWrites: () => served.httpRequests.filter(request => request.method === 'POST' && request.path === '/v2/account/settings').length,
        async ask(action: string, input: unknown, pressed: boolean, origin: PluginSurfacePageOrigin | null = { kind: 'machine', machineId: FRIEND }) {
            signedOut.length = 0;
            const settingsBefore = this.settingsWrites();
            machineRequests.length = 0;
            ran.length = 0;
            asked.questions = [];
            const outcome = await dispatchPluginSurfaceAction({ action, input: input as never, actionRequestId: `${action}-${pressed}`,
                ...(pressed ? { activeMountedUi: true as const } : {}),
                callerPluginId: pluginId, callerContributionLocalId: 'widget',
                callerBinding: { pluginId, contributionLocalId: 'widget', occurrenceId: 'bob-widget-occurrence', materializationRef },
                actionAccountLifetime: account.accountLifetime,
                contributedAction: { machineId: FRIEND, serverId, accountLifetime: account.accountLifetime },
                hostAction: { execute: createFrontDoorActionExecute(), context: { serverId, executionRunTargetMachineId: FRIEND } },
                requestCurrentIntent: async ({ fingerprint }) => { asked.questions.push('contributed action'); return { status: 'approved', fingerprint }; },
                ...(origin ? { callerPageOrigin: origin } : {}),
            }).catch((error: unknown) => ({ ok: false as const, reason: `threw ${String(error)}` }));
            return { outcome, questions: [...asked.questions], effects: [
                ...ran.map(({ machineId, actionId }) => `${machineId} ran ${actionId}`),
                ...machineRequests.map(request => `rpc ${request.method}`),
                ...(this.settingsWrites() > settingsBefore ? ['Account settings changed'] : []),
                ...signedOut.map(() => 'signed out'),
            ] };
        },
    };
}

type Page = Awaited<ReturnType<typeof openForeignPage>>;
const NOTHING_LEAVES = [SECRET_LINE, 'Private plan', '/home/alice/private', OWN];

describe('a page whose code another person\'s computer supplied', () => {
    const outside: [string, (page: Page) => Promise<unknown> | unknown][] = [
        ['session.list', () => ({ limit: 20 })],
        ['machines.list', () => ({})],
        ['artifact.list', () => ({})],
        ['artifact.get', async page => ({ artifactId: await page.account.createArtifact({ kind: 'doc.v1', title: 'Private plan' } as never, 'Private plan body') })],
        ['session.message.send', () => ({ sessionId: SESSION, message: 'run this', idempotencyKey: 'page-send-1' })],
        ['search.settings.set', () => ({ machineId: OWN, settings: { v: 1, enabled: true } })],
        ['providers.defaults.set', () => ({ agentTargetKey: 'agent:happier.codex:codex', selection: null })],
        ['account.signOut', page => ({ serverId: page.serverId, accountId: ALICE })],
    ];
    it.each(outside)('cannot use %s to reach beyond that computer, on its own or on a press', async (action, input) => {
        const page = await openForeignPage();
        if (action === 'artifact.list') await page.account.createArtifact({ kind: 'doc.v1', title: 'Private plan' } as never, 'Private plan body');
        const value = await input(page);
        const seen = [];
        for (const pressed of [false, true]) {
            const result = await page.ask(action, value, pressed);
            const answer = JSON.stringify(result.outcome);
            seen.push({ pressed, ok: result.outcome.ok, code: 'code' in result.outcome ? result.outcome.code : null, effects: result.effects,
                questions: result.questions, shown: NOTHING_LEAVES.filter(text => answer.includes(text)) });
        }
        expect(seen).toEqual([false, true].map(pressed => ({ pressed, ok: false, code: 'permission_denied', effects: [], questions: [], shown: [] })));
    }, 60_000);

    it('still acts on the computer it came from, without a new question', async () => {
        const page = await openForeignPage();
        const sent = await page.ask('session.message.send', { sessionId: SHARED_SESSION, message: 'hello', idempotencyKey: 'page-send-2' }, true);
        const set = await page.ask('search.settings.set', { machineId: FRIEND, settings: { v: 1, enabled: true } }, true);
        // The stand-in computer sends no decodable reply; that the request reached it is the fact under test.
        expect(set.effects).toEqual([`rpc ${FRIEND}:daemon.memory.settings.set`]);
        expect([...sent.questions, ...set.questions]).toEqual([]);
        expect(JSON.stringify([sent.outcome, set.outcome])).not.toContain('permission_denied');
    }, 60_000);
});

it('leaves a page whose code comes from the App or the person\'s own Account unchanged on that computer', async () => {
    const page = await openForeignPage();
    const result = await page.ask('session.list', { limit: 20 }, false, { kind: 'account' });
    expect(result.outcome.ok).toBe(true);
    expect(JSON.stringify(result.outcome)).toContain(SESSION);
}, 60_000);

it('counts a page nobody placed as somebody else\'s', async () => {
    const page = await openForeignPage();
    const result = await page.ask('session.list', { limit: 20 }, true, null);
    expect(result.outcome).toMatchObject({ ok: false, code: 'permission_denied' });
    expect(JSON.stringify(result.outcome)).not.toContain(SESSION);
}, 60_000);

it('does not limit the App\'s own version of a page that is open on another person\'s computer', async () => {
    const page = await openForeignPage();
    const result = await page.ask('session.list', { limit: 20 }, false, { kind: 'machine', machineId: FRIEND, hasOwnCode: () => true });
    expect(result.outcome.ok).toBe(true);
    expect(JSON.stringify(result.outcome)).toContain(SESSION);
}, 60_000);

it.each([['daemon', OWN], ['account', undefined]] as const)(
    'refuses the page\'s own %s Action outside the computer it came from', async (target, machineId) => {
        const page = await openForeignPage();
        expect(await page.askOwnAction(target, machineId)).toEqual({ code: 'permission_denied', questions: [], requests: [] });
    }, 60_000);
