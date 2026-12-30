/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { renderScreen, act, standardCleanup } from '@/dev/testkit';
import { acquireScmFileViewedSource } from './fileViewedSources';
import { useScmFileViewedFile } from '@/components/sessions/files/comparison/useScmFileViewedState';
import { useScmFileViewedFile as usePluginFileViewed } from '@happier-dev/plugin-ui/hostApi';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { encodeGithubTriageConfiguration } from '../../../../../../packages/plugins/scm-github/src/triage/configuration.js';
import { readGithubFileViewed, setGithubFileViewed } from '../../../../../../packages/plugins/scm-github/src/triage/fileViewed.js';
import { buildGithubCollisionScope } from '../../../../../../packages/plugins/scm-github/src/triage/identity.js';
import { buildGithubPullRequestComparisonSourceV1 } from '../../../../../../packages/plugins/scm-github/src/triage/mapping/protocol.js';
import { createStubGithubTransport, readRecordedJsonBody } from '../../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support.js';
import { GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_REPOSITORY, GITHUB_FIXTURE_REPOSITORY_ID } from '../../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses.js';

afterEach(standardCleanup);
const actions = {
    read: { action: { pluginId: 'example.forge', localId: 'read-viewed' }, input: { pr: '17' } },
    set: { action: { pluginId: 'example.forge', localId: 'set-viewed' }, input: { pr: '17' } },
};

it('shares one PR map and read between core and plugin consumers, including a later mount', async () => {
    let reads = 0;
    const execute: Parameters<typeof acquireScmFileViewedSource>[0]['execute'] = async invocation => {
        if (invocation.action.localId === actions.read.action.localId) {
            reads++;
            return { kind: 'ready', headOid: 'head', files: [
                { path: 'a.ts', state: 'unviewed' }, { path: 'b.ts', state: 'viewed' },
            ] };
        }
        return { kind: 'ready', path: 'a.ts', state: 'viewed' };
    };
    const params = { actions, execute, scopeKey: 'account-a', isCurrent: () => true };
    const coreLease = acquireScmFileViewedSource(params);
    const core = coreLease.source;
    coreLease.setActive(true);
    await core.refresh();
    const pluginLease = acquireScmFileViewedSource(params);
    const plugin = pluginLease.source;
    pluginLease.setActive(true);
    expect(reads).toBe(1);
    expect(plugin).toBe(core);
    let coreState: unknown;
    let pluginState: unknown;
    function Core() { coreState = useScmFileViewedFile(core, 'a.ts'); return null; }
    let unrelatedRenders = 0;
    function Plugin() { pluginState = usePluginFileViewed(plugin, 'a.ts'); return null; }
    function Unrelated() { usePluginFileViewed(plugin, 'b.ts'); unrelatedRenders++; return null; }
    await renderScreen(<><Core /><Plugin /><Unrelated /></>);
    const initialUnrelatedRenders = unrelatedRenders;
    const unchanged = core.getFile('b.ts');
    await act(async () => { await plugin.setViewed('a.ts', true); });
    expect(coreState).toBe(pluginState);
    expect(coreState).toMatchObject({ state: 'viewed' });
    expect(core.getFile('b.ts')).toBe(unchanged);
    expect(unrelatedRenders).toBe(initialUnrelatedRenders);
    expect(reads).toBe(1);
    coreLease.release();
    expect(plugin.getFile('a.ts').state).toBe('viewed');
    pluginLease.release();
    expect(plugin.getFile('a.ts').state).toBeNull();
});

it('keeps a held read for the remaining surface, cancels empty demand, and isolates Accounts', async () => {
    let finish!: (value: unknown) => void;
    let signal!: AbortSignal;
    let reads = 0;
    const params = { actions, scopeKey: 'held-account', isCurrent: () => true,
        execute: async (_: unknown, requestSignal: AbortSignal) => {
            reads++; signal = requestSignal;
            return new Promise(resolve => { finish = resolve; });
        } };
    const core = acquireScmFileViewedSource(params);
    const plugin = acquireScmFileViewedSource(params);
    try {
        core.setActive(true); plugin.setActive(true);
        const reading = plugin.source.refresh();
        core.release();
        expect(signal.aborted).toBe(false);
        finish({ kind: 'ready', headOid: 'head', files: [{ path: 'a.ts', state: 'viewed' }] });
        await reading;
        expect(plugin.source.getFile('a.ts').state).toBe('viewed');
        const other = acquireScmFileViewedSource({ ...params, scopeKey: 'other-account' });
        expect(other.source).not.toBe(plugin.source);
        expect(other.source.getFile('a.ts').state).toBeNull();
        other.release();
        plugin.setActive(false);
        expect(plugin.source.getFile('a.ts').state).toBe('viewed');
        plugin.setActive(true);
        const resumed = plugin.source.refresh();
        expect(reads).toBe(2);
        expect(signal.aborted).toBe(false);
        plugin.setActive(false);
        expect(signal.aborted).toBe(true);
        finish({ kind: 'ready', headOid: 'head', files: [{ path: 'a.ts', state: 'unviewed' }] });
        await resumed;
        expect(plugin.source.getFile('a.ts').state).toBe('viewed');
    } finally { core.release(); plugin.release(); }
});

it('refreshes the shared map when a newly opened capture names a newer head', async () => {
    let headOid = 'old-head';
    let reads = 0;
    const comparisonAt = (head: string) => ScmComparisonSchema.parse({ id: head,
        source: { kind: 'pullRequest', locator: { providerId: 'example.forge', repository: 'example/repo', number: 17,
            fileViewedActions: actions } }, repository: { rootPath: '/repo' }, endpoints: { after: head }, freshness: 'current',
        inventory: { state: 'complete', reasons: [], files: [] } });
    const params = { actions, scopeKey: 'new-head-account', isCurrent: () => true,
        execute: async () => { reads++; return { kind: 'ready', headOid, files: [{ path: 'a.ts', state: 'unviewed' }] }; } };
    const oldRequest = { ...params, comparison: comparisonAt(headOid) };
    const core = acquireScmFileViewedSource(oldRequest);
    let plugin: ReturnType<typeof acquireScmFileViewedSource> | undefined;
    try {
        core.setActive(true);
        await core.source.refresh();
        headOid = 'new-head';
        const newRequest = { ...params, comparison: comparisonAt(headOid) };
        plugin = acquireScmFileViewedSource(newRequest);
        plugin.setActive(true);
        expect(plugin.source).toBe(core.source);
        expect(reads).toBe(2);
        await plugin.source.refresh();
        expect(plugin.source.getSnapshot().headOid).toBe('new-head');
    } finally { plugin?.release(); core.release(); }
});

it('loads only new Viewed pages and starts from the beginning for a new head or Account', async () => {
    const repository = `${GITHUB_FIXTURE_OWNER}/${GITHUB_FIXTURE_REPOSITORY}`.toLowerCase();
    const baseSha = 'a'.repeat(40);
    let headOid = 'b'.repeat(40);
    const instance = createTriageSourceV1Fixture().configuredInstance;
    const comparisonSource = buildGithubPullRequestComparisonSourceV1({
        instance: { ...instance, instance: { ...instance.instance, source: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' } },
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
                account: { service: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' }, accountId: 'account-under-test' } },
            localInstanceKey: 'github.com',
            configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: repository } })! },
        },
        localRef: { kindId: 'pull-request', entryId: '1284', collisionScope: buildGithubCollisionScope(GITHUB_FIXTURE_REPOSITORY_ID)! },
        routingToken: repository, revision: { baseSha, headSha: headOid },
    });
    if (!comparisonSource) throw new Error('Expected GitHub comparison source');

    const cursors: (string | null)[] = [];
    let requestSecondPage!: () => void;
    const secondPageStarted = new Promise<void>(resolve => { requestSecondPage = resolve; });
    let finishSecondPage!: () => void;
    const secondPageHeld = new Promise<void>(resolve => { finishSecondPage = resolve; });
    const stub = createStubGithubTransport({ async respond(request) {
        if (!new URL(request.url).pathname.endsWith('/graphql')) return undefined;
        const { query, variables } = readRecordedJsonBody(request) as { query: string; variables: { cursor: string | null } };
        if (query.startsWith('query GithubFileViewedTarget')) {
            return { status: 200, body: { data: { repository: { pullRequest: { id: 'test-pr' } } } } };
        }
        if (query.startsWith('mutation GithubMarkFileViewed')) {
            return { status: 200, body: { data: { markFileAsViewed: { pullRequest: { id: 'test-pr' } } } } };
        }
        cursors.push(variables.cursor);
        if (variables.cursor === '100') {
            requestSecondPage();
            await secondPageHeld;
        }
        const offset = Number(variables.cursor ?? 0);
        const nodes = Array.from({ length: 100 }, (_, index) => ({
            path: `file-${offset + index}.ts`, viewerViewedState: offset === 100 ? 'VIEWED' : 'UNVIEWED',
        }));
        return { status: 200, body: { data: { repository: { pullRequest: { headRefOid: headOid,
            files: { nodes, pageInfo: { hasNextPage: offset === 0, endCursor: offset === 0 ? '100' : null } },
        } } } } };
    } });
    let limit = 100;
    const { fileViewedActions } = comparisonSource.locator;
    const params = { actions: fileViewedActions, getReadLimit: () => limit, isCurrent: () => true,
        execute: (invocation: Parameters<Parameters<typeof acquireScmFileViewedSource>[0]['execute']>[0]) => invocation.action.localId === fileViewedActions.read.action.localId
            ? readGithubFileViewed(invocation.input, stub.context) : setGithubFileViewed(invocation.input, stub.context),
    };
    const first = acquireScmFileViewedSource({ ...params, scopeKey: 'viewed-account-a' });
    const other = acquireScmFileViewedSource({ ...params, scopeKey: 'viewed-account-b' });
    try {
        first.setActive(true);
        await first.source.refresh();
        await first.extend();
        expect(cursors).toEqual([null]);
        expect(first.source.getProgress?.(200)).toEqual({ viewed: 0, total: 200, coverage: 'partial' });

        limit = 200;
        const reading = first.extend();
        // Wait for either outcome so a broken request cannot hang before the deciding assertion.
        await Promise.race([secondPageStarted, reading]);
        expect(cursors).toEqual([null, '100']);
        expect(await first.source.setViewed('file-0.ts', true)).toBe(true);
        finishSecondPage();
        await reading;
        expect(first.source.getFile('file-0.ts').state).toBe('viewed');
        expect(first.source.getFile('file-100.ts').state).toBe('viewed');
        expect(first.source.getProgress?.(200)).toEqual({ viewed: 101, total: 200, coverage: 'complete' });

        limit = 100;
        other.setActive(true);
        await other.source.refresh();
        expect(cursors).toEqual([null, '100', null]);
        expect(other.source.getSnapshot().headOid).toBe(headOid);
        expect(other.source.getFile('file-0.ts').state).toBe('unviewed');
        expect(first.source.getFile('file-0.ts').state).toBe('viewed');

        headOid = 'c'.repeat(40);
        await first.refresh(headOid);
        expect(cursors).toEqual([null, '100', null, null]);
        expect(first.source.getSnapshot().headOid).toBe(headOid);
        expect(first.source.getFile('file-0.ts').state).toBe('unviewed');
        expect(first.source.getFile('file-100.ts').state).toBeNull();
    } finally { finishSecondPage(); first.release(); other.release(); }
});
