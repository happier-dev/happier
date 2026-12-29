import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { formatExecutionRunTranscriptCallId, SIDE_QUESTION_TRANSCRIPT_META_KEY } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { evaluateAgentSessionCompactionCapability } from '@happier-dev/agents';

import { renderHook } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { storage } from '@/sync/domains/state/storage';
import { useSessionComposerSuggestions } from './useSessionComposerSuggestions';
import { resolveSessionComposerSuggestions } from './sessionComposerSuggestions';

it('offers the Session Home’s saved slash commands and Side Question while another Home is focused', async () => {
    const specs = [
        { key: 'addressed', serverUrl: 'https://composer-remote.example.test', accountId: 'remote-account' },
        { key: 'focused', serverUrl: 'https://composer-focused.example.test', accountId: 'focused-account' },
    ] as const;
    const catalogs = new Map<string, ReturnType<typeof createPromptLibraryCatalogBoundary>>(specs.map(spec => [spec.key, createPromptLibraryCatalogBoundary({ records: [{
        key: 'invocations', value: { v: 1, entries: [{
            id: spec.key, token: '/saved-qa-check', title: spec.key,
            target: { kind: 'doc', artifactId: `${spec.key}-prompt` },
            behavior: 'insert', allowArgs: false, availableIn: 'global',
        }] },
    }] })] as const));
    const homes = await serveAccountHomes({
        homes: specs,
        route: async request => await catalogs.get(request.home)?.handle(request.path, { method: request.method }) ?? undefined,
    });
    onTestFinished(() => homes.dispose());

    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const addressedAccount = await captureLazyActionAccountContext(homes.homes.addressed.id);
    const focusedAccount = await captureLazyActionAccountContext(homes.homes.focused.id);
    onTestFinished(() => { addressedAccount.dispose(); focusedAccount.dispose(); });
    const addressed = addressedAccount.accountLifetime;
    const focused = focusedAccount.accountLifetime;
    expect(getActiveServerAccountScope()).toEqual(focused.scope);

    const sessionId = 'slash-source-session';
    storage.getState().applyMessages(sessionId, specs.map((spec, i) => ({
        id: spec.key, localId: null, seq: i + 1, createdAt: i + 2, role: 'agent' as const,
        content: [{ type: 'text' as const, text: spec.key, uuid: spec.key, parentUUID: null }],
        isSidechain: true, sidechainId: formatExecutionRunTranscriptCallId('side_question', spec.key),
        meta: { [SIDE_QUESTION_TRANSCRIPT_META_KEY]: {
            runId: spec.key, askerAccountId: spec.accountId, startedAtMs: i + 1, question: spec.key,
        } },
    })));
    const actionController = { listSlashCommands: () => [] };
    const hook = await renderHook(({ accountLifetime }) => useSessionComposerSuggestions({
        sessionId, accountLifetime, kinds: ['slashCommand'], compaction: null,
        composerReferenceHost: null, actionController, skillSource: null,
    }), { initialProps: { accountLifetime: addressed } });
    onTestFinished(() => hook.unmount());
    const query = (value: string) => hook.getCurrent()['/'](value, new AbortController().signal, () => {});

    expect((await query('/saved-qa-check')).flatMap(row => row.promptInvocation ?? [])).toEqual([
        expect.objectContaining({ invocationId: 'addressed', targetServerId: addressed.scope.serverId }),
    ]);
    expect((await query('/btw')).flatMap(row => row.sideQuestionRecall ?? [])).toEqual([
        { scope: addressed.scope, sessionId },
    ]);
    await hook.rerender({ accountLifetime: focused });
    expect((await query('/saved-qa-check')).flatMap(row => row.promptInvocation ?? [])).toEqual([
        expect.objectContaining({ invocationId: 'focused', targetServerId: focused.scope.serverId }),
    ]);
    expect((await query('/btw')).flatMap(row => row.sideQuestionRecall ?? [])).toEqual([
        { scope: focused.scope, sessionId },
    ]);
});

describe('Session composer manual compaction suggestions', () => {
    afterEach(() => storage.setState({ sessions: {} }));

    it('reads only the live publication at query time for sibling composers without a descriptor input', async () => {
        const query = () => resolveSessionComposerSuggestions('s1', '/compact', {
            kinds: ['slashCommand'], signal: new AbortController().signal,
        });
        const publish = (metadata: unknown) => {
            // Storage boundary fixture supplies only the metadata this owner reads.
            storage.setState({ sessions: { s1: { metadata } } } as any);
        };
        publish({ flavor: 'claude', agentRuntimeCapabilitiesV1: { sessionCapabilities: {
            compaction: { events: true, manual: true },
        } } });
        expect((await query()).filter(row => row.text === '/compact')).toHaveLength(1);
        // A descriptor is declaration evidence only: what the opened runtime published still wins.
        expect((await resolveSessionComposerSuggestions('s1', '/compact', {
            kinds: ['slashCommand'], signal: new AbortController().signal, compaction: null,
        })).filter(row => row.text === '/compact')).toHaveLength(1);
        // An opened runtime that publishes no compaction overrules what its Agent declares.
        publish({ flavor: 'claude', agentRuntimeCapabilitiesV1: { sessionCapabilities: {} } });
        expect((await query()).some(row => row.text === '/compact')).toBe(false);
        publish({ slashCommands: ['compact'] });
        expect((await query()).filter(row => row.text === '/compact')).toHaveLength(1);
    });

    it('updates the real slash results with the opened runtime publication and preserves Agent commands', async () => {
        storage.setState({ sessions: {} });
        const actionController = { listSlashCommands: () => [] };
        const readCompaction = (metadata: unknown) => evaluateAgentSessionCompactionCapability({
            agentId: 'claude', metadata, declaredCapability: null,
        });
        const options = {
            sessionId: 's1', accountLifetime: null, kinds: ['slashCommand'] as const,
            composerReferenceHost: null, actionController, skillSource: null,
        };
        const hook = await renderHook(({ metadata }: { metadata: unknown }) => useSessionComposerSuggestions({
            ...options, compaction: readCompaction(metadata),
        }), { initialProps: { metadata: null as unknown } });
        try {
            const query = () => hook.getCurrent()['/']('/compact', new AbortController().signal, () => {});
            expect((await query()).some(row => row.text === '/compact')).toBe(false);
            await hook.rerender({ metadata: { agentRuntimeCapabilitiesV1: { sessionCapabilities: {
                compaction: { events: true, manual: true },
            } } } });
            expect((await query()).filter(row => row.text === '/compact')).toHaveLength(1);
            await hook.rerender({ metadata: { agentRuntimeCapabilitiesV1: { sessionCapabilities: {} } } });
            expect((await query()).some(row => row.text === '/compact')).toBe(false);
            // Storage boundary fixture supplies only the metadata this owner reads.
            storage.setState({ sessions: { s1: { metadata: { slashCommands: ['compact'] } } } } as any);
            expect((await query()).filter(row => row.text === '/compact')).toHaveLength(1);
        } finally {
            await hook.unmount();
        }
    });
});
