import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const calls = vi.hoisted(() => ({
    inspectCount: 0,
    workerPrefCalls: [] as Array<{ enabled?: boolean }>,
    inspectionRead: null as unknown,
}));

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBindings: () => new Map([['home-1', {
        serverId: 'home-1', accountId: 'acct-1', revision: 1, scope: { serverId: 'home-1', accountId: 'acct-1' },
        isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
    }]]),
}));
vi.mock('./useProjectDefinitionInspection', () => ({
    projectDefinitionInspectionKey: (workspace: WorkspaceAddressV1) => `${workspace.serverId}:${workspace.workspaceId}`,
    useProjectDefinitionInspection: () => {
        calls.inspectCount += 1;
        // Simulate pending projects.inspect (still in flight on initial mount) or stale previous-checkout read.
        return { read: calls.inspectionRead, effectiveDefinition: null, retry: () => {} };
    },
    readProjectEffectiveDefinition: () => ({ kind: 'absent' }),
}));
vi.mock('@/components/projects/workers/WorkspaceWorkerSettings', () => ({
    WorkspaceWorkerSettings: () => null,
    useWorkspaceWorkerPreference: (_workspace: WorkspaceAddressV1, options?: { enabled?: boolean }) => {
        calls.workerPrefCalls.push({ enabled: options?.enabled });
        return { state: { kind: 'loading' }, save: async () => {}, refresh: () => {} };
    },
}));
vi.mock('./useProjectScriptsController', () => ({
    useProjectScriptsController: () => ({
        accountId: 'acct-1',
        ready: false,
        pendingKeys: {},
        consent: null,
        client: null,
        run: async () => {},
        decideSharedSetupUpdate: async () => {},
    }),
}));
vi.mock('@/components/workspaces/reachability/checkoutReachability', () => ({
    useCheckoutReachability: () => ({ unreachable: false, announced: false }),
    CheckoutUnreachableState: () => null,
}));
vi.mock('./useProjectSetupRuns', () => ({
    useProjectSetupRun: () => null,
    useLatestProjectScriptActionOperation: () => null,
    useProjectScriptRun: () => null,
}));
vi.mock('./ProjectSetupReviewPage', () => ({
    ProjectSetupReviewPage: () => null,
    useProjectSetupReviewDecision: () => ({ reviewing: false, setScope: () => {} }),
}));

const { ProjectScriptsBody } = await import('./ProjectScriptsBody');

describe('ProjectScriptsBody parallel worker preference loading (F7)', () => {
    const workspace: WorkspaceAddressV1 = {
        serverId: 'home-1',
        workspaceId: 'ws-1',
        machineId: 'machine-1',
        rootPath: '/repo',
    };

    beforeEach(() => {
        calls.inspectCount = 0;
        calls.workerPrefCalls.length = 0;
        calls.inspectionRead = null;
    });

    it('invokes useWorkspaceWorkerPreference with enabled: true immediately on page mount while projects.inspect is still pending', async () => {
        const screen = await renderScreen(
            <ProjectScriptsBody workspace={workspace} presentation="page" testID="scripts" />,
        );
        try {
            expect(calls.inspectCount).toBeGreaterThan(0);
            expect(calls.workerPrefCalls.some(call => call.enabled === true)).toBe(true);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps useWorkspaceWorkerPreference disabled on widget/rail mounts while projects.inspect is still pending', async () => {
        const screen = await renderScreen(
            <ProjectScriptsBody workspace={workspace} presentation="widget" testID="scripts-widget" />,
        );
        try {
            expect(calls.inspectCount).toBeGreaterThan(0);
            expect(calls.workerPrefCalls.some(call => call.enabled === true)).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it('ignores a previous checkout read when switching checkouts in widget/rail mode so portable scripts never leak across checkouts (F7)', async () => {
        calls.inspectionRead = {
            key: 'home-1:ws-previous',
            value: {
                definition: {
                    basis: { kind: 'present', hash: 'rev-prev' },
                    document: {
                        status: 'valid',
                        manifest: {
                            version: 1,
                            scripts: {
                                test: { execution: 'portable', source: { kind: 'command', command: 'pnpm test' } },
                            },
                        },
                        diagnostics: [],
                    },
                },
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                importCandidates: [],
            },
        };
        const screen = await renderScreen(
            <ProjectScriptsBody workspace={workspace} presentation="rail" testID="scripts-rail" />,
        );
        try {
            expect(calls.inspectCount).toBeGreaterThan(0);
            expect(calls.workerPrefCalls.some(call => call.enabled === true)).toBe(false);
        } finally {
            await screen.unmount();
        }
    });
});
