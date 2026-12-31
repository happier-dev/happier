import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { SessionStatusActionResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import {
    TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
    TriageReadSourceSessionLinksResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import { TESTKIT_SOURCE_INSTANCE_ID, testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import type { TaskList } from '../internalTasks/source.js';
import { readTriageFailedCheckTarget } from './failedCheckFixTarget.js';

const entryRef = testkitEntryRef({ kindId: 'pull-request' });
const sourceInstanceId = TESTKIT_SOURCE_INSTANCE_ID;
const pullRequestUrl = 'https://github.com/acme/widget/pull/42';
const targetInput = { entryRef, sourceInstanceId, pullRequestUrl, serverId: 'home-a' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } } as const;

function task(id: string, sessionId: string, url = pullRequestUrl): TaskList['todos'][number] {
    return { id, title: 'Fix widget', state: 'ready_for_review', done: false, createdAt: 1, updatedAt: 2,
        handoff: { kind: 'mark_completed_on_merge', taskId: id, attempt: { sessionId, runId: `run-${id}` },
            returnVersion: 2, prRef: { url } },
        lastReturned: { by: { sessionId: 'later-unrelated-return' }, version: 3 },
    };
}

function status(sessionId: string, options: { archivedAt?: number; working?: true; unavailable?: true; viewOnly?: true } = {}) {
    return SessionStatusActionResultV1Schema.parse({
        ok: true, session: { id: sessionId, createdAt: 1, updatedAt: 2, active: true, activeAt: 2,
            encryption: null, ...(options.archivedAt === undefined ? {} : { archivedAt: options.archivedAt }),
            ...(options.viewOnly ? { effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'share-a' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }),
            } } : {}) },
        ...(options.working ? { agentTarget } : {}),
        ...(options.working ? { awareness: { v: 1, sessionId, lifecycle: 'active', runtime: 'working', freshness: 'live',
            operational: { primary: 'working', reasons: ['working'] }, encryption: 'plain', availability: 'complete' } } : {}),
        ...(options.unavailable ? { readiness: { v: 1, status: 'unavailable', cause: 'machine', configured: true,
            operation: 'conversation', machine: { status: 'offline', machineId: 'machine-a' }, agent: null,
            invocation: null, credential: { kind: 'not_required' } } } : {}),
    });
}

function hostFixture(input: Readonly<{
    tasks?: TaskList['todos']; linked?: readonly string[]; coverage?: 'complete' | 'partial' | 'prior'; listFailure?: Error | null;
    status?: typeof status;
}>) {
    const list: TaskList = { status: 'ok', scope: { serverId: 'home-a', accountId: 'account-a' },
        todos: input.tasks ?? [], undoneOrder: [], completedOrder: [] };
    const relations = TriageReadSourceSessionLinksResultV1Schema.parse({
        kind: input.coverage === 'partial' ? 'partial' : 'complete',
        links: (input.linked ?? []).map(sessionId => ({ entryRef, sourceInstanceId, sessionId, linkedAtMs: 1, displayPath: 'acme/widget#42' })),
        lanes: [{ source: entryRef.source, sourceInstanceId, displayLabel: 'GitHub',
            ...(input.coverage === 'prior' ? {} : { kindIds: [entryRef.kindId] }),
            health: { kind: 'complete' } }],
    });
    const selections: unknown[] = [];
    // Mock the mounted SDK Action transport. Responses retain each real owner's contract.
    const executeAction = (async (action: string, value: unknown, options?: { sessionAddress?: { serverId: string; sessionId: string } }) => {
        if (action === 'tasks.internal.list') {
            if (input.listFailure) throw input.listFailure;
            return input.listFailure === null ? { kind: 'approval_request_created', artifactId: 'approval-1' } : list;
        }
        if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
            expect(value).toEqual({ v: 1, entryRef, sourceInstanceId });
            return relations;
        }
        if (action === 'agents.backends.list') {
            return { items: [{ targetKey: buildAgentTargetKeyV2(agentTarget), label: 'Widget Agent', enabled: true, agentTarget }] };
        }
        if (action === 'session.status.get') {
            selections.push(options?.sessionAddress);
            const { sessionId } = value as { sessionId: string };
            return (input.status ?? status)(sessionId);
        }
        throw new Error(`Unexpected host Action ${action}`);
    }) as PluginUiHostApi['executeAction'];
    return { host: { executeAction }, selections };
}

describe('readTriageFailedCheckTarget', () => {
    it('uses the exact Task handoff attempt ahead of a PR link or a later return', async () => {
        const { host, selections } = hostFixture({ tasks: [task('other', 'different-pr', pullRequestUrl + '0'),
            task('maker', 'task-session')], linked: ['linked-session'],
            status: sessionId => status(sessionId, { working: true }) });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal))
            .resolves.toEqual({ sessionId: 'task-session', working: true, agentLabel: 'Widget Agent' });
        expect(selections).toEqual([{ serverId: 'home-a', sessionId: 'task-session' }]);
    });

    it('reads the sole linked Session when no Task returned that PR', async () => {
        const { host } = hostFixture({ tasks: [task('other', 'different-pr', pullRequestUrl + '0')], linked: ['linked-session'] });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal))
            .resolves.toEqual({ sessionId: 'linked-session', working: false });
    });

    it('leaves conflicting Task attempts to the person even when the PR has one link', async () => {
        const { host } = hostFixture({ tasks: [task('a', 'session-a'), task('b', 'session-b')], linked: ['linked-session'] });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal)).resolves.toBeNull();
    });

    it.each(['partial', 'prior'] as const)('leaves a sole link from %s coverage to the person', async coverage => {
        const { host } = hostFixture({ linked: ['linked-session'], coverage });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal)).resolves.toBeNull();
    });

    it.each([null, new PluginError({ code: 'permission_denied', message: 'Refused' })])('says the maker could not be read when the Task list cannot be (%s)', async failure => {
        const { host } = hostFixture({ linked: ['linked-session'], listFailure: failure });
        const read = readTriageFailedCheckTarget(host, targetInput, new AbortController().signal);
        if (failure === null) await expect(read).resolves.toEqual({ unread: true });
        else await expect(read).rejects.toBe(failure);
    });

    it('leaves multiple PR links to the person without a known maker', async () => {
        const { host } = hostFixture({ linked: ['session-a', 'session-b'] });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal)).resolves.toBeNull();
    });

    it.each([
        [{ archivedAt: 3 }, 'session_input_archived'],
        [{ unavailable: true }, null],
        [{ viewOnly: true }, 'session_input_unauthorized'],
    ] as const)('never returns a send target for an ineligible Task Session (%j)', async (options, reason) => {
        const { host } = hostFixture({ tasks: [task('maker', 'task-session')], linked: ['linked-session'],
            status: sessionId => status(sessionId, options) });
        await expect(readTriageFailedCheckTarget(host, targetInput, new AbortController().signal)).resolves.toEqual(reason === null ? null : { refusal: reason });
    });
});
