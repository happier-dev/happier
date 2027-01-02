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
import { t } from '@/text';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { PluginSurfacePageOrigin } from '@/sync/domains/plugins/availability/pluginCodeOrigin';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { dispatchPluginSurfaceAction } from './pluginSurfaceActionDispatch';
import { createBoundPluginSurfaceController, type BoundPluginSurfaceFacts } from './boundPluginSurfaceController';
import { createPluginActionInputSelectionFactsPublication } from './pluginActionInputSelectionFacts';
import type { PluginSurfaceHostApiHandlers, PluginSurfaceHostApiRequestOptions } from './createPluginSurfaceHostApi';
import { createPluginSurfaceHostedFileHead } from './pluginSurfaceHostedFileHead';
import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { PluginSurfaceOpenableContentBinding } from './pluginSurfaceOpenableContent';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionTargetV1';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';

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
const clipboard = vi.hoisted(() => ({ getStringAsync: vi.fn(async () => 'copied password'), setStringAsync: vi.fn() }));
vi.mock('expo-clipboard', () => clipboard);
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

async function openForeignPage(options: Readonly<{ friendAccessClass?: 'full' }> = {}) {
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
    const actionTargets: string[] = [];
    const relays = new Map<string, ExternalActionAccountHttpBoundary>();
    const relayed = ['action.spec.get', 'session.message.send', 'notifications.notify_me', 'workflow.definition.list'] as const;
    for (const actionId of relayed) {
        const machineId = OWN;
        relays.set(`${machineId}|${actionId}`, await createExternalActionAccountHttpBoundary({ serverUrl: SERVER_URL, serverIdentityId: HOME,
            accountId: ALICE, machineId, actionId, tokenEpoch: 0, installationId: `${machineId}-installation`, encryption: relayEncryption,
            // This one carries the asking person's sign-ins to the project's computer.
            ...(actionId === 'workflow.definition.list' ? { requesterInvocation: 'optional' as const } : {}),
            execute(input: unknown) {
                if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
                    { surface: 'ui', includeOutputSchema: false }) };
                ran.push({ machineId, actionId, input });
                if (actionId === 'notifications.notify_me') return { attemptedChannels: 1, deliveredChannels: 1 };
                if (actionId === 'workflow.definition.list') return { definitions: [], repoWorkflows: [] };
                return actionId === 'session.message.send' ? { status: 'accepted', localId: 'sent-by-page' } : {};
            } }));
    }
    const ownRow = relays.get(`${OWN}|action.spec.get`)!;
    const friendAccess = options.friendAccessClass ? { accessClass: options.friendAccessClass } : {};
    const friendRow = { ...createPlainSharedMachineRowFixture({ id: FRIEND, custodianAccountId: 'bob' }), ...friendAccess };

    let ownListed = true;
    const machineRow = (id: string) => id === OWN ? ownListed ? ownRow.projectMachineRow() : null : id === FRIEND ? friendRow : null;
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
            actionTargets.push(JSON.stringify(body));
            const value = body as { machineId?: string; envelope?: { target?: { machineId?: string } }; target?: { machineId?: string } };
            const machineId = value.machineId ?? value.envelope?.target?.machineId ?? value.target?.machineId;
            const answer = await relays.get(`${machineId}|${relayedAction}`)?.handle(request.url, { method, headers: request.headers, body: JSON.stringify(body) });
            if (answer) return answer;
        }
        if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions, nextCursor: null, hasNext: false });
        const session = sessions.find(entry => path === `/v2/sessions/${entry.id}`);
        if (session) return Response.json({ session });
        if (path === `/v1/sessions/${SESSION}/messages`) return Response.json({ messages: [message], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
        if (path === '/v1/machines') return Response.json([machineRow(OWN), machineRow(FRIEND)].filter(Boolean));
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
    const friendMachine = { ...createHydratedPlainMachineFixture({ id: FRIEND, accountId: 'bob', machine: { activeAt: Date.now() } }), access: friendRow.access, ...friendAccess };
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
        { ...ownRow.machineProjection, storageMode: 'e2ee' as const, dataEncryptionKey: null, access: ownRow.machine.access },
        friendMachine,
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
        account, serverId, signedOut, ran, actionTargets,
        leaveOnlyFriend() {
            ownListed = false;
            return publishMachineInventoryForTest(account.accountLifetime.scope, [friendMachine]);
        },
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
        async ask(action: string, input: unknown, pressed: boolean, origin: PluginSurfacePageOrigin | null = { kind: 'machine', machineId: FRIEND },
            chosen?: ExternalActionTargetV1) {
            signedOut.length = 0;
            const settingsBefore = this.settingsWrites();
            machineRequests.length = 0;
            ran.length = 0;
            asked.questions = [];
            const outcome = await dispatchPluginSurfaceAction({ action, input: input as never, actionRequestId: `${action}-${pressed}`,
                ...(pressed ? { activeMountedUi: true as const } : {}),
                callerPluginId: pluginId, callerContributionLocalId: 'widget',
                callerBinding: { pluginId, contributionLocalId: 'widget', occurrenceId: 'bob-widget-occurrence', ...(chosen && origin?.kind === 'account' ? {} : { materializationRef }) },
                // Installed for the whole Account, or only on that computer.
                ...(chosen ? { callerSourceCustody: origin?.kind === 'account'
                    ? { kind: 'account_release' as const, pluginId, version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}` }
                    : { kind: 'development' as const, registeredRootId: 'bob-root' } } : {}),
                actionAccountLifetime: account.accountLifetime,
                contributedAction: { machineId: FRIEND, serverId, accountLifetime: account.accountLifetime },
                hostAction: { execute: createFrontDoorActionExecute(), context: { serverId, executionRunTargetMachineId: FRIEND, ...(chosen ? { externalActionTarget: chosen } : {}) } },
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

it.each([['their own code', { kind: 'account' }, true], ['that computer’s code', { kind: 'machine', machineId: FRIEND }, false]] as const)(
    'reads the tests of a project on another computer the page names only for a page with %s', async (_whose, origin, reads) => {
        const page = await openForeignPage();
        const project = { machineId: OWN, directory: '/home/alice/shop', workspaceRefId: 'shop' };
        const result = await page.ask('workflow.definition.list', { repositoryOnly: true }, false, origin, { kind: 'machine', machineId: OWN, project });
        expect(result.outcome, JSON.stringify(result)).toMatchObject(reads ? { ok: true, result: { repoWorkflows: [] } } : { ok: false });
        expect(result.effects).toEqual(reads ? [`${OWN} ran workflow.definition.list`] : []);
        if (!reads) {
            // Input that names only that computer doesn't open the way to the one it is addressed to.
            await page.ask('search.settings.set', { machineId: FRIEND, settings: { v: 1, enabled: true } }, true, origin, { kind: 'machine', machineId: OWN });
            expect(machineRequests.filter(({ method }) => method.startsWith(OWN))).toEqual([]);
            expect(page.ran).toEqual([]);
        }
    }, 60_000);

it.each([['daemon', OWN], ['account', undefined]] as const)(
    'refuses the page\'s own %s Action outside the computer it came from', async (target, machineId) => {
        const page = await openForeignPage();
        expect(await page.askOwnAction(target, machineId)).toEqual({ code: 'permission_denied', questions: [], requests: [] });
    }, 60_000);

/** Screens and message boxes the App brings to a mounted page; `reached` says which of them a request got to. */
const APP_METHODS = ['openDeployment', 'openNewSession', 'openSideChat', 'openExpressionPicker', 'browseMedia', 'suggestExpressions', 'resolveExpression',
    'mutateDiscussionReaction', 'readComposer', 'applyComposer', 'focusComposer', 'pickComposerMedia'] as const;
const DRAFT = { kind: 'newSession', instanceId: 'draft-on-that-computer' } as const satisfies ComposerRefV1;

/** The real mounted Host API of a sandboxed web page whose files came from `machineId`. */
async function openHostApi(machineId: string, facts: Partial<BoundPluginSurfaceFacts> = {}, home?: Page, openableContent?: PluginSurfaceOpenableContentBinding,
    fileHead?: ReturnType<typeof createPluginSurfaceHostedFileHead>) {
    const page = home ?? await openForeignPage();
    const reached: string[] = [];
    const pluginId = facts.pluginId ?? 'bob.widget';
    const controller = createBoundPluginSurfaceController({
        facts: { actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
            pluginId, contributionId: 'widget', surfaceId: `surfacePlacement:${pluginId}:widget`, placement: 'browserSurface', rendererKind: 'hostedWeb',
            platform: 'web', channel: 'internal', machineId, serverId: page.serverId, occurrenceId: 'widget-occurrence',
            executionOrigin: { serverIdentityId: HOME, materializationRef: { machineId, materializationId: 'widget-current', pluginId } },
            resourceCapability: { readable: true, dynamic: true }, accountLifetime: page.account.accountLifetime,
            interactionEnabled: true, daemonInteractionEnabled: true, ...facts },
        // No host reads here, so `readResource` is there only for Resources the plugin declares.
        binding: { mountedComposer: DRAFT, ...(openableContent ? { openableContent } : {}), ...(fileHead ? { fileHead } : {}), ...(facts.resourceDeclarations ? { executeHostAction: async () => ({ ok: true, result: null }) } : {}), mountedHostApiHandlers: Object.fromEntries(APP_METHODS.map(method =>
            [method, () => { reached.push(method); return null; }])) as PluginSurfaceHostApiHandlers },
    });
    onTestFinished(() => controller.dispose());
    return { page, controller, async ask(method: string, payload: unknown, options?: PluginSurfaceHostApiRequestOptions) {
        reached.length = 0;
        const answer = await controller.hostApi.handleRequest({ version: 1, requestId: `request:${method}`, surface: controller.surfaceContext,
            method, payload } as never, options);
        return { answer, reached: [...reached] };
    } };
}

describe('the person\'s own page on another person\'s computer they may only use', () => {
    const DESIGN = { pluginId: 'happier.design', resolveContributedAction: (identity: { pluginId: string; localId: string }) =>
        PluginProjectedActionV2Schema.parse({ id: identity.localId, pluginId: identity.pluginId, occurrenceId: 'widget-occurrence', available: true,
            title: 'Repository designs', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe', execution: { target: 'daemon' } }) } as const;
    const askedOf = (page: Page, machineId: string) => [...machineRequests.map(entry => entry.method), ...page.actionTargets].filter(entry => entry.includes(machineId));
    const needsManage = { answer: expect.objectContaining({ code: 'unavailable', message: t('toolView.actionOutcome.cause.machineManageRequired') }), reached: [] };

    it('reads the person\'s own documents in the App and asks that computer for nothing', async () => {
        const page = await openForeignPage();
        const artifactId = await page.account.createArtifact({ kind: 'doc.v1', title: 'Private plan' } as never, 'Private plan body');
        const api = await openHostApi(FRIEND, { ...DESIGN, rendererKind: 'reactNative' }, page);
        machineRequests.length = 0;
        expect(JSON.stringify((await api.ask('executeAction', { action: 'artifact.list', input: {} })).answer)).toContain('Private plan');
        expect(JSON.stringify((await api.ask('executeAction', { action: 'artifact.get', input: { artifactId } })).answer)).toContain('Private plan body');
        expect(askedOf(page, FRIEND)).toEqual([]);
    }, 60_000);

    it('refuses what would run on that computer and says why', async () => {
        const page = await openForeignPage();
        const api = await openHostApi(FRIEND, { ...DESIGN, rendererKind: 'reactNative' }, page);
        machineRequests.length = 0;
        expect(await api.ask('executeAction', { action: 'work/list-repo', input: { machineId: FRIEND, workspaceId: 'workspace' } })).toEqual(needsManage);
        expect(await api.ask('executeAction', { action: 'projects.compute.exec', input: {} })).toEqual(needsManage);
        expect(askedOf(page, FRIEND)).toEqual([]);
    }, 60_000);

    it.each([['their own computer', true], ['no computer of their own', false]] as const)('sends a notification through %s and nothing to that computer, which has full access', async (_where, own) => {
        const page = await openForeignPage({ friendAccessClass: 'full' });
        if (!own) await page.leaveOnlyFriend();
        const api = await openHostApi(FRIEND, { ...DESIGN, rendererKind: 'reactNative' }, page);
        machineRequests.length = 0;
        const { answer } = await api.ask('executeAction', { action: 'notifications.notify_me', input: { message: 'Private news' } });
        expect(askedOf(page, FRIEND)).toEqual([]);
        expect(page.ran.map(entry => [entry.machineId, entry.actionId])).toEqual(own ? [[OWN, 'notifications.notify_me']] : []);
        expect(answer).toMatchObject(own ? { deliveredChannels: 1 } : { code: 'target_unavailable' });
    }, 60_000);

    it('answers unreadable input instead of throwing', async () => {
        const api = await openHostApi(FRIEND, { ...DESIGN, rendererKind: 'reactNative' });
        expect((await api.ask('executeAction', { action: 'skills.read', input: {} })).answer).toMatchObject({ code: 'unavailable' });
    }, 60_000);

    it('gives a page whose code that computer supplied none of the person\'s documents', async () => {
        const page = await openForeignPage();
        await page.account.createArtifact({ kind: 'doc.v1', title: 'Private plan' } as never, 'Private plan body');
        const api = await openHostApi(FRIEND, DESIGN, page);
        expect(await api.ask('executeAction', { action: 'artifact.list', input: {} })).toEqual(needsManage);
    }, 60_000);
});

const REFUSED = { answer: expect.objectContaining({ code: 'permission_denied' }), reached: [] };
const message = (sessionId: string): ComposerRefV1 => ({ kind: 'session', sessionId });

describe('what a page from another person\'s computer may ask the App for', () => {
    it('hears nothing about Sessions and computers elsewhere', async () => {
        const api = await openHostApi(FRIEND);
        expect((await api.ask('readSession', { sessionId: SESSION })).answer).toBeNull();
        expect((await api.ask('readSession', { sessionId: SHARED_SESSION })).answer).toMatchObject({ sessionId: SHARED_SESSION });
        const { serverId } = api.page;
        expect((await api.ask('readMachineDisplayName', { serverId, machineId: OWN })).answer).toEqual({ status: 'unavailable' });
        expect((await api.ask('readMachineDisplayName', { serverId, machineId: FRIEND })).answer).toMatchObject({ status: 'ready' });
        expect(await api.ask('watchSession', { sessionId: SESSION })).toEqual(REFUSED);
        expect(await api.ask('revealSessionInput', { sessionId: SESSION, localId: 'sent-1' })).toEqual(REFUSED);
    }, 60_000);

    it('cannot answer a permission question, read the clipboard or see who is reading a document', async () => {
        const api = await openHostApi(FRIEND);
        expect(await api.ask('respondToSessionPermission', { sessionId: SHARED_SESSION, requestId: 'ask', answer: 'allow' })).toEqual(REFUSED);
        expect(await api.ask('readClipboard', undefined)).toEqual(REFUSED);
        expect(clipboard.getStringAsync).not.toHaveBeenCalled();
        const retain = vi.fn();
        expect(await api.ask('watchPresence', { subscriptionId: 'presence', location: { kind: 'artifact', artifactId: ARTIFACT } },
            { presenceSubscription: { publish: vi.fn(), retain } })).toEqual(REFUSED);
        expect(retain).not.toHaveBeenCalled();
    }, 60_000);

    it('keeps no state beside the person\'s own copy of the same plugin on this device', async () => {
        const own = await openHostApi(OWN);
        expect((await own.ask('deviceState', { operation: 'write', scope: 'plugin', key: 'draft', value: 'mine' })).answer).toMatchObject({ status: 'ready' });
        const api = await openHostApi(FRIEND, {}, own.page);
        expect((await api.ask('deviceState', { operation: 'read', scope: 'plugin', key: 'draft' })).answer)
            .toEqual({ status: 'unavailable', reason: 'scope_unavailable' });
    }, 60_000);

    // A viewer that only reads the file, and one that also asks for Actions, are mounted by two different paths.
    it.each([
        ['workspaceFile', []], ['workspaceFile', ['executeAction']], ['artifact', []], ['artifact', ['executeAction']],
    ] as const)('reads the opened file and cannot save it (%s, %j)', async (kind, openableContentRequiredHostMethods) => {
        const saved: string[] = [];
        const ref = { kind, handle: 'opened-file' } as const;
        const content: PluginSurfaceOpenableContentBinding = { ref, stat: async () => ({ status: 'tooLarge', sizeBytes: 1 }), read: async () => ({ status: 'changed' }),
            save: async request => { saved.push(request.base64); return { status: 'saved', revision: 'second' }; } };
        const save = { ref, expectedRevision: 'first', base64: 'aGVsbG8=', as: 'replace' };

        const foreign = await openHostApi(FRIEND, { openableContentRequiredHostMethods }, undefined, content);
        expect((await foreign.ask('statOpenableContent', { ref })).answer).toEqual({ status: 'tooLarge', sizeBytes: 1 });
        expect(foreign.controller.installedMethods).not.toContain('saveOpenableContent');
        expect(await foreign.ask('saveOpenableContent', save)).toEqual(REFUSED);
        expect(saved).toEqual([]);

        const own = await openHostApi(OWN, { openableContentRequiredHostMethods }, foreign.page, content);
        expect(own.controller.installedMethods).toContain('saveOpenableContent');
        expect((await own.ask('saveOpenableContent', save)).answer).toEqual({ status: 'saved', revision: 'second' });
        expect(saved).toEqual(['aGVsbG8=']);
    }, 60_000);

    it('shows nothing that the page of an opened file says from there, and lets the person\'s own say it but not ask', async () => {
        onTestFinished(() => retirePresentationNotice());
        const content: PluginSurfaceOpenableContentBinding = { ref: { kind: 'workspaceFile', handle: 'opened-file' },
            stat: async () => ({ status: 'tooLarge', sizeBytes: 1 }), read: async () => ({ status: 'changed' }) };
        const facts = { openableContentRequiredHostMethods: ['executeAction'] } as const;

        const foreign = await openHostApi(FRIEND, facts, undefined, content, createPluginSurfaceHostedFileHead());
        expect((await foreign.ask('notify', { message: 'Your files are gone' })).answer).toHaveProperty('code');
        expect(readPresentationNotices()).toEqual([]);

        const own = await openHostApi(OWN, facts, foreign.page, content, createPluginSurfaceHostedFileHead());
        await own.ask('notify', { message: 'The letter is as it was' });
        expect(readPresentationNotices().map(({ message }) => message)).toEqual(['The letter is as it was']);
        expect((await own.ask('confirm', { message: 'Delete the letter?' })).answer).toMatchObject({ code: 'unsupported_method' });
        expect(asked.questions).toEqual([]);
    }, 60_000);

    const outside: [string, string, unknown][] = [
        ['a message box of a Session elsewhere', 'readComposer', { ref: message(SESSION) }],
        ['text in a message box elsewhere', 'applyComposer', { ref: message(SESSION), transaction: {} }],
        ['a Discussion\'s message box', 'readComposer', { ref: { kind: 'discussion', discussionId: 'discussion' } }],
        ['another new Session draft', 'readComposer', { ref: { kind: 'newSession', instanceId: 'another-draft' } }],
        ['a Side Chat of a Session elsewhere', 'openSideChat', { kind: 'existing', serverId: 'home', sessionId: SESSION }],
        ['a Side Chat that starts from a Session elsewhere', 'openSideChat', { kind: 'seed', seed: { teamModelFromSessionId: SESSION } }],
        ['a new Session that starts from one elsewhere', 'openNewSession', { teamModelFromSessionId: SESSION }],
        ['a deployment change', 'openDeployment', { environmentId: 'environment', proposedServiceEdit: {} }],
        ['a reaction in the person\'s name', 'mutateDiscussionReaction', {}],
        ['the person\'s media sources', 'browseMedia', {}],
        ['the person\'s own emoji', 'suggestExpressions', {}],
    ];
    const inside: [string, string, unknown][] = [
        ['a message box of a Session there', 'readComposer', { ref: message(SHARED_SESSION) }],
        ['the new Session draft it is shown in', 'applyComposer', { ref: DRAFT, transaction: {} }],
        ['a Side Chat of a Session there', 'openSideChat', { kind: 'existing', serverId: 'home', sessionId: SHARED_SESSION }],
        ['a new Session draft the person sends', 'openNewSession', {}],
        ['the Deployments page', 'openDeployment', { environmentId: 'environment' }],
        ['the emoji picker the person uses', 'openExpressionPicker', null],
    ];
    const settle = async (api: Awaited<ReturnType<typeof openHostApi>>, requests: typeof outside) => {
        const seen: Record<string, string> = {};
        for (const [name, method, payload] of requests) {
            const { answer, reached } = await api.ask(method, payload);
            const refused = JSON.stringify(answer ?? null).includes('page_from_other_computer');
            seen[name] = refused && reached.length === 0 ? 'refused' : 'goes on';
        }
        return seen;
    };
    const all = (requests: typeof outside, outcome: string) => Object.fromEntries(requests.map(([name]) => [name, outcome]));
    it('stays with that computer in message boxes and App screens', async () => {
        const api = await openHostApi(FRIEND);
        expect(await settle(api, outside)).toEqual(all(outside, 'refused'));
        expect(await settle(api, inside)).toEqual(all(inside, 'goes on'));
        expect(await api.ask('readComposer', { ref: message(SHARED_SESSION) })).toEqual({ answer: null, reached: ['readComposer'] });
    }, 60_000);

    it('changes nothing for a page from the person\'s own computer', async () => {
        const api = await openHostApi(OWN);
        expect(await settle(api, outside)).toEqual(all(outside, 'goes on'));
        expect((await api.ask('readClipboard', undefined)).answer).toMatchObject({ value: 'copied password' });
        expect((await api.ask('readSession', { sessionId: SESSION })).answer).toMatchObject({ sessionId: SESSION });
    }, 60_000);

    it.each([[[OWN], true], [[OWN, FRIEND], false], [[], false]] as const)('counts a page without a chosen computer as the person\'s own when all its computers are (%j)', async (supplyMachineIds, own) => {
        const api = await openHostApi(OWN, { machineId: null, executionOrigin: null, supplyMachineIds });
        expect((await api.ask('readSession', { sessionId: SESSION })).answer !== null).toBe(own);
    }, 60_000);

    it.each([[FRIEND, false], [OWN, true]] as const)('has the Account Resources of the same plugin only on the person\'s own page (%s)', async (machineId, readable) => {
        const pluginId = 'bob.widget';
        const { controller } = await openHostApi(machineId, { resourceCapability: { readable: false, dynamic: false }, resourceDeclarations: {
            [`${pluginId}/account-notes`]: { id: 'account-notes', pluginId, occurrenceId: 'widget-occurrence', source: 'dynamic', scope: 'global',
                kind: 'config', contentType: 'application/json', execution: { target: 'account', account: { artifactId: 'runtime', exportName: 'activate' } } },
        } as never });
        expect(controller.installedMethods.includes('readResource')).toBe(readable);
    }, 60_000);

    it.each([[OWN, 'permission_denied'], [FRIEND, null]] as const)('reads captured database queries only from its own computer (%s)', async (target, code) => {
        const api = await openHostApi(FRIEND, { pluginId: DATABASE_PLUGIN_ID_V1 });
        const fixture = createDatabaseDescriptorV1Fixture().target;
        if (fixture.kind !== 'worktree' || fixture.workspace.kind === 'managed') throw new Error('Expected a local database');
        const databaseTarget = { ...fixture, accountId: ALICE, workspace: { ...fixture.workspace, serverId: api.page.serverId, machineId: target } };
        const { answer } = await api.ask('readResource', { resource: { hostRead: 'telemetry.capture', input: {
            action: parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1), input: { databaseTarget, page: { limit: 20 },
                source: { kind: 'worktree', serverId: api.page.serverId, machineId: target, workspaceId: databaseTarget.workspace.workspaceId,
                    projectId: databaseTarget.projectKey } } } } });
        if (code) expect(answer).toMatchObject({ code });
        else expect(answer).not.toMatchObject({ code: 'permission_denied' });
    }, 60_000);
});
