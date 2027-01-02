import { expect, it, vi } from 'vitest';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { assignmentStartTriggerId } from './assignmentStartTriggerId';
import { collectAssignmentExamples, readAssignmentIssueTitles, readAssignmentWindowSources } from './assignmentWindowSources';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({ scopedHomeActionExecutor: () => execute }));

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'person' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const source = { pluginId: 'happier.scm.forge.github', localId: 'github-forge' };
const sourceInstanceId = '303f1c6c-67c8-4ba0-8bcd-f15add5b4c38';
const repository = 'octo-org/example-app';

type Call = Readonly<{ action: { localId: string }; input: Record<string, unknown> }>;
type Context = Readonly<{ externalActionTarget?: { machineId: string } }>;

/** GitHub names its repositories only on a computer; the configured sources belong to the Account. */
function answer({ action, input }: Call, context: Context) {
    if (action.localId === 'sources/read-configured-v1') {
        return { kind: 'read', status: 'complete', instances: [{ v: 1, lifecycle: 'active', configured: {
            v: 1, instance: { source, sourceInstanceId }, localInstanceKey: 'github.com',
            configuration: { v: 1, token: 'saved' }, locator: { v: 1, displayLabel: repository },
            binding: { purpose: 'github-connected-account', source: 'native', service: { pluginId: source.pluginId, localId: 'github-account' } },
        } }] };
    }
    if (action.localId !== 'entries/list-v1') return { v: 1, kind: 'choices', actions: [], defaultActionId: null };
    const observed = (kindId: string, entryId: string, involvement: string) => ({
        entryRef: { source, kindId, collisionScope: 'github:1', entryId }, lane: '1-open', sortAtMs: 1,
        presence: { kind: 'present', observedAtMs: 1 }, selected: { kind: 'selected', sourceInstanceId, reason: 'onlyPresent' },
        otherObservations: [], observedByCount: 1, observation: { sourceInstanceId, observedAtMs: 1, outcome: {
            kind: 'present', locator: { v: 1, displayPath: `${repository}#${entryId}`, routingToken: repository },
            snapshot: { v: 1, title: `Work ${entryId}`, scopeLabel: repository, state: { presentation: 'active', nativeLabel: 'Open' }, facts: [] },
            viewer: { involvement: [involvement] },
        } },
    });
    const rows = [...['1', '2', '3', '4', '5'].map(id => observed('pull-request', id, 'reviewRequested')), observed('issue', '26', 'assignee')]
        .slice(0, input.limit as number);
    return { v: 1, configuredSources: [{
        sourceInstanceId, configurationRowId: 'github', source, configurationRevision: 1, displayLabel: 'GitHub', available: true,
        scope: { unit: { singularLabel: 'Repository', pluralLabel: 'Repositories' }, projection: context.externalActionTarget?.machineId === 'studio'
            ? { kind: 'page', selection: { kind: 'selected', unitIds: [repository] }, units: [{ id: repository, label: repository }], status: 'complete' }
            : { kind: 'failed', failure: { class: 'unknown', code: 'plugin_action_machine_required' } } },
    }], configuredSourcesStatus: 'complete', window: { v: 1, rows, lanes: [], coverage: 'partial', assembledAtMs: 1 } };
}

it('reads the repository of a source on the computer of the page, and asks where that repository lies', async () => {
    execute.mockImplementation(async (_id: string, call: Call, context: Context) => ({ ok: true, result: answer(call, context) }));
    const read = await readAssignmentWindowSources(lifetime, new AbortController().signal, 'studio');

    expect(read.sources.map(row => row.repositoryName)).toEqual([repository]);
    // Pull requests come first on the same page; the person's own issue still makes the picture.
    expect(collectAssignmentExamples(read.rows, new Set([sourceInstanceId])).map(row => row.label)).toEqual(['#26']);
    const choices = execute.mock.calls.map(([, call]) => call as Call).find(call => call.action.localId === 'actions/read-v1');
    expect(choices?.input.assignmentRepositories).toMatchObject([{ sourceId: sourceInstanceId }]);
});

it('batches outstanding issue titles using only the connection bound to each Run’s trigger', async () => {
    execute.mockClear();
    const workflowId = 'c3612a2a-a110-48a5-b808-d229357f81cf';
    const triggerId = assignmentStartTriggerId(workflowId, sourceInstanceId);
    const wrongSourceId = '750d17ac-8db7-4757-936d-ce999c0a601c';
    const entry = { source, kindId: 'issue', collisionScope: 'github:1', entryId: '26' };
    const seenInputs: unknown[] = [];
    execute.mockImplementation(async (_id: string, call: Call, context: Context) => {
        seenInputs.push(call.input.sources);
        expect(context).toMatchObject({ authority: 'present_user', externalActionTarget: { kind: 'machine', machineId: 'studio' } });
        const page = answer(call, context);
        if (typeof call.input.sources === 'object' && call.input.sources !== null && 'kind' in call.input.sources
            && call.input.sources.kind === 'selected' && call.input.resume === undefined) {
            return { ok: true, result: { ...page, window: { ...page.window,
                continuations: [{ sourceInstanceId, pageLimit: 10, continuation: { v: 1, token: 'next' } }],
            } } };
        }
        return { ok: true, result: page };
    });
    const read = await readAssignmentIssueTitles(lifetime, workflowId, [
        { runId: 'queued', triggerId, entry },
        { runId: 'failed', triggerId, entry },
        { runId: 'unbound', triggerId: assignmentStartTriggerId(workflowId, wrongSourceId), entry },
        { runId: 'unreadable', triggerId, entry: { ...entry, entryId: '27' } },
    ], new AbortController().signal, 'studio');

    expect([...read]).toEqual([['queued', 'Work 26'], ['failed', 'Work 26']]);
    expect(seenInputs).toEqual([
        { kind: 'allConfigured' },
        { kind: 'selected', sourceInstances: [{ sourceInstanceId, configurationRowId: 'github' }] },
    ]);
});
