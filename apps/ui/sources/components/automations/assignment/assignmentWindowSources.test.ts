import { expect, it, vi } from 'vitest';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readAssignmentWindowSources } from './assignmentWindowSources';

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
function answer({ action }: Call, context: Context) {
    if (action.localId === 'sources/read-configured-v1') {
        return { kind: 'read', status: 'complete', instances: [{ v: 1, lifecycle: 'active', configured: {
            v: 1, instance: { source, sourceInstanceId }, localInstanceKey: 'github.com',
            configuration: { v: 1, token: 'saved' }, locator: { v: 1, displayLabel: repository },
            binding: { purpose: 'github-connected-account', source: 'native', service: { pluginId: source.pluginId, localId: 'github-account' } },
        } }] };
    }
    if (action.localId !== 'entries/list-v1') return { v: 1, kind: 'choices', actions: [], defaultActionId: null };
    return { v: 1, configuredSources: [{
        sourceInstanceId, configurationRowId: 'github', source, configurationRevision: 1, displayLabel: 'GitHub', available: true,
        scope: { unit: { singularLabel: 'Repository', pluralLabel: 'Repositories' }, projection: context.externalActionTarget?.machineId === 'studio'
            ? { kind: 'page', selection: { kind: 'selected', unitIds: [repository] }, units: [{ id: repository, label: repository }], status: 'complete' }
            : { kind: 'failed', failure: { class: 'unknown', code: 'plugin_action_machine_required' } } },
    }], configuredSourcesStatus: 'complete', window: { v: 1, rows: [], lanes: [], coverage: 'partial', assembledAtMs: 1 } };
}

it('reads the repository of a source on the computer of the page, and asks where that repository lies', async () => {
    execute.mockImplementation(async (_id: string, call: Call, context: Context) => ({ ok: true, result: answer(call, context) }));
    const read = await readAssignmentWindowSources(lifetime, new AbortController().signal, 'studio');

    expect(read.sources.map(row => row.repositoryName)).toEqual([repository]);
    const choices = execute.mock.calls.map(([, call]) => call as Call).find(call => call.action.localId === 'actions/read-v1');
    expect(choices?.input.assignmentRepositories).toMatchObject([{ sourceId: sourceInstanceId }]);
});
