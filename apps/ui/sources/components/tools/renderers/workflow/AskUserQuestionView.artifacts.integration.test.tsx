import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { toStructuredQuestionPermissionInput, type InteractionTransientQuestionV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { BrowserWebFrameMessageBridgeConfig } from '@/components/browser/frame/types';
import {
    act, createSessionFixture, createTestSessionTranscriptSource, createValidPluginBrandPngFixture, findTestInstanceByTypeContainingText,
    makeToolCall, makeToolViewProps, renderWithSessionTranscriptSource, standardCleanup,
} from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';

type Frame = Readonly<{ html?: string; webMessageBridge?: BrowserWebFrameMessageBridgeConfig }>;
const boundary = vi.hoisted(() => ({ frames: [] as Frame[], readArtifact: vi.fn<typeof import('@/sync/ops/actions/defaultActionExecutor').readArtifactViewThroughAction>() }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 800, height: 900, scale: 1, fontScale: 1 }) });
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/sync/ops/actions/defaultActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/defaultActionExecutor')>(),
    readArtifactViewThroughAction: boundary.readArtifact,
}));
vi.mock('@/components/browser/frame/BrowserViewFrame.web', () => ({
    BrowserViewFrame: ({ engine }: { engine: Frame }) => {
        boundary.frames.push(engine);
        return React.createElement('BrowserViewFrame');
    },
}));

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { Text } = await import('@/components/ui/text/Text');
const { StoredImagePicture } = await import('@/components/ui/media/StoredImagePicture');
const { loadPluginUiHostSupport } = await import('@/components/plugins/hostApi/loadPluginUiHostSupport');
const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
const { AskUserQuestionView } = await import('./AskUserQuestionView');
const initialState = storage.getState();

const accountId = 'question-reader';
const homeIdentity = 'srv_visual_question';
const sessionId = 'visual-question-session';
const requestId = 'visual-question-request';
const turnId = 'visual-question-turn';
const answerKey = 'chosen-design';
const field = 'ask-user-question.freeform:0';
const noteField = 'ask-user-question.note:0';
const submit = 'ask-user-question.submit';
const held = 'ask-user-question.page.held';
const take = 'ask-user-question.page.take';

let network: Awaited<ReturnType<typeof installSessionOpsNetworkBoundary>>;
let serverId: string;

beforeEach(async () => {
    boundary.frames.length = 0;
    boundary.readArtifact.mockReset();
    vi.stubGlobal('location', new URL('https://app.happier.dev'));
    clearPersistenceStorage();
    storage.setState(initialState, true);
    network = await installSessionOpsNetworkBoundary();
    const home = await network.addHome('https://question-artifacts.example.test', accountId, {
        serverIdentityId: homeIdentity,
    });
    serverId = home.id;
    network.respond(RPC_METHODS.SESSION_USER_ACTION_ANSWER, { ok: true });
});

afterEach(async () => {
    standardCleanup();
    await network.dispose();
});

const page = { artifactId: 'design-page', bodyVersion: 3, description: 'Interactive comparison' };
const textQuestion = {
    id: answerKey, prompt: 'What should we build?', type: 'text', required: true, page,
} satisfies InteractionTransientQuestionV1;
const pictures = [
    { artifactId: 'orchard', bodyVersion: 7, description: 'Trees around a round table' },
    { artifactId: 'terrace', bodyVersion: 8, description: 'A terrace with tall planters' },
] as const;
const choiceQuestion = {
    id: answerKey, prompt: 'What should we build?', type: 'singleChoice', required: true, allowCustom: false,
    choices: [
        { id: 'orchard', label: 'Orchard', picture: pictures[0] },
        { id: 'terrace', label: 'Terrace', picture: pictures[1] },
    ],
} satisfies InteractionTransientQuestionV1;

function mount(question: InteractionTransientQuestionV1, options: { settled?: boolean; storedInput?: unknown } = {}) {
    const { settled = false, storedInput } = options;
    const input = storedInput ?? toStructuredQuestionPermissionInput({ questions: [question] });
    const pending = { tool: 'AskUserQuestion', kind: 'user_action', arguments: input, turnId, createdAt: 12 } as const;
    const agentState = settled ? { completedRequests: { [requestId]: {
        ...pending, status: 'approved' as const, completedAt: 20, answers: { [answerKey]: 'An orchard' },
    } } } : { requests: { [requestId]: pending } };
    const session = createSessionFixture({ id: sessionId, serverId, active: true, thinking: true, agentState });
    storage.setState({ sessions: { [sessionId]: session } });
    network.setHttpResponder(async input => new URL(String(input)).pathname === '/v2/sessions/' + sessionId
        ? Response.json(createPlainSessionByIdResponseFixture(session)) : null);
    const source = createTestSessionTranscriptSource({
        sessionId, serverId, agentState,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        actions: createAppSessionTranscriptActions(sessionId, serverId, { expectedAccountId: accountId }),
    });
    const tool = makeToolCall({
        id: requestId, name: 'AskUserQuestion', state: settled ? 'completed' : 'running', createdAt: 12,
        completedAt: settled ? 20 : null, input,
        ...(settled ? { result: { status: 'answered', answers: { [answerKey]: ['An orchard'] } } } : {}),
        permission: { id: requestId, turnId, kind: 'user_action', status: settled ? 'approved' : 'pending' },
    });
    return renderWithSessionTranscriptSource(
        <AppPaneProvider><AskUserQuestionView {...makeToolViewProps(tool, {
            sessionId, serverId, messageId: 'visual-question-message',
        })} /></AppPaneProvider>,
        source,
    );
}

function openedArtifact(id: string, bodyVersion: number, body: DecryptedArtifact['body']) {
    const artifact = {
        id, bodyVersion, body, title: id, isDecrypted: true, access: 'owner',
        headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } satisfies DecryptedArtifact;
    return { artifact, latest: artifact, savedAt: 1 };
}

function servePage() {
    const html = '<main>Compare the designs</main>';
    boundary.readArtifact.mockResolvedValue({
        ...openedArtifact(page.artifactId, page.bodyVersion, html),
        htmlPreview: { bundle: artifactHtmlBundleFromBodyV1(html) },
    });
}

function expectPictureRead(picture: (typeof pictures)[number]) {
    expect(boundary.readArtifact).toHaveBeenCalledWith(
        picture.artifactId, { serverId: homeIdentity, accountId }, expect.any(AbortSignal), { bodyVersion: picture.bodyVersion },
    );
}

function serveImages(failure?: 'deleted' | 'private' | 'trimmed') {
    const bytes = createValidPluginBrandPngFixture();
    boundary.readArtifact.mockImplementation(async (id, scope, _signal, revision) => {
        const picture = pictures.find(candidate => candidate.artifactId === id);
        if (!picture || revision?.bodyVersion !== picture.bodyVersion || scope.serverId !== homeIdentity || scope.accountId !== accountId) {
            throw new Error('Artifact read lost its exact Home, Account or revision');
        }
        if (id === pictures[0].artifactId && failure === 'deleted') return null;
        if (id === pictures[0].artifactId && failure === 'private') throw Object.assign(new Error('Private Artifact'), { code: 'not_found' });
        if (id === pictures[0].artifactId && failure === 'trimmed') throw Object.assign(new Error('Trimmed revision'), { code: 'body_revision_not_found' });
        return { ...openedArtifact(id, picture.bodyVersion, {
            blobId: 'ca78c733-497e-41f3-94c9-65c09c68201b', mime: 'image/png', sizeBytes: bytes.length, sha256: '0'.repeat(64),
        }), binaryBytes: bytes };
    });
}

async function connectPage() {
    await act(async () => { await loadPluginUiHostSupport(); await vi.dynamicImportSettled(); });
    await vi.waitFor(() => expect(boundary.frames.at(-1)?.html).toContain('<main>Compare the designs</main>'));
    const frame = boundary.frames.at(-1);
    const encoded = frame?.html?.match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded || !frame?.webMessageBridge?.attachHostMessages) throw new Error('Expected the mounted question page bridge');
    const transport = frame.webMessageBridge;
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const messages: unknown[] = [];
    const attach = transport.attachHostMessages;
    if (!attach) throw new Error('Expected the mounted frame message sink');
    const detach = attach(message => { messages.push(message); });
    let sequence = 0;
    const send = async (kind: string, payload: unknown) => transport.onMessage(
        { data: { version: 1, identity, sequence: ++sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { viaDocumentPort: true, consumeTransientActivation: () => false },
    );
    await act(async () => {
        await send('ready', { bootstrapContext: true });
    });
    expect(await send('hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.13.0' }))
        .toMatchObject({ payload: { methods: ['context', 'watchContext', 'proposeAnswer'] } });
    detach();
    return {
        messages,
        async propose(freeText: string) {
            await act(async () => {
                await expect(send('hostApi', {
                    wireVersion: 1, kind: 'request', identity, requestId: 'proposal-' + sequence,
                    method: 'proposeAnswer', payload: { freeText },
                })).resolves.toMatchObject({ payload: { kind: 'result', result: null } });
            });
        },
    };
}

async function expectOneAnswer(answer: string) {
    const answers = () => network.requests.filter(request => request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER);
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
        targetId: sessionId, payload: { id: requestId, turnId, approved: true, answers: { [answerKey]: [answer] } },
    });
}

it('shows both pictures, speaks their captions and sends the selected choice', async () => {
    serveImages();
    const screen = await mount(choiceQuestion);
    await vi.waitFor(() => {
        expect(screen.findAllByType(StoredImagePicture).map(({ props }) => ({
            caption: props.accessibilityLabel, uri: props.uri,
        })), screen.getTextContent()).toEqual(pictures.map(picture => ({
            caption: picture.description, uri: expect.stringMatching(/^blob:/),
        })));
        for (const [index, picture] of pictures.entries()) {
            expect(screen.findByTestId(`ask-user-question.option:0:${index}`)?.props.accessibilityLabel).toContain(picture.description);
            expectPictureRead(picture);
        }
    });
    await screen.pressByTestIdAsync('ask-user-question.option:0:1');
    await screen.pressByTestIdAsync(submit);
    await expectOneAnswer('terrace');
});

it.each(['deleted', 'private', 'trimmed'] as const)('shows the caption of a %s picture and sends the selected choice', async failure => {
    serveImages(failure);
    const screen = await mount(choiceQuestion);
    await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.picture:0:0.words')).not.toBeNull());
    expect(findTestInstanceByTypeContainingText(screen, Text, pictures[0].description)).toBeDefined();
    expectPictureRead(pictures[0]);
    await screen.pressByTestIdAsync('ask-user-question.option:0:0');
    await screen.pressByTestIdAsync(submit);
    await expectOneAnswer('orchard');
});

it('omits a malformed stored reference and still sends the selected choice', async () => {
    serveImages();
    const malformedCaption = 'A caption\non two lines';
    const storedInput = {
        questions: [{
            id: answerKey, question: choiceQuestion.prompt, selection: 'single', required: true,
            options: [
                { id: 'orchard', label: 'Orchard', picture: { ...pictures[0], description: malformedCaption } },
                { id: 'terrace', label: 'Terrace', picture: pictures[1] },
            ],
        }],
    };
    const screen = await mount(choiceQuestion, { storedInput });
    await vi.waitFor(() => expect(screen.findAllByType(StoredImagePicture).map(({ props }) =>
        props.accessibilityLabel), screen.getTextContent()).toEqual([pictures[1].description]));
    expectPictureRead(pictures[1]);
    expect(boundary.readArtifact.mock.calls.every(([id]) => id === pictures[1].artifactId)).toBe(true);
    expect(screen.findByTestId('ask-user-question.picture:0:0.image-picture')).toBeNull();
    expect(screen.findByTestId('ask-user-question.picture:0:0.words')).toBeNull();
    expect(screen.findByTestId('ask-user-question.option:0:0')?.props.accessibilityLabel).toBe('Orchard');
    await screen.pressByTestIdAsync('ask-user-question.option:0:0');
    await screen.pressByTestIdAsync(submit);
    await expectOneAnswer('orchard');
});

it('puts a page proposal in the ordinary field and sends that exact answer once', async () => {
    servePage();
    const screen = await mount(textQuestion);
    const guest = await connectPage();
    const answer = 'An orchard with a round table.';
    await guest.propose(answer);
    expect(screen.findByTestId(field)?.props.value).toBe(answer);
    expect(network.requests).toHaveLength(0);
    await screen.pressByTestIdAsync(submit);
    await expectOneAnswer(answer);
});

it('reopens with the person’s edit and the held offer, then applies Take', async () => {
    servePage();
    const screen = await mount(textQuestion);
    const guest = await connectPage();
    await guest.propose('First suggestion');
    await act(async () => screen.changeTextByTestId(field, 'My own draft'));
    const offered = 'A newer suggestion';
    await guest.propose(offered);
    expect(screen.findByTestId(field)?.props.value).toBe('My own draft');
    expect(screen.findByTestId(held)).not.toBeNull();
    expect(findTestInstanceByTypeContainingText(screen, Text, offered)).toBeDefined();
    await screen.unmount();
    const reopened = await mount(textQuestion);
    expect(reopened.findByTestId(field)?.props.value).toBe('My own draft');
    expect(reopened.findByTestId(held)).not.toBeNull();
    expect(findTestInstanceByTypeContainingText(reopened, Text, offered)).toBeDefined();
    await reopened.pressByTestIdAsync(take);
    expect(reopened.findByTestId(field)?.props.value).toBe(offered);
    expect(reopened.findByTestId(held)).toBeNull();
});

it('sends from the ordinary field when the page cannot be opened', async () => {
    boundary.readArtifact.mockResolvedValue(null);
    const screen = await mount(textQuestion);
    await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.page.unavailable')).not.toBeNull());
    const answer = 'I can answer without the page.';
    await act(async () => screen.changeTextByTestId(field, answer));
    await screen.pressByTestIdAsync(submit);
    await expectOneAnswer(answer);
});

it('does not open a page for a settled question', async () => {
    servePage();
    const screen = await mount(textQuestion, { settled: true });
    expect(screen.getTextContent()).toContain('An orchard');
    expect(screen.findByTestId('ask-user-question.page')).toBeNull();
    expect(boundary.readArtifact).not.toHaveBeenCalled();
    expect(boundary.frames).toHaveLength(0);
});

it('withholds a retained secret draft and note from the reopened page', async () => {
    servePage();
    const question = { ...textQuestion, isSecret: true, allowNote: true };
    const screen = await mount(question);
    await connectPage();
    const secret = 'private draft 035716';
    const note = 'private note 149268';
    await act(async () => {
        screen.changeTextByTestId(field, secret);
        screen.changeTextByTestId(noteField, note);
    });
    await screen.unmount();
    boundary.frames.length = 0;
    const reopened = await mount(question);
    expect(reopened.findByTestId(field)?.props.value).toBe(secret);
    expect(reopened.findByTestId(noteField)?.props.value).toBe(note);
    const { messages } = await connectPage();
    expect(messages).toContainEqual(expect.objectContaining({
        kind: 'bootstrap', payload: expect.objectContaining({
            launchInput: { questionKey: answerKey, title: textQuestion.prompt, choices: [], initial: {} },
        }),
    }));
    expect(JSON.stringify(messages)).not.toContain(secret);
    expect(JSON.stringify(messages)).not.toContain(note);
});
