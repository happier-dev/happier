import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiActionControlEventV1, PluginUiHostApiRequestEnvelopeV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { KeyboardShortcutProvider, useEmbeddedEditorKeyboard } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider, useRetainedPluginSurfaceFocusNode } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { MountedPluginActionControls } from './MountedPluginActionControls';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web', select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default } }));

// Only the window's key delivery is replaced; the provider, registry and control registry stay real.
function installKeyboardWindow() {
    const listeners = new Set<(event: KeyboardEvent) => void>();
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
            addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => { if (type === 'keydown') listeners.add(listener); },
            removeEventListener: (type: string, listener: (event: KeyboardEvent) => void) => { if (type === 'keydown') listeners.delete(listener); },
            dispatchEvent: (event: KeyboardEvent) => { for (const listener of listeners) listener(event); return true; },
        },
    });
}
const modEnter = (mac = false, target: EventTarget | null = null) => ({ key: 'Enter', code: 'Enter', metaKey: mac, ctrlKey: !mac, altKey: false, shiftKey: false, repeat: false,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn(), target }) as unknown as KeyboardEvent;

function fixture() {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
    const execute = vi.fn(executor.execute);
    const controls = createPluginSurfaceActionControls({ pluginId: DATABASE_PLUGIN_ID_V1, surfaceId: 'console',
        hostAction: { execute }, signal: new AbortController().signal,
        isPageFromOwnComputer: () => true, isCurrent: () => true, captureCurrentBinding: () => () => true });
    const request = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'presentation', method: 'actionControl', payload,
        surface: { pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'console', surfaceId: 'console',
            placement: 'appSurface', platform: 'web', channel: 'development', resourceScope: [], diagnostics: [] },
    });
    const events: PluginUiActionControlEventV1[] = [];
    const bind = (subscriptionId: string, localId: string) => controls.handleRequest(request({
        kind: 'bind', subscriptionId, action: localId, presentation: { title: localId },
    }), { actionControlSubscription: { retain() {}, publish(event) { events.push(event); } } });
    const update = (subscriptionId: string, localId: string, disabled: boolean) => controls.handleRequest(request({
        kind: 'update', subscriptionId, presentation: { title: localId, disabled },
    }));
    const prepared = (subscriptionId: string, requestId: string, input: PluginUiJsonValueV1 = {}) => controls.handleRequest(request({
        kind: 'prepared', subscriptionId, requestId, preparation: { input },
    }));
    return { controls, events, bind, update, prepared, execute };
}

const runAction = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
const explainAction = databaseActionLocalIdV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1);

function PageKeyboard({ children }: React.PropsWithChildren) {
    return <KeyboardShortcutProvider handlers={{}}>
        <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>
    </KeyboardShortcutProvider>;
}

function DialogControl({ controls }: Readonly<{ controls: ReturnType<typeof fixture>['controls'] }>) {
    return useRetainedPluginSurfaceFocusNode(<MountedPluginActionControls controls={controls} />);
}

function ConsoleEditorKeyboard({ onRender }: Readonly<{ onRender: (signatures: readonly string[]) => void }>) {
    const { signatures } = useEmbeddedEditorKeyboard();
    onRender(signatures);
    return null;
}

function ConsoleKeyboardHint({ onRender }: Readonly<{ onRender: (label: string | undefined) => void }>) {
    onRender(useKeyboardShortcutLabel('find.open'));
    return null;
}

describe('Database Console Run shortcut', () => {
    beforeEach(() => { vi.stubGlobal('navigator', { platform: 'Win32' }); installKeyboardWindow(); });
    afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

    it.each(['Win32', 'MacIntel'])('Mod+Enter on %s presses the mounted Run control, never Explain', async (platform) => {
        vi.stubGlobal('navigator', { platform });
        const f = fixture();
        await f.bind('run', runAction);
        await f.bind('explain', explainAction);
        const screen = await renderScreen(<PageKeyboard><MountedPluginActionControls controls={f.controls} /></PageKeyboard>);
        try {
            await act(async () => { window.dispatchEvent(modEnter(platform === 'MacIntel')); });
            await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'prepare')).toHaveLength(1));
            expect(f.controls.getSnapshot().filter(control => control.busy).map(control => control.id)).toEqual(['run']);
        } finally { await screen.unmount(); f.controls.dispose(); }
    });

    it.each(['retained tabs', 'split panes'] as const)('runs only the focused read-only connection in %s after A → B → A', async (placement) => {
        const a = fixture();
        const b = fixture();
        await a.bind('run', runAction);
        await b.bind('run', runAction);
        const split = placement === 'split panes';
        const tree = (focused: 'a' | 'b') => <PageKeyboard>
            <PluginSurfaceFocusEligibilityProvider active={focused === 'a'} presentationActive={split || focused === 'a'}>
                <MountedPluginActionControls controls={a.controls} />
            </PluginSurfaceFocusEligibilityProvider>
            <PluginSurfaceFocusEligibilityProvider active={focused === 'b'} presentationActive={split || focused === 'b'}>
                <MountedPluginActionControls controls={b.controls} />
            </PluginSurfaceFocusEligibilityProvider>
        </PageKeyboard>;
        const screen = await renderScreen(tree('a'));
        try {
            await screen.update(tree('b'));
            await screen.update(tree('a'));
            const input = { tagName: 'TEXTAREA', closest: () => null } as unknown as EventTarget;
            await act(async () => { window.dispatchEvent(modEnter(false, input)); });
            for (const [console, connectionId, sql] of [[a, 'read-a', 'select 1'], [b, 'read-b', 'select 2']] as const) {
                const prepare = console.events.find(event => event.kind === 'prepare');
                if (prepare) await act(async () => { await console.prepared('run', prepare.requestId, {
                    operation: 'statement.run', mode: 'read', target: { kind: 'connection', ownerAccountId: 'owner', connectionId },
                    statement: { sql, parameters: [] },
                }); });
            }
            const dispatched = [...a.execute.mock.calls, ...b.execute.mock.calls].map(call => call[1]);
            expect(dispatched).toEqual([expect.objectContaining({ input: expect.objectContaining({
                mode: 'read', target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'read-a' },
                statement: { sql: 'select 1', parameters: [] },
            }) })]);
        } finally { await screen.unmount(); a.controls.dispose(); b.controls.dispose(); }
    });

    it('runs from a presented dialog', async () => {
        const f = fixture();
        await f.bind('run', runAction);
        const screen = await renderScreen(<PageKeyboard><DialogControl controls={f.controls} /></PageKeyboard>);
        try {
            const input = { tagName: 'INPUT', closest: (selector: string) => selector.includes('dialog') ? {} : null } as unknown as EventTarget;
            await act(async () => { window.dispatchEvent(modEnter(false, input)); });
            expect(f.events.filter(event => event.kind === 'prepare')).toHaveLength(1);
        } finally { await screen.unmount(); f.controls.dispose(); }
    });

    it('does not re-render keyboard consumers during a Console Run or Explain press', async () => {
        const f = fixture();
        await f.bind('run', runAction);
        await f.bind('explain', explainAction);
        const editorRenders = vi.fn<(signatures: readonly string[]) => void>();
        const hintRenders = vi.fn<(label: string | undefined) => void>();
        const commits = vi.fn();
        const screen = await renderScreen(<PageKeyboard>
            <React.Profiler id="console" onRender={commits}>
                <ConsoleEditorKeyboard onRender={editorRenders} />
                <ConsoleKeyboardHint onRender={hintRenders} />
                <MountedPluginActionControls controls={f.controls} />
            </React.Profiler>
        </PageKeyboard>);
        try {
            expect(editorRenders.mock.lastCall?.[0]).toContain('Enter|shift=false|ctrl=true|meta=false|alt=false');
            const counts = [];
            for (const id of ['run', 'explain']) {
                editorRenders.mockClear();
                hintRenders.mockClear();
                commits.mockClear();
                f.events.length = 0;
                await screen.pressByTestIdAsync(`plugin-surface-action-control:${id}`);
                const preparation = f.events.find(event => event.kind === 'prepare');
                if (!preparation) throw new Error(`The ${id} control did not prepare`);
                // The Console publishes sql.running on both controls while either Action is in flight.
                await act(async () => {
                    await f.update('run', runAction, true);
                    await f.update('explain', explainAction, true);
                });
                const shortcut = modEnter();
                await act(async () => { window.dispatchEvent(shortcut); });
                expect(shortcut.preventDefault).not.toHaveBeenCalled();
                expect(f.events.filter(event => event.kind === 'prepare')).toHaveLength(1);
                await act(async () => { await f.prepared(id, preparation.requestId); });
                expect(f.events).toContainEqual(expect.objectContaining({ kind: 'settled', requestId: preparation.requestId }));
                await act(async () => {
                    await f.update('run', runAction, false);
                    await f.update('explain', explainAction, false);
                });
                counts.push({ action: id, commits: commits.mock.calls.length, editor: editorRenders.mock.calls.length, hint: hintRenders.mock.calls.length });
            }
            // Control updates can still commit. Neither operation changes the editor's
            // keyboard configuration or the label for an unrelated shortcut.
            expect(counts).toEqual([
                { action: 'run', commits: 5, editor: 0, hint: 0 },
                { action: 'explain', commits: 4, editor: 0, hint: 0 },
            ]);
        } finally { await screen.unmount(); f.controls.dispose(); }
    });
});
