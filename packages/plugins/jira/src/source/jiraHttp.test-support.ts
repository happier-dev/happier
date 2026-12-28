import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { vi } from 'vitest';

export const origin = 'https://work.atlassian.net';
export const account = { service: { pluginId: 'happier.jira', localId: 'jira-account' }, accountId: 'account-1' };
export const source = { pluginId: 'happier.jira', localId: 'jira-issues' };
export const ref = { kindId: 'issue', collisionScope: `jira:${origin}`, entryId: '10001' };
export const instance = {
    ...createTriageSourceV1Fixture().configuredInstance,
    instance: { source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
    binding: { purpose: 'jira-account', account },
    localInstanceKey: `${origin}#10000`,
    configuration: { v: 1 as const, token: JSON.stringify({ v: 1, projectId: '10000', involvement: 'mine' }) },
};

// Jira REST v3 provider DTOs, not copies of Happier's internal projections.
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-post
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get
export const issue = {
    id: '10001', key: 'ABC-123', self: `${origin}/rest/api/3/issue/10001`,
    fields: {
        summary: 'Repair the queue\nwithout losing work',
        project: { id: '10000', key: 'ABC', name: 'Platform' },
        status: { id: '3', name: 'In progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
        issuetype: { id: '10002', name: 'Task', subtask: false }, priority: { id: '2', name: 'High' },
        creator: { accountId: 'person-1', displayName: 'Amina' },
        assignee: { accountId: 'person-1', displayName: 'Amina' },
        watches: { isWatching: true, watchCount: 2 }, labels: ['reliability'],
        created: '2026-10-01T12:00:00.000+0000', updated: '2026-10-18T12:00:00.000+0000',
        description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep queued work.' }] }] },
        parent: { id: '10002', key: 'ABC-120', fields: { summary: 'Queue program' } },
        subtasks: [{ id: '10003', key: 'ABC-124', fields: { summary: 'Exercise recovery' } }],
        issuelinks: [{ id: '11000', type: { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { id: '10004', key: 'ABC-119', fields: { summary: 'Fix custody' } } }],
        customfield_10020: [{ id: 7, name: 'October sprint', state: 'active' }],
    },
    schema: { customfield_10020: { type: 'array', items: 'json', custom: 'com.pyxis.greenhopper.jira:gh-sprint', customId: 10020 } },
};

export function host(respond: (url: URL, body: unknown) => { status?: number; body: unknown; headers?: Record<string, string> }) {
    const request = vi.fn(async (input: { url: string; method: string; body?: Uint8Array }, options: { signal: AbortSignal }) => {
        options.signal.throwIfAborted();
        const response = respond(new URL(input.url), input.body === undefined ? undefined : JSON.parse(new TextDecoder().decode(input.body)));
        return { status: response.status ?? 200, finalUrl: input.url, headers: response.headers ?? {}, body: new TextEncoder().encode(JSON.stringify(response.body)) };
    });
    const materializeListedAccount = vi.fn(async () => ({ kind: 'httpHeaders', headers: { authorization: 'Basic fixture-only' } }));
    const listAccounts = vi.fn(async () => ({ status: 'complete', accounts: [{ account, state: 'connected', displayName: 'Work Jira', connectedAccountOrigins: [origin] }] }));
    // Genuine host service boundaries: Connected Accounts + HTTP; all Jira and Triage logic stays real.
    const context = { signal: new AbortController().signal, services: {
        connectedAccounts: {
            listAccounts,
            materializeListedAccount,
        }, http: { request },
    } } as unknown as PluginInvocationContext;
    return { context, request, materializeListedAccount, listAccounts };
}
