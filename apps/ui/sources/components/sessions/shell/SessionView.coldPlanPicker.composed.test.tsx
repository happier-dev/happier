import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { HappierSkeletonTitle } from '@happier-dev/plugin-ui/presentation';

import { act } from '@/dev/testkit';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { finishLaunchCurtain, resetLaunchCurtainForTests } from '@/boot/launchCurtain';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { t } from '@/text';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { storage } from '@/sync/domains/state/storageStore';

import type { ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';

import { mountPlanSaveHome } from '../plans/planSaveHomeTestHelpers';
import { PlanCard } from '../plans/PlanCard';
import type { PlanCardModel } from '../plans/planCardModel';
import { SessionDestinationBody } from './SessionDestinationBody';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 844 }),
    }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/lead' }).module);
vi.mock('@react-navigation/native', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('react-native-safe-area-context', async () => ({
    ...await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock(),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
}));
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const original = await importOriginal<typeof import('@legendapp/list/react-native')>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return { ...original, ...createCapturingLegendListMock().module };
});
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const sessionId = 'lead';
const offerId = 'cold-shop-plan';
const plan = { summary: 'Open the shop', sections: [], tasks: [{ id: 'build', title: 'Build the shop page' }] };
const bot = createPlainSessionCurrentProjectionRecordFixture({
    id: 'shop-bot', metadata: { path: '/shop', host: 'fixture', name: 'Shop Bot', bot: { kind: 'bot' } },
});

async function coldPlanHome(route?: (request: ServedHomeRequest) => Promise<Response | undefined>) {
    const browser = await installBrowserRuntimeForTests({ url: 'https://plan-save.test/session/lead' });
    resetLaunchCurtainForTests();
    browser.document.documentElement.classList.add('launch-planet');
    onTestFinished(() => { finishLaunchCurtain(); browser.restore(); resetLaunchCurtainForTests(); });
    const offer = { offerId, mode: 'wait', held: true, status: 'started', plan } as const;
    const message = {
        id: 'plan-message', seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: {
            role: 'agent', content: { type: 'output', data: {
                type: 'assistant', uuid: 'plan-reply', parentUuid: null, isSidechain: false,
                message: { role: 'assistant', content: [{ type: 'text', text: 'Here is the plan.' }] },
            } },
            meta: { happier: { kind: 'session_plan_offer.v1', payload: offer } },
        } },
    };
    const committedStart = {
        id: 'start-message', seq: 2, localId: `plan-offer-start:${offerId}`, sidechainId: null, createdAt: 2, updatedAt: 2,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start the plan.' } } },
    };
    await prepareSessionDraftPersistenceStorage();
    const home = await mountPlanSaveHome({
        versioned: true,
        readSession: async () => Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, seq: 2, active: true }))),
        readMessages: async () => Response.json({ messages: [message, committedStart], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null }),
        route: async request => {
            const other = await route?.(request);
            if (other) return other;
            const { method, path, url } = request;
            if (method === 'GET' && path === '/v2/sessions') {
                return Response.json({ sessions: [bot], nextCursor: null, hasNext: false });
            }
            if (method === 'GET' && path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (method === 'GET' && path === '/v2/sessions/shop-bot') return Response.json({
                session: { ...bot, ownerMetadata: null },
            });
            if (url.searchParams.has('afterSeq') && path === '/v1/sessions/lead/messages') return Response.json({
                messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
        },
    });
    const serverId = home.offer.serverId!;
    return {
        home, serverId,
        async openPage() {
            expect(storage.getState().sessionListRowsByServerId[serverId]).toBeUndefined();
            const credentials = await TokenStorage.getCredentialsForServerUrl("https://plan-save.test", { serverId });
            return renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider>
                <DestinationInstanceHost tabId={sessionId} ref={{ kind: 'session', params: { id: sessionId, serverId } }}
                    pathname="/session/lead" focused visible navigation={{ push() {}, replace() {}, back() {} }}>
                    <SessionDestinationBody />
                </DestinationInstanceHost>
            </AppPaneProvider></InjectedAuthProvider>);
        },
    };
}

it('shows no assignment until the opened answered plan can name its saved step’s holder', async () => {
    const route = await coldPlanHome();
    let nextId = 0;
    const created = await executeInternalTaskAction({
        actionId: 'tasks.internal.create',
        input: { plan: { sessionId, source: { kind: 'session_plan_offer', id: offerId }, tasks: plan.tasks } },
        scope: { serverId: route.serverId, accountId: 'owner' },
        port: route.home.taskStore, requireCurrent() {}, createId: () => `saved-${nextId++}`,
    });
    if (created.status !== 'plan_applied') throw new Error('Expected the Home to create the saved plan');
    route.home.begin(created.tasks[0]!.taskId, 'shop-bot');
    const lookup = createDeferred<void>();
    let selectedRead = false;
    route.home.onNextLookup(async response => {
        selectedRead = true;
        await lookup.promise;
        return response;
    });
    const screen = await route.openPage();
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('plan-card')).toBeTruthy();
            expect(selectedRead).toBe(true);
        });
        const rows = screen.findByTestId('plan-card')!.findAll(node => node.props.expanded === false && typeof node.props.onPress === 'function');
        expect(rows).toHaveLength(1);
        await pressTestInstanceAsync(rows[0]!, 'answered plan');
        expect(screen.getTextContent()).toContain('Build the shop page');
        expect(screen.getTextContent()).not.toContain(t('session.planOutput.chosenAtStart'));
        lookup.resolve();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
            t('session.planOutput.stepHasIt', { name: 'Shop Bot' }),
        ));
    } finally {
        lookup.resolve();
        await screen.unmount();
    }
});

it('waits for the saved person’s profile before naming who was asked', async () => {
    const profile = createDeferred<void>();
    let profileRequested = false;
    const route = await coldPlanHome(async ({ path, method, body }) => {
        if (path !== '/v1/user/profiles' || method !== 'POST') return undefined;
        expect(body).toEqual({ ids: ['peer'] });
        profileRequested = true;
        await profile.promise;
        return Response.json({ users: [{ id: 'peer', name: 'Taylor Chen', firstName: 'Taylor', lastName: 'Chen',
            avatar: null, username: 'taylor', bio: null, status: 'none', publicKey: null }] });
    });
    const writer = await route.home.mount({ ...route.home.offer, source: { kind: 'session_plan_offer', id: offerId },
        tasks: plan.tasks, visible: false });
    await act(async () => {
        await writer.getCurrent().save(undefined, undefined, new Map([
            ['build', { kind: 'person', id: 'peer', name: 'Taylor Chen' }],
        ]));
    });
    expect(route.home.asks).toHaveLength(1);
    await writer.unmount();
    const screen = await route.openPage();
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('plan-card')).toBeTruthy();
            expect(profileRequested).toBe(true);
        });
        const rows = screen.findByTestId('plan-card')!.findAll(node => node.props.expanded === false && typeof node.props.onPress === 'function');
        expect(rows).toHaveLength(1);
        await pressTestInstanceAsync(rows[0]!, 'answered plan');
        expect(screen.getTextContent()).toContain('Build the shop page');
        expect(screen.getTextContent()).not.toContain(t('session.planOutput.stepAsked', { name: t('common.unknown') }));
        await waitForHomeGovernance(() => {
            const card = screen.findByTestId('plan-card')!;
            expect(card.findAllByType(HappierSkeletonTitle).some(node => node.props.line === 'meta')).toBe(true);
        });
        profile.resolve();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
            t('session.planOutput.stepAsked', { name: 'Taylor Chen' }),
        ));
        expect(screen.findByTestId('plan-card')!.findAllByType(HappierSkeletonTitle).some(node => node.props.line === 'meta')).toBe(false);
    } finally {
        profile.resolve();
        await screen.unmount();
    }
});

it('keeps the person’s plan open when its saved job card arrives', async () => {
    const model: PlanCardModel = {
        content: { text: 'Open the shop', steps: [], groups: [], watchOut: [], checks: [] },
        state: { kind: 'started' }, lead: null, options: [], primary: 'start',
    };
    const screen = await renderScreen(<PlanCard model={model} />);
    const rows = screen.findByTestId('plan-card')!.findAll(node => node.props.expanded === false && typeof node.props.onPress === 'function');
    expect(rows).toHaveLength(1);
    await pressTestInstanceAsync(rows[0]!, 'answered plan');
    expect(screen.getTextContent()).toContain(t('session.planOutput.hide'));
    await screen.update(<PlanCard model={model} savedJob={{ title: 'Build the shop page', parts: [] }} />);
    expect(screen.findByTestId('plan-card-job')).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('session.planOutput.hide'));
});
