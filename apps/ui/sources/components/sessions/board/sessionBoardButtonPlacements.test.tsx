import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { projectSessionAccessCapabilitiesV1, SessionEffectiveAccessV1Schema } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';

import { createSessionAccessFixture, createSessionFixture, makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createSessionSystemRecordHttpFixture, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { SessionCompanionContent } from '@/components/sessions/companion/SessionCompanionContent';
import { HIDDEN_SESSION_COMPANION_PREFERENCE_V1 } from '@/components/sessions/companion/state/sessionCompanionPreference';
import type { SessionCompanionController } from '@/components/sessions/companion/state/useSessionCompanionController';
import { SessionBoardActionResultReference } from '@/components/sessions/transcript/references/SessionBoardActionResultReference';
import { Modal } from '@/modal';
import { projectSessionBoard, type SessionBoardSnapshot } from '@/sync/domains/session/board';
import { unavailableSessionBoardActions } from '@/sync/domains/session/board/sessionBoardActionsPort';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { SessionBoardContinuityProvider } from './SessionBoardContinuity';
import { SessionBoardControllerOwner } from './SessionBoardControllerProvider';
import { SessionBoardPane } from './SessionBoardPane';

const host = vi.hoisted(() => ({ executor: null as unknown }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-router', async () => (await import('@/dev/testkit')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit')).createReactNavigationNativeMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Admission, settings, approval and the front door are real; only the executor's host ports are the fixture's.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...actual, createFrontDoorActionExecute: () =>
        actual.createFrontDoorActionExecute(host.executor as Parameters<typeof actual.createFrontDoorActionExecute>[0]) };
});
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const placements = ['Board', 'Companion', 'reply'] as const;
type Placement = (typeof placements)[number];
const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const button = 'plugin-declarative-action:browser.reload';
const pluginRuntime = { pluginUiProjection: null, pluginBrowserProjection: null, phase: 'unavailable' as const,
    interactionEnabled: false, machineId: null, accountLifetime: null, serverId: 'unused', platform: 'web' as const };

const settings = (value: Readonly<Record<string, unknown>> = {}) => ActionsSettingsV1Schema.parse({ v: 1, actions: {}, ...value });
const own = (row: Readonly<Record<string, unknown>>) => settings({ actions: { 'browser.reload': row } });
const viewing = (mode: 'allowed' | 'ask_first' | 'off') =>
    settings({ callerSurfacePolicies: { foreign_session_html: { 'browser.reload': mode } } });

function companionController(): SessionCompanionController {
    return { preference: { ...HIDDEN_SESSION_COMPANION_PREFERENCE_V1, visible: true, items: [{ kind: 'widget', widgetId: 'item-1' }] },
        availability: 'ready', preferenceExists: true, show: () => null, hide: () => null, setCollapsed: () => null, setEdge: () => null,
        setDensity: () => null, addItem: () => null, removeItem: () => null, moveItem: () => null, setItemFrameStyle: () => null,
        setInstanceInputs: () => null, setInstanceNetwork: () => null, renameInstance: () => null, openFullSurface: () => {},
        applyLocalInverse: () => false, realmKey: 'reader:home:session-1' };
}

/** The same Board item with one button, shown to one person at one of its three places. */
async function show(placement: Placement, input: Readonly<{
    level: 'owner' | 'view'; settings: ActionsSettingsV1; fromAnotherPerson?: true; contentWrittenByViewer?: true; answersNo?: true; measurementOnly?: boolean;
}>) {
    const item = SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Preview', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
        ...(placement === 'reply' ? { destination: 'transcript' } : {}),
        ...(input.fromAnotherPerson ? { fromAnotherPerson: true } : {}),
        source: { kind: 'declarative', document: { version: 1, root: { kind: 'action', hostAction: 'browser.reload', label: 'Reload',
            input: { browserSessionId: 'mounted-session', viewId: 'mounted-view', kind: 'reload', commandId: 'board-reload' } } } } });
    const owner = input.level === 'owner';
    const writer = input.contentWrittenByViewer ? { contentWrittenByViewer: true as const } : {};
    const fixture = createSessionSystemRecordHttpFixture({ sessionId: 'session-1',
        records: [{ ...SessionSystemRecordStoredSchema.parse({ id: 'item-record',
            address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'item-1' }, content: { t: 'plain', v: item }, revision,
            createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' }), ...writer }],
        effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: input.level,
            sources: [owner ? { kind: 'owner' } : { kind: 'direct', shareId: 'reader-grant' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner, grants: owner ? [] : [{ accessLevel: 'view', canApprovePermissions: false }] }) }) });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://board-buttons.test', accountId: 'reader', request: fixture.request });
    onTestFinished(async () => { standardCleanup(); await connection.dispose(); });
    const serverId = connection.home.id;
    const session = createSessionFixture({ id: 'session-1', serverId, access: createSessionAccessFixture(input.level) });
    storage.getState().applySessions([session]);

    const ran = vi.fn<RuntimeActionExecute>(async () => ({ v: 1, status: 'dispatched', commandId: 'board-reload', adapterKind: 'localPreview', events: [] }));
    const asked = vi.fn(async () => ({ artifactId: 'board-approval' }));
    const confirmed = vi.fn(async () => !input.answersNo);
    host.executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({ readActionsSettings: () => input.settings,
        isApprovalExecutionOriginCurrent: async () => true, runtimeActionExecute: ran, approvalsCreate: asked, presentUserActionConfirmation: confirmed }), 'reader', input.settings);
    vi.mocked(Modal.alert).mockClear();

    const snapshot: SessionBoardSnapshot = projectSessionBoard({
        layout: { revision: 'layout-1', outcome: { status: 'ready', value: { v: 1,
            tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'item-1', width: 'medium' }] }] } } },
        items: new Map([['item-1', { revision, ...writer, outcome: { status: 'ready' as const, value: item } }]]),
        capabilities: { readTranscript: true, editSessionRecords: owner }, freshness: 'fresh', reachability: 'reachable', loading: 'idle', incomplete: false });
    const binding = { status: 'ready' as const, snapshot, refresh: () => undefined };
    const actions = unavailableSessionBoardActions;
    const tool = makeToolCall({ name: 'session_board_item_upsert', state: 'completed',
        input: { itemId: 'item-1', expectedItemRevision: null, destination: 'transcript', item },
        result: { v: 1, serverId, sessionId: 'session-1', result: { operation: 'upsert_item', itemId: 'item-1', outcome: 'created', itemRevision: revision },
            destination: null, itemDestination: 'transcript' } });
    const screen = await renderScreen(placement === 'reply'
        ? <SessionBoardActionResultReference tool={tool} serverId={serverId} sessionId="session-1" />
        : placement === 'Companion'
            ? <SessionCompanionContent session={session} serverId={serverId} controller={companionController()} boardBinding={binding}
                measurementOnly={input.measurementOnly === true} />
            : <SessionBoardContinuityProvider sessionId="session-1" serverId={serverId}>
                <SessionBoardControllerOwner address={{ serverId, sessionId: 'session-1' }} input={{ sessionId: 'session-1', serverId, binding, actions }}
                    binding={binding} actions={actions} pluginRuntime={pluginRuntime} callerHostedHtmlRuntime={null}>
                    <SessionBoardPane sessionId="session-1" serverId={serverId} host="details" density="full" layout="grid" />
                </SessionBoardControllerOwner>
            </SessionBoardContinuityProvider>);
    if (placement === 'Companion') await act(async () => {
        const place = (testID: string, height: number) => screen.findHostByTestId(testID)?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } });
        place('session-companion-content', 600);
        place('session-companion-content-item-widget:item-1', 260);
    });
    if (!input.measurementOnly) await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(button)).not.toBeNull(); });
    const press = async () => {
        await screen.pressByTestIdAsync(button);
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(ran.mock.calls.length + confirmed.mock.calls.length + vi.mocked(Modal.alert).mock.calls.length).toBeGreaterThan(0);
            // The button is busy until its Action settled.
            expect(screen.findByTestId(button)?.props.disabled).not.toBe(true);
        });
        return { ran: ran.mock.calls.length, asked: asked.mock.calls.length, said: vi.mocked(Modal.alert).mock.calls.map(call => call.slice(0, 2)) };
    };
    return { screen, press, confirmed };
}

const sent = () => [t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description')];

describe.each(placements)('a Session Board button shown in the %s', placement => {
    it('runs for the owner of the Session', async () => {
        const { press } = await show(placement, { level: 'owner', settings: settings() });
        expect(await press()).toEqual({ ran: 1, asked: 0, said: [] });
    });

    it('asks the owner who set the Action to Ask, and takes a No without calling it a failure', async () => {
        const ask = own({ approvalRequiredSurfaces: ['ui'] });
        const yes = await show(placement, { level: 'owner', settings: ask });
        expect(await yes.press()).toEqual({ ran: 1, asked: 0, said: [] });
        expect(yes.confirmed).toHaveBeenCalledOnce();
        await yes.screen.unmount();
        const no = await show(placement, { level: 'owner', settings: ask, answersNo: true });
        expect(await no.press()).toEqual({ ran: 0, asked: 0, said: [] });
        expect(no.confirmed).toHaveBeenCalledOnce();
    });

    it('says why when the person turned the Action off', async () => {
        const { press } = await show(placement, { level: 'owner', settings: own({ enabled: false }) });
        const outcome = await press();
        expect(outcome).toMatchObject({ ran: 0, asked: 0 });
        expect(outcome.said).toEqual([[expect.any(String), expect.stringMatching(/\S/)]]);
        expect(outcome.said).not.toEqual([sent()]);
        expect(String(outcome.said[0]?.[1])).not.toContain('action_disabled');
    });

    it('asks the owner before a button that another person wrote', async () => {
        const askAgents = own({ approvalRequiredSurfaces: ['agent'] });
        const theirs = await show(placement, { level: 'owner', settings: askAgents, fromAnotherPerson: true, contentWrittenByViewer: true });
        expect(await theirs.press()).toEqual({ ran: 1, asked: 0, said: [] });
        expect(theirs.confirmed).toHaveBeenCalledOnce();
    });

    it('runs nothing for a viewer of a shared Session who allowed nothing', async () => {
        const { press } = await show(placement, { level: 'view', settings: settings() });
        const outcome = await press();
        expect(outcome).toMatchObject({ ran: 0, asked: 0 });
        expect(outcome.said).toHaveLength(1);
    });

    it('runs the viewer’s own button on a shared Session Board', async () => {
        const { press } = await show(placement, { level: 'view', settings: viewing('off'), fromAnotherPerson: true,
            contentWrittenByViewer: true });
        expect(await press()).toEqual({ ran: 1, asked: 0, said: [] });
    });

    it.each([undefined, true] as const)('asks on a shared Session with no viewer attribution (person marker: %s)', async fromAnotherPerson => {
        const { press } = await show(placement, { level: 'view', settings: viewing('ask_first'), fromAnotherPerson });
        expect(await press()).toEqual({ ran: 0, asked: 1, said: [sent()] });
    });

    it('asks a viewer who chose to be asked, and says so', async () => {
        const { press } = await show(placement, { level: 'view', settings: viewing('ask_first') });
        expect(await press()).toEqual({ ran: 0, asked: 1, said: [sent()] });
    });
});

it('offers no button in a Companion that is only being measured', async () => {
    const { screen } = await show('Companion', { level: 'owner', settings: settings(), measurementOnly: true });
    expect(screen.findByTestId('session-companion-widget-item-1')).not.toBeNull();
    expect(screen.findByTestId(button)).toBeNull();
});
