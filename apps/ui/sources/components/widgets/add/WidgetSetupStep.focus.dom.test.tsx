/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { resolveWidgetBindingsV1 } from '@happier-dev/protocol/widgets';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { WidgetSetup } from './widgetSetupModel';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { WidgetSetupStep } = await import('./WidgetSetupStep');
const { WidgetAddPanel } = await import('./WidgetAddSurface');
const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { buildHomeWidgetAddSections } = await import('./HomeWidgetAddPopover');
const { selectBuiltinWidgetCandidates } = await import('@/components/widgets/widgetCatalog');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(['typing', 'arrival', 'unfocused arrival', 'segmented arrival'] as const)('preserves the %s focus after the setup command through rerender and late choices', async intent => {
    const search = document.createElement('input');
    const container = document.createElement('div');
    document.body.append(search, container);
    const root = createRoot(container);
    const commandRef = React.createRef<(() => void) | null>();
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const fields = [{ field: { path: 'session', title: 'Session', widget: 'select' as const, required: true },
        // An ambiguous surface offer cannot supply a default or a single Follow row.
        follow: { slot: 'session', label: 'Sessions', values: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } }];
    const initial = { bindings: {} };
    const setup: WidgetSetup = {
        title: 'Session summary', submitLabel: 'Add', initial, fields,
        resolve: draft => resolveWidgetBindingsV1({ instance: { v: 1, id: 'preview',
            definition: { kind: 'builtin', id: 'session-summary' }, bindings: draft.bindings },
            fields: fields.map(entry => entry.field), context: {}, viewerValues: {}, validateValue: () => ({ status: 'valid' }) }),
        submit: async () => ({ ok: true }),
    };
    const render = (ready: boolean) => <>
        <WidgetSetupStep setup={ready ? { ...setup, fields: fields.map(entry => ({ ...entry, field: {
            ...entry.field, options: Array.from({ length: intent === 'segmented arrival' ? 3 : 6 }, (_, index) => ({ value: `session-${index}`, label: `Session ${index}` })),
        } })) } : { ...setup }} phone={false} commandRef={commandRef} onDone={() => {}} testID="setup" />
    </>;
    try {
        await act(async () => root.render(render(false)));
        search.focus();
        expect(commandRef.current).toBeTypeOf('function');
        await act(async () => { commandRef.current!(); root.render(render(false)); });
        const fieldFocus = document.activeElement;
        expect(document.querySelector('[data-testid="setup.field.session"]')?.contains(fieldFocus)).toBe(true);
        if (intent === 'typing') {
            // Real typing goes to the input the user focuses. Dispatching a key to an
            // unfocused sibling during layout did not represent a browser interaction.
            await act(async () => {
                search.focus();
                search.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
                search.value = 'Session summaryx';
                search.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'x' }));
            });
        } else if (intent === 'unfocused arrival') {
            expect(document.activeElement).toBeInstanceOf(HTMLElement);
            await act(async () => (document.activeElement as HTMLElement).blur());
            expect(document.activeElement).toBe(document.body);
        }
        expect(document.querySelector('[data-testid="setup.field.session.option.0"]')).toBeNull();
        await act(async () => root.render(render(false)));
        await act(async () => root.render(render(true)));
        const firstOption = () => document.querySelector('[data-testid="setup.field.session.option.0"]');
        if (intent === 'typing') {
            expect(firstOption()).toBeNull();
            expect(document.activeElement).toBe(search);
            expect(search.value).toBe('Session summaryx');
            const trigger = container.querySelector<HTMLElement>('[data-testid="setup.field.session.control.trigger"]');
            expect(trigger).not.toBeNull();
            await act(async () => trigger?.click());
            expect(firstOption()).not.toBeNull();
        } else if (intent === 'segmented arrival') {
            expect(container.querySelector('[data-testid="setup.field.session.control.segmented"]')).not.toBeNull();
            expect(document.activeElement).toBe(fieldFocus);
        } else {
            expect(firstOption()).not.toBeNull();
            expect(document.activeElement).not.toBe(document.body);
        }
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        search.remove(); container.remove();
    }
});

it.each(['keyboard', 'click', 'return to Search'] as const)('handles late Session summary choices after %s', async intent => {
    await homes.reset();
    const serverUrl = 'https://widget-focus.test';
    const serverId = await homes.addHome({ name: 'Widget focus', serverUrl, accountId: 'me' });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'me', request: homes.request });
    const releaseLoader = await installRealActionExecutorModuleLoader();
    const reply = createDeferred<void>();
    const sessions = Array.from({ length: 45 }, (_, index) => {
        const session = createSessionFixture({ id: `session-${index}`, serverId, active: true,
            metadata: { path: '/repo', host: 'test', name: `Session ${index}` } });
        return { ...createPlainSessionByIdResponseFixture(session).session, viewer: createSessionOwnerViewerFixture(session) };
    });
    homes.answer(serverId, 'POST /v2/sessions/query', { respondAfter: reply.promise,
        body: createSessionListSourceFixture({ sessions, hasNext: false, nextCursor: null,
            attentionHasNext: false, attentionNextCursor: null }) });
    const scope = { serverId: connection.home.id, accountId: 'me', owner: { kind: 'home' as const } };
    const candidate = selectBuiltinWidgetCandidates().find(candidate =>
        candidate.definition?.kind === 'builtin' && candidate.definition.id === 'session_summary')!;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    try {
        await act(async () => root.render(
            <AppShellPluginUiProjectionProvider>
                <WidgetAddPanel title="Add widgets" searchPlaceholder="Search widgets" addLabel="Add" composition="split"
                    onRequestClose={() => {}} testID="add" serverId={scope.serverId}
                    sections={buildHomeWidgetAddSections({ candidates: [candidate], instances: [], scope,
                        addInstance: async () => ({ ok: true }) })} />
            </AppShellPluginUiProjectionProvider>,
        ));
        const search = container.querySelector<HTMLInputElement>('[data-testid="add.search"]')!;
        const trigger = () => container.querySelector<HTMLElement>('[data-testid="add.detail.field.session.control.trigger"]');
        const firstChoice = () => document.querySelector('[data-testid="add.detail.field.session.option.0"]');
        const pressKey = (key: string) => act(async () => {
            search.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        });
        if (intent === 'click') {
            await act(async () => container.querySelector<HTMLElement>('[role="option"]')!.click());
        } else {
            search.focus();
            await pressKey('ArrowDown');
            await pressKey('Enter');
        }
        await vi.waitFor(() => expect(homes.requests.some(request => request.path === '/v2/sessions/query')).toBe(true));
        expect(trigger()?.getAttribute('aria-disabled')).toBe('true');
        expect(firstChoice()).toBeNull();
        if (intent === 'return to Search') {
            await act(async () => {
                search.focus();
                const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
                setValue.call(search, candidate.title);
                search.dispatchEvent(new InputEvent('input', { bubbles: true, data: candidate.title }));
            });
        }
        await act(async () => reply.resolve());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(trigger()).not.toBeNull();
            expect(trigger()?.getAttribute('aria-disabled')).not.toBe('true');
        });
        if (intent === 'keyboard') {
            expect(firstChoice()).not.toBeNull();
        } else {
            expect(firstChoice()).toBeNull();
            if (intent === 'return to Search') {
                expect(document.activeElement).toBe(search);
                expect(search.value).toBe(candidate.title);
            }
            await act(async () => trigger()!.click());
            expect(firstChoice()).not.toBeNull();
        }
    } finally {
        reply.resolve();
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
        releaseLoader();
        await connection.dispose();
    }
});
