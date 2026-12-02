import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { subscribeVisibleWorkflowRunListInvalidation } from './workflowRunListInvalidation';

function buildLifetime(params: Readonly<{
    serverId?: string;
    current?: boolean;
}> = {}): ActiveServerAccountScopeLifetime {
    const serverId = params.serverId ?? 'server-a';
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://workflow-invalidation.test', generation: 1 });
    storage.setState({ profileScope: { serverId, accountId: 'account-a' } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected a real applied Account lifetime');
    if (params.current === false) retireActiveServerAccountScopeLifetime();
    return lifetime;
}

let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(() => {
    previous = storage.getState(); applied = getAppliedActiveServerSnapshot(); available = isAppliedActiveServerRuntimeAvailable();
});
afterEach(() => {
    retireActiveServerAccountScopeLifetime(); storage.setState(previous); publishAppliedActiveServerSnapshot(applied, available);
});

describe('subscribeVisibleWorkflowRunListInvalidation', () => {
    it.each([{ runId: 'run-a' }, { runIds: ['run-a'] }])('refreshes demanded source grants and Team membership even when other Runs were already materialized (%#)', selection => {
        const invalidate = vi.fn();
        const sources = { sourceArtifactIds: () => ['source-a'] };
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({ lifetime: buildLifetime(), ...selection, ...sources,
            ...('runId' in selection ? { sourceArtifactId: 'source-a' } : {}), isVisibleWindowLoaded: () => true, invalidate });
        try {
            // Both exact selections observe their demanded source, never other Artifacts.
            publishHomeAccountChange('server-a', ['source-b'], { changeKinds: ['artifact'] });
            publishHomeAccountChange('server-a', ['workflow-run:run-b'], { changeKinds: ['account'] });
            expect(invalidate).not.toHaveBeenCalled();
            publishHomeAccountChange('server-a', ['source-a'], { changeKinds: ['artifact'], workflowRunsMaterialized: true });
            publishHomeAccountChange('server-a', ['teams'], { changeKinds: ['account'], workflowRunsMaterialized: true });
            expect(invalidate.mock.calls).toEqual([[{ summaryCurrent: false, sourceArtifactIds: ['source-a'] }], [{ summaryCurrent: false }]]);
        } finally { unsubscribe(); }
    });
    it('uses Account Automation changes for the Automation attention window only', () => {
        const invalidate = vi.fn();
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(), source: 'automation',
            isVisibleWindowLoaded: () => true, invalidate,
        });
        publishHomeAccountChange('server-a', ['workflow-run:run-a']);
        publishHomeAccountChange('server-b', ['automation:definition-a']);
        expect(invalidate).not.toHaveBeenCalled();
        publishHomeAccountChange('server-a', ['automation:definition-a']);
        expect(invalidate).toHaveBeenCalledTimes(1);
        unsubscribe();
    });
    it('refreshes demanded Run detail on a scoped wake without relying on a parent revision', () => {
        const invalidate = vi.fn();
        let demanded = true;
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(),
            runId: 'run-a',
            isVisibleWindowLoaded: () => demanded,
            invalidate,
        });

        publishHomeAccountChange('server-a', ['workflow-run:run-b']);
        publishHomeAccountChange('server-b', ['workflow-run:run-a']);
        expect(invalidate).not.toHaveBeenCalled();
        publishHomeAccountChange('server-a', ['workflow-run:run-a']);
        publishHomeAccountChange('server-a');
        expect(invalidate).toHaveBeenCalledTimes(2);
        demanded = false;
        publishHomeAccountChange('server-a', ['workflow-run:run-a']);
        expect(invalidate).toHaveBeenCalledTimes(2);
        unsubscribe();
        publishHomeAccountChange('server-a', ['workflow-run:run-a']);
        expect(invalidate).toHaveBeenCalledTimes(2);
    });

    it('invalidates a loaded visible window for an exact workflow Run change', () => {
        const invalidate = vi.fn();
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(),
            isVisibleWindowLoaded: () => true,
            invalidate,
        });

        publishHomeAccountChange('server-a', ['workflow-run:run-a']);

        expect(invalidate).toHaveBeenCalledTimes(1);
        unsubscribe();
    });

    it('ignores unrelated, unloaded, and retired Account wakes', () => {
        const invalidate = vi.fn();
        const retired = buildLifetime({ current: false });
        const current = buildLifetime();
        const subscriptions = [
            subscribeVisibleWorkflowRunListInvalidation({
                lifetime: current,
                isVisibleWindowLoaded: () => true,
                invalidate,
            }),
            subscribeVisibleWorkflowRunListInvalidation({
                lifetime: current,
                isVisibleWindowLoaded: () => false,
                invalidate,
            }),
            subscribeVisibleWorkflowRunListInvalidation({
                lifetime: retired,
                isVisibleWindowLoaded: () => true,
                invalidate,
            }),
        ];

        publishHomeAccountChange('server-a', ['self']);
        publishHomeAccountChange('server-b', ['workflow-run:run-a']);
        publishHomeAccountChange('server-a', ['workflow-run:run-a']);

        expect(invalidate).toHaveBeenCalledTimes(1);
        subscriptions.forEach((unsubscribe) => unsubscribe());
    });

    it('a primary-Home reconnect does not re-read a loaded window: the catch-up publishes the Runs that changed while away', () => {
        const invalidate = vi.fn();
        let readNotCurrent = false;
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(), isVisibleWindowLoaded: () => true, readNotCurrent: () => readNotCurrent, invalidate });
        try {
            publishHomeAccountChange('server-a', undefined, { source: 'connected', changesCatchUp: true });
            expect(invalidate).toHaveBeenCalledTimes(0);
            // The catch-up's exact Run publication still refreshes that Run.
            publishHomeAccountChange('server-a', ['workflow-run:run-a']);
            expect(invalidate.mock.calls).toEqual([[{ summaryCurrent: false, runIds: ['run-a'] }]]);
            // A window whose last read failed retries on the reconnect.
            readNotCurrent = true;
            publishHomeAccountChange('server-a', undefined, { source: 'connected', changesCatchUp: true });
            expect(invalidate).toHaveBeenCalledTimes(2);
        } finally { unsubscribe(); }
    });

    it('a reader without read state still re-reads on a primary-Home reconnect', () => {
        const invalidate = vi.fn();
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(), runId: 'run-a', isVisibleWindowLoaded: () => true, invalidate });
        try {
            publishHomeAccountChange('server-a', undefined, { source: 'connected', changesCatchUp: true });
            expect(invalidate).toHaveBeenCalledTimes(1);
        } finally { unsubscribe(); }
    });

    it('conservatively invalidates a loaded visible window for a content-free wake', () => {
        const invalidate = vi.fn();
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(),
            isVisibleWindowLoaded: () => true,
            invalidate,
        });

        publishHomeAccountChange('server-a');

        expect(invalidate).toHaveBeenCalledTimes(1);
        unsubscribe();
    });

    it('waits for the classified feed page on focused Artifact socket pushes so deployment Artifacts issue 0 invalidations while real workflow/grant/run changes still issue 1', () => {
        const invalidate = vi.fn();
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: buildLifetime(),
            discoverSourceArtifacts: true,
            sourceArtifactIds: () => ['wf-def-demanded'],
            isVisibleWindowLoaded: () => true,
            invalidate,
        });
        try {
            // 15 focused-Home deployment Artifact socket pushes + classified feed pages -> 0 invalidations.
            for (let i = 0; i < 15; i += 1) {
                const artifactId = `cmx5e1305048kyxmc8ownh${String(i).padStart(2, '0')}`;
                publishHomeAccountChange('server-a', [artifactId], {
                    source: 'socket',
                    changesCatchUp: true,
                    changeKinds: ['artifact'],
                });
                publishHomeAccountChange('server-a', [artifactId], {
                    feedPageConsumed: true,
                    changeKinds: ['artifact'],
                    artifactKinds: [i % 2 === 0 ? 'v1:other:deployment-receipt.v1' : 'v1:other:deployment-environment.v1'],
                });
            }
            expect(invalidate).toHaveBeenCalledTimes(0);

            // Real workflow-definition Artifact (socket push + classified feed page) -> 1 invalidation (not 2).
            publishHomeAccountChange('server-a', ['wf-def-1'], {
                source: 'socket',
                changesCatchUp: true,
                changeKinds: ['artifact'],
            });
            publishHomeAccountChange('server-a', ['wf-def-1'], {
                feedPageConsumed: true,
                changeKinds: ['artifact'],
                artifactKinds: ['v1:other:workflow-definition.v1'],
            });
            expect(invalidate).toHaveBeenCalledTimes(1);
            expect(invalidate).toHaveBeenLastCalledWith({ summaryCurrent: false, sourceArtifactIds: ['wf-def-1'] });

            // Newly granted/unknown-kind Artifact on classified feed page -> 1 invalidation.
            publishHomeAccountChange('server-a', ['wf-def-shared'], {
                feedPageConsumed: true,
                changeKinds: ['artifact'],
            });
            expect(invalidate).toHaveBeenCalledTimes(2);
            expect(invalidate).toHaveBeenLastCalledWith({ summaryCurrent: false, sourceArtifactIds: ['wf-def-shared'] });

            // Demanded source grant/update on focused Home (socket push + feed page) -> 1 invalidation (not 2).
            publishHomeAccountChange('server-a', ['wf-def-demanded'], {
                source: 'socket',
                changesCatchUp: true,
                changeKinds: ['artifact'],
            });
            publishHomeAccountChange('server-a', ['wf-def-demanded'], {
                feedPageConsumed: true,
                changeKinds: ['artifact'],
                artifactKinds: ['v1:other:workflow-definition.v1'],
            });
            expect(invalidate).toHaveBeenCalledTimes(3);
            expect(invalidate).toHaveBeenLastCalledWith({ summaryCurrent: false, sourceArtifactIds: ['wf-def-demanded'] });

            // Real workflow Run change -> 1 invalidation.
            publishHomeAccountChange('server-a', ['workflow-run:run-1'], {
                feedPageConsumed: true,
                changeKinds: ['account'],
            });
            expect(invalidate).toHaveBeenCalledTimes(4);
            expect(invalidate).toHaveBeenLastCalledWith({ summaryCurrent: false, runIds: ['run-1'] });

            // Non-catch-up socket Artifact push (no changesCatchUp) still invalidates conservatively.
            publishHomeAccountChange('server-a', ['wf-def-secondary'], {
                source: 'socket',
                changeKinds: ['artifact'],
            });
            expect(invalidate).toHaveBeenCalledTimes(5);
            expect(invalidate).toHaveBeenLastCalledWith({ summaryCurrent: false, sourceArtifactIds: ['wf-def-secondary'] });
        } finally {
            unsubscribe();
        }
    });
});
