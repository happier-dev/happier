import { createHash } from 'node:crypto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { PluginUiResourceSubscriptionTargetV1Schema, type PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiPresentationHost, PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { HAPPIER_MOTION_V1 } from '@happier-dev/plugin-ui/presentation';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { expectHomePageReadCosts } from '@/dev/testkit/harness/expectHomePageReadCosts';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { CHANNELS_BINDINGS_RESOURCE, CHANNELS_CONNECTIONS_RESOURCE } from '../../../../../../packages/plugins/channels/src/ui/conversationRows';
import { CHANNELS_PAGE_VIEW_ID } from '../../../../../../packages/plugins/channels/src/sessionSurfaceIds';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { StyleSheet } = await import('react-native-web');
    return createReactNativeWebMock({ Platform: { OS: 'web' }, StyleSheet });
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { createPluginSurfaceSessionHandlers } = await import('../surfaces/pluginSurfaceSessionState');
const { createPluginSurfaceHostApi } = await import('../surfaces/createPluginSurfaceHostApi');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('./hostApi');
const { renderSurface } = await import('../../../../../../packages/plugins/channels/src/ui/renderSurface');

it('budgets cold and returning Channels List reads on a 600-Machine, 1,000-Session Home', async () => {
    await home.reset();
    const accountId = 'channels-account';
    const serverUrl = 'https://channels-list.example.test';
    const previous = getAppliedActiveServerSnapshot();
    const previouslyAvailable = isAppliedActiveServerRuntimeAvailable();
    const previousProfileScope = storage.getState().profileScope;
    const serverId = await home.addHome({ name: 'Channels Home', serverUrl, accountId });
    storage.setState({ profileScope: { serverId, accountId } });
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: previous.generation + 1 });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the fixture Home to be active');

    const machines = Array.from({ length: 600 }, (_, index) =>
        createMachineFixture({ id: `machine-${index}`, storageMode: 'plain' }));
    storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
    const census = Array.from({ length: 1_000 }, (_, index) =>
        createSessionFixture({ id: `session-${index}`, serverId,
            metadata: { path: '/repo', host: 'tester.local', machineId: machines[index % machines.length]!.id, flavor: 'codex' } }));
    storage.getState().applySessions(census);
    const mountedGroupSize = 12;
    const linked = census.slice(0, 16).map(session => installSessionActionFixture({ homes: home, storage, serverId, session }));
    const details = new Map(linked.map(session => {
        const detail = createPlainSessionByIdResponseFixture(session);
        const { displayProjectionV1 } = createPlainSessionWithDisplayRecordFixture({
            id: session.id, metadata: session.metadata, metadataVersion: session.metadataVersion,
        });
        home.answer(serverId, `GET /v1/sessions/${session.id}/messages`, { body: {
            messages: [], hasMore: false, nextBeforeSeq: null, externalShareableSnapshot: { turns: [] },
        } });
        return [session.id, { session: { ...detail.session, displayProjectionV1 } }] as const;
    }));
    // Answer the physical wire request directly. The harness's per-Session
    // fixture fallback also records synthetic GETs for each admitted batch part.
    home.answer(serverId, 'POST /v2/sessions/read-batch', { select: input => {
        const request = SessionReadBatchRequestV1Schema.parse(input);
        const results = request.sessionIds.map(sessionId => {
            const body = details.get(sessionId);
            if (!body) return { sessionId, detail: { status: 404, body: { error: 'not_found' } } };
            return { sessionId, detail: { status: 200, body },
                ...(request.includeTurns !== false ? { turns: { status: 404, body: { error: 'not_found' } } } : {}),
            };
        });
        return { body: SessionReadBatchResponseV1Schema.parse({ results }) };
    } });

    const pluginId = CHANNELS_BINDINGS_RESOURCE.pluginId;
    const surface = createPluginSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId, localId: CHANNELS_PAGE_VIEW_ID }, container: 'appPage' },
        target: { kind: 'app' },
        machineExecutionReady: true,
        requesterExecutionReady: true,
    });
    const requestSurface = { pluginId, contributionId: 'channels-renderer', surfaceId: 'channels-list-budget',
        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } satisfies PluginUiSurfaceContextV1;
    const sessions = createPluginSurfaceSessionHandlers({ accountScope: accountLifetime.scope, accountLifetime,
        isCurrent: accountLifetime.isCurrent, deliver: event => adapter.publishResourceSubscriptionEvent(event) });
    const connections = ['A bot', 'B bot'].map((integrationPrincipalLabel, index) => ({
        connectionId: `bot-${index}`, providerPluginId: 'acme.channels.example', integrationPrincipalLabel,
        revision: 1, authorityEpoch: 1, selectedMachineId: machines[index]!.id,
        selectedTransport: 'checkpointedPull', enabled: true, deletionState: 'none',
        attention: { historyGap: null, bestEffortBeforeDurableAdmission: false, oldTransportStopUnconfirmed: false,
            endpointRetargetOwed: false, acceptedPossibleLoss: false, pollFailure: null,
            outwardDelivery: { retryDue: false, notDelivered: false, partial: false, outcomeUnknown: false } },
    }));
    const bindings = linked.map((session, index) => ({
        bindingId: `binding-${index}`, revision: 1, connectionId: connections[index < mountedGroupSize ? 0 : 1]!.connectionId,
        endpoint: { label: `Channel ${String(index).padStart(2, '0')}`, audience: 'shared' },
        target: { kind: 'session', summary: session.id, sessionId: session.id },
        inputMode: 'addressedMessages', deliveryMode: 'repliesOnly', approval: { kind: 'off' },
        enabled: true, deletionState: 'none',
    }));
    const owner = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: {
        ...sessions.handlers,
        // The Channels daemon supplies these two Resources. Session state uses the
        // real mounted host handlers and their real Home HTTP request path.
        readResource: ({ payload }) => {
            if (!payload || typeof payload !== 'object' || !('resource' in payload)) throw new Error('Expected a Resource read payload');
            const resource = PluginUiResourceSubscriptionTargetV1Schema.parse(payload.resource);
            if (typeof resource === 'string' || !('localId' in resource)) throw new Error('Expected a qualified Channels Resource');
            const data = resource.localId === CHANNELS_BINDINGS_RESOURCE.localId ? { bindings }
                : resource.localId === CHANNELS_CONNECTIONS_RESOURCE.localId ? { connections } : null;
            if (!data) throw new Error(`Unexpected Resource ${resource.localId}`);
            const bytes = Buffer.from(JSON.stringify(data));
            return { contentType: 'application/json', digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
                bytesBase64: bytes.toString('base64') };
        },
        watchResource: () => ({}),
    } });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface, requestSurface, handleRequest: owner.handleRequest, installedMethods: owner.installedMethods,
    });
    const retirement = new AbortController();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        const viewport = { top: 0, bottom: 650 };
        // Supply platform measurements to the real page collection windowing owner.
        const tracker: PluginUiScrollActivityTracker = {
            getWindow: () => viewport, getLayoutRevision: () => 0, measureSpan: async () => ({ top: 0 }),
            subscribe: () => () => {}, onScroll: () => {}, onLayout: () => {}, onContentSizeChange: () => {}, invalidateLayout: () => {},
        };
        const presentationHost: PluginUiPresentationHost = {
            renderIcon: () => null, renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
            createScrollActivityTracker: () => tracker,
        };
        const channels = renderSurface({
            plugin: { id: pluginId, version: '0.0.0' }, subPath: '',
            surface, hostApi: adapter.api, signal: retirement.signal,
        });
        const page = React.cloneElement(channels as React.ReactElement<{ presentationHost?: PluginUiPresentationHost }>, { presentationHost });
        const messageBudget = Object.fromEntries(linked.map(({ id }, index) =>
            [buildSessionMessagesPath({ sessionId: id, scope: 'main', projection: 'externalShareableV1',
                limit: EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1 }), index < mountedGroupSize ? 1 : 0]));
        // Account Follow catch-up runs outside this mounted surface. Its owner
        // owns the separate occurrence-routes batch budget.
        const budget = {
            ...messageBudget,
            // The Account currentness owner joins reads from all mounted rows.
            '/v1/account/encryption/currentness': 1,
            '/v1/auth/ping': 1,
            '/v2/sessions/read-batch': 1,
            '/v2/sessions/query': 0,
        };
        await expectHomePageReadCosts({
            home, mount: async () => screen = await renderScreen(page), leave: <></>, returnTo: page,
            settled: mounted => {
                expect(mounted.getTextContent().match(/No replies yet/g)).toHaveLength(mountedGroupSize);
                expect(mounted.findByTestId(`channels-page-row-binding-${mountedGroupSize}`)).toBeNull();
                // Finish the Selection Action Bar's finite exit before measuring idle work.
                act(() => { vi.advanceTimersByTime(HAPPIER_MOTION_V1.fastMs); });
            },
            cold: budget, returning: budget, countAllRequests: true,
        });
        const batches = home.requests.filter(({ path }) => path === '/v2/sessions/read-batch');
        expect(batches).toHaveLength(2);
        for (const { input } of batches) {
            const demand = SessionReadBatchRequestV1Schema.parse(input);
            expect(demand).toMatchObject({ includeSnapshot: true, includeTurns: false, includeMessages: false });
            expect([...demand.sessionIds].sort()).toEqual(linked.slice(0, mountedGroupSize).map(({ id }) => id).sort());
        }
        const messagePaths = home.requests.map(({ path }) => path).filter(path => /^\/v1\/sessions\/[^/]+\/messages(?:\?|$)/.test(path));
        expect(messagePaths).toHaveLength(2 * mountedGroupSize);
    } finally {
        await screen?.unmount();
        retirement.abort();
        adapter.dispose();
        sessions.dispose();
        await home.reset();
        storage.setState({ profileScope: previousProfileScope });
        publishAppliedActiveServerSnapshot(previous, previouslyAvailable);
    }
});
