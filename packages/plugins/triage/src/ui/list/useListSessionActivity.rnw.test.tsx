// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Button, defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginError } from '@happier-dev/plugin-sdk';

import { testkitEntryRef, TESTKIT_SOURCE_INSTANCE_ID } from '../../corpus/testkit/observations.test-support.js';
import type { InternalTaskListProjection } from '../../internalTasks/listProjection.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { useTriageListSessionActivityV1 } from './useListSessionActivity.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
function completeCoverage(entryRef: ReturnType<typeof testkitEntryRef>) {
    return [{ source: entryRef.source, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, displayLabel: 'Example forge',
        kindIds: [entryRef.kindId], health: { kind: 'complete' as const } }];
}
afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('the list relationship join', () => {
    it('keeps terminal Session reads quiet, isolates incomplete relations, and retries failed reads only on request', async () => {
        const linked = testkitEntryRef();
        const unlinked = { ...linked, entryId: 'unlinked' };
        let failLinked = false;
        let sessionRead: 'ready' | 'missing' | 'failed' | 'denied' = 'ready';
        let sessionReads = 0;
        let sessionWatches = 0;
        let current: ReturnType<typeof useTriageListSessionActivityV1> | undefined;
        const surface = defineUiSurface(() => {
            current = useTriageListSessionActivityV1({ entryRefs: [linked, unlinked], acquisition: 1, active: true });
            return <Button title="Retry activity" onPress={current.retry} />;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({ identity: { instanceId: 'independent-relations', mountNonce: 'independent-relations-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    watchSession: () => {
                        sessionWatches += 1;
                        throw new PluginError({ code: 'unavailable' });
                    },
                    readSession: () => {
                        sessionReads += 1;
                        if (sessionRead === 'failed' || sessionRead === 'denied') throw new PluginError({ code: 'unavailable', retryable: sessionRead === 'failed' });
                        return sessionRead === 'ready' ? ({ sessionId: 'answered-session', lifecycle: 'active', runtime: 'idle',
                            operational: 'ready', pendingPermissions: [],
                            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } }) : null;
                    },
                    executeAction: async () => ({ kind: 'entries', entries: [linked, unlinked].map(entryRef => ({ entryRef,
                        result: entryRef === unlinked || failLinked ? { kind: 'failed', links: [], lanes: [{
                            ...completeCoverage(entryRef)[0]!, health: { kind: 'unavailable' },
                        }] } : { kind: 'complete', links: [{ entryRef, sessionId: 'answered-session', linkedAtMs: 1,
                            displayPath: 'Answered entry' }], lanes: completeCoverage(entryRef) },
                    })) }),
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(current?.agentStates.get(triageEntryRowKey(linked))).toHaveLength(1);
        // Membership coverage stays explicitly incomplete; it cannot rewrite
        // another entry's successfully read relationship and Session activity.
        expect(current).toMatchObject({ linksStatus: 'unavailable', unavailable: false, incomplete: false });
        expect({ reads: sessionReads, watches: sessionWatches }).toEqual({ reads: 1, watches: 1 });
        failLinked = true;
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ linksStatus: 'unavailable', unavailable: true, incomplete: true });
        expect(current?.linkedSessions.get(triageEntryRowKey(linked))).toEqual(['answered-session']);
        failLinked = false;
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ linksStatus: 'unavailable', unavailable: false, incomplete: false });
        sessionRead = 'missing';
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ unavailable: false, incomplete: false, unreachable: true });
        expect(current?.linkedSessions.get(triageEntryRowKey(linked))).toEqual(['answered-session']);
        expect(current?.agentStates.has(triageEntryRowKey(linked))).toBe(false);
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        expect(current).toMatchObject({ unavailable: false, incomplete: false, unreachable: true });
        expect({ reads: sessionReads, watches: sessionWatches }).toEqual({ reads: 4, watches: 4 });
        sessionRead = 'denied';
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ unavailable: false, incomplete: false, unreachable: true });
        sessionRead = 'failed';
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ unavailable: true, incomplete: true });
        expect({ reads: sessionReads, watches: sessionWatches }).toEqual({ reads: 6, watches: 6 });
        sessionRead = 'ready';
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        expect(current).toMatchObject({ unavailable: true, incomplete: true });
        expect({ reads: sessionReads, watches: sessionWatches }).toEqual({ reads: 6, watches: 6 });
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry activity' })); });
        expect(current).toMatchObject({ unavailable: false, incomplete: false });
        expect({ reads: sessionReads, watches: sessionWatches }).toEqual({ reads: 7, watches: 7 });
    });

    it('reads the demanded window once through the composed Action without acquiring entry detail', async () => {
        const entries = Array.from({ length: 100 }, (_, index) => ({ ...testkitEntryRef(), entryId: String(index) }));
        const calls: Array<{ action: string; input: unknown }> = [];
        const diagnostics: unknown[] = [];
        let current: ReturnType<typeof useTriageListSessionActivityV1> | undefined;
        const surface = defineUiSurface(() => {
            const activity = useTriageListSessionActivityV1({ entryRefs: entries, acquisition: 1, active: true });
            current = activity;
            return <Text value={`status:${activity.linksStatus}`} />;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'relation-list', mountNonce: 'relation-list-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: { diagnostic: ({ data }) => { diagnostics.push(data); }, executeAction: async ({ action, input }) => {
                    calls.push({ action: String(action), input });
                    if (String(action) !== 'sessions/read-source-links-v1') throw new Error('Only relationships are demanded');
                    const selected = (input as { entries: Array<{ entryRef: ReturnType<typeof testkitEntryRef> }> }).entries;
                    return { kind: 'entries', entries: selected.map(({ entryRef }) => ({ entryRef,
                        result: { kind: 'complete', links: [{ entryRef, sessionId: `session-${entryRef.entryId}`,
                            linkedAtMs: 1, displayPath: `entry/${entryRef.entryId}` }], lanes: completeCoverage(entryRef) } })) };
                } },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(diagnostics).toEqual([]);
        expect(current?.linksStatus).toBe('ready');
        await expect(fixture.getByText('status:ready')).resolves.toBeDefined();
        expect(entries.map(entry => current?.linkedSessions.get(triageEntryRowKey(entry))))
            .toEqual(entries.map(entry => [`session-${entry.entryId}`]));
        expect(calls).toEqual([{ action: 'sessions/read-source-links-v1', input: { v: 1, entries: entries.map(entryRef => ({ entryRef })) } }]);
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        expect(calls).toHaveLength(1);
    });

    it('keeps answered links quiet when a pending reread retires with its surface', async () => {
        const entryRef = testkitEntryRef();
        let current: ReturnType<typeof useTriageListSessionActivityV1> | undefined;
        let refuseRead: ((error: Error) => void) | undefined;
        let pendingSignal: AbortSignal | undefined;
        let reads = 0;
        const diagnostics: unknown[] = [];
        const surface = defineUiSurface(() => {
            const [active, setActive] = React.useState(true);
            current = useTriageListSessionActivityV1({ entryRefs: [entryRef], acquisition: 1, active });
            return <><Text value={`status:${current.linksStatus}`} />
                <Button title="Refresh links" onPress={current.retry} />
                <Button title="Retire list" onPress={() => setActive(false)} /></>;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({ identity: { instanceId: 'retired-list', mountNonce: 'retired-list-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    diagnostic: ({ data }) => { diagnostics.push(data); },
                    readSession: () => ({ sessionId: 'linked-session', lifecycle: 'active', runtime: 'idle',
                        operational: 'ready', pendingPermissions: [],
                        workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } }),
                    executeAction: async ({ signal }) => {
                        reads += 1;
                        if (reads > 1) {
                            pendingSignal = signal;
                            return new Promise<never>((_resolve, reject) => { refuseRead = reject; });
                        }
                        return { kind: 'entries', entries: [{ entryRef, result: { kind: 'complete',
                            links: [{ entryRef, sessionId: 'linked-session', linkedAtMs: 1, displayPath: 'Linked PR' }],
                            lanes: completeCoverage(entryRef) } }] };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(current?.unavailable).toBe(false);
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Refresh links' })); });
        expect(refuseRead).toBeDefined();
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retire list' })); });
        expect(pendingSignal?.aborted).toBe(true);
        await act(async () => { refuseRead?.(new PluginError({ code: 'stale_surface', diagnostics: ['plugin_surface_retired'] })); });
        expect(current?.linkedSessions.get(triageEntryRowKey(entryRef))).toEqual(['linked-session']);
        expect(current?.linksStatus).toBe('ready');
        expect(current?.unavailable).toBe(false);
        expect(diagnostics).toEqual([]);
        expect(reads).toBe(2);
    });

    it('shows a real idle child worker and leaves an idle plan-writing Session off the job row', async () => {
        const job = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
        const key = triageEntryRowKey(job);
        const projection = (claims: { sessionId: string }[]) => ({
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, entries: [{ entryRef: job, savedJobLeadSessionId: 'plan',
                jobTasks: { total: 3, completed: 0, claims }, result: { kind: 'complete' as const, links: [], lanes: completeCoverage(job) } }],
        }) satisfies InternalTaskListProjection;
        const surface = defineUiSurface(() => {
            const [taskProjection, setTaskProjection] = React.useState(() => projection([]));
            const activity = useTriageListSessionActivityV1({ entryRefs: [job], acquisition: 1, active: true, taskProjection });
            return <><Text value={activity.agentStates.get(key)?.map(state => state.agent?.displayName).join(', ') || 'No Task worker'} />
                <Button title="Begin child" onPress={() => setTaskProjection(projection([{ sessionId: 'worker' }]))} /></>;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({ identity: { instanceId: 'saved-job', mountNonce: 'saved-job-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface, surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {
                    readSession: ({ sessionId }) => ({ sessionId, lifecycle: 'active', runtime: 'idle',
                        operational: 'ready', pendingPermissions: [], agent: { agentId: 'codex', displayName: sessionId },
                        workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } }),
                },
            });
        });
        mounted.push(fixture);
        await expect(fixture.getByText('No Task worker')).resolves.toBeDefined();
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Begin child' })); });
        await expect(fixture.getByText('worker')).resolves.toBeDefined();
    });

    it('only reads hidden claim Sessions when the list uses claim release', async () => {
        const entryRef = testkitEntryRef({ kindId: 'task' });
        const sessionId = 'hidden-claim-session';
        const taskProjection = { sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID, entries: [{
            entryRef, claim: { version: 1, attemptBinding: { sessionId, runId: 'bound-run' } },
            result: { kind: 'complete' as const, lanes: completeCoverage(entryRef),
                links: [{ entryRef, sessionId, linkedAtMs: 1, displayPath: 'Claim' }] },
        }] };
        let reads = 0;
        let watches = 0;
        const surface = defineUiSurface(() => {
            const [observeClaimRelease, setObserveClaimRelease] = React.useState(false);
            const options = { entryRefs: [], acquisition: 1, active: true, taskProjection, observeClaimRelease };
            const activity = useTriageListSessionActivityV1(options);
            return <><Button title="Open Ready" onPress={() => setObserveClaimRelease(true)} />
                <Text value={`Released ${activity.releasedClaims.size}`} /></>;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'claim-demand', mountNonce: 'claim-demand-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    watchSession: () => { watches += 1; return null; },
                    readSession: () => {
                        reads += 1;
                        return { sessionId, lifecycle: 'active', runtime: 'idle', operational: 'ready',
                            pendingPermissions: [], taskClaimFacts: { terminalRunIds: ['bound-run'] },
                            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } };
                    },
                },
            });
        });
        mounted.push(fixture);
        expect({ reads, watches }).toEqual({ reads: 0, watches: 0 });
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open Ready' })); });
        await expect(fixture.getByText('Released 1')).resolves.toBeDefined();
        expect({ reads, watches }).toEqual({ reads: 1, watches: 1 });
    });

    it('preserves unreadable relations while replacing healthy complete-empty answers on retry', async () => {
        const pr = testkitEntryRef();
        const issue = { ...pr, kindId: 'issue' };
        const entries = [pr, issue];
        let retry = false;
        const surface = defineUiSurface(() => {
            const activity = useTriageListSessionActivityV1({ entryRefs: entries, acquisition: 1, active: true });
            return <><Text value={JSON.stringify({ status: activity.linksStatus,
                links: entries.map(entry => activity.linkedSessions.get(triageEntryRowKey(entry)) ?? []) })} />
                <Button title="Retry relationships" onPress={activity.retry} /></>;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({ identity: { instanceId: 'partial-list', mountNonce: 'partial-list-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: { executeAction: async ({ action, input }) => {
                    if (String(action) !== 'sessions/read-source-links-v1') throw new Error('Only relationships are demanded');
                    const selected = (input as { entries: Array<{ entryRef: ReturnType<typeof testkitEntryRef> }> }).entries;
                    return { kind: 'entries', entries: selected.map(({ entryRef }) => ({ entryRef,
                        result: retry ? { kind: entryRef.kindId === pr.kindId ? 'failed' : 'complete', links: [], lanes: [{
                            ...completeCoverage(entryRef)[0]!, health: entryRef.kindId === pr.kindId ? { kind: 'unavailable' } : { kind: 'complete' },
                        }] }
                            : { kind: 'complete', links: [{ entryRef, sessionId: `session-${entryRef.kindId}`,
                                linkedAtMs: 1, displayPath: entryRef.kindId }], lanes: completeCoverage(entryRef) },
                    })) };
                } },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        await expect(fixture.getByText(JSON.stringify({ status: 'ready', links: [['session-pull-request'], ['session-issue']] })))
            .resolves.toBeDefined();
        retry = true;
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry relationships' })); });
        await act(async () => { await Promise.resolve(); });
        await expect(fixture.getByText(JSON.stringify({ status: 'unavailable', links: [['session-pull-request'], []] })))
            .resolves.toBeDefined();
    });

    it('does not rerender an unchanged entry when another demanded relation changes', async () => {
        const entries = [testkitEntryRef(), testkitEntryRef({ entryId: '18' })];
        let version = 1;
        let firstEntryRenders = 0;
        const LinkedRow = React.memo(function LinkedRow(props: Readonly<{ sessionIds: readonly string[] }>) {
            firstEntryRenders += 1;
            return <Text value={props.sessionIds.join(',')} />;
        });
        const noSessions: readonly string[] = [];
        const surface = defineUiSurface(() => {
            const activity = useTriageListSessionActivityV1({ entryRefs: entries, acquisition: 1, active: true });
            return <><LinkedRow sessionIds={activity.linkedSessions.get(triageEntryRowKey(entries[0]!)) ?? noSessions} />
                <Text value={`status:${activity.linksStatus}`} /><Button title="Refresh links" onPress={activity.retry} /></>;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({ identity: { instanceId: 'identity-list', mountNonce: 'identity-list-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: { executeAction: async () => ({ kind: 'entries', entries: entries.map((entryRef, index) => ({ entryRef,
                    result: { kind: 'complete', links: [{ entryRef, sessionId: index === 0 ? 'stable-session' : `other-${version}`,
                        linkedAtMs: 1, displayPath: entryRef.entryId }], lanes: completeCoverage(entryRef) },
                })) }) },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        await expect(fixture.getByText('stable-session')).resolves.toBeDefined();
        const baseline = firstEntryRenders;
        version = 2;
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Refresh links' })); });
        await act(async () => { await Promise.resolve(); });
        await expect(fixture.getByText('status:ready')).resolves.toBeDefined();
        expect(firstEntryRenders).toBe(baseline);
    });

    it('does not re-read session links when taskProjection changes reference for unrelated entries or when reactivating the same pass', async () => {
        const entryRef = testkitEntryRef();
        const taskEntryRef = testkitEntryRef({ entryId: 'task-99', kindId: 'task' });
        let calls = 0;
        let bumpTaskProjection!: () => void;
        let setSurfaceActive!: (active: boolean) => void;
        let bumpAcquisition!: () => void;
        const sharedScope = {
            values: new Map<string, unknown>(),
            acquire<T>(key: string, create: () => { value: T }) {
                if (!this.values.has(key)) this.values.set(key, create().value);
                return { value: this.values.get(key) as T, release() {} };
            },
        };
        const surface = defineUiSurface(() => {
            const [projectionVersion, setProjectionVersion] = React.useState(0);
            const [active, setActive] = React.useState(true);
            const [acquisition, setAcquisition] = React.useState(1);
            bumpTaskProjection = () => setProjectionVersion(v => v + 1);
            setSurfaceActive = setActive;
            bumpAcquisition = () => setAcquisition(v => v + 1);
            const taskProjection = React.useMemo(() => ({
                sourceInstanceId: 'internal-tasks-instance',
                entries: [{
                    entryRef: taskEntryRef,
                    result: { kind: 'complete' as const, links: [], lanes: completeCoverage(taskEntryRef) },
                }],
            }), [projectionVersion]);
            const activity = useTriageListSessionActivityV1({
                entryRefs: [entryRef],
                acquisition,
                active,
                taskProjection,
            });
            return <Text value={`status:${activity.linksStatus}`} />;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'storm-dedupe-list', mountNonce: 'storm-dedupe-list-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: sharedScope }),
                handlers: {
                    executeAction: async () => {
                        calls += 1;
                        return {
                            kind: 'entries',
                            entries: [{
                                entryRef,
                                result: {
                                    kind: 'complete',
                                    links: [{ entryRef, sessionId: 'sess-1', linkedAtMs: 1, displayPath: 'PR #1' }],
                                    lanes: completeCoverage(entryRef),
                                },
                            }],
                        };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(1);

        // Unrelated taskProjection object-reference churn must NOT re-read GitHub session links.
        await act(async () => { bumpTaskProjection(); });
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(1);

        // Hiding and reactivating the list on the exact same acquisition pass must NOT re-read session links.
        await act(async () => { setSurfaceActive(false); });
        await act(async () => { setSurfaceActive(true); });
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(1);

        // Advancing acquisition (a new list window pass) DOES re-read once.
        await act(async () => { bumpAcquisition(); });
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(2);
    });

    it('uses admitted Task links when detail opens cold and requests selected links only after close', async () => {
        const task = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1') };
        const pr = testkitEntryRef();
        const issue = testkitEntryRef({ kindId: 'issue', entryId: '18' });
        const refs = [task, pr, issue];
        const taskKey = triageEntryRowKey(task);
        const sessionId = 'returned-session';
        const taskProjection: InternalTaskListProjection = { sourceInstanceId: 'internal-tasks-instance', entries: [{
            entryRef: task,
            claim: { version: 1, claimedAt: 1, attemptBinding: { sessionId, runId: 'bound-run' } },
            result: { kind: 'complete', links: [{ entryRef: task, sessionId, linkedAtMs: 1, displayPath: 'Task' }],
                lanes: [{ ...completeCoverage(task)[0]!, sourceInstanceId: 'internal-tasks-instance' }] },
        }] };
        const selectedBatches: string[][] = [];
        let current: ReturnType<typeof useTriageListSessionActivityV1> | undefined;
        let admitProjection!: () => void;
        let closeDetail!: () => void;
        const surface = defineUiSurface(() => {
            const [projection, setProjection] = React.useState<InternalTaskListProjection>();
            const [pauseLinkReads, setPaused] = React.useState(true);
            admitProjection = () => setProjection(taskProjection);
            closeDetail = () => setPaused(false);
            current = useTriageListSessionActivityV1({ entryRefs: refs, acquisition: 1, active: true,
                pauseLinkReads, taskProjection: projection, observeClaimRelease: true });
            return null;
        });
        await act(async () => {
            const fixture = await createPluginUiTestkit({
                identity: { instanceId: 'cold-detail-links', mountNonce: 'cold-detail-links-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface, surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    readSession: () => ({ sessionId, lifecycle: 'active', runtime: 'idle', operational: 'ready',
                        pendingPermissions: [], settled: true,
                        workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } }),
                    executeAction: ({ input }) => {
                        const { entries } = input as { entries: Array<{ entryRef: typeof pr }> };
                        selectedBatches.push(entries.map(({ entryRef }) => entryRef.kindId));
                        return { kind: 'entries', entries: entries.map(({ entryRef }) => ({
                            entryRef, result: { kind: 'complete', links: [], lanes: completeCoverage(entryRef) },
                        })) };
                    },
                },
            });
            mounted.push(fixture);
        });
        expect(selectedBatches).toEqual([]);

        await act(async () => { admitProjection(); });
        expect(current?.linkedSessions.get(taskKey)).toEqual([sessionId]);
        expect(current?.agentStates.get(taskKey)).toHaveLength(1);
        expect(current?.readStoppedTaskWorker(taskKey, undefined)?.sessionId).toBe(sessionId);
        expect(selectedBatches).toEqual([]);

        await act(async () => { closeDetail(); });
        expect(selectedBatches).toEqual([['pull-request', 'issue']]);
        expect(current?.linkedSessions.get(taskKey)).toEqual([sessionId]);
        expect(current?.linksStatus).toBe('ready');
    });

    it('pauses list-level session-link reads while detail is open (pauseLinkReads) while retaining loaded links', async () => {
        const entryRef = testkitEntryRef();
        let calls = 0;
        let setPauseLinkReads!: (paused: boolean) => void;
        let bumpAcquisition!: () => void;
        const surface = defineUiSurface(() => {
            const [pauseLinkReads, setPaused] = React.useState(false);
            const [acquisition, setAcquisition] = React.useState(1);
            setPauseLinkReads = setPaused;
            bumpAcquisition = () => setAcquisition(v => v + 1);
            const activity = useTriageListSessionActivityV1({
                entryRefs: [entryRef],
                acquisition,
                active: true,
                pauseLinkReads,
            });
            return <Text value={`links:${(activity.linkedSessions.get(triageEntryRowKey(entryRef)) ?? []).join(',')}`} />;
        });
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'pause-links-list', mountNonce: 'pause-links-list-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async () => {
                        calls += 1;
                        return {
                            kind: 'entries',
                            entries: [{
                                entryRef,
                                result: {
                                    kind: 'complete',
                                    links: [{ entryRef, sessionId: 'sess-54', linkedAtMs: 1, displayPath: 'PR #54' }],
                                    lanes: completeCoverage(entryRef),
                                },
                            }],
                        };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(1);
        await expect(fixture.getByText('links:sess-54')).resolves.toBeDefined();

        // Clicking an entry opens detail (pauseLinkReads = true): advancing acquisition must NOT fire list link reads,
        // and already-loaded links must stay visible.
        await act(async () => { setPauseLinkReads(true); });
        await act(async () => { bumpAcquisition(); });
        await act(async () => { await Promise.resolve(); });
        expect(calls).toBe(1);
        await expect(fixture.getByText('links:sess-54')).resolves.toBeDefined();

        await act(async () => { setPauseLinkReads(false); });
        expect(calls).toBe(2);
    });

    it('reuses already-completed and in-flight per-entry session links when additional source rows arrive in the same pass', async () => {
        const pr1 = testkitEntryRef({ entryId: 'pr-1' });
        const pr2 = testkitEntryRef({ entryId: 'pr-2' });
        const issue3 = testkitEntryRef({ entryId: 'issue-3' });
        const requestedEntryIds: string[][] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
        let setEntries!: (next: readonly TriageEntryRefV1[]) => void;

        const surface = defineUiSurface(() => {
            const [entries, updateEntries] = React.useState<readonly TriageEntryRefV1[]>([pr1, pr2]);
            setEntries = updateEntries;
            const activity = useTriageListSessionActivityV1({
                entryRefs: entries,
                acquisition: 1,
                active: true,
            });
            return <Text value={`pr1:${(activity.linkedSessions.get(triageEntryRowKey(pr1)) ?? []).join(',')}|issue3:${(activity.linkedSessions.get(triageEntryRowKey(issue3)) ?? []).join(',')}`} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'per-entry-reuse', mountNonce: 'per-entry-reuse-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async (request) => {
                        const input = request.input as { entries: readonly { entryRef: TriageEntryRefV1 }[] };
                        const ids = input.entries.map((entry) => entry.entryRef.entryId);
                        requestedEntryIds.push(ids);
                        if (requestedEntryIds.length === 1) await firstGate;
                        return {
                            kind: 'entries',
                            entries: input.entries.map(({ entryRef }) => ({
                                entryRef,
                                result: {
                                    kind: 'complete',
                                    links: [{ entryRef, sessionId: `sess-${entryRef.entryId}`, linkedAtMs: 1, displayPath: entryRef.entryId }],
                                    lanes: completeCoverage(entryRef),
                                },
                            })),
                        };
                    },
                },
            });
        });
        mounted.push(fixture);

        // First wave starts for [pr-1, pr-2] while in flight.
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2']]);

        // Second source settles in the SAME pass (acquisition = 1), adding issue-3 while Wave 1 is still in flight.
        await act(async () => { setEntries([pr1, pr2, issue3]); });
        await act(async () => { await Promise.resolve(); });

        // Must NOT re-request pr-1 or pr-2; only issue-3 is newly fetched.
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2'], ['issue-3']]);

        await act(async () => { releaseFirst(); await Promise.resolve(); });
        await expect(fixture.getByText('pr1:sess-pr-1|issue3:sess-issue-3')).resolves.toBeDefined();
    });

    it('does not re-read unchanged source session links when an unrelated source advances global passes (Cut 71 Wave 2)', async () => {
        const pr1 = testkitEntryRef({ entryId: 'pr-1' });
        const pr2 = testkitEntryRef({ entryId: 'pr-2' });
        const err3 = testkitEntryRef({ entryId: 'err-3' });
        const requestedEntryIds: string[][] = [];
        let releaseWave1!: () => void;
        const wave1Gate = new Promise<void>((resolve) => { releaseWave1 = resolve; });
        let updateState!: (next: Readonly<{
            entries: readonly TriageEntryRefV1[];
            acquisition: number;
            sourceAcquisitions: Readonly<Partial<Record<string, number>>>;
        }>) => void;

        const sourceInstanceIds = new Map<string, string>([
            [triageEntryRowKey(pr1), 'github-conn-1'],
            [triageEntryRowKey(pr2), 'github-conn-1'],
            [triageEntryRowKey(err3), 'telemetry-conn-1'],
        ]);

        const surface = defineUiSurface(() => {
            const [state, setState] = React.useState<Readonly<{
                entries: readonly TriageEntryRefV1[];
                acquisition: number;
                sourceAcquisitions: Readonly<Partial<Record<string, number>>>;
            }>>({
                entries: [pr1, pr2],
                acquisition: 1,
                sourceAcquisitions: { 'github-conn-1': 1 },
            });
            updateState = setState;
            const activity = useTriageListSessionActivityV1({
                entryRefs: state.entries,
                sourceInstanceIds,
                acquisition: state.acquisition,
                sourceAcquisitions: state.sourceAcquisitions,
                active: true,
            });
            return <Text value={`pr1:${(activity.linkedSessions.get(triageEntryRowKey(pr1)) ?? []).join(',')}|err3:${(activity.linkedSessions.get(triageEntryRowKey(err3)) ?? []).join(',')}`} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'per-source-pass-reuse', mountNonce: 'per-source-pass-reuse-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async (request) => {
                        const input = request.input as { entries: readonly { entryRef: TriageEntryRefV1 }[] };
                        const ids = input.entries.map((entry) => entry.entryRef.entryId);
                        requestedEntryIds.push(ids);
                        if (requestedEntryIds.length === 1) await wave1Gate;
                        return {
                            kind: 'entries',
                            entries: input.entries.map(({ entryRef }) => ({
                                entryRef,
                                result: {
                                    kind: 'complete',
                                    links: [{ entryRef, sessionId: `sess-${entryRef.entryId}`, linkedAtMs: 1, displayPath: entryRef.entryId }],
                                    lanes: completeCoverage(entryRef),
                                },
                            })),
                        };
                    },
                },
            });
        });
        mounted.push(fixture);

        // Pass 1: GitHub settles, starting Wave 1 for [pr-1, pr-2] (still in flight).
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2']]);

        // Pass 2 (deferred machine recovery): telemetry settles, advancing global acquisition 1 -> 2
        // while github-conn-1 stays on pass 1. Must join in-flight pr-1/pr-2 and ONLY fetch err-3!
        await act(async () => {
            updateState({
                entries: [pr1, pr2, err3],
                acquisition: 2,
                sourceAcquisitions: { 'github-conn-1': 1, 'telemetry-conn-1': 2 },
            });
        });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2'], ['err-3']]);

        // Finish Wave 1; all links are now populated.
        await act(async () => { releaseWave1(); await Promise.resolve(); });
        await expect(fixture.getByText('pr1:sess-pr-1|err3:sess-err-3')).resolves.toBeDefined();

        // Pass 3: telemetry refreshes again (2 -> 3) while github-conn-1 stays on pass 1.
        // pr-1 and pr-2 must be served from completed cache; ONLY err-3 re-reads.
        await act(async () => {
            updateState({
                entries: [pr1, pr2, err3],
                acquisition: 3,
                sourceAcquisitions: { 'github-conn-1': 1, 'telemetry-conn-1': 3 },
            });
        });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2'], ['err-3'], ['err-3']]);

        // Pass 4: explicit manual refresh rescans github-conn-1 (1 -> 4).
        // Now pr-1 and pr-2 MUST re-read once while err-3 stays cached on pass 3.
        await act(async () => {
            updateState({
                entries: [pr1, pr2, err3],
                acquisition: 4,
                sourceAcquisitions: { 'github-conn-1': 4, 'telemetry-conn-1': 3 },
            });
        });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2'], ['err-3'], ['err-3'], ['pr-1', 'pr-2']]);
    });

    it('does not re-dispatch session link reads when narrowing entryRefs in the same pass even after incomplete/failed entry results (Cut 89b)', async () => {
        const pr1 = testkitEntryRef({ entryId: 'pr-1' });
        const pr2 = testkitEntryRef({ entryId: 'pr-2' });
        const pr3 = testkitEntryRef({ entryId: 'pr-3' });
        const requestedEntryIds: string[][] = [];
        let throwBatch = false;
        let current: ReturnType<typeof useTriageListSessionActivityV1> | undefined;
        let updateState!: (next: Readonly<{ entries: readonly TriageEntryRefV1[]; acquisition: number }>) => void;

        const surface = defineUiSurface(() => {
            const [state, setState] = React.useState<Readonly<{ entries: readonly TriageEntryRefV1[]; acquisition: number }>>({
                entries: [pr1, pr2, pr3],
                acquisition: 1,
            });
            updateState = setState;
            current = useTriageListSessionActivityV1({
                entryRefs: state.entries,
                acquisition: state.acquisition,
                active: true,
            });
            return <Text value={`status:${current.linksStatus}|pr1:${(current.linkedSessions.get(triageEntryRowKey(pr1)) ?? []).join(',')}`} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'narrowing-no-refetch', mountNonce: 'narrowing-no-refetch-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async (request) => {
                        const input = request.input as { entries: readonly { entryRef: TriageEntryRefV1 }[] };
                        requestedEntryIds.push(input.entries.map((entry) => entry.entryRef.entryId));
                        if (throwBatch) throw new PluginError({ code: 'unavailable', retryable: true });
                        return {
                            kind: 'entries',
                            entries: input.entries.map(({ entryRef }) => ({
                                entryRef,
                                result: entryRef.entryId === 'pr-2'
                                    ? {
                                        kind: 'failed',
                                        links: [],
                                        lanes: [{ ...completeCoverage(entryRef)[0]!, health: { kind: 'unavailable' } }],
                                    }
                                    : {
                                        kind: 'complete',
                                        links: entryRef.entryId === 'pr-1'
                                            ? [{ entryRef, sessionId: 'sess-pr-1', linkedAtMs: 1, displayPath: 'PR #1' }]
                                            : [],
                                        lanes: completeCoverage(entryRef),
                                    },
                            })),
                        };
                    },
                },
            });
        });
        mounted.push(fixture);

        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3']]);
        expect(current?.linksStatus).toBe('unavailable');
        expect(current?.linkedSessions.get(triageEntryRowKey(pr1))).toEqual(['sess-pr-1']);

        // Narrowing search to [pr1, pr2] within the same acquisition pass must fire 0 extra action calls.
        await act(async () => { updateState({ entries: [pr1, pr2], acquisition: 1 }); });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3']]);
        expect(current?.linksStatus).toBe('unavailable');
        expect(current?.linkedSessions.get(triageEntryRowKey(pr1))).toEqual(['sess-pr-1']);

        // Narrowing further to only the failed entry [pr2] must still fire 0 extra action calls.
        await act(async () => { updateState({ entries: [pr2], acquisition: 1 }); });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3']]);
        expect(current?.linksStatus).toBe('unavailable');

        // Narrowing to only the complete entry [pr1] must fire 0 extra action calls and settle ready.
        await act(async () => { updateState({ entries: [pr1], acquisition: 1 }); });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3']]);
        expect(current?.linksStatus).toBe('ready');
        expect(current?.linkedSessions.get(triageEntryRowKey(pr1))).toEqual(['sess-pr-1']);

        // Explicit acquisition pass advance DOES re-read once; if that batch throws, narrowing must still fire 0 extra calls.
        throwBatch = true;
        await act(async () => { updateState({ entries: [pr1, pr2], acquisition: 2 }); });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3'], ['pr-1', 'pr-2']]);

        await act(async () => { updateState({ entries: [pr1], acquisition: 2 }); });
        await act(async () => { await Promise.resolve(); });
        expect(requestedEntryIds).toEqual([['pr-1', 'pr-2', 'pr-3'], ['pr-1', 'pr-2']]);
    });
});
