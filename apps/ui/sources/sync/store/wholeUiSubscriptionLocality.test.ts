import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { useLiveFileWriteAgentLabels } from '@/components/workspaces/files/useWorkspaceFileWriteTabPresentation';
import { useWidgetInstanceDescriptors } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { useSessionInProgressTurnId } from '@/components/sessions/follow/useSessionInProgressTurnId';
import { useSessionMachineName } from '@/components/sessions/agents/presentation/useSessionMachineName';
import { useMcpSignInGrantDiagnostics } from '@/components/settings/mcpServers/signIn/useMcpSignInGrantDiagnostics';

describe('whole-UI keyed storage subscription locality cost contracts', () => {
    it('keeps keyed session/artifact/settings hooks at 0 selector evaluations across 25 unrelated store writes', async () => {
        const previousState = storage.getState();
        const previousServerId = getActiveServerSnapshot().serverId;
        const home = await upsertAndActivateServer({ serverUrl: 'https://locality-contract.test' });
        const serverId = home.id;
        const scope = { serverId, accountId: 'acct-1' } as const;

        let sessionSelectorReads = 0;
        let artifactSelectorReads = 0;

        const targetMetadata = new Proxy(
            { path: '/repo', host: 'My-Laptop', flavor: 'claude' } as Record<string, any>,
            {
                get(target, prop, receiver) {
                    if (prop === 'host' || prop === 'flavor') {
                        sessionSelectorReads += 1;
                    }
                    return Reflect.get(target, prop, receiver);
                },
            },
        );
        const targetSessionBase = {
            id: 'sess-target',
            serverId,
            latestTurnStatus: 'in_progress',
            latestTurnId: 'turn-1',
            metadata: targetMetadata,
        } as any;
        const targetSession = new Proxy(targetSessionBase, {
            get(target, prop, receiver) {
                if (prop === 'latestTurnStatus') {
                    sessionSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const targetArtifactBase = {
            id: 'art-target',
            isDecrypted: true,
            title: 'Target Doc',
            ownerAccountId: 'acct-1',
            rawHeader: { v: 1, kind: 'widget_definition.v1' },
        } as any;
        const targetArtifact = new Proxy(targetArtifactBase, {
            get(target, prop, receiver) {
                if (prop === 'title' || prop === 'isDecrypted') {
                    artifactSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        let rawUnscopedSubscriberCalls = 0;
        const originalSubscribe = storage.subscribe.bind(storage);
        const subscribeSpy = vi.spyOn(storage, 'subscribe').mockImplementation((listener, subScope) => {
            return originalSubscribe((state, prev) => {
                if (!subScope) rawUnscopedSubscriberCalls += 1;
                listener(state, prev);
            }, subScope);
        });

        const writesMap = new Map([['/repo/a.ts', { sessionId: 'sess-target', path: '/repo/a.ts' } as any]]);
        const widgetInstances = [{ id: 'w1', definition: { kind: 'artifact', artifactId: 'art-target' } } as any];
        const artifactIds = ['art-target'];
        const address = { serverId, sessionId: 'sess-target' };
        const mcpProfiles = [{
            ref: { service: 'mcp-oauth', accountId: 'mcp-1' },
            credentialRevision: 1,
            configurationRevision: 1,
        } as any];

        let hook: Awaited<ReturnType<typeof renderHook<any>>> | undefined;

        try {
            storage.setState({
                profileScope: scope,
                settingsScope: scope,
                sessions: { 'sess-target': targetSession },
                artifacts: { 'art-target': targetArtifact },
            });

            hook = await renderHook(() => {
                const fileLabels = useLiveFileWriteAgentLabels(writesMap);
                const widgetDescriptors = useWidgetInstanceDescriptors(scope, widgetInstances, []);
                const artifactTitles = useArtifactTitleProjections(scope, artifactIds, false);
                const turnId = useSessionInProgressTurnId(address);
                const machineName = useSessionMachineName('sess-target', serverId);
                const mcpDiag = useMcpSignInGrantDiagnostics(mcpProfiles, scope);
                return { fileLabels, widgetDescriptors, artifactTitles, turnId, machineName, mcpDiag };
            });

            expect(hook.getCurrent().turnId).toBe('turn-1');
            expect(hook.getCurrent().artifactTitles).toEqual(['Target Doc']);
            expect(hook.getCurrent().machineName).toContain('My');
            expect(sessionSelectorReads).toBeGreaterThan(0);
            expect(artifactSelectorReads).toBeGreaterThan(0);

            // Reset counters after initial mount.
            sessionSelectorReads = 0;
            artifactSelectorReads = 0;
            rawUnscopedSubscriberCalls = 0;

            // Perform 25 unrelated writes to OTHER sessions and OTHER artifacts.
            await act(async () => {
                for (let i = 0; i < 25; i += 1) {
                    const prev = storage.getState();
                    storage.setState({
                        sessions: { ...prev.sessions, [`other-session-${i}`]: { id: `other-session-${i}` } as any },
                        artifacts: { ...prev.artifacts, [`other-art-${i}`]: { id: `other-art-${i}`, title: `Other ${i}` } as any },
                    });
                }
            });

            // Every keyed hook must execute 0 times for unrelated sessions & artifacts, and 0 unscoped subscribers may fire.
            expect(sessionSelectorReads).toBe(0);
            expect(artifactSelectorReads).toBe(0);
            expect(rawUnscopedSubscriberCalls).toBe(0);

            // Verify a real write to the targeted session & artifact still propagates immediately.
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    sessions: {
                        ...prev.sessions,
                        'sess-target': { ...targetSessionBase, latestTurnId: 'turn-2' },
                    },
                    artifacts: {
                        ...prev.artifacts,
                        'art-target': { ...targetArtifactBase, title: 'Renamed Target Doc' },
                    },
                });
            });
            expect(hook.getCurrent().turnId).toBe('turn-2');
            expect(hook.getCurrent().artifactTitles).toEqual(['Renamed Target Doc']);
        } finally {
            subscribeSpy.mockRestore();
            await hook?.unmount();
            if (previousServerId) await setActiveServerId(previousServerId);
            await removeServerProfile(home.id);
            storage.setState(previousState, true);
        }
    });
});
