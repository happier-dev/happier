import { describe, expect, it } from 'vitest';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate as activateSentryAccount } from '../../sentry/src/accountRuntime.js';
import { SENTRY_PLUGIN } from '../../sentry/src/manifest.js';
import { deriveSentryCollisionScope } from '../../sentry/src/instances/sentryCollisionScope.js';
import { SENTRY_ACTION_IDS, SENTRY_CONNECTED_ACCOUNT_PURPOSE } from '../../sentry/src/sentryContracts.js';
import issueDetail from '../../sentry/src/fixtures/issueDetail.json' with { type: 'json' };
import listPage from '../../sentry/src/fixtures/issuesListPage1.json' with { type: 'json' };
import organizationsPage from '../../sentry/src/fixtures/organizationsCloudPage.json' with { type: 'json' };
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { SETTLE_INCIDENTS_LOCAL_ID } from './regressionActionIds.js';

const origin = 'https://us.sentry.io';
const account = { service: { pluginId: 'happier.sentry', localId: 'sentry-account' }, accountId: 'sentry-account' };
const taskOwner = 'task-owner';
const organizationScope = (organizationId: string) => deriveSentryCollisionScope({ deploymentOrigin: origin, organizationId });

function vendor(organizationCount: number, issueCount: number, refuseFirstWrite = false, splitAccounts = false) {
    const organizations = Array.from({ length: organizationCount }, (_, index) => ({
        ...organizationsPage.body[0]!, id: String(7701 + index), slug: `org-${index}`,
    }));
    const accounts = splitAccounts ? organizations.map(({ id }) => ({ ...account, accountId: id })) : [account];
    let selectedAccount: string | undefined;
    const issues = Array.from({ length: issueCount }, (_, index) => ({
        id: String(5501001 + index), organizationId: organizations[index % organizationCount]!.id,
        status: 'unresolved',
    }));
    const requests: { method: string; path: string; query: string }[] = [];
    const http = { async request({ method, url, body, headers }: { method: string; url: string; body?: Uint8Array; headers?: Record<string, string> }) {
        const { pathname, search } = new URL(url);
        requests.push({ method, path: pathname, query: search });
        const response = (status: number, data: unknown, headers: Readonly<Record<string, string>> = {}) => ({
            status, finalUrl: url, headers, body: new TextEncoder().encode(JSON.stringify(data)),
        });
        const token = headers?.Authorization?.slice('Bearer '.length);
        const reachable = token === 'selected-empty' ? [] : splitAccounts
            ? organizations.filter(({ id }) => id === token) : organizations;
        if (method === 'GET' && pathname === '/api/0/organizations/') {
            return response(200, reachable, organizationsPage.headers);
        }
        const list = /^\/api\/0\/organizations\/(\d+)\/issues\/$/u.exec(pathname);
        if (method === 'GET' && list) {
            return response(200, issues.filter(issue => issue.organizationId === list[1]).map(issue => ({
                ...listPage.body[0]!, id: issue.id, status: issue.status,
            })), { link: `<${url}>; rel="next"; results="false"; cursor="0:0:0"` });
        }
        const [, organizationId, issueId] = /^\/api\/0\/organizations\/(\d+)\/issues\/(\d+)\/$/u.exec(pathname) ?? [];
        const issue = issues.find(issue => issue.id === issueId && issue.organizationId === organizationId);
        if (!issue || !reachable.some(({ id }) => id === organizationId)) return response(404, { detail: 'The requested resource does not exist' });
        if (method === 'GET') return response(200, { ...issueDetail.body, id: issue.id, status: issue.status });
        if (method !== 'PUT') throw new Error(`Unexpected Sentry method ${method}`);
        if (refuseFirstWrite && issue === issues[0]) {
            refuseFirstWrite = false;
            return response(403, { detail: 'You do not have permission to perform this action.' });
        }
        issue.status = JSON.parse(new TextDecoder().decode(body)).status;
        return response(200, { status: issue.status });
    } };
    const services = {
        connectedAccounts: {
            listAccounts: async () => ({ status: 'complete', accounts: accounts.map(account => ({
                account, displayName: 'Test Sentry', state: 'connected', connectedAccountOrigins: [origin], connectedAccountBases: [origin],
            })) }),
            getBinding: async () => null,
            materializeListedAccount: async ({ account: { accountId } }: { account: typeof account }) => ({
                kind: 'httpHeaders', headers: { authorization: `Bearer ${splitAccounts ? accountId : 'fixture'}` },
            }),
        },
        http,
    } as unknown as PluginServices;
    return { issues, requests, services, selectAccount: (id: string) => { selectedAccount = id; },
        selectedAccounts: async () => {
            if (selectedAccount === undefined) throw new PluginError({
                code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' },
            });
            const listing = await services.connectedAccounts.listAccounts({ purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE });
            return { ...listing, accounts: listing.accounts.filter(row => row.account.accountId === selectedAccount) };
        },
    };
}

type Vendor = ReturnType<typeof vendor>;
type TaskLink = { issueId: string; organizationId?: string };

function sentryRef(issueId: string, organizationId: string) {
    return { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue', entryId: issueId,
        collisionScope: organizationScope(organizationId) };
}

async function settlement(sentry: Vendor, links: readonly TaskLink[], {
    comparison = 'clean', statusSelection = 'bound',
}: { comparison?: 'clean' | 'regression'; statusSelection?: 'bound' | 'unbound' | 'empty' } = {}) {
    const targetState = comparison === 'clean' ? 'completed' : 'unstarted';
    const sentryKit = (services: PluginServices) => createPluginTestkit({ manifest: SENTRY_PLUGIN.manifest,
        module: { activate: SENTRY_PLUGIN.activate, activateAccount: activateSentryAccount }, services });
    const discovery = await sentryKit(sentry.services);
    const status = statusSelection === 'bound' ? discovery : await sentryKit({
        ...sentry.services,
        connectedAccounts: {
            ...sentry.services.connectedAccounts,
            ...(statusSelection === 'unbound' ? {
                listAccounts: sentry.selectedAccounts,
            } : {
                materializeListedAccount: async () => ({
                    kind: 'httpHeaders', headers: { authorization: 'Bearer selected-empty' },
                }),
            }),
        },
    });
    const tasks = links.map((link, index) => ({
        id: `task-${index}`, ownerAccountId: taskOwner, version: 1, state: 'ready_for_review',
        handoff: { ...(link.organizationId === undefined ? {} : {
            sentryIssueRef: sentryRef(link.issueId, link.organizationId), deployTo: { environmentId: 'env', projectSourceId: 'source' },
        }),
            prRef: { url: 'https://github.com/example/app/pull/42' }, deploymentId: undefined as string | undefined },
    }));
    const execute = async (id: string | { pluginId: string; localId: string }, value: unknown, options: { signal: AbortSignal }) => {
        if (id === 'tasks.internal.list') {
            return { status: 'ok', todos: tasks.filter(task => task.state === (value as { state: string }).state) };
        }
        if (id === 'tasks.internal.transition') {
            const input = value as { taskId: string; state: string; claim: { deploymentId: string } };
            const task = tasks.find(task => task.id === input.taskId)!;
            expect(input).toMatchObject({ ownerAccountId: taskOwner, expectedVersion: 1, state: targetState });
            expect(task.version).toBe(1);
            task.state = input.state;
            task.version++;
            task.handoff.deploymentId = input.claim.deploymentId;
            return { status: 'applied', todo: task };
        }
        if (typeof id !== 'string' && id.pluginId === 'happier.sentry') {
            const bound = (value as { instance?: unknown }).instance !== undefined;
            return (id.localId === SENTRY_ACTION_IDS.resolve && !bound ? status : discovery).invokeAction(id.localId, value, options);
        }
        throw new Error(`Unexpected Action ${JSON.stringify(id)}`);
    };
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { actions: { execute } as unknown as PluginServices['actions'] } });
    return { tasks,
        settle: () => host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
            environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison,
        }),
        async dispose() {
            await host.dispose();
            if (status !== discovery) await status.dispose();
            await discovery.dispose();
        },
    };
}

function requestCounts(requests: Vendor['requests']) {
    return {
        organizations: requests.filter(({ path }) => path === '/api/0/organizations/').length,
        reads: requests.filter(({ method, path }) => method === 'GET' && path.includes('/issues/')).length,
        writes: requests.filter(({ method }) => method === 'PUT').length,
    };
}

describe('Sentry HTTP cost through deployment incident settlement', () => {
    it.each([1, 5].flatMap(issues => [1, 3].flatMap(organizations => [true, false].map(known => ({
        issues, organizations, known,
    })))))('settles $issues issues across $organizations organizations (origin known: $known) and retries',
        async ({ issues, organizations, known }) => {
            const sentry = vendor(organizations, issues, true);
            const fixture = await settlement(sentry, sentry.issues.map(issue => ({
                issueId: issue.id, organizationId: known ? issue.organizationId : undefined,
            })));
            const first = await fixture.settle().catch(error => error);
            const initial = sentry.requests.splice(0);
            const retry = await fixture.settle().catch(error => error);
            console.info(`settle issues=${issues} orgs=${organizations} known=${known}: ${initial.length}/${sentry.requests.length}`);
            try {
                if (known) {
                    expect(first).toMatchObject({ code: 'sentry-insufficient-permission', retryable: true, details: {
                        incidents: fixture.tasks.map((task, index) => ({ taskId: task.id, sentry: {
                            kind: index === 0 ? 'failed' : 'applied',
                        } })),
                    } });
                    expect(retry).toMatchObject({ incidents: fixture.tasks.map(task => ({
                        taskId: task.id, sentry: { kind: 'applied' },
                    })) });
                    expect(requestCounts(initial)).toEqual({ organizations: issues, reads: 2 * issues - 1, writes: issues });
                    expect(requestCounts(sentry.requests)).toEqual({ organizations: issues, reads: issues + 1, writes: 1 });
                    const expectedRoute = new Map(sentry.issues.map(issue => [issue.id, issue.organizationId]));
                    for (const { path } of [...initial, ...sentry.requests]) {
                        const [, org, issue] = /^\/api\/0\/organizations\/(\d+)\/issues\/(\d+)\/$/u.exec(path) ?? [];
                        if (issue) expect(org).toBe(expectedRoute.get(issue));
                    }
                } else {
                    expect(first).toEqual({ incidents: [] });
                    expect(retry).toEqual({ incidents: [] });
                    expect([...initial, ...sentry.requests]).toEqual([]);
                }
                expect(fixture.tasks.every(task => task.version === (known ? 2 : 1))).toBe(true);
            } finally { await fixture.dispose(); }
        });

    it.each(['clean', 'regression'] as const)('does not settle the same numeric issue in the wrong organization after a %s deployment', async comparison => {
        const sentry = vendor(1, 1);
        const issue = sentry.issues[0]!;
        issue.status = comparison === 'clean' ? 'unresolved' : 'resolved';
        const fixture = await settlement(sentry, [{ issueId: issue.id, organizationId: '7799' }], { comparison });
        try {
            const outcome = await fixture.settle().catch(error => error);
            expect(sentry.requests.filter(({ method }) => method === 'PUT')).toEqual([]);
            expect(outcome).toMatchObject({ details: { incidents: [{ sentry: { kind: 'uncertain' } }] } });
        } finally { await fixture.dispose(); }
    });

    it('retries the saved handoff with another organization exposing the same issue number', async () => {
        const sentry = vendor(3, 1, true);
        const first = sentry.issues[0]!;
        const other = { ...first, organizationId: '7702' };
        sentry.issues.push(other);
        const fixture = await settlement(sentry, [{ issueId: first.id, organizationId: first.organizationId }]);
        try {
            await expect(fixture.settle()).rejects.toMatchObject({ code: 'sentry-insufficient-permission' });
            await expect(fixture.settle()).resolves.toMatchObject({ incidents: [{ sentry: { kind: 'applied' } }] });
            expect(sentry.requests.filter(({ method }) => method === 'PUT').map(({ path }) => path)).toEqual([
                '/api/0/organizations/7701/issues/5501001/',
                '/api/0/organizations/7701/issues/5501001/',
            ]);
            expect(first.status).toBe('resolved');
            expect(other.status).toBe('unresolved');
        } finally { await fixture.dispose(); }
    });

    it('uses the discovery selection only when the status purpose is unbound', async () => {
        const sentry = vendor(1, 1);
        const issue = sentry.issues[0]!;
        const fixture = await settlement(sentry, [{ issueId: issue.id, organizationId: issue.organizationId }], { statusSelection: 'empty' });
        try {
            const outcome = await fixture.settle().catch(error => error);
            expect(requestCounts(sentry.requests)).toEqual({ organizations: 1, reads: 0, writes: 0 });
            expect(outcome).toMatchObject({ details: { incidents: [{ sentry: { kind: 'uncertain' } }] } });
        } finally { await fixture.dispose(); }
    });

    it('settles two Tasks linked to the exact same issue once through the fallback, skipping an already applied PUT on retry', async () => {
        const sentry = vendor(1, 1);
        const issue = sentry.issues[0]!;
        const link = { issueId: issue.id, organizationId: issue.organizationId };
        const fixture = await settlement(sentry, [link, link], { statusSelection: 'unbound' });
        try {
            const first = await fixture.settle().catch(error => error);
            const initial = requestCounts(sentry.requests.splice(0));
            const retry = await fixture.settle().catch(error => error);
            const repeated = requestCounts(sentry.requests);
            console.info('fallback grouped HTTP', initial, repeated);
            expect(initial).toEqual({ organizations: 2, reads: 2, writes: 1 });
            expect(repeated).toEqual({ organizations: 2, reads: 1, writes: 0 });
            for (const result of [first, retry]) expect(result).toMatchObject({
                incidents: fixture.tasks.map(task => ({ taskId: task.id, sentry: { kind: 'applied' } })),
            });
        } finally { await fixture.dispose(); }
    });

    it('settles a linked issue when discovery accounts cover different organizations', async () => {
        const sentry = vendor(2, 1, true, true);
        const issue = sentry.issues[0]!;
        const other = { ...issue, organizationId: '7702' };
        sentry.issues.push(other);
        const fixture = await settlement(sentry, [{ issueId: issue.id, organizationId: issue.organizationId }], { statusSelection: 'unbound' });
        try {
            await expect(fixture.settle()).rejects.toMatchObject({ code: 'sentry-insufficient-permission' });
            sentry.selectAccount(issue.organizationId);
            sentry.requests.length = 0;
            await expect(fixture.settle()).resolves.toMatchObject({ incidents: [{ sentry: { kind: 'applied' } }] });
            expect(sentry.requests.filter(({ method }) => method === 'PUT').map(({ path }) => path)).toEqual([
                '/api/0/organizations/7701/issues/5501001/',
            ]);
            expect(issue.status).toBe('resolved');
            expect(other.status).toBe('unresolved');
            expect(fixture.tasks[0]!.version).toBe(2);
        } finally { await fixture.dispose(); }
    });

    it('settles the same number in two organizations as two separate issues', async () => {
        const sentry = vendor(3, 1);
        const first = sentry.issues[0]!;
        const second = { ...first, organizationId: '7702' };
        sentry.issues.push(second);
        const fixture = await settlement(sentry, [first, second].map(({ id, organizationId }) => ({ issueId: id, organizationId })));
        try {
            await expect(fixture.settle()).resolves.toMatchObject({ incidents: fixture.tasks.map(task => ({
                taskId: task.id, sentry: { kind: 'applied' },
            })) });
            expect(sentry.requests.filter(({ method }) => method === 'PUT').map(({ path }) => path)).toEqual([
                '/api/0/organizations/7701/issues/5501001/',
                '/api/0/organizations/7702/issues/5501001/',
            ]);
        } finally { await fixture.dispose(); }
    });

    it('loads one five-issue page through the configured Sentry list Action', async () => {
        const sentry = vendor(1, 5);
        const host = await createPluginTestkit({ manifest: SENTRY_PLUGIN.manifest,
            module: { activate: SENTRY_PLUGIN.activate, activateAccount: activateSentryAccount }, services: sentry.services });
        try {
            const listing = await host.invokeAction(SENTRY_ACTION_IDS.listInstances, { v: 1 }) as {
                candidates: { binding: Record<string, never>; localInstanceKey: string; configuration: { v: 1; token: string } }[];
            };
            const { binding, localInstanceKey, configuration } = listing.candidates[0]!;
            sentry.requests.length = 0;
            const result = await host.invokeAction(SENTRY_ACTION_IDS.scan, {
                v: 1, instance: { v: 1, instance: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' },
                    sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' }, binding, localInstanceKey, configuration },
                page: { kind: 'initial', limit: 5 },
            });
            expect(result).toMatchObject({ kind: 'complete', observations: sentry.issues.map(issue => ({
                kind: 'present', localRef: { entryId: issue.id },
            })) });
            expect(sentry.requests).toEqual([{ method: 'GET', path: '/api/0/organizations/7701/issues/', query: expect.any(String) }]);
        } finally { await host.dispose(); }
    });
});
