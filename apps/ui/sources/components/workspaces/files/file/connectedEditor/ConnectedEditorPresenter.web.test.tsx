// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { PassiveDocument, type PassiveDocumentProps } from '@happier-dev/plugin-ui';
import { renderSurface as renderDocx } from '@happier-dev/plugins-document-previews/happier-plugin-ui/docx';

import { BundledPluginSurfaceMount, createBundledPluginFixtureHostApi } from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';

import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { Text } from '@/components/ui/text/Text';
import { renderScreen } from '@/dev/testkit';
import { readHostAccessibility } from '@/dev/testkit/render/readHostAccessibility';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { t } from '@/text';

const viewport = vi.hoisted(() => ({ width: 1440, listeners: new Set<() => void>() }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Dimensions: {
            get: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
            addEventListener: (_name: string, listener: () => void) => {
                viewport.listeners.add(listener);
                return { remove: () => viewport.listeners.delete(listener) };
            },
        },
    });
});

import { ConnectedEditorTwoVersions } from './ConnectedEditorTwoVersions';
import { ConnectedEditorPresenter } from './ConnectedEditorPresenter';
import type { ConnectedEditorState } from './connectedEditorView';

const review = { title: 'Little Kiln Office', destination: 'https://office.example.test' };
const edition = { revision: 'r1', sha256: 'a' };
const launch = { editorUrl: 'https://office.example.test/edit?file=1', form: { access_token: 'secret-token', access_token_ttl: '0', ui_defaults: 'TextSidebar=false' } };
const editorOrigin = 'https://office.example.test';

let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
const mountedFrame = vi.fn();
const mountedFile = vi.fn();
function FileOnPage() {
    React.useEffect(() => { mountedFile(); }, []);
    return <Text testID="the-file">the file</Text>;
}
/** The mounted iframe's window: the browser's own object, so a stand-in here. */
const view = Object.assign(new EventTarget(), { postMessage: vi.fn() }) as unknown as Window;
/** What the App may read of the frame: its own start page, and nothing once another server's page is in it. */
const inside: { document: object | null } = { document: {} };
/** Runs in the commit that inserts the frame, before any passive effect. */
let atInsertion: (() => void) | null = null;
function AtInsertion() {
    React.useLayoutEffect(() => { atInsertion?.(); }, []);
    return null;
}
const onClose = vi.fn();
const onFrameEvent = vi.fn();
const onTryAgain = vi.fn();
const onDownload = vi.fn();
const onSaveCopy = vi.fn(async () => {});
const onUseNewest = vi.fn(async () => {});
/** How much of the page's bottom the phone's tab bar covers. */
let tabBar = 0;

async function show(state: ConnectedEditorState, props: { readingSaved?: boolean; awayComputer?: string; canDownload?: boolean } = {}, shown = true) {
    const element = <SessionCockpitBottomChromeHeightContext.Provider value={tabBar}><RetainedPanelSurface isActive={shown} suspendWhenHidden><ConnectedEditorPresenter fileName="prices.xlsx" state={state} {...props} selected={review} onClose={onClose} onLeave={() => {}}
        onFrameEvent={onFrameEvent} onTryAgain={onTryAgain} onDownload={onDownload}
        viewer={(notice) => <>{notice}<FileOnPage /></>}
        twoVersions={(refused) => <ConnectedEditorTwoVersions changed={refused.changed} stopped={refused.stopped}
            yours={<Text>{`kept ${refused.recoveryId}`}</Text>} newest={<Text>newest file</Text>} onSaveCopy={onSaveCopy} onUseNewest={onUseNewest} />} /><AtInsertion /></RetainedPanelSurface></SessionCockpitBottomChromeHeightContext.Provider>;
    if (screen) await screen.update(element);
    else screen = await renderScreen(element, { createNodeMock: (node) => {
        if (node.type !== 'iframe') return null;
        mountedFrame();
        return { contentWindow: view, focus: () => {}, get contentDocument() { return inside.document; } };
    } });
}
const ended = (outcome: Extract<ConnectedEditorState, { kind: 'ended' }>['outcome']): ConnectedEditorState => ({ kind: 'ended', review, outcome });
const text = () => screen!.getTextContent();
const frame = () => screen!.root.findAllByType('iframe' as never)[0]?.props as Record<string, unknown> | undefined;
const dispatch = (data: unknown, origin: string, source: Window = view) => {
    const event = new MessageEvent('message', { data, origin });
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
};
const say = (data: unknown, origin: string, source?: Window) => act(async () => dispatch(data, origin, source));
const ready = { type: 'happier.document-editor.ready' };

afterEach(async () => {
    await screen?.unmount();
    screen = null;
    viewport.width = 1440;
    tabBar = 0;
    inside.document = {};
    atInsertion = null;
    vi.clearAllMocks();
});

describe('a document in the person’s own editor', () => {
    it('keeps the file on its page, out of reach, while the editor has it, so a refusal or Close shows it at once', async () => {
        const reach = () => readHostAccessibility(screen!.findByTestId('the-file')!);
        const free = { inert: false, hidden: false, pointerBlocked: false };
        await show({ kind: 'idle' });
        expect(reach()).toEqual(free);
        await show({ kind: 'opening' });
        expect(screen!.findByTestId('connected-editor-opening')).not.toBeNull();
        expect(reach()).toEqual({ inert: true, hidden: true, pointerBlocked: true });
        await show({ kind: 'ended', review, neverOpened: true, outcome: { kind: 'refused', code: 'office_editor_discovery_unreachable' } });
        expect(screen!.findByTestId('connected-editor-try-again')).not.toBeNull();
        expect(reach()).toEqual(free);
        for (const state of [{ kind: 'opening' }, { kind: 'open', launch }, { kind: 'closing', review }] as const) {
            await show(state);
            expect(reach()).toEqual({ inert: true, hidden: true, pointerBlocked: true });
        }
        await show(ended({ kind: 'saved', edition }));
        expect(reach()).toEqual(free);
        expect(mountedFile).toHaveBeenCalledOnce();
    });


    it('updates the quick first look and saved news without replacing the mounted file page', async () => {
        // Minimal DOCX ZIP fixtures containing just word/document.xml.
        const initial = { revision: 'before', base64: 'UEsDBBQAAAAAAMgEn11O9LGJagAAAGoAAAARAAAAd29yZC9kb2N1bWVudC54bWw8dzpkb2N1bWVudCB4bWxuczp3PSJ1cm46dyI+PHc6Ym9keT48dzpwPjx3OnI+PHc6dD5CZWZvcmUgdGhlIGVkaXQ8L3c6dD48L3c6cj48L3c6cD48L3c6Ym9keT48L3c6ZG9jdW1lbnQ+UEsBAhQDFAAAAAAAyASfXU70sYlqAAAAagAAABEAAAAAAAAAAAAAAIABAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAAJkAAAAAAA==' };
        const saved = { revision: 'after', base64: 'UEsDBBQAAAAAAMgEn10rNqw0aQAAAGkAAAARAAAAd29yZC9kb2N1bWVudC54bWw8dzpkb2N1bWVudCB4bWxuczp3PSJ1cm46dyI+PHc6Ym9keT48dzpwPjx3OnI+PHc6dD5BZnRlciB0aGUgZWRpdDwvdzp0PjwvdzpyPjwvdzpwPjwvdzpib2R5Pjwvdzpkb2N1bWVudD5QSwECFAMUAAAAAADIBJ9dKzasNGkAAABpAAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAmAAAAAAA' };
        let disk = initial;
        let openedRevision: string | null = null;
        const changes = new Set<() => void>();
        const opened = new Set<() => void>();
        const subscribe = (listener: () => void) => {
            opened.add(listener);
            return () => { opened.delete(listener); };
        };
        const surface = createSurfaceContextFixture();
        const hostApi: PluginUiHostApi = {
            ...createBundledPluginFixtureHostApi(surface, {}, 'document files'),
            statOpenableContent: async () => ({
                status: 'ready', revision: disk.revision, sizeBytes: Buffer.from(disk.base64, 'base64').length,
                contentClass: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            }),
            readOpenableContent: async request => {
                if (request.expectedRevision !== disk.revision) return { status: 'changed' };
                openedRevision = disk.revision;
                for (const listener of opened) listener();
                return { status: 'ready', revision: disk.revision, content: { kind: 'base64', base64: disk.base64 } };
            },
            watchOpenableContent: async (_ref, listener) => {
                changes.add(listener);
                return { dispose: () => { changes.delete(listener); } };
            },
        };
        const module = { renderSurface: renderDocx };
        const ref = { kind: 'workspaceFile' as const, handle: 'quarterly-report' };
        function Page({ state }: { state: ConnectedEditorState }) {
            const seen = React.useSyncExternalStore(subscribe, () => openedRevision);
            return <ConnectedEditorPresenter fileName="report.docx" state={state} selected={review}
                readingSaved={state.kind === 'ended' && seen !== saved.revision}
                onClose={onClose} onLeave={onClose} onFrameEvent={onFrameEvent} onTryAgain={onTryAgain} onDownload={onDownload}
                viewer={notice => <>{notice}<FileOnPage /><BundledPluginSurfaceMount module={module}
                    pluginId="happier.document-previews" displayName="Document previews" context={surface}
                    hostApi={hostApi} launchInput={ref} /></>} twoVersions={() => null} />;
        }
        // PassiveDocument is the native HTML display boundary. Inspect the decoded bundle that it receives.
        const firstLook = () => {
            const props = screen!.root.findAllByType(PassiveDocument)[0]?.props as PassiveDocumentProps | undefined;
            const entry = props?.bundle.files[props.bundle.entrypoint];
            return entry ? Buffer.from(entry.contentBase64, 'base64').toString('utf8') : '';
        };
        const back = t('files.pane.page.connectedEditorSaved');
        screen = await renderScreen(<Page state={{ kind: 'idle' }} />);
        await vi.waitFor(() => expect(firstLook()).toContain('Before the edit'));
        await screen.update(<Page state={{ kind: 'closing', review }} />);
        disk = saved;
        await screen.update(<Page state={ended({ kind: 'saved', edition: { revision: saved.revision, sha256: 'new-digest' } })} />);
        expect(mountedFile).toHaveBeenCalledOnce();
        expect(text()).not.toContain(back);

        await act(async () => {
            for (const listener of changes) listener();
        });
        await vi.waitFor(() => expect(firstLook()).toContain('After the edit'));
        expect(firstLook()).not.toContain('Before the edit');
        expect(text()).toContain(back);
        expect(mountedFile).toHaveBeenCalledOnce();

        // A write by another person needs the same push, even with no editor active.
        await screen.update(<Page state={{ kind: 'idle' }} />);
        await act(async () => {
            disk = initial;
            for (const listener of changes) listener();
        });
        await vi.waitFor(() => expect(firstLook()).toContain('Before the edit'));
        expect(mountedFile).toHaveBeenCalledOnce();
    });

    it('shows the editor only while it is open', async () => {
        for (const state of [{ kind: 'open', launch }, { kind: 'closing', review }] as const) {
            await show(state);
            expect(text()).toContain('prices.xlsx');
            expect(Boolean(frame())).toBe(state.kind === 'open');
        }
        for (const state of [{ kind: 'idle' }, { kind: 'openElsewhere', review }, { kind: 'unreachable' }, ended({ kind: 'saved', edition }),
            ended({ kind: 'unchanged', edition }), ended({ kind: 'refused', code: 'office_editor_load_failed', edition })] as const) {
            await show(state);
            expect(text()).toContain('the file');
            expect(frame()).toBeUndefined();
        }
    });

    it('says the file is back only when it was saved and the page shows it', async () => {
        const back = t('files.pane.page.connectedEditorSaved');
        await show(ended({ kind: 'saved', edition }), { readingSaved: true });
        expect(text()).toContain('the file');
        expect(text()).not.toContain(back);
        await show(ended({ kind: 'saved', edition }));
        expect(text()).toContain(back);
        for (const outcome of [{ kind: 'unchanged', edition }, { kind: 'stopped', edition, lastSave: 'none' }, { kind: 'stopped', edition, lastSave: 'refused' },
            { kind: 'refused', code: 'writer_unavailable' }] as const) {
            await show(ended(outcome));
            expect(text()).not.toContain(back);
            expect(text()).not.toContain(t('files.pane.page.connectedEditorStoppedSaved'));
        }
    });

    it('lets the person go on when nothing opened there, and still says when it is back', async () => {
        await show({ kind: 'openElsewhere', review });
        await screen!.pressByTestIdAsync('connected-editor-does-not-open');
        expect(text()).not.toContain(t('files.pane.page.connectedEditorElsewhere'));
        await screen!.pressByTestIdAsync('connected-editor-download');
        expect(onDownload).toHaveBeenCalledOnce();
        await show(ended({ kind: 'saved', edition }));
        expect(text()).toContain(t('files.pane.page.connectedEditorSaved'));
    });

    it('keeps a refused file beside the newest one, whoever ended it', async () => {
        await show(ended({ kind: 'refused', code: 'version_mismatch', recovery: { id: 'kept-1' } }));
        for (const shown of [t('files.pane.page.connectedEditorChanged'), 'kept kept-1', 'newest file']) expect(text()).toContain(shown);
        await screen!.pressByTestIdAsync('connected-editor-save-copy');
        expect(onSaveCopy).toHaveBeenCalledOnce();
        expect(onUseNewest).not.toHaveBeenCalled();
        await screen!.pressByTestIdAsync('connected-editor-use-newest');
        expect(onUseNewest).toHaveBeenCalledOnce();
        await show(ended({ kind: 'refused', code: 'requester_not_current', recovery: { id: 'kept-3' } }));
        expect(text()).toContain(t('files.pane.page.connectedEditorRefused'));
        expect(text()).not.toContain(t('files.pane.page.connectedEditorChanged'));
        await show(ended({ kind: 'stopped', edition, lastSave: 'refused', recovery: { id: 'kept-2' } }));
        for (const shown of [t('files.pane.page.connectedEditorStoppedRefused'), 'kept kept-2', 'newest file']) expect(text()).toContain(shown);
    });

    it('offers to apply a save again only where the original still stands', async () => {
        const onApplyAgain = vi.fn(async () => {});
        const two = (again?: () => Promise<void>) => <ConnectedEditorTwoVersions changed={false} yours={null} newest={null}
            onApplyAgain={again} onSaveCopy={onSaveCopy} onUseNewest={onUseNewest} />;
        screen = await renderScreen(two(onApplyAgain));
        await screen.pressByTestIdAsync('connected-editor-apply-again');
        expect(onApplyAgain).toHaveBeenCalledOnce();
        expect(onSaveCopy).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('connected-editor-save-copy');
        expect(onSaveCopy).toHaveBeenCalledOnce();
        await screen.update(two());
        expect(screen.findByTestId('connected-editor-apply-again')).toBeNull();
        expect(screen.findByTestId('connected-editor-save-copy')).not.toBeNull();
    });

    it('offers another try and the download when the server cannot reach the computer', async () => {
        await show({ kind: 'unreachable' });
        await screen!.pressByTestIdAsync('connected-editor-try-again');
        await screen!.pressByTestIdAsync('connected-editor-download');
        expect(onTryAgain).toHaveBeenCalledOnce();
        expect(onDownload).toHaveBeenCalledOnce();
    });

    it('hears a start page that speaks as soon as its frame is inserted', async () => {
        atInsertion = () => dispatch(ready, window.origin);
        await show({ kind: 'open', launch });
        expect(vi.mocked(view.postMessage)).toHaveBeenCalledExactlyOnceWith({ type: 'happier.document-editor.launch', launch }, window.origin);
        await screen!.unmount();
        screen = null;
        dispatch(JSON.stringify({ MessageId: 'UI_Close' }), editorOrigin);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('opens the editor while its App tab is suspended', async () => {
        await show({ kind: 'open', launch });
        await show({ kind: 'open', launch }, {}, false);
        await say(ready, window.origin);
        expect(vi.mocked(view.postMessage)).toHaveBeenCalledExactlyOnceWith({ type: 'happier.document-editor.launch', launch }, window.origin);
        await say(JSON.stringify({ MessageId: 'App_LoadingStatus', Values: { Status: 'Document_Loaded' } }), editorOrigin);
        expect(onFrameEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'loaded', origin: editorOrigin });
    });

    it('hands the launch once to its own start page and hears only the mounted frame at the expected origin', async () => {
        await show({ kind: 'open', launch });
        const post = vi.mocked(view.postMessage);
        const loaded = JSON.stringify({ MessageId: 'App_LoadingStatus', Values: { Status: 'Document_Loaded' } });

        await say(ready, window.origin, window);
        await say(ready, editorOrigin);
        await say(loaded, editorOrigin);
        expect(post).not.toHaveBeenCalled();
        expect(onFrameEvent).not.toHaveBeenCalled();

        await say(ready, window.origin);
        await say(ready, window.origin);
        expect(post).toHaveBeenCalledExactlyOnceWith({ type: 'happier.document-editor.launch', launch }, window.origin);

        await say(loaded, 'https://elsewhere.example.test');
        await say(loaded, editorOrigin, window);
        expect(onFrameEvent).not.toHaveBeenCalled();
        await say(loaded, editorOrigin);
        expect(onFrameEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'loaded', origin: editorOrigin });
        await say(JSON.stringify({ MessageId: 'Action_Load_Resp', Values: { success: false } }), editorOrigin);
        expect(onFrameEvent).toHaveBeenLastCalledWith({ kind: 'failed', origin: editorOrigin });
        await say(JSON.stringify({ MessageId: 'UI_Close' }), editorOrigin);
        expect(onClose).toHaveBeenCalledOnce();

        expect(JSON.stringify(frame())).not.toContain('secret-token');
        expect(frame()!.src).toMatch(/\/document-editor-start\.html$/);
        expect(frame()!.referrerPolicy).toBe('no-referrer');
        expect(frame()!.sandbox).not.toContain('top-navigation');
        expect(String(frame()!.allow).split('; ').filter(value => value.startsWith('fullscreen'))).toEqual([`fullscreen ${editorOrigin}`]);
    });

    it('says it is opening until the frame shows what the editor’s server answered, and Close stays at hand', async () => {
        const load = () => act(async () => { (frame()!.onLoad as () => void)(); });
        const opening = () => screen!.findByTestId('connected-editor-opening');
        await show({ kind: 'opening' });
        await show({ kind: 'open', launch });
        expect(frame()).toBeDefined();
        expect(opening()).not.toBeNull();
        await say(ready, window.origin);
        await load();
        expect(opening()).not.toBeNull();
        await screen!.pressByTestIdAsync('connected-editor-close');
        expect(onClose).toHaveBeenCalledOnce();
        inside.document = null;
        await load();
        expect(opening()).toBeNull();
        expect(frame()).toBeDefined();
        expect(mountedFrame).toHaveBeenCalledOnce();
    });

    it('says under the open editor’s head where typed letters are while the computer is away, and keeps the same frame through recovery', async () => {
        const open = { kind: 'open', launch } as const;
        // The same words as the line of the page above it.
        const away = t('projects.checkouts.outOfReach', { machine: 'Shop computer' });
        await show(open);
        await say(ready, window.origin);
        inside.document = null;
        await act(async () => { (frame()!.onLoad as () => void)(); });
        await show(open, { awayComputer: 'Shop computer' });
        const line = () => screen!.getTextContent(screen!.findByTestId('connected-editor-away')!);
        expect(line()).toContain(away);
        expect(line()).toContain(t('files.pane.page.connectedEditorAway'));
        await show(open, { awayComputer: 'Shop computer', canDownload: true });
        expect(line()).toContain(t('files.pane.page.connectedEditorAwayDownload'));
        await show(open);
        expect(text()).not.toContain(away);
        expect(frame()).toBeDefined();
        expect(mountedFrame).toHaveBeenCalledOnce();
        expect(view.postMessage).toHaveBeenCalledOnce();
        // Closing waits for that computer too: nobody is told to leave, and there is no editor left to take it from.
        await show({ kind: 'closing', review }, { awayComputer: 'Shop computer', canDownload: true });
        expect(line()).toContain(away);
        expect(line()).toContain(t('files.pane.page.connectedEditorAwayClosing'));
        expect(text()).not.toContain(t('files.pane.page.connectedEditorSavingLeave'));
    });

    it('keeps the mounted editor and one launch across the phone viewport breakpoint', async () => {
        await show({ kind: 'opening' });
        await show({ kind: 'open', launch });
        await say(ready, window.origin);
        await act(async () => {
            viewport.width = 390;
            for (const listener of [...viewport.listeners]) listener();
        });
        expect(frame()).toBeDefined();
        expect(mountedFrame).toHaveBeenCalledOnce();
        expect(view.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'happier.document-editor.launch', launch }, window.origin);
    });

    it('ends the editor, and two versions, above the tab bar of a phone page that has one', async () => {
        tabBar = 74;
        const clearedBy = (testID: string) => {
            let room = 0;
            for (let node = screen!.findByTestId(testID); node; node = node.parent) {
                if (typeof node.type === 'string') room += Number(StyleSheet.flatten(node.props.style)?.paddingBottom ?? 0);
            }
            return room;
        };
        await show({ kind: 'open', launch });
        expect(clearedBy('connected-editor-frame')).toBe(74);
        await show(ended({ kind: 'refused', code: 'version_mismatch', recovery: { id: 'kept-1' } }));
        expect(clearedBy('connected-editor-newest')).toBe(74);
    });

    it('closes on return to its own start page after the launch', async () => {
        await show({ kind: 'open', launch });
        const returned = { type: 'happier.document-editor.returned' };
        await say(returned, window.origin);
        expect(onClose).not.toHaveBeenCalled();

        await say(ready, window.origin);
        await say(returned, editorOrigin);
        await say(returned, window.origin, window);
        expect(onClose).not.toHaveBeenCalled();

        await say(returned, window.origin);
        expect(onClose).toHaveBeenCalledOnce();
        expect(view.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'happier.document-editor.launch', launch }, window.origin);
    });
});
