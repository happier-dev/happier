import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { BrowserShell } from '@/components/browser/BrowserShell';
import { clearBrowserRuntimeControlRegistryForTests } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import * as reducer from '@/sync/domains/browser/control/reducer';
import { storage } from '@/sync/domains/state/storageStore';
import { BrowserSurfaceHost } from './BrowserSurfaceHost';
import { BrowserTargetSwitcher } from './BrowserTargetSwitcher';

vi.mock('socket.io-client', async (importOriginal) =>
    (
        await import('@/dev/testkit/harness/serverAccountConnectionHarness')
    ).createSocketIoClientBoundary(importOriginal),
);

const STABLE_POLICY = {
    browserEnabled: true,
    viewTargetsEnabled: true,
    diagnosticsEnabled: false,
    contextEnabled: false,
} as const;

const NOOP_SELECT_TARGET = () => {};

let connection:
    | Awaited<ReturnType<typeof restoreServerAccountForTest>>
    | undefined;

beforeEach(async () => {
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://browser-session-scope.example.test',
        serverIdentityId: 'srv_browser_session_scope',
        request: async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/profile') {
                return Response.json({
                    profile: AccountProfileSchema.parse({ id: 'account-a' }),
                });
            }
            if (path === '/v1/account/encryption') {
                return Response.json({ mode: 'plain', updatedAt: 1 });
            }
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/features') {
                return Response.json(
                    createRootLayoutFeaturesResponse({
                        features: {
                            browser: {
                                enabled: true,
                                internal: { enabled: true },
                                viewTargets: { enabled: true },
                            },
                        },
                    }),
                );
            }
            return null;
        },
    });
});

afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    clearBrowserRuntimeControlRegistryForTests();
});

async function keptPage() {
    const { buildBrowserAdapterCapabilities } =
        await import('@/sync/domains/browser/adapters/capabilities');
    return [
        {
            kind: 'sessionCreated',
            eventId: 'e1',
            browserSessionId: 'browser-scope-session',
            profileId: 'profile_1',
            occurredAt: 1,
        },
        {
            kind: 'viewOpened',
            eventId: 'e2',
            browserSessionId: 'browser-scope-session',
            viewId: 'view_1',
            target: {
                kind: 'externalUrl',
                targetId: 'page_1',
                url: 'https://example.test/docs',
                display: { title: 'Docs' },
            },
            platform: 'web',
            currentUrl: 'https://example.test/docs',
            adapterKind: 'externalUrl',
            engineKind: 'webIframe',
            adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'externalUrl',
                supportedTargetKinds: ['externalUrl'],
                supportedRenderEngines: ['webIframe'],
            }),
            occurredAt: 2,
        },
        {
            kind: 'viewFocused',
            eventId: 'e3',
            browserSessionId: 'browser-scope-session',
            viewId: 'view_1',
            occurredAt: 3,
        },
    ].reduce(
        (state, event) => reducer.applyBrowserControlEvent(state, event as never),
        reducer.createBrowserControlState(),
    );
}

describe('BrowserSurfaceHost session subscription cost contract', () => {
    it('keeps BrowserSurfaceHost at 0 re-renders for streaming updates while preserving changed-row, scope-switch, and recovery controls', async () => {
        const serverId = connection!.serverId;
        const driverSession = createSessionFixture({
            id: 's-driver',
            serverId,
            seq: 1,
            activeAt: 100,
            updatedAt: 100,
            thinking: false,
            access: createSessionAccessFixture('owner'),
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Driver session',
            },
        });
        const secondSession = createSessionFixture({
            id: 's-second',
            serverId,
            seq: 1,
            activeAt: 100,
            updatedAt: 100,
            thinking: false,
            access: createSessionAccessFixture('owner'),
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Second driver',
            },
        });
        const unrelatedSession = createSessionFixture({
            id: 's-other',
            serverId,
            seq: 1,
            activeAt: 100,
            updatedAt: 100,
            thinking: false,
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Other session',
            },
        });
        await act(async () => {
            storage.getState().applyReady();
            storage.getState().applySessions([driverSession, secondSession, unrelatedSession]);
        });

        let commits = 0;
        const initialBrowserState = await keptPage();
        const renderHost = (target: Readonly<{ sessionId: string; serverId: string; fallbackTitle: string }>) => (
            <React.Profiler id="browser-surface-host" onRender={() => { commits += 1; }}>
                <BrowserSurfaceHost
                    browserSessionId="browser-scope-session"
                    platform="web"
                    initialBrowserState={initialBrowserState}
                    policy={STABLE_POLICY}
                    pluginBrowserActionContext={{
                        sessionId: target.sessionId,
                        serverId: target.serverId,
                        machineId: 'machine-1',
                    }}
                    targetSwitcher={{
                        selectedTarget: 'managed' as const,
                        extensionConnected: true,
                        extensionAutomationAvailable: true,
                        session: { id: target.sessionId, serverId: target.serverId, title: target.fallbackTitle },
                        onSelectTarget: NOOP_SELECT_TARGET,
                    }}
                    testID="scoped-browser-host"
                />
            </React.Profiler>
        );

        const screen = await renderScreen(
            renderHost({ sessionId: 's-driver', serverId, fallbackTitle: 'Fallback title' }),
        );
        try {
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Driver session');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(true);

            // 1. Unrelated store & non-projected streaming mutations -> 0 re-renders on mounted component.
            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.getState().applySessions([
                        {
                            ...driverSession,
                            seq: 1 + step,
                            activeAt: 100 + step * 1000,
                            updatedAt: 100 + step * 1000,
                            thinking: step % 2 === 1,
                        },
                        {
                            ...unrelatedSession,
                            seq: 1 + step,
                            activeAt: 100 + step * 1000,
                            updatedAt: 100 + step * 1000,
                            thinking: step % 2 === 0,
                        },
                    ]);
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> title and write access update immediately.
            await act(async () => {
                storage.getState().applySessions([
                    {
                        ...driverSession,
                        seq: 20,
                        activeAt: 20_000,
                        updatedAt: 20_000,
                        access: createSessionAccessFixture('view'),
                        metadata: {
                            ...driverSession.metadata!,
                            name: 'Renamed driver',
                        },
                    },
                ]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Renamed driver');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(false);

            // 3a. Scope switch control -> switch target session ID cleanly with zero stale data.
            await screen.update(
                renderHost({ sessionId: 's-second', serverId, fallbackTitle: 'Fallback second title' }),
            );
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Second driver');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(true);

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applySessions([
                        {
                            ...driverSession,
                            seq: 20 + step,
                            activeAt: 25_000 + step * 1000,
                            updatedAt: 25_000 + step * 1000,
                            thinking: step % 2 === 1,
                        },
                        {
                            ...secondSession,
                            seq: 1 + step,
                            activeAt: 25_000 + step * 1000,
                            updatedAt: 25_000 + step * 1000,
                            thinking: step % 2 === 0,
                        },
                    ]);
                });
            }
            expect(commits).toBe(0);

            // 3b. Scope switch control -> switch Home/serverId cleanly with zero cross-Home leakage.
            await screen.update(
                renderHost({
                    sessionId: 's-second',
                    serverId: 'srv_foreign_other_home',
                    fallbackTitle: 'Foreign fallback title',
                }),
            );
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Foreign fallback title');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(true);

            await screen.update(
                renderHost({ sessionId: 's-second', serverId, fallbackTitle: 'Fallback second title' }),
            );
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Second driver');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(true);

            // 4. Recovery control -> missing/removed target falls back cleanly, then re-appearing target recovers.
            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions['s-second'];
                    return { sessions: nextSessions };
                });
            });
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Fallback second title');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(true);

            await act(async () => {
                storage.getState().applySessions([
                    {
                        ...secondSession,
                        seq: 30,
                        activeAt: 40_000,
                        updatedAt: 40_000,
                        access: createSessionAccessFixture('view'),
                        metadata: {
                            ...secondSession.metadata!,
                            name: 'Recovered driver',
                        },
                    },
                ]);
            });
            await flushHookEffects();
            expect(screen.findByType(BrowserTargetSwitcher).props.session?.title).toBe('Recovered driver');
            expect(screen.findByType(BrowserShell).props.interactionEnabled).toBe(false);

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applySessions([
                        {
                            ...secondSession,
                            seq: 30 + step,
                            activeAt: 45_000 + step * 1000,
                            updatedAt: 45_000 + step * 1000,
                            thinking: step % 2 === 1,
                            access: createSessionAccessFixture('view'),
                            metadata: {
                                ...secondSession.metadata!,
                                name: 'Recovered driver',
                            },
                        },
                    ]);
                });
            }
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
