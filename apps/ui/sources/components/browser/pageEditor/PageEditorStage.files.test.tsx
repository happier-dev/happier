// @vitest-environment jsdom
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { PageEditorSessionError } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionMessageComposerSubmission } from '@/sync/ops/actions/sessionMessageDelivery';
import type { PageEditorSayBrowserContext } from './usePageEditorSay';

type Sent = Readonly<{ input: unknown; files: readonly string[] }>;
const home = vi.hoisted(() => ({ sent: [] as Sent[], answer: null as ActionExecuteResult | null }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Only the page's Home takes files; the Home in front doesn't.
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: (id: string, scope?: { serverId?: string | null }) => id === 'attachments.uploads' && scope?.serverId === 'home' }));
// The Home and its computer: what reaches them is the message with the files that go before it.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: (_executor: unknown, options?: { sessionMessageComposerSubmission?: SessionMessageComposerSubmission }) =>
        async (_id: string, input: unknown) => {
            home.sent.push({ input, files: options?.sessionMessageComposerSubmission?.legacyAttachments?.drafts.map(({ source }) => source.kind === 'web' ? source.file.name : source.kind) ?? [] });
            return home.answer;
        },
}));

const { PageEditorStage } = await import('./PageEditorStage');
const { usePageEditorScreen } = await import('./pageEditorScreen');
const { createTestPage } = await import('./pageEditorTestEditor.testHelpers');
const { submitPageEditorFirstMessage, usePageEditorSay } = await import('./usePageEditorSay');

beforeEach(() => { home.sent = []; home.answer = { ok: true, result: { status: 'accepted', localId: 'first' } }; });
afterEach(standardCleanup);

const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'requester' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const browser: PageEditorSayBrowserContext = {
    browserContextEnabled: true, privacyState: null,
    contextCapabilities: {
        enabled: true, available: true, supportedAdapterKinds: ['chromiumSidecar'], supportedContextKinds: ['browserPageReference'],
        screenshot: { supported: false, requiresAttachmentUploads: true }, text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [],
    },
    view: {
        viewId: 'shop', navigationGeneration: 1, currentUrl: 'https://site.test/shop', title: 'Shop', faviconUrl: null, target: { kind: 'externalUrl', targetId: 'shop-target', url: 'https://site.test/shop' },
        adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }),
    },
};

async function composer() {
    const page = createTestPage();
    const draftIdentity = {};
    const created: unknown[] = [];
    const refusals: PageEditorSessionError[] = [];
    let pick: ((files: readonly File[]) => void) | undefined;
    const newSession = { lifetime, draftIdentity, agent: { agentId: 'codex', agentName: 'Codex' }, submit: (input: Parameters<typeof submitPageEditorFirstMessage>[1]) => submitPageEditorFirstMessage(async (options) => {
        created.push(options);
        options.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'page-session' });
    }, input) };
    function Page() {
        const say = usePageEditorSay({ lifetime, draftIdentity, readBrowser: () => browser, newSession });
        pick = say.files?.addWebFiles;
        return <PageEditorStage screen={usePageEditorScreen(page.useEditor())} say={{ agentId: 'codex', agentName: 'Codex', files: say.files, stop: null, buildInCode: () => {},
            send: async (text) => { try { await say.session!.say(text, null); return true; } catch (error) { refusals.push(error as PageEditorSessionError); return false; } } }} />;
    }
    const screen = await renderScreen(<Page />);
    await act(async () => screen.changeTextByTestId('page-editor.composer.input', 'Make it look like this'));
    const addPicture = () => act(async () => pick?.([new File(['picture'], 'teapot.png', { type: 'image/png' })]));
    await addPicture();
    return { screen, addPicture, created, refusals, words: () => screen.findByTestId('page-editor.composer.input')?.props.value as string };
}

/** The picture beside the words. */
type Screen = Awaited<ReturnType<typeof composer>>['screen'];
const picture = (screen: Screen) => screen.root.findAll((node) => String(node.props.accessibilityLabel ?? '').includes('teapot.png')).length > 0;

/** Presses Send and waits until the Home has answered. */
async function send(screen: Screen) {
    const already = home.sent.length;
    await screen.pressByTestIdAsync('page-editor.composer.send');
    await act(async () => { await vi.waitFor(() => expect(home.sent).toHaveLength(already + 1), { timeout: 20_000 }); });
}

it('sends the first message with its picture, after the Session it needs exists', async () => {
    const { screen, created, words } = await composer();
    expect(picture(screen)).toBe(true);
    await send(screen);

    expect(created).toEqual([expect.objectContaining({ initialMessage: 'skip' })]);
    expect(created[0]).not.toHaveProperty('inputTextOverride');
    expect(home.sent).toEqual([{ files: ['teapot.png'], input: expect.objectContaining({ sessionId: 'page-session', message: 'Make it look like this',
        structuredInput: expect.objectContaining({ browserContext: expect.anything() }) }) }]);
    expect(words()).toBe('');
    expect(picture(screen)).toBe(false);
});

it('keeps the words and the picture when the upload fails, says why, and sends both to the same Session next time', async () => {
    const { screen, created, refusals, words, addPicture } = await composer();
    home.answer = { ok: false, errorCode: 'transfer_unavailable', error: 'The computer could not take the file.' };
    await send(screen);
    expect(refusals).toMatchObject([{ failure: { errorCode: 'transfer_unavailable', error: 'The computer could not take the file.' } }]);
    expect(words()).toBe('Make it look like this');
    expect(picture(screen)).toBe(true);

    home.answer = { ok: true, result: { status: 'accepted', localId: 'again' } };
    await send(screen);
    expect(created).toHaveLength(1);
    expect(home.sent.map(({ files }) => files)).toEqual([['teapot.png'], ['teapot.png']]);
    // Had the first try arrived without its answer, the Home knows the second as the same message.
    const localIds = () => home.sent.map(({ input }) => (input as { localId: string }).localId);
    expect(localIds()).toEqual([expect.any(String), localIds()[0]]);
    expect(words()).toBe('');

    await act(async () => screen.changeTextByTestId('page-editor.composer.input', 'Make it look like this'));
    await addPicture();
    await send(screen);
    expect(new Set(localIds()).size).toBe(2);
});
