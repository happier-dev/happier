import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { createApprovalRequestArtifact } from '../approvals/creation.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '../storage/artifactStoredContent.js';
import { normalizeUsageQuery } from '../inputs/usageQuery.js';
import { createMcpServerActionExecuteV1 } from '../mcp/servers/serverActionsV1.js';
import { commitMcpServerCatalogMutationV1, loadMcpServerCatalogV1 } from '../mcp/servers/serverCatalogV1.js';
import type { McpServerCatalogV1 } from '../mcp/servers/serverRowsV1.js';
import { buildUsageCoachRemedies } from '../usage/coach/buildUsageCoachRemedies.js';
import type { UsageCoachRemedy } from '../usage/coach/coachRemedy.js';
import { evaluateUsageCoach } from '../usage/coach/evaluateUsageCoach.js';
import { USAGE_COACH_UNDO_ACTION_ID } from '../usage/usageActionIdsV1.js';
import { UsageMcpBindingUsageSchema } from '../usage/coach/usageMcpBindingUsage.js';
import { resolveUsagePageAggregation } from '../usage/resolveUsagePageAggregation.js';
import { bundledUsageModelPriceCatalog } from '../usage/usageModelPriceCatalog.js';
import { describeApprovalRequestFields } from './actionApprovalPresentation.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';

const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
const account = { runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home' } as const;
const agent = { ...account, surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } as const;
const person = { ...account, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
const server = (id: string) => ({ id, name: id, transport: 'stdio' as const, stdio: { command: id, args: [] }, env: {}, createdAt: 1, updatedAt: 10 });
const rule = (id: string, serverId: string) => ({ id, serverId, target: { t: 'allMachines' as const }, enabled: true, createdAt: 1, updatedAt: 20 });

/** Real evaluation, remedy building, rules reducer and approval replay; only storage and the session spawn are substituted.
 * The request goes through the real approval writer, transition owner and stored-content codec, so a field they drop is gone here too. */
function createCoachHost() {
    let catalog: McpServerCatalogV1 = { v: 1, servers: [server('alpha'), server('beta'), server('other')],
        bindings: [rule('rule-alpha', 'alpha'), rule('rule-beta', 'beta')] };
    let revision = 40;
    let stored: Readonly<{ id: string; header: unknown; body: string }> | undefined;
    const open = () => stored && ApprovalRequestV2Schema.parse(JSON.parse(decodePlainArtifactStoredContent(stored.body) as string));
    const write = (id: string, header: unknown, body: string) => { stored = { id, header, body: encodePlainArtifactStoredContent(body) }; };
    const state = { alwaysInclude: ['beta'] as string[], offered: undefined as UsageCoachRemedy | undefined, found: true, queries: 0,
        spawned: [] as unknown[], deleted: [] as unknown[] };
    const usage = UsageMcpBindingUsageSchema.parse({ v: 2, evidenceId: 'window', sessionId: 'session', turnId: 'turn', observedAtMs: 150,
        window: { startMs: 100, endMs: 150 }, coverage: 'complete', bindings: ['alpha', 'beta'].map(id => ({ serverId: id,
            bindingId: `rule-${id}`, serverRevision: 10, bindingRevision: 20, catalogRevision: 40, toolCallCount: 0, schemaBytes: null })) });
    const snapshot = () => loadMcpServerCatalogV1({ mode: 'plain', material: null,
        readRow: async () => ({ status: 'present', revision, content: { t: 'plain', v: catalog } }) });
    const mcp = createMcpServerActionExecuteV1({ readCatalog: snapshot, machine: async () => { throw Error('No machine effect'); },
        mutate: (change, expectedRevision) => commitMcpServerCatalogMutationV1({ catalog, revision, change, scope: null,
            ctx: { nowMs: 300, newId: () => 'new-rule' }, writeCatalog: async candidate => {
                if (expectedRevision !== revision || candidate.expectedRevision !== revision) return { status: 'conflict', revision };
                catalog = candidate.catalog; return { status: 'updated', revision: ++revision, cursor: revision };
            } }) });
    const evaluate = async () => {
        const detail = { coverage: 'partial' as const, mcpUsage: state.found ? [usage] : [] };
        const findings = evaluateUsageCoach({ queryKey: 'query', period: { startMs: 100, endMs: 200 }, asOfMs: 200, currentness: 'current',
            detail }, bundledUsageModelPriceCatalog).findings;
        const admittedRemedies = state.offered ? [{ detectorId: 'mcp_overhead' as const, evidenceIds: ['window'], remedy: state.offered }]
            : buildUsageCoachRemedies({ findings, composition: [], mcpUsage: [usage], serverId: 'home', mcpCatalog: await snapshot(),
                sessions: [{ id: 'session', serverId: 'home', active: false, agentTarget: null, access: { capabilities: { submitAgentInput: true } },
                    ownerMetadata: { mcpSelectionV1: { v: 1, managedServersEnabled: true, forceIncludeServerIds: state.alwaysInclude, forceExcludeServerIds: [] } } }] });
        return resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, asOfMs: 200,
            detail: { status: 'partial', coach: { detail, admittedRemedies } } }] }, bundledUsageModelPriceCatalog);
    };
    const executor = createActionExecutor({
        mcpServerAction: mcp, usageActions: { query: async () => { state.queries += 1; return evaluate(); } },
        sessionSpawnNew: async (input: unknown) => { state.spawned.push(input); return { type: 'error', errorCode: 'fixture_stop' }; },
        approvalsCreate: ({ request }: { request: ApprovalRequest }) => createApprovalRequestArtifact({ request, accountId: 'owner', serverId: 'home',
            newId: () => 'approval', read: async id => stored?.id === id ? { access: 'owner', header: stored.header as Record<string, unknown>, body: decodePlainArtifactStoredContent(stored.body) } : null,
            create: async (id, header, body) => write(id, header, body) }),
        approvalsGet: async () => open(), isApprovalExecutionOriginCurrent: async () => true,
        approvalsUpdate: async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
            const transition = decideApprovalRequestTransition(open()!, request, { expectedStatus });
            if (transition.ok) write(stored!.id, stored!.header, JSON.stringify(request));
            return transition;
        },
        usageSourceAction: async (request: { actionId: string; input: unknown }) => { state.deleted.push(request.input); return { success: true, deletedEventCount: 3 }; },
    } as unknown as ActionExecutorDeps);
    return { state, executor, request: () => open()!, artifactId: () => stored!.id, edit: (change: (request: Record<string, any>) => void) => {
        const next = open() as Record<string, any>; change(next); write(stored!.id, stored!.header, JSON.stringify(next));
    }, enabled: (id: string) => catalog.bindings.find(row => row.serverId === id)?.enabled,
        rules: (serverId: string, on: boolean) => mcp({ actionId: 'mcp.rules.set', context: person, input: { items: [{ serverId }],
            change: { kind: 'write', write: { place: { t: 'allMachines' }, state: on ? 'on' : 'off' } } } }),
        evidenceKey: async () => (await evaluate()).results[0]!.coach!.findings[0]!.evidenceKey };
}
type Host = ReturnType<typeof createCoachHost>;
const propose = async (host: Host) => host.executor.execute('usage.coach.apply', { query, evidenceKey: await host.evidenceKey() }, agent);
const approve = (host: Host) => host.executor.execute('approval.request.decide', { artifactId: host.artifactId(), decision: 'approve' }, person);
const readable = (request: ApprovalRequest) => describeApprovalRequestFields(request).rows.flatMap(row =>
    row.kind === 'value' && !row.technical ? [[row.title, row.value]] : []);
const review = (over: Readonly<{ machineId?: string; path?: string; localId?: string }> = {}): UsageCoachRemedy => ({ kind: 'prepared_session', input: {
    executionTarget: { serverId: 'home', machineId: over.machineId ?? 'laptop' }, directory: { kind: 'path', path: over.path ?? '/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: over.localId ?? 'claude' } },
    initialInput: { text: 'Review the instructions.' } } } as UsageCoachRemedy);

describe('Coach Apply approved from an agent request', () => {
    it('names the change, applies it, and keeps the description after it settles', async () => {
        const host = createCoachHost();
        expect(await propose(host)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        const named = [['MCP server', 'alpha'], ['Where', 'Everywhere'], ['Change', 'Turn off']];
        expect(readable(host.request())).toEqual(named);
        expect(host.state.queries, 'one usage query prepares the request').toBe(1);
        // An unrelated catalog edit moves the shared revision; the approved change still stands.
        expect(await host.rules('other', true)).toMatchObject({ ok: true });
        await approve(host);
        expect(host.request()).toMatchObject({ status: 'executed' });
        expect([host.enabled('alpha'), host.enabled('beta')]).toEqual([false, true]);
        expect(host.state.queries, 'one more rechecks it at Apply').toBe(2);
        expect(readable(host.request())).toEqual(named);
    });

    it('does not turn off another server that became the only candidate after approval was asked', async () => {
        const host = createCoachHost();
        await propose(host);
        host.state.alwaysInclude = [];
        expect(await host.rules('alpha', false)).toMatchObject({ ok: true });
        await approve(host);
        expect(host.request()).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'coach_remedy_unavailable' } });
        expect(host.enabled('beta')).toBe(true);
    });

    it.each([['machine', { machineId: 'server-box' }], ['folder', { path: '/elsewhere' }], ['Agent', { localId: 'other' }]] as const)(
        'does not start the review Session on a different %s than the person approved', async (_what, change) => {
            const host = createCoachHost();
            host.state.offered = review();
            await propose(host);
            expect(readable(host.request())).toEqual(expect.arrayContaining([['Machine', 'laptop'], ['Folder', '/repo'], ['First message', 'Review the instructions.']]));
            host.state.offered = review(change);
            await approve(host);
            expect(host.request()).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'coach_remedy_unavailable' } });
            expect(host.state.spawned).toEqual([]);
        });

    it.each([['missing', (preview: Record<string, any>) => { delete preview.usageCoachRemedy; }],
        ['altered', (preview: Record<string, any>) => { preview.usageCoachRemedy.serverId = 'beta'; }],
        ['malformed', (preview: Record<string, any>) => { preview.usageCoachRemedy = { kind: 'mcp_binding' }; }]] as const)(
        'refuses an approval whose recorded change is %s', async (_what, change) => {
            const host = createCoachHost();
            await propose(host);
            host.edit(request => change(request.preview));
            await approve(host);
            expect(host.request()).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'coach_remedy_unavailable' } });
            expect([host.enabled('alpha'), host.enabled('beta')]).toEqual([true, true]);
        });

    it('creates no request for a finding that offers no change, and takes no description from the agent', async () => {
        const host = createCoachHost();
        const evidenceKey = await host.evidenceKey();
        host.state.alwaysInclude = [];
        expect(await host.executor.execute('usage.coach.apply', { query, evidenceKey }, agent)).toMatchObject({ ok: false, errorCode: 'coach_remedy_unavailable' });
        expect(host.request()).toBeUndefined();
        expect((await host.executor.execute('usage.coach.apply', { query, evidenceKey, usageCoachRemedy: review() }, agent)).ok).toBe(false);
        expect(host.request()).toBeUndefined();
    });

    it('leaves a person’s own Apply in the App as one read and one change', async () => {
        const host = createCoachHost();
        expect(await host.executor.execute('usage.coach.apply', { query, evidenceKey: await host.evidenceKey() }, person)).toMatchObject({ ok: true, result: { kind: 'applied' } });
        expect([host.state.queries, host.enabled('alpha')]).toEqual([1, false]);
        expect(host.request()).toBeUndefined();
    });
});

describe('usage approvals through real storage', () => {
    it('asks for Coach Undo itself and restores exactly what its approval named', async () => {
        const host = createCoachHost();
        await propose(host);
        await approve(host);
        const applied = (host.request().execution as { result: { evidenceKey: string; reversal: unknown } }).result;
        expect(host.enabled('alpha')).toBe(false);
        expect(await host.executor.execute(USAGE_COACH_UNDO_ACTION_ID, { query, evidenceKey: applied.evidenceKey, reversal: applied.reversal },
            { ...agent, actionRequestId: 'undo' })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(host.request()).toMatchObject({ actionId: USAGE_COACH_UNDO_ACTION_ID, status: 'open',
            executionOriginV1: { requestId: 'undo' } });
        expect(host.enabled('alpha')).toBe(false);
        const named = readable(host.request());
        expect(named[0]).toEqual(['MCP server', 'alpha']);
        await approve(host);
        expect(host.request()).toMatchObject({ status: 'executed' });
        expect(host.enabled('alpha')).toBe(true);
        expect(readable(host.request())).toEqual(named);
    });

    it.each([
        ['everything', {}, ['Deletes', "Everything collected from this source. Days whose files the Agent has already removed can't be read again."]],
        ['dates with an absent end', { dateRange: { startMs: 1_797_000_000_000, endMs: undefined } }, ['Deletes', "Only usage from these dates. Days whose files the Agent has already removed can't be read again."]],
    ] as const)('deletes what the stored request named: %s', async (_name, range, says) => {
        const host = createCoachHost();
        const input = { serverId: 'home', machineId: 'machine-1', sourceId: 'source-1', ...range };
        expect(await host.executor.execute('usage.sources.history.delete', input, agent)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        const named = readable(host.request());
        expect(named).toContainEqual(says);
        await approve(host);
        expect(host.request()).toMatchObject({ status: 'executed' });
        expect(host.state.deleted).toEqual([JSON.parse(JSON.stringify(input))]);
        expect(readable(host.request())).toEqual(named);
    });

    it('describes a stored reset request whose optional credit and Session are absent', async () => {
        const host = createCoachHost();
        const input = { machineId: 'machine-1', serviceId: 'claude-subscription', profileId: 'work', providerCreditId: undefined, sessionId: undefined };
        expect(await host.executor.execute('connectedServices.quota.reset', input, agent)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(readable(host.request())).toEqual([['Account', 'work'], ['Uses', 'One usage reset. It cannot be returned.'],
            ['Limit', 'Uses the first available reset; the limits it clears depend on that reset'], ['Machine', 'machine-1']]);
    });
});
