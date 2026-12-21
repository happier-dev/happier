import * as React from 'react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { buildMachineDisplayRenderableFromMachine } from '@/sync/domains/machines/machineDisplayRenderable';
import { useHomeMachineReachability } from '@/sync/domains/machines/reachability/useHomeMachineReachability';
import {
    useAllMachines,
    useMachineCliDetectionTarget,
    useMachineCliDetectionTargets,
    useMachineDisplayById,
    useMachineDisplayNamesById,
    useMachinePoolListForServer,
    useServerScopedLaunchMachine,
    useServerScopedMachinePresentation,
    useSessionAgentTargetKey,
    useSessionChatFooterState,
    useSessionInteractionSource,
    useSessionMachineId,
} from './hooks';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function readStaticValueImportSpecifiers(sourcePath: string): string[] {
    const text = fs.readFileSync(sourcePath, 'utf8');
    const sourceFile = ts.createSourceFile(sourcePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const specifiers: string[] = [];
    for (const statement of sourceFile.statements) {
        if (!ts.isImportDeclaration(statement)) continue;
        const clause = statement.importClause;
        if (!clause || clause.isTypeOnly) continue;
        const hasValueBinding = Boolean(clause.name)
            || Boolean(clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))
            || Boolean(
                clause.namedBindings
                && ts.isNamedImports(clause.namedBindings)
                && clause.namedBindings.elements.some((el) => !el.isTypeOnly),
            );
        if (!hasValueBinding) continue;
        if (ts.isStringLiteral(statement.moduleSpecifier)) {
            specifiers.push(statement.moduleSpecifier.text);
        }
    }
    return specifiers;
}

describe('W46-A scoped machine & session hooks + lazy MainView cost contracts', () => {
    let previousState: ReturnType<typeof storage.getState>;

    beforeEach(async () => {
        await selectActiveTestHomeForTests();
        previousState = storage.getState();
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        storage.setState(previousState, true);
    });

    it('keeps N=12 Machine A / Session A scoped hooks at 0 selector evaluations and 0 re-renders across 20 unrelated Machine B / Session B updates', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const otherServerId = 'srv-other-pool';
        const scope = { serverId, accountId: 'acct-w46a' } as const;

        let machineAReads = 0;
        let displayByIdSelectorCalls = 0;
        let sessionAReads = 0;
        let serverPoolReads = 0;
        let launchRenders = 0;
        let presentationRenders = 0;
        let cliTargetActiveRenders = 0;
        let cliTargetScopedRenders = 0;
        let cliTargetsPluralRenders = 0;
        let displayNamesRenders = 0;
        let displayByIdRenders = 0;
        let sessionMachineIdRenders = 0;
        let sessionAgentTargetRenders = 0;
        let sessionFooterRenders = 0;
        let sessionInteractionRenders = 0;
        let machinePoolRenders = 0;

        const baseMachineA = createMachineFixture({
            id: 'machine-a',
            seq: 1,
            active: true,
            activeAt: 10_000,
            daemonStateVersion: 1,
            metadataVersion: 1,
            metadata: {
                host: 'host-a',
                displayName: 'Machine A',
                platform: 'darwin',
                happyCliVersion: '1.0.0',
                happyHomeDir: '.happy',
                homeDir: '/Users/a',
            },
        });
        const machineA = new Proxy(baseMachineA, {
            get(target, prop, receiver) {
                if (prop === 'daemonStateVersion' || prop === 'metadata' || prop === 'historicalContentOmitted') {
                    machineAReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const baseMachineB = createMachineFixture({
            id: 'machine-b',
            seq: 1,
            active: true,
            activeAt: 10_000,
            daemonStateVersion: 1,
            metadataVersion: 1,
            metadata: {
                host: 'host-b',
                displayName: 'Machine B',
                platform: 'linux',
                happyCliVersion: '1.0.0',
                happyHomeDir: '.happy',
                homeDir: '/home/b',
            },
        });

        const baseDisplayA = buildMachineDisplayRenderableFromMachine(baseMachineA);
        const baseDisplayB = buildMachineDisplayRenderableFromMachine(baseMachineB);

        const baseSessionAMetadata = {
            path: '/repo-a',
            host: 'host-a',
            machineId: 'machine-a',
            flavor: 'claude',
        };
        const sessionAMetadata = new Proxy(baseSessionAMetadata, {
            get(target, prop, receiver) {
                if (prop === 'machineId' || prop === 'flavor') {
                    sessionAReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        const baseSessionA = createSessionFixture({
            id: 'session-a',
            serverId,
            active: true,
            metadata: sessionAMetadata as any,
        });
        const sessionA = new Proxy(baseSessionA, {
            get(target, prop, receiver) {
                // `agentState`, `access`, and `sessionAMetadata.{machineId,flavor}` are read by the
                // session hooks and never touched by storage.setState when session-a is unchanged.
                if (prop === 'agentState' || prop === 'access') {
                    sessionAReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        const baseSessionB = createSessionFixture({
            id: 'session-b',
            serverId,
            active: true,
            metadata: { path: '/repo-b', host: 'host-b', machineId: 'machine-b', flavor: 'codex' },
        });

        const poolA = [{ id: 'pool-a' }] as any;
        const rawPools: Record<string, any> = {
            [serverId]: poolA,
            [otherServerId]: [{ id: 'pool-b-0' }] as any,
        };
        const poolMap = new Proxy(rawPools, {
            get(target, prop, receiver) {
                if (prop === serverId) serverPoolReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        storage.setState({
            isDataReady: true,
            profileScope: scope,
            machines: { 'machine-a': machineA, 'machine-b': baseMachineB },
            machineListByServerId: { [serverId]: [machineA, baseMachineB] },
            machineListStatusByServerId: { [serverId]: 'idle' },
            machineDisplayById: { 'machine-a': baseDisplayA, 'machine-b': baseDisplayB },
            sessions: { 'session-a': sessionA, 'session-b': baseSessionB },
            machinePoolListByServerId: poolMap,
        });

        const machineAIds = ['machine-a'] as const;
        const selectMachineADisplayName = (machines: Record<string, MachineDisplayRenderable>) => {
            displayByIdSelectorCalls += 1;
            return machines['machine-a']?.metadata?.displayName ?? null;
        };

        const hook = await renderHook(() => {
            const launch = useServerScopedLaunchMachine(serverId, 'machine-a');
            launchRenders += 1;
            const presentation = useServerScopedMachinePresentation(serverId, 'machine-a', 'facts');
            presentationRenders += 1;
            const cliActive = useMachineCliDetectionTarget('machine-a');
            cliTargetActiveRenders += 1;
            const cliScoped = useMachineCliDetectionTarget('machine-a', serverId);
            cliTargetScopedRenders += 1;
            const cliPlural = useMachineCliDetectionTargets(machineAIds);
            cliTargetsPluralRenders += 1;
            const displayNames = useMachineDisplayNamesById(machineAIds, { serverId });
            displayNamesRenders += 1;
            const displayNameA = useMachineDisplayById(selectMachineADisplayName, machineAIds);
            displayByIdRenders += 1;
            const sessionMachineId = useSessionMachineId('session-a');
            sessionMachineIdRenders += 1;
            const sessionAgentTarget = useSessionAgentTargetKey('session-a');
            sessionAgentTargetRenders += 1;
            const sessionFooter = useSessionChatFooterState('session-a');
            sessionFooterRenders += 1;
            const sessionInteraction = useSessionInteractionSource('session-a');
            sessionInteractionRenders += 1;
            const machinePool = useMachinePoolListForServer(serverId);
            machinePoolRenders += 1;
            return {
                launch,
                presentation,
                cliActive,
                cliScoped,
                cliPlural,
                displayNames,
                displayNameA,
                sessionMachineId,
                sessionAgentTarget,
                sessionFooter,
                sessionInteraction,
                machinePool,
            };
        });

        expect(hook.getCurrent().launch?.id).toBe('machine-a');
        expect(hook.getCurrent().presentation?.id).toBe('machine-a');
        expect(hook.getCurrent().cliActive.daemonStateVersion).toBe(1);
        expect(hook.getCurrent().cliScoped.daemonStateVersion).toBe(1);
        expect(hook.getCurrent().cliPlural['machine-a']?.daemonStateVersion).toBe(1);
        expect(hook.getCurrent().displayNames['machine-a']).toBe('Machine A');
        expect(hook.getCurrent().displayNameA).toBe('Machine A');
        expect(hook.getCurrent().sessionMachineId).toBe('machine-a');
        expect(hook.getCurrent().sessionAgentTarget).toBeTruthy();
        expect(hook.getCurrent().sessionFooter).not.toBeNull();
        expect(hook.getCurrent().sessionInteraction?.active).toBe(true);
        expect(hook.getCurrent().machinePool).toBe(poolA);

        // Reset counters after initial mount.
        machineAReads = 0;
        displayByIdSelectorCalls = 0;
        sessionAReads = 0;
        serverPoolReads = 0;
        const baseRenders = {
            launchRenders,
            presentationRenders,
            cliTargetActiveRenders,
            cliTargetScopedRenders,
            cliTargetsPluralRenders,
            displayNamesRenders,
            displayByIdRenders,
            sessionMachineIdRenders,
            sessionAgentTargetRenders,
            sessionFooterRenders,
            sessionInteractionRenders,
            machinePoolRenders,
        };

        // Perform 20 unrelated Machine B updates (heartbeat, daemonStateVersion, homeDir, display)
        // + 20 unrelated Session B updates + 20 unrelated server pool updates.
        let currentB = baseMachineB;
        await act(async () => {
            for (let i = 1; i <= 20; i += 1) {
                currentB = {
                    ...currentB,
                    seq: i + 1,
                    activeAt: 10_000 + i * 1_000,
                    updatedAt: 10_000 + i * 1_000,
                    daemonStateVersion: i + 1,
                    daemonState: { contributionRegistryProjectionRevision: i + 1 },
                    metadata: { ...currentB.metadata!, homeDir: `/home/b-${i}` },
                };
                storage.getState().applyMachines([currentB], false, { sourceServerId: serverId });
                rawPools[otherServerId] = [{ id: `pool-b-${i}` }];
                storage.setState((state) => ({
                    machineDisplayById: markChangedStorageKeys(
                        {
                            ...state.machineDisplayById,
                            'machine-b': buildMachineDisplayRenderableFromMachine(currentB),
                        },
                        state.machineDisplayById,
                        ['machine-b'],
                    ),
                    sessions: {
                        ...state.sessions,
                        'session-b': { ...baseSessionB, seq: i + 1, updatedAt: 10_000 + i },
                    },
                    machinePoolListByServerId: markChangedStorageKeys(
                        new Proxy(
                            { ...rawPools },
                            {
                                get(target, prop, receiver) {
                                    if (prop === serverId) serverPoolReads += 1;
                                    return Reflect.get(target, prop, receiver);
                                },
                            },
                        ),
                        state.machinePoolListByServerId,
                        [otherServerId],
                    ),
                }));
            }
        });

        expect({
            machineAReads,
            displayByIdSelectorCalls,
            sessionAReads,
            serverPoolReads,
            renderDelta: {
                launch: launchRenders - baseRenders.launchRenders,
                presentation: presentationRenders - baseRenders.presentationRenders,
                cliTargetActive: cliTargetActiveRenders - baseRenders.cliTargetActiveRenders,
                cliTargetScoped: cliTargetScopedRenders - baseRenders.cliTargetScopedRenders,
                cliTargetsPlural: cliTargetsPluralRenders - baseRenders.cliTargetsPluralRenders,
                displayNames: displayNamesRenders - baseRenders.displayNamesRenders,
                displayById: displayByIdRenders - baseRenders.displayByIdRenders,
                sessionMachineId: sessionMachineIdRenders - baseRenders.sessionMachineIdRenders,
                sessionAgentTarget: sessionAgentTargetRenders - baseRenders.sessionAgentTargetRenders,
                sessionFooter: sessionFooterRenders - baseRenders.sessionFooterRenders,
                sessionInteraction: sessionInteractionRenders - baseRenders.sessionInteractionRenders,
                machinePool: machinePoolRenders - baseRenders.machinePoolRenders,
            },
        }).toEqual({
            machineAReads: 0,
            displayByIdSelectorCalls: 0,
            sessionAReads: 0,
            serverPoolReads: 0,
            renderDelta: {
                launch: 0,
                presentation: 0,
                cliTargetActive: 0,
                cliTargetScoped: 0,
                cliTargetsPlural: 0,
                displayNames: 0,
                displayById: 0,
                sessionMachineId: 0,
                sessionAgentTarget: 0,
                sessionFooter: 0,
                sessionInteraction: 0,
                machinePool: 0,
            },
        });

        // Verify real targeted updates to Machine A and Session A still propagate immediately.
        const updatedA = {
            ...baseMachineA,
            seq: 99,
            daemonStateVersion: 42,
            metadataVersion: 2,
            metadata: { ...baseMachineA.metadata!, displayName: 'Machine A Renamed' },
        };
        await act(async () => {
            storage.getState().applyMachines([updatedA], false, { sourceServerId: serverId });
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'session-a': {
                        ...baseSessionA,
                        active: false,
                        metadata: { ...baseSessionA.metadata!, machineId: 'machine-a-next' },
                    },
                },
            }));
        });

        expect(hook.getCurrent().cliActive.daemonStateVersion).toBe(42);
        expect(hook.getCurrent().cliScoped.daemonStateVersion).toBe(42);
        expect(hook.getCurrent().cliPlural['machine-a']?.daemonStateVersion).toBe(42);
        expect(hook.getCurrent().displayNames['machine-a']).toBe('Machine A Renamed');
        expect(hook.getCurrent().displayNameA).toBe('Machine A Renamed');
        expect(hook.getCurrent().sessionMachineId).toBe('machine-a-next');
        expect(hook.getCurrent().sessionInteraction?.active).toBe(false);

        await hook.unmount();
    });

    it('keeps useAllMachines and Home Machine reachability scoped and silent across 20 live streaming sessionMessages/sessions writes', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const machineA = createMachineFixture({ id: 'machine-a', active: true });
        storage.setState({
            isDataReady: true,
            profileScope: { serverId, accountId: 'acct-w46a' },
            machines: { 'machine-a': machineA },
            machineListByServerId: { [serverId]: [machineA] },
            machineListStatusByServerId: { [serverId]: 'idle' },
        });

        let selectorEvaluations = 0;
        let renders = 0;
        const selectMachineIds = (machines: readonly { id: string }[]) => {
            selectorEvaluations += 1;
            // Transitive store read via storage.getState() must NOT capture unrelated keys
            // when useAllMachines subscribes strictly via MACHINE_INVENTORY_SCOPE.
            void storage.getState().isDataReady;
            return machines.map((m) => m.id).join(',');
        };

        const hook = await renderHook(() => {
            renders += 1;
            const ids = useAllMachines(selectMachineIds);
            const { machines } = useHomeMachineReachability();
            return { ids, homeMachineIds: machines.map(machine => machine.id) };
        });

        expect(hook.getCurrent()).toEqual({ ids: 'machine-a', homeMachineIds: ['machine-a'] });

        selectorEvaluations = 0;
        const mountedRenders = renders;

        await act(async () => {
            for (let i = 0; i < 20; i += 1) {
                storage.setState((state) => ({
                    isDataReady: i % 2 === 0,
                    sessionMessages: {
                        ...state.sessionMessages,
                        'sess-stream': {
                            messages: [],
                            messagesById: {},
                            messagesMap: {},
                            isLoaded: true,
                        } as any,
                    },
                    sessions: {
                        ...state.sessions,
                        'sess-stream': createSessionFixture({ id: 'sess-stream', seq: i + 1 }),
                    },
                }));
            }
        });

        expect(selectorEvaluations).toBe(0);
        expect(renders - mountedRenders).toBe(0);

        // useAllMachines declares its inventory scope explicitly.
        const hooksSource = fs.readFileSync(path.resolve(__dirname, './hooks.ts'), 'utf8');
        expect(hooksSource).toContain('MACHINE_INVENTORY_SCOPE');

        await hook.unmount();
    });

    it('lazy-loads HomeHub and ProjectsListView in MainView.tsx while keeping SessionsListWrapper eager', () => {
        const mainViewPath = path.resolve(__dirname, '../../components/navigation/shell/MainView.tsx');
        const staticValueImports = readStaticValueImportSpecifiers(mainViewPath);

        expect(staticValueImports).not.toContain('@/components/hub/HomeHub');
        expect(staticValueImports).not.toContain('@/components/projects/ProjectsListView');
        // Non-negotiable UX rule: SessionsListWrapper remains eager & continuously mounted.
        expect(staticValueImports).toContain('@/components/sessions/shell/SessionsListWrapper');
    });
});
