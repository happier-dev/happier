import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { activate as activateAccount } from '../accountRuntime.js';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
    isExternalActionResultWithinResponseEnvelopeLimitV1,
} from '@happier-dev/plugin-sdk/actions';
// The published result schemas live on the protocol entry point; `testing/v1` publishes
// only the conformance helpers and the fixture builder.
import {
    MAX_TRIAGE_CONFIGURATION_TOKEN_UTF8_BYTES_V1,
    MAX_TRIAGE_PAGING_TOKEN_UTF8_BYTES_V1,
    TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1,
    TriageGetResultV1Schema,
    TriageListInstancesResultV1Schema,
    TriageScanResultV1Schema,
    TriageListScopeUnitsResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { pluginActionRequiresPresentUserIntent, PluginActionContributionV2Schema } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import { activate } from '../accountRuntime.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { POSTHOG_PLUGIN } from '../manifest.js';
import { TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';

import organizationsPage from '../api/__fixtures__/organizationsPage.json' with { type: 'json' };
import projectsPage from '../api/__fixtures__/organizationProjectsPage.json' with { type: 'json' };
import queryIssuesPage1 from '../api/__fixtures__/queryIssuesPage1.json' with { type: 'json' };
import queryIssuesPage2 from '../api/__fixtures__/queryIssuesPage2.json' with { type: 'json' };
import crudIssueRead from '../api/__fixtures__/crudIssueRead.json' with { type: 'json' };
import queryIssueEventsPage from '../api/__fixtures__/queryIssueEventsPage.json' with { type: 'json' };
import queryIssueDetail from '../api/__fixtures__/queryIssueDetail.json' with { type: 'json' };
import issueActivityPage from '../api/__fixtures__/issueActivityPage.json' with { type: 'json' };
import savedInsightsPage from '../api/__fixtures__/savedInsightsPage.json' with { type: 'json' };
import trend from '../api/__fixtures__/savedInsightTrend.json' with { type: 'json' };
import savedInsightThrottled from '../api/__fixtures__/savedInsightThrottled.json' with { type: 'json' };
import { POSTHOG_ACTION_IDS, POSTHOG_CONNECTED_ACCOUNT_PURPOSE, POSTHOG_PLUGIN_ID } from '../posthogContracts.js';
import { PosthogConfigurationDirectoryResultV1Schema } from '../connect/configurationContract.js';
import {
    POSTHOG_SAMPLE_WALK_STOPPED_SHORT_V1,
    PosthogSampledEventsResultV1Schema,
} from './detail/issueEventsContract.js';
import {
    POSTHOG_ACTIVITY_WALK_STOPPED_SHORT_V1,
    PosthogIssueActivityResultV1Schema,
} from './detail/issueActivityContract.js';
import { PosthogCodeVariablesResultV1Schema } from './detail/codeVariablesContract.js';
import { PosthogNativeOverviewResultV1Schema } from './detail/nativeOverviewContract.js';
import {
    POSTHOG_FAILURE_CODES,
    createPosthogCodeVariablesReader,
    createPosthogConfigurationDirectoryReader,
    createPosthogIssueActivityReader,
    createPosthogSampledEventsReader,
    createPosthogSourceEntryReader,
    getPosthogSourceEntry,
    readPosthogNativeOverview,
    listPosthogInstances,
    readPosthogCodeVariablesForIssue,
    readPosthogConfigurationDirectory,
    readPosthogSampledEvents,
    scanPosthogSource,
    toTriageSourceFailure,
} from './operations.js';
import { decodePosthogConfiguration, encodePosthogConfiguration } from './instance.js';
import { deriveTriageConfiguredSourceInstanceDigestV1 } from '@happier-dev/triage-sources/runtime';

// The purpose doubles as this plugin's connected-account contribution id, so the
// account ref names it in the one spelling the canonical local-id pattern admits.
const ACCOUNT = {
    service: { pluginId: 'happier.posthog', localId: POSTHOG_CONNECTED_ACCOUNT_PURPOSE },
    accountId: 'account-1',
} as const;

type MaterializeStub = (
    request: unknown,
    options: Readonly<{ signal?: AbortSignal }>,
) => Promise<unknown>;

type RequestStub = (
    input: Readonly<{ url: string; method?: string; body?: Uint8Array }>,
    options: Readonly<{ signal: AbortSignal }>,
) => Promise<unknown>;

function context(
    responses: readonly unknown[],
    statuses: readonly number[] = [],
    options: Readonly<{
        /** Extra response headers per call, merged over the JSON content type. */
        responseHeaders?: readonly Readonly<Record<string, string>>[];
        /** Replaces the host materialization boundary for one exact case. */
        materialize?: MaterializeStub;
        /** Replaces the HTTP boundary while retaining the action signal under test. */
        request?: RequestStub;
        /** Lets a cancellation/deadline case own the invocation's caller signal. */
        signal?: AbortSignal;
        /** Lets a mounted-deadline case own the host-stamped invocation surface. */
        surface?: PluginInvocationContext['surface'];
        /** The host-stamped caller provenance for the invocation under test. */
        caller?: PluginInvocationContext['caller'];
    }> = {},
) {
    let call = 0;
    const listAccounts = vi.fn(async () => ({
        status: 'complete' as const,
        accounts: [{
            account: ACCOUNT,
            displayName: 'PostHog production',
            state: 'connected' as const,
            connectedAccountOrigins: ['https://eu.posthog.com'],
            connectedAccountBases: ['https://eu.posthog.com'],
        }],
    }));
    const defaultMaterialize: MaterializeStub = async () => ({
        kind: 'httpHeaders' as const,
        headers: { authorization: 'Bearer secret' },
    });
    const materializeListedAccount = vi.fn(options.materialize ?? defaultMaterialize);
    const request = vi.fn(async (
        input: Parameters<RequestStub>[0],
        requestOptions: Readonly<{ signal: AbortSignal }>,
    ) => {
        if (options.request !== undefined) {
            return await options.request(input, requestOptions);
        }
        const index = call++;
        const body = responses[index];
        return {
            status: statuses[index] ?? 200,
            finalUrl: input.url,
            headers: {
                'content-type': 'application/json',
                ...(options.responseHeaders?.[index] ?? {}),
            },
            body: new TextEncoder().encode(JSON.stringify(body)),
        };
    });
    return {
        value: {
            signal: options.signal ?? new AbortController().signal,
            ...(options.surface === undefined ? {} : { surface: options.surface }),
            ...(options.caller === undefined ? {} : { caller: options.caller }),
            services: {
                connectedAccounts: { listAccounts, materializeListedAccount },
                http: { request },
            },
        } as unknown as PluginInvocationContext,
        listAccounts,
        materializeListedAccount,
        request,
    };
}

function configuredInstance() {
    const fixture = createTriageSourceV1Fixture();
    const encoded = encodePosthogConfiguration({
        v: 1,
        organizationUuid: '00000000-0000-4000-8000-0000000000a1',
        environments: [{
            teamPathId: 4821,
            teamUuid: '00000000-0000-4000-8000-0000000000d1',
            parentProjectId: 4820,
            displayName: 'Storefront production',
        }],
        scanWindowPolicy: {
            kind: 'exact',
            from: '2026-07-01T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
        },
        detailWindowPolicy: { kind: 'relative', durationMs: 30 * 86_400_000 },
    });
    if (!encoded.ok) throw new Error('fixture configuration must encode');
    return {
        ...fixture.configuredInstance,
        instance: {
            ...fixture.configuredInstance.instance,
            source: { pluginId: 'happier.posthog', localId: 'posthog-error-tracking' },
        },
        binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
        localInstanceKey: 'posthog-org:https://eu.posthog.com:00000000-0000-4000-8000-0000000000a1',
        configuration: { v: 1 as const, token: encoded.token },
    };
}

describe('PostHog Triage source operations', () => {
    it('executes the Account scan through registration and HTTP without a Machine', async () => {
        const h = context([queryIssuesPage1]);
        const kit = await createPluginTestkit({ manifest: POSTHOG_PLUGIN.manifest,
            module: { activate: POSTHOG_PLUGIN.activate, activateAccount }, services: h.value.services });
        try {
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.scan, { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 3 } }))
                .toMatchObject({ kind: 'page', observations: expect.arrayContaining([
                    expect.objectContaining({ kind: 'present', snapshot: expect.objectContaining({ title: "Cannot read properties of undefined (reading 'id')" }) }),
                ]) });
            expect(h.request).toHaveBeenCalledTimes(1);
        } finally { await kit.dispose(); }
    });
    it('projects the immutable environment UUID as the scope unit without changing entry identity', async () => {
        const result = await scanPosthogSource({ v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 3 } }, context([queryIssuesPage1]).value);
        expect(result.kind).toBe('page');
        if (result.kind === 'failed') return;
        expect(result.observations[0]).toMatchObject({
            localRef: { collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1' },
            snapshot: { scopeUnitId: '00000000-0000-4000-8000-0000000000d1' },
        });
    });
    function allEnvironmentsInstance() {
        const instance = configuredInstance();
        return {
            ...instance,
            configuration: { v: 1 as const, token: JSON.stringify({
                ...JSON.parse(instance.configuration.token),
                include: { kind: 'all' },
                environments: [],
            }) },
        };
    }

    it('scans every live environment for All, including a later provider directory page', async () => {
        const organization = '00000000-0000-4000-8000-0000000000a1';
        const next = `https://eu.posthog.com/api/organizations/${organization}/projects/?offset=1`;
        const directory = (index: number, continuation: string | null) => ({
            next: continuation,
            results: [{ ...projectsPage.results[index], organization }],
        });
        const host = context([directory(0, next), directory(1, null), { results: [], hasMore: false, limit: 10, offset: 0 }]);
        const register = vi.fn();
        await activate({ actions: { register }, connectedAccounts: { register: vi.fn() }, composerReferences: { register: vi.fn() } } as never);
        const handler = register.mock.calls.find(([id]) => id === POSTHOG_ACTION_IDS.scan)?.[1];
        const first = TriageScanResultV1Schema.parse(await handler({
            v: 1, instance: allEnvironmentsInstance(), page: { kind: 'initial', limit: 10 },
        }, host.value));
        expect(first.kind, JSON.stringify(first)).toBe('page');
        if (first.kind !== 'page') return;
        const secondHost = context([directory(0, next), directory(1, null), { results: [], hasMore: false, limit: 10, offset: 0 }]);
        const second = TriageScanResultV1Schema.parse(await handler({
            v: 1, instance: allEnvironmentsInstance(),
            page: { kind: 'continuation', continuation: first.continuation },
        }, secondHost.value));
        expect(second.kind).toBe('complete');
        expect(secondHost.request.mock.calls.at(-1)?.[0].url).toContain('/api/projects/4822/');
    });

    const localRef = {
        kindId: 'error-issue',
        collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
        entryId: '00000000-0000-4000-8000-000000000001',
    };

    it('reads an issue in a retained selected environment even if a sibling is missing', async () => {
        const base = configuredInstance();
        const configuration = decodePosthogConfiguration(base.configuration)!;
        const encoded = encodePosthogConfiguration({
            ...configuration,
            include: { kind: 'selected', unitIds: [
                configuration.environments[0]!.teamUuid, '00000000-0000-4000-8000-0000000000d2',
            ] },
        });
        if (!encoded.ok) throw new Error('fixture config');
        const instance = { ...base, configuration: { v: 1, token: encoded.token } };
        const host = context([crudIssueRead, queryIssueDetail]);
        await expect(getPosthogSourceEntry({ v: 1, instance, localRef }, host.value))
            .resolves.toMatchObject({ kind: 'present' });
        expect(host.request.mock.calls.map(([request]) => new URL(request.url).pathname))
            .toEqual([expect.stringContaining('/api/projects/4821/'), expect.stringContaining('/api/projects/4821/')]);

        const excluded = context([]);
        await expect(getPosthogSourceEntry({ v: 1, instance, localRef: {
            ...localRef, collisionScope: localRef.collisionScope.replace(/d1$/u, 'd3'),
        } }, excluded.value)).resolves.toMatchObject({
            kind: 'unresolved', failure: { code: POSTHOG_FAILURE_CODES.environmentNotConfigured },
        });
        expect(excluded.request).not.toHaveBeenCalled();
    });

    it('stops the live directory at the exact environment and refuses an absent one', async () => {
        const organization = '00000000-0000-4000-8000-0000000000a1';
        const directory = {
            next: `https://eu.posthog.com/api/organizations/${organization}/projects/?offset=1`,
            results: [{ ...projectsPage.results[0], organization }],
        };
        const host = context([], [], {
            request: async ({ url, method }) => {
                const continuation = new URL(url).searchParams.has('offset');
                const body = continuation ? {} : url.includes('/organizations/') ? directory
                    : method === 'POST' ? queryIssueDetail : crudIssueRead;
                return {
                    status: continuation ? 429 : 200,
                    finalUrl: url,
                    headers: { 'content-type': 'application/json' },
                    body: new TextEncoder().encode(JSON.stringify(body)),
                };
            },
        });
        const instance = allEnvironmentsInstance();
        await expect(getPosthogSourceEntry({ v: 1, instance, localRef }, host.value))
            .resolves.toMatchObject({ kind: 'present' });
        expect(host.request.mock.calls.map(([request]) => new URL(request.url).pathname))
            .toEqual([expect.stringContaining('/organizations/'), expect.stringContaining('/api/projects/4821/'), expect.stringContaining('/api/projects/4821/')]);

        const absent = context([{ ...directory, next: null, results: [] }]);
        await expect(getPosthogSourceEntry({ v: 1, instance, localRef }, absent.value))
            .resolves.toMatchObject({ kind: 'unresolved', failure: { code: POSTHOG_FAILURE_CODES.environmentNotConfigured } });
        expect(absent.request).toHaveBeenCalledTimes(1);
    });

    it('does not call an incomplete All environment directory a clean empty scan', async () => {
        const host = context([{ next: null, results: [{ invalid: true }] }]);
        const result = await scanPosthogSource({
            v: 1, instance: allEnvironmentsInstance(), page: { kind: 'initial', limit: 10 },
        }, host.value);
        expect(result).toMatchObject({ kind: 'failed', failure: { code: POSTHOG_FAILURE_CODES.malformedRows } });
    });

    it('retains readable environments from an incomplete All directory with explicit partial scan evidence', async () => {
        const host = context([{ next: null, results: [{
            ...projectsPage.results[0], organization: '00000000-0000-4000-8000-0000000000a1',
        }, { invalid: true }] }, { results: [], hasMore: false, limit: 10, offset: 0 }]);
        const result = await scanPosthogSource({
            v: 1, instance: allEnvironmentsInstance(), page: { kind: 'initial', limit: 10 },
        }, host.value);
        expect(result).toMatchObject({ kind: 'complete', evidence: {
            kind: 'partial', reason: POSTHOG_FAILURE_CODES.malformedRows,
        } });
        expect(host.request.mock.calls.at(-1)?.[0].url).toContain('/api/projects/4821/');
    });

    it('lists live environment scope units by immutable UUID through the registered read Action', async () => {
        const register = vi.fn();
        await activate({ actions: { register }, connectedAccounts: { register: vi.fn() }, composerReferences: { register: vi.fn() } } as never);
        const handler = register.mock.calls.find(([id]) => id === 'posthog/list-scope-units')?.[1];
        expect(handler).toBeTypeOf('function');
        const host = context([{ next: null, results: [{
            ...projectsPage.results[0], organization: '00000000-0000-4000-8000-0000000000a1',
        }] }]);
        const { instance: _instance, ...draft } = configuredInstance();
        const result = TriageListScopeUnitsResultV1Schema.parse(await handler({ v: 1, draft }, host.value));
        expect(result).toMatchObject({ kind: 'page', status: 'complete', units: [{
            id: '00000000-0000-4000-8000-0000000000d1',
            label: 'Storefront production',
            collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
        }] });
        const configured = TriageListScopeUnitsResultV1Schema.parse(await handler({
            v: 1, draft, mode: 'configured',
        }, context([]).value));
        expect(configured).toMatchObject({ kind: 'page', status: 'complete', units: [{
            id: '00000000-0000-4000-8000-0000000000d1',
        }] });
        expect(PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === POSTHOG_ACTION_IDS.listScopeUnits))
            .toMatchObject({ dangerLevel: 'safe', surfaces: expect.arrayContaining(['ui', 'agent', 'mcp', 'cli']) });
    });

    it('projects a retained renamed environment label without changing its known numeric route', async () => {
        const register = vi.fn();
        await activate({ actions: { register }, connectedAccounts: { register: vi.fn() }, composerReferences: { register: vi.fn() } } as never);
        const handler = register.mock.calls.find(([id]) => id === POSTHOG_ACTION_IDS.listScopeUnits)?.[1];
        const { instance: _instance, ...original } = configuredInstance();
        const draft = { ...original, configuration: { v: 1, token: JSON.stringify({
            ...JSON.parse(original.configuration.token),
            scopeUnits: [{ id: '00000000-0000-4000-8000-0000000000d1', label: 'Renamed production' }],
        }) } };
        const host = context([]);
        expect(TriageListScopeUnitsResultV1Schema.parse(await handler({ v: 1, draft, mode: 'configured' }, host.value)))
            .toMatchObject({ kind: 'page', status: 'complete', units: [{ label: 'Renamed production' }] });
        expect(host.request).not.toHaveBeenCalled();
    });

    it('routes an All write by live immutable environment identity inside its organization', async () => {
        const host = context([
            { next: null, results: [{
                ...projectsPage.results[0],
                organization: '00000000-0000-4000-8000-0000000000a1',
                id: 9999,
            }] },
            crudIssueRead,
            { success: true },
            { ...crudIssueRead, status: 'resolved' },
        ]);
        expect(await write(POSTHOG_ACTION_IDS.resolve, host, {
            instance: allEnvironmentsInstance(),
        })).toMatchObject({ kind: 'applied' });
        const patch = host.request.mock.calls.find(([request]) => (
            (request as Readonly<{ method?: string }>).method === 'PATCH'
        ));
        expect(patch?.[0].url).toContain('/api/projects/9999/error_tracking/issues/');
    });

    it('resolves new Selected UUID routing from the directory and never writes when that UUID is absent', async () => {
        const original = configuredInstance();
        const instance = { ...original, configuration: { v: 1 as const, token: JSON.stringify({
            ...JSON.parse(original.configuration.token), environments: [],
        }) } };
        const directory = { next: null, results: [{ ...projectsPage.results[0],
            organization: '00000000-0000-4000-8000-0000000000a1', id: 9999,
        }] };
        const host = context([directory, crudIssueRead, { success: true }, { ...crudIssueRead, status: 'resolved' }]);
        expect(await write(POSTHOG_ACTION_IDS.resolve, host, { instance })).toMatchObject({ kind: 'applied' });
        expect(host.request.mock.calls.find(([request]) => request.method === 'PATCH')?.[0].url)
            .toContain('/api/projects/9999/error_tracking/issues/');
        const absent = context([{ next: null, results: [] }]);
        expect(await write(POSTHOG_ACTION_IDS.resolve, absent, { instance }))
            .toMatchObject({ kind: 'failed', failure: { code: POSTHOG_FAILURE_CODES.environmentNotConfigured } });
        expect(absent.request.mock.calls.some(([request]) => request.method === 'PATCH')).toBe(false);
    });

    async function write(action: string, host: ReturnType<typeof context>, extra: object = {}, observeCancelledSettlement = false) {
        const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount }, services: host.value.services });
        try {
            const handler = kit.registration('actions', action);
            if (!handler) throw new Error(`Missing registered Action ${action}`);
            const input = {
                v: 1, instance: configuredInstance(),
                localRef: { kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1', entryId: crudIssueRead.id },
                ...extra,
            };
            // Only cancellation settlement needs observation before the Action RPC discards an aborted reply.
            return TriageTaskWriteResultV1Schema.parse(await (observeCancelledSettlement
                ? handler(input, host.value)
                : kit.invokeAction(action, input)));
        } finally {
            await kit.dispose();
        }
    }

    it.each([
        ['posthog/resolve-issue', {}, { status: 'resolved' }, '', { status: 'resolved' }],
        ['posthog/suppress-issue', {}, { status: 'suppressed' }, '', { status: 'suppressed' }],
        ['posthog/unsuppress-issue', {}, { status: 'active' }, '', { status: 'active' }],
        ['posthog/assign-issue', { assignee: { type: 'user', id: 42 } }, { assignee: { type: 'user', id: 42 } }, 'assign/', { assignee: { type: 'user', id: 42 } }],
        ['posthog/assign-issue', { assignee: null }, { assignee: null }, 'assign/', { assignee: null }],
    ])('dispatches %s once on the configured Team and confirms CRUD truth', async (action, extra, body, suffix, changed) => {
        const before = action === 'posthog/unsuppress-issue' ? { ...crudIssueRead, status: 'suppressed' } : crudIssueRead;
        const host = context([before, { success: true }, { ...crudIssueRead, ...changed }]);
        const result = await write(action, host, extra);
        expect(result).toMatchObject({ kind: 'applied', observation: { localRef: { entryId: crudIssueRead.id } } });
        const requests = host.request.mock.calls.map(([request]) => request);
        expect(requests).toMatchObject([
            { method: 'GET' },
            { method: 'PATCH', url: `https://eu.posthog.com/api/projects/4821/error_tracking/issues/${crudIssueRead.id}/${suffix}`, body: new TextEncoder().encode(JSON.stringify(body)), redirect: 'manual' },
            { method: 'GET' },
        ]);
        expect(requests).toHaveLength(3);
        const declaration = PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === action);
        expect(declaration).toMatchObject({ dangerLevel: 'writesRemote', confirmation: expect.any(Object), surfaces: expect.arrayContaining(['agent', 'mcp', 'cli', 'ui']) });
    });

    it.each([
        ['posthog/resolve-issue', 'active', 'resolved'],
        ['posthog/suppress-issue', 'active', 'suppressed'],
        ['posthog/unsuppress-issue', 'suppressed', 'active'],
    ])('confirms lost %s replies without replay', async (action, previousStatus, nextStatus) => {
        for (const changed of [true, false]) {
            const host = context([]);
            host.request.mockImplementationOnce(async (input) => ({ status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify({ ...crudIssueRead, status: previousStatus })) }));
            host.request.mockRejectedValueOnce(new Error('answer lost'));
            host.request.mockImplementationOnce(async (input) => ({ status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify({ ...crudIssueRead, status: changed ? nextStatus : previousStatus })) }));
            expect(await write(action, host)).toMatchObject({ kind: changed ? 'applied' : 'uncertain' });
            expect(host.request.mock.calls).toHaveLength(3);
        }
    });

    it('takes a person’s own press as the yes for a PostHog change that can be undone and for revealing variables, and still asks everybody else', () => {
        const asks = (id: string, surface: string, authority?: 'present_user') => {
            const action = PLUGIN_MANIFEST.contributes.actions?.find(value => value.id === id);
            if (!action) throw new Error(`Missing Action: ${id}`);
            return pluginActionRequiresPresentUserIntent(PluginActionContributionV2Schema.parse(action), surface, {}, authority);
        };
        const direct = [POSTHOG_ACTION_IDS.resolve, POSTHOG_ACTION_IDS.unsuppress, POSTHOG_ACTION_IDS.assign,
            POSTHOG_ACTION_IDS.codeVariables];
        expect(direct.filter(id => asks(id, 'ui', 'present_user'))).toEqual([]);
        expect(direct.filter(id => !asks(id, 'agent') || !asks(id, 'ui'))).toEqual([]);
        // Events PostHog drops meanwhile are lost for good.
        expect(asks(POSTHOG_ACTION_IDS.suppress, 'ui', 'present_user')).toBe(true);
    });

    it('refuses a different PostHog CRUD identity before dispatch', async () => {
        const host = context([{ ...crudIssueRead, id: '00000000-0000-4000-8000-000000000099' }]);
        expect(await write('posthog/resolve-issue', host)).toMatchObject({ kind: 'failed', failure: { class: 'unsupportedContract' } });
        expect(host.request.mock.calls).toHaveLength(1);
    });

    it('returns uncertainty when PostHog confirmation is unreadable', async () => {
        const host = context([crudIssueRead, { success: true }, {}]);
        expect(await write('posthog/resolve-issue', host)).toMatchObject({ kind: 'uncertain', failure: { class: 'unsupportedContract' } });
    });

    it('refuses an unconfigured PostHog Team before credential materialization', async () => {
        const host = context([]);
        expect(await write('posthog/resolve-issue', host, { localRef: { kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000ff', entryId: crudIssueRead.id } })).toMatchObject({ kind: 'failed', failure: { class: 'unsupportedContract' } });
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('refuses an unavailable selected Account before PostHog mutation HTTP', async () => {
        const host = context([]);
        host.materializeListedAccount.mockRejectedValue(new Error('selected account unavailable'));
        expect(await write('posthog/resolve-issue', host)).toMatchObject({ kind: 'failed', failure: { class: 'authentication' } });
        expect(host.request).not.toHaveBeenCalled();
    });

    it.each(['posthog/resolve-issue', 'posthog/suppress-issue', 'posthog/unsuppress-issue'])('does not confirm a permission-rejected %s write', async (action) => {
        const host = context([crudIssueRead, {}], [200, 403]);
        expect(await write(action, host)).toMatchObject({ kind: 'failed', failure: { class: 'permission' } });
        expect(host.request.mock.calls).toHaveLength(2);
    });

    it('requires exact PostHog assignee type and id on confirmation', async () => {
        const host = context([crudIssueRead, { success: true }, { ...crudIssueRead, assignee: { type: 'role', id: 42 } }]);
        expect(await write('posthog/assign-issue', host, { assignee: { type: 'user', id: 42 } })).toMatchObject({ kind: 'uncertain' });
    });

    it('keeps authoritative PostHog CRUD status when query enrichment still has the old state', async () => {
        const host = context([{ ...crudIssueRead, status: 'resolved' }, { ...queryIssueDetail, status: 'active' }]);
        const result = await getPosthogSourceEntry({
            v: 1, instance: configuredInstance(),
            localRef: { kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1', entryId: crudIssueRead.id },
        }, host.value);
        expect(result).toMatchObject({ kind: 'present', snapshot: { state: { presentation: 'resolved' } } });
    });

    it('reads named assignment choices only when the mounted assignment section asks for them', async () => {
        const input = { v: 1, instance: configuredInstance(), localRef: {
            kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1', entryId: crudIssueRead.id,
        } };
        const roleId = '00000000-0000-4000-8000-000000000042';
        const host = context([
            { ...crudIssueRead, assignee: { type: 'user', id: 42 } }, queryIssueDetail,
            { results: [{ user: { id: 42, first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' } }], next: null },
            { results: [{ id: roleId, name: 'On call' }], next: null },
        ]);
        const result = PosthogNativeOverviewResultV1Schema.parse(await readPosthogNativeOverview({ ...input, includeAssignees: true }, host.value));
        expect(result).toMatchObject({ assignment: { kind: 'ready', current: { type: 'user', id: 42 }, choices: [
            { assignee: { type: 'user', id: 42 }, name: 'Ada Lovelace' },
            { assignee: { type: 'role', id: roleId }, name: 'On call' },
        ] } });
        expect(host.request.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
            `/api/projects/4821/error_tracking/issues/${crudIssueRead.id}/`, '/api/projects/4821/error_tracking/query/issue/',
            '/api/organizations/00000000-0000-4000-8000-0000000000a1/members/',
            '/api/organizations/00000000-0000-4000-8000-0000000000a1/roles/',
        ]);
        const ordinary = context([crudIssueRead, queryIssueDetail]);
        await readPosthogNativeOverview(input, ordinary.value);
        expect(ordinary.request).toHaveBeenCalledTimes(2);
        const forbidden = context([crudIssueRead, queryIssueDetail, {}, { results: [], next: null }], [200, 200, 403, 200]);
        expect(await readPosthogNativeOverview({ ...input, includeAssignees: true }, forbidden.value)).toMatchObject({
            observation: { kind: 'present' }, assignment: { kind: 'unavailable', failure: { class: 'permission' } },
        });
        expect(forbidden.request).toHaveBeenCalledTimes(4);
    });

    it('follows the provider member pages and preserves an unreadable directory as a failure', async () => {
        const input = { v: 1, instance: configuredInstance(), localRef: {
            kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1', entryId: crudIssueRead.id,
        }, includeAssignees: true };
        const path = '/api/organizations/00000000-0000-4000-8000-0000000000a1/members/';
        const host = context([
            { ...crudIssueRead, assignee: null }, queryIssueDetail,
            { results: [{ user: { id: 41, email: 'first@example.com' } }], next: `https://eu.posthog.com${path}?limit=1&offset=1` },
            { results: [], next: null },
            { results: [{ user: { id: 42, first_name: 'Ada', last_name: 'Lovelace' } }], next: null },
        ]);
        expect(await readPosthogNativeOverview(input, host.value)).toMatchObject({ assignment: {
            kind: 'ready', current: null, choices: [
                { name: 'first@example.com', assignee: { type: 'user', id: 41 } },
                { name: 'Ada Lovelace', assignee: { type: 'user', id: 42 } },
            ],
        } });
        expect(new URL(host.request.mock.calls[4]![0].url).searchParams.get('offset')).toBe('1');
        const malformed = context([crudIssueRead, queryIssueDetail, { results: [], next: 'https://eu.posthog.com/wrong-page/?offset=1' }, { results: [], next: null }]);
        expect(await readPosthogNativeOverview(input, malformed.value)).toMatchObject({ assignment: { kind: 'unavailable', failure: { code: POSTHOG_FAILURE_CODES.responseUnreadable } } });
        expect(malformed.request).toHaveBeenCalledTimes(4);
    });

    it('does not confirm clearing from missing or unreadable assignee metadata', async () => {
        for (const assignee of [undefined, 'unreadable', { type: 'user', id: null }]) {
            const host = context([crudIssueRead, { success: true }, { ...crudIssueRead, assignee }]);
            expect(await write(POSTHOG_ACTION_IDS.assign, host, { assignee: null })).toMatchObject({ kind: 'uncertain' });
            expect(host.request.mock.calls.filter(([request]) => request.method === 'PATCH')).toHaveLength(1);
        }
    });

    it.each([
        [POSTHOG_ACTION_IDS.resolve, {}],
        [POSTHOG_ACTION_IDS.suppress, {}],
        [POSTHOG_ACTION_IDS.unsuppress, {}],
        [POSTHOG_ACTION_IDS.assign, { assignee: { type: 'user', id: 42 } }],
    ])('keeps a cancelled %s dispatch uncertain and does not replay', async (action, extra) => {
        const controller = new AbortController();
        const host = context([], [], { signal: controller.signal });
        host.request.mockImplementationOnce(async (input) => ({ status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(crudIssueRead)) }));
        host.request.mockImplementationOnce(async () => { controller.abort(); throw new Error('cancelled after send'); });
        expect(await write(action, host, extra, true)).toMatchObject({ kind: 'uncertain', failure: { code: POSTHOG_FAILURE_CODES.cancelled } });
        expect(host.request.mock.calls).toHaveLength(2);
    });

    it('propagates caller cancellation through each registered Triage read', async () => {
        const instance = configuredInstance();
        const { instance: _identity, ...draft } = instance;
        const localRef = { kindId: 'error-issue', collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1', entryId: crudIssueRead.id };
        const entry = { v: 1, instance, localRef };
        const page = { kind: 'initial', limit: 3 };
        const directory = { v: 1, binding: instance.binding, page: { kind: 'initial' } };
        const failure = { class: 'transient', code: POSTHOG_FAILURE_CODES.cancelled };
        const unavailable = { kind: 'unavailable', failure };
        const cases: ReadonlyArray<readonly [action: string, input: JsonValue, settlement: object]> = [
            [POSTHOG_ACTION_IDS.listInstances, { v: 1 }, { candidates: [], failures: [{ binding: instance.binding, failure }] }],
            [POSTHOG_ACTION_IDS.configuration, { ...directory, kind: 'organizations' }, unavailable],
            [POSTHOG_ACTION_IDS.configuration, { ...directory, kind: 'environments', organizationUuid: projectsPage.results[0]!.organization }, unavailable],
            [POSTHOG_ACTION_IDS.listScopeUnits, { v: 1, draft }, { kind: 'failed', failure }],
            [POSTHOG_ACTION_IDS.scan, { v: 1, instance, page }, { kind: 'failed', failure }],
            [POSTHOG_ACTION_IDS.scan, { v: 1, instance, page, sort: { field: 'updated', direction: 'desc' } }, { kind: 'failed', failure }],
            [POSTHOG_ACTION_IDS.get, entry, { kind: 'unresolved', failure }],
            [POSTHOG_ACTION_IDS.nativeOverview, entry, { observation: { kind: 'unresolved', failure } }],
            [POSTHOG_ACTION_IDS.issueEvents, { ...entry, limit: 3 }, unavailable],
            [POSTHOG_ACTION_IDS.issueActivity, { ...entry, limit: 3 }, unavailable],
            [POSTHOG_ACTION_IDS.codeVariables, {
                ...entry,
                selectedUuid: '00000000-0000-4000-8000-0000000000f1',
                selectedOffset: 0,
                frozenRequest: {
                    v: 1, issueId: localRef.entryId, from: '2026-07-16T00:00:00.000Z', to: '2026-08-15T00:00:00.000Z',
                    filterTestAccounts: false, onlyAppFrames: false,
                    include: ['exception', 'stacktrace', 'navigation', 'correlation'], limit: 3, offset: 0,
                },
            }, unavailable],
        ];
        for (const [action, input, settlement] of cases) {
            const caller = new AbortController();
            const host = context([], [], {
                signal: caller.signal,
                request: async () => {
                    caller.abort();
                    return await new Promise(() => {});
                },
            });
            const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount }, services: host.value.services });
            try {
                // Observe the provider's typed result before the Action RPC discards the cancelled reply.
                const handler = kit.registration('actions', action);
                if (handler === undefined) throw new Error(`Missing registered Action ${action}`);
                expect(await handler(input, host.value), action).toMatchObject(settlement);
                expect(host.request.mock.calls.map(([, options]) => options.signal.aborted), action).toEqual([true]);
            } finally {
                await kit.dispose();
            }
        }
    });

    it('refuses a native credential binding before account or provider access', async () => {
        const host = context([]);
        const result = await scanPosthogSource({
            v: 1,
            instance: { ...configuredInstance(), binding: {
                purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE,
                source: 'native',
                service: ACCOUNT.service,
            } },
            page: { kind: 'initial', limit: 30 },
        }, host.value);
        expect(result).toMatchObject({ kind: 'failed', failure: { class: 'unsupportedContract' } });
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('discovers one non-durable candidate per organization using each exact listed account', async () => {
        const host = context([organizationsPage, projectsPage]);

        const result = await listPosthogInstances({ v: 1 }, host.value);

        expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
        // Both fixture directory pages still carry a provider `next`, and discovery
        // reads exactly one bounded page per route rather than crawling. An instance may
        // therefore be unrepresented, which is `incomplete` — `complete` would claim a
        // finished per-account discovery this source did not perform.
        expect(result.kind).toBe('incomplete');
        if (result.kind === 'failed') return;
        expect(result.candidates).toHaveLength(1);
        expect(result.candidates[0]).toMatchObject({
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            // The organization uuid is the one the fixture organization page returns.
            localInstanceKey: 'posthog-org:https://eu.posthog.com:00000000-0000-4000-8000-0000000000b1',
            keyStability: 'locatorDerived',
        });
        expect(host.listAccounts).toHaveBeenCalledWith(
            { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE },
            { signal: host.value.signal },
        );
        expect(host.materializeListedAccount).toHaveBeenCalledWith(expect.objectContaining({
            purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE,
            account: ACCOUNT,
            materialization: {
                kind: 'httpHeaders',
                origin: 'https://eu.posthog.com',
                headerNames: ['authorization'],
            },
        }), { signal: expect.any(AbortSignal) });
    });

    /**
     * `next` is the only field that says whether more pages exist, and this walk reads
     * one page per route. A `next` the parser cannot read used to fold into "absent",
     * which is the one reading it must never take: it turns *I do not know* into *this
     * is the last page*, and discovery then reports COMPLETE while the provider is still
     * offering organizations and environments the user never sees.
     *
     * Both pages below are otherwise finished walks — `next: null`, no skipped rows — so
     * the only thing that can move this result off `complete` is the malformed field.
     */
    it('never reports discovery complete on a pagination field it could not read', async () => {
        const host = context([
            { ...organizationsPage, next: { url: 'https://eu.posthog.com/api/organizations/?offset=1' } },
            { ...projectsPage, next: null },
        ]);

        const result = await listPosthogInstances({ v: 1 }, host.value);

        expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
        expect(result.kind).toBe('incomplete');
        if (result.kind !== 'incomplete') return;
        expect(result.failure).toEqual({
            class: 'unknown',
            code: POSTHOG_FAILURE_CODES.discoveryPageBounded,
        });
        // The valid rows on that page are still published: a pagination field this
        // parser could not read is not a reason to discard an organization it could.
        expect(result.candidates).toHaveLength(1);
    });

    it('still offers an editable candidate when a whole discovered environment set cannot fit one configuration', async () => {
        // The configuration token is bounded, and a real organization can expose more
        // environments than one token holds. Dropping the organization leaves a
        // first-time reader with no row, so no draft, so no way to open the native
        // editor and choose the smaller subset that would fit — a dead end that no
        // amount of retrying escapes. The bound itself is correct and stays.
        const environmentCount = 12;
        const environments = Array.from({ length: environmentCount }, (_unused, index) => ({
            id: 5000 + index,
            uuid: `00000000-0000-4000-8000-0000000000${(0xd0 + index).toString(16)}`,
            organization: '00000000-0000-4000-8000-0000000000b1',
            project_id: 4820,
            name: `Storefront environment ${String(index).padStart(2, '0')} ${'x'.repeat(Math.ceil(MAX_TRIAGE_CONFIGURATION_TOKEN_UTF8_BYTES_V1 / environmentCount))}`,
        }));
        const host = context([
            { ...organizationsPage, next: null },
            { count: environments.length, next: null, previous: null, results: environments },
        ]);

        const result = await listPosthogInstances({ v: 1 }, host.value);

        expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
        if (result.kind === 'failed') throw new Error('discovery must still publish candidates');
        expect(result.candidates).toHaveLength(1);
        const draft = result.candidates[0];
        if (draft === undefined) throw new Error('the over-bound organization must stay selectable');
        const decoded = decodePosthogConfiguration(draft.configuration);
        expect(decoded).not.toBeNull();
        expect(decoded?.organizationUuid).toBe('00000000-0000-4000-8000-0000000000b1');
        // A bounded starting subset the user can widen or narrow in the editor, not the
        // whole set and not nothing.
        expect(decoded?.environments.length).toBeGreaterThan(0);
        expect(decoded?.environments.length).toBeLessThan(environments.length);
        // The draft is smaller than what discovery saw, so the listing is not complete
        // and says which condition made it partial.
        expect(result.kind).toBe('incomplete');
        if (result.kind !== 'incomplete') return;
        expect(result.failure).toEqual({
            class: 'unknown',
            code: POSTHOG_FAILURE_CODES.discoveryEnvironmentsBounded,
        });
    });

    it('reads only the requested organization directory page and exposes the next page', async () => {
        const secondOrganization = {
            ...organizationsPage.results[0],
            id: '00000000-0000-4000-8000-0000000000b2',
            name: 'Second organization',
        };
        const host = context([organizationsPage, {
            count: 2,
            next: null,
            previous: organizationsPage.next,
            results: [secondOrganization],
        }]);
        const binding = { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT };

        const first = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding,
            page: { kind: 'initial' },
        }, host.value);
        expect(() => PosthogConfigurationDirectoryResultV1Schema.parse(first)).not.toThrow();
        expect(first).toMatchObject({
            kind: 'organizations',
            rows: [{ organizationUuid: organizationsPage.results[0]?.id }],
            next: organizationsPage.next,
        });
        expect(host.request).toHaveBeenCalledTimes(1);
        if (first.kind !== 'organizations' || first.next === undefined) return;

        const second = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding,
            page: { kind: 'continuation', next: first.next },
        }, host.value);
        expect(second).toMatchObject({
            kind: 'organizations',
            rows: [{ organizationUuid: secondOrganization.id }],
        });
        expect(second.kind === 'organizations' ? second.next : undefined).toBeUndefined();
        expect(host.request).toHaveBeenCalledTimes(2);
    });

    it('reads a later environment page only through its explicit continuation', async () => {
        const laterEnvironment = {
            ...projectsPage.results[0],
            id: 4822,
            uuid: '00000000-0000-4000-8000-0000000000d2',
            name: 'Storefront staging',
        };
        const host = context([projectsPage, {
            count: 2,
            next: null,
            previous: projectsPage.next,
            results: [laterEnvironment],
        }]);
        const input = {
            v: 1 as const,
            kind: 'environments' as const,
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            organizationUuid: organizationsPage.results[0]?.id,
        };

        const first = await readPosthogConfigurationDirectory({
            ...input,
            page: { kind: 'initial' },
        }, host.value);
        if (first.kind !== 'environments' || first.next === undefined) {
            throw new Error('fixture first environment page must expose a continuation');
        }
        expect(host.request).toHaveBeenCalledTimes(1);

        const second = await readPosthogConfigurationDirectory({
            ...input,
            page: { kind: 'continuation', next: first.next },
        }, host.value);

        expect(second).toMatchObject({
            kind: 'environments',
            rows: [{ teamPathId: laterEnvironment.id, teamUuid: laterEnvironment.uuid }],
        });
        expect(second.kind === 'environments' ? second.next : undefined).toBeUndefined();
        expect(host.request).toHaveBeenCalledTimes(2);
    });

    it('keeps valid environment rows but reports an unsafe provider next as incomplete', async () => {
        const host = context([{ ...projectsPage, next: 'https://attacker.invalid/projects/?offset=2' }]);
        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'environments',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            organizationUuid: organizationsPage.results[0]?.id,
            page: { kind: 'initial' },
        }, host.value);

        expect(() => PosthogConfigurationDirectoryResultV1Schema.parse(result)).not.toThrow();
        expect(result).toMatchObject({ kind: 'environments', incomplete: true });
        expect(result.kind === 'environments'
            ? result.rows.map((row) => row.teamUuid)
            : []).toContain(projectsPage.results[0]?.uuid);
        expect(result.kind === 'environments' ? result.next : undefined).toBeUndefined();
        expect(host.request).toHaveBeenCalledTimes(1);
    });

    it.each([
        { origins: [], code: POSTHOG_FAILURE_CODES.originUnavailable },
        { origins: ['https://eu.posthog.com', 'https://us.posthog.com'], code: POSTHOG_FAILURE_CODES.originAmbiguous },
    ])('rejects configuration with $code before materializing credentials or opening HTTP', async ({ origins, code }) => {
        const host = context([]);
        host.listAccounts.mockResolvedValueOnce({
            status: 'complete',
            accounts: [{
                account: ACCOUNT,
                displayName: 'PostHog production',
                state: 'connected',
                connectedAccountOrigins: origins,
                connectedAccountBases: origins,
            }],
        });

        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            page: { kind: 'initial' },
        }, host.value);

        expect(PosthogConfigurationDirectoryResultV1Schema.parse(result)).toEqual({
            kind: 'unavailable',
            failure: { class: 'unsupportedContract', code },
        });
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('preserves a long same-origin advancing continuation without a source-local URL cap', async () => {
        const next = `https://eu.posthog.com/api/organizations/?offset=1&cursor=${'a'.repeat(9 * 1024)}`;
        const host = context([{ ...organizationsPage, next }]);
        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            page: { kind: 'initial' },
        }, host.value);

        expect(result).toMatchObject({ kind: 'organizations', next });
        expect(result.kind === 'organizations' ? result.incomplete : true).toBeUndefined();
    });

    it('omits only an oversized provider continuation and states that the directory is incomplete', async () => {
        const next = `https://eu.posthog.com/api/organizations/?offset=1&cursor=${'a'.repeat(
            EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        )}`;
        const host = context([{ ...organizationsPage, next }]);
        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            page: { kind: 'initial' },
        }, host.value);

        expect(PosthogConfigurationDirectoryResultV1Schema.safeParse(result).success).toBe(true);
        expect(isExternalActionResultWithinResponseEnvelopeLimitV1(result)).toBe(true);
        expect(result.kind).toBe('organizations');
        if (result.kind !== 'organizations') return;
        expect(result.rows).toHaveLength(1);
        expect(result.next).toBeUndefined();
        expect(result.incomplete).toBe(true);
    });

    it('projects a provider-overdelivered directory page instead of rejecting every row', async () => {
        const host = context([{
            ...organizationsPage,
            results: Array.from({ length: 101 }, () => organizationsPage.results[0]),
        }]);
        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            page: { kind: 'initial' },
        }, host.value);

        expect(() => PosthogConfigurationDirectoryResultV1Schema.parse(result)).not.toThrow();
        expect(result).toMatchObject({ kind: 'organizations', incomplete: true });
        expect(result.kind === 'organizations' ? result.rows : []).toHaveLength(1);
    });

    it('deduplicates repeated organization rows before discovery reads their environments', async () => {
        const host = context([{
            ...organizationsPage,
            next: null,
            results: [organizationsPage.results[0], organizationsPage.results[0]],
        }, { ...projectsPage, next: null }]);

        const result = await listPosthogInstances({ v: 1 }, host.value);

        expect(result.kind).toBe('complete');
        if (result.kind === 'failed') return;
        expect(result.candidates).toHaveLength(1);
        expect(host.request).toHaveBeenCalledTimes(2);
    });

    it('does not publish a directory continuation whose offset does not advance', async () => {
        const host = context([{
            ...organizationsPage,
            next: 'https://eu.posthog.com/api/organizations/?limit=100&offset=0',
        }]);
        const result = await readPosthogConfigurationDirectory({
            v: 1,
            kind: 'organizations',
            binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
            page: { kind: 'initial' },
        }, host.value);

        expect(result).toMatchObject({ kind: 'organizations', incomplete: true });
        expect(result.kind === 'organizations' ? result.next : undefined).toBeUndefined();
        expect(host.request).toHaveBeenCalledTimes(1);
    });

    it('returns a bounded scan page and carries frozen geometry only in its continuation', async () => {
        const host = context([queryIssuesPage1, queryIssuesPage2]);
        const instance = configuredInstance();

        const first = await scanPosthogSource({
            v: 1,
            instance,
            page: { kind: 'initial', limit: 3 },
        }, host.value);

        expect(() => TriageScanResultV1Schema.parse(first)).not.toThrow();
        expect(first.kind).toBe('page');
        if (first.kind !== 'page') return;
        expect(first.observations).toHaveLength(3);
        expect(first.continuation.token).not.toContain('Bearer');
        expect(JSON.parse(first.continuation.token)).toMatchObject({
            sourceInstanceDigest: deriveTriageConfiguredSourceInstanceDigestV1(instance),
            environmentTeamUuid: '00000000-0000-4000-8000-0000000000d1',
        });
        expect(JSON.parse(first.continuation.token)).not.toHaveProperty('environmentIndex');

        const second = await scanPosthogSource({
            v: 1,
            instance,
            page: { kind: 'continuation', continuation: first.continuation },
        }, host.value);
        expect(() => TriageScanResultV1Schema.parse(second)).not.toThrow();
        expect(second.kind).toBe('complete');
        expect(host.request).toHaveBeenCalledTimes(2);
    });

    it('preserves a continuation at the shared paging boundary', async () => {
        const geometry = (offset: number, pad: number): string => JSON.stringify({
            v: 1,
            sourceInstanceDigest: deriveTriageConfiguredSourceInstanceDigestV1(configuredInstance()),
            environmentTeamUuid: '00000000-0000-4000-8000-0000000000d1',
            offset,
            from: `2026-07-01T00:00:00.000Z${'x'.repeat(pad)}`,
            to: null,
            nativeLimit: 3,
            // The walk's carried caveats travel in the token, so they are part of
            // the geometry whose width decides whether the NEXT one still fits.
            walkHealth: [],
        });
        const pad = MAX_TRIAGE_PAGING_TOKEN_UTF8_BYTES_V1
            - new TextEncoder().encode(geometry(12, 0)).byteLength;

        const host = context([{ ...queryIssuesPage1, nextOffset: 12 }]);
        const result = await scanPosthogSource({
            v: 1,
            instance: configuredInstance(),
            page: { kind: 'continuation', continuation: { v: 1, token: geometry(9, pad) } },
        }, host.value);

        expect(() => TriageScanResultV1Schema.parse(result)).not.toThrow();
        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.observations).toHaveLength(3);
        expect(result.continuation.token).toBe(geometry(12, pad));
    });

    /**
     * A walk's pages are separate invocations of this source, so a caveat one
     * page established has nowhere to live but the continuation it mints.
     *
     * Without that, page one skipping an undecodable row and page two running
     * clean out of `hasMore` settled the whole pass as `walkFinished` — and the
     * aggregate reads exactly that member to claim lane exhaustion, whose
     * exhausted-replaces branch then deletes every retained row the truncated
     * walk did not name. The falsifier is any later page that can erase an
     * earlier page's caveat.
     */
    it('never finishes a walk clean when an earlier page skipped a row', async () => {
        const malformed = { id: 'not-a-uuid', status: 'active' };
        const host = context([
            { ...queryIssuesPage1, results: [...queryIssuesPage1.results, malformed,
                { ...queryIssuesPage1.results[0], id: '00000000-0000-4000-8000-000000000099', status: 42 }] },
            { ...queryIssuesPage2, hasMore: false, nextOffset: null },
        ]);
        const instance = configuredInstance();

        const first = await scanPosthogSource({
            v: 1,
            instance,
            page: { kind: 'initial', limit: 5 },
        }, host.value);
        expect(() => TriageScanResultV1Schema.parse(first)).not.toThrow();
        expect(first.kind).toBe('page');
        if (first.kind !== 'page') return;
        expect(first.observations.map(row => row.localRef.entryId))
            .toEqual(queryIssuesPage1.results.map(row => row.id));
        expect(first.evidence).toEqual({
            kind: 'partial',
            reason: POSTHOG_FAILURE_CODES.malformedRows,
            omittedItemCount: 2,
        });

        const second = await scanPosthogSource({
            v: 1,
            instance,
            page: { kind: 'continuation', continuation: first.continuation },
        }, host.value);
        expect(() => TriageScanResultV1Schema.parse(second)).not.toThrow();
        expect(second.kind).toBe('complete');
        if (second.kind !== 'complete') return;
        // Names only: the omitted count belongs to the call that omitted the row,
        // so the aggregate's per-page `observations + omittedItemCount <= limit`
        // check stays exact.
        expect(second.evidence).toEqual({
            kind: 'partial',
            reason: POSTHOG_FAILURE_CODES.malformedRows,
        });
        // The clean page's own rows are untouched by the caveat it carries.
        expect(second.observations.length).toBeGreaterThan(0);
    });

    it.each([
        [200, undefined], [403, 'permission'], [404, 'unknown'], [429, 'rateLimit'], [500, 'transient'],
    ] as const)('keeps native severity and typed enrichment status from the sole CRUD-first read (%s)', async (queryStatus, failureClass) => {
        const host = context([crudIssueRead, queryStatus === 200 ? queryIssueDetail : {}], [200, queryStatus]);
        const result = await readPosthogNativeOverview({
            v: 1,
            instance: configuredInstance(),
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
        }, host.value);
        expect(PosthogNativeOverviewResultV1Schema.parse(result)).toMatchObject({
            observation: { kind: 'present' }, severity: 'high',
        });
        if (queryStatus === 200) expect(result).not.toHaveProperty('enrichmentFailure');
        else expect(result.enrichmentFailure).toMatchObject({ class: failureClass });
        if (queryStatus === 200) {
            // The query plane's own sparkline: equal-width buckets across the detail window, oldest first.
            const trend = result.trend ?? [];
            expect(trend.map((point) => point.count)).toEqual([0, 0, 0, 0, 1, 2, 4, 6, 9, 11, 13, 12]);
            const steps = trend.slice(1).map((point, index) => point.atMs - trend[index]!.atMs);
            expect(new Set(steps).size).toBe(1);
            expect(steps[0]).toBeGreaterThan(0);
        } else {
            expect(result).not.toHaveProperty('trend');
        }
        expect(host.request.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST']);
        // The private result must never leak into the aggregate observation ABI.
        expect(TriageGetResultV1Schema.parse(result.observation)).toEqual(result.observation);
        expect(result.observation).not.toHaveProperty('enrichmentFailure');
    });

    it.each(['malformedBody', 'scopeRefusal'] as const)('retains the issued get identity for a registered %s failure', async (failure) => {
        const requestId = 'adf83505-9059-461a-8eb6-c24f30241888';
        const h = context([{}]);
        const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount }, services: h.value.services });
        try {
            const result = TriageGetResultV1Schema.parse(await kit.invokeAction(POSTHOG_ACTION_IDS.get, {
                v: 1, instance: configuredInstance(), localRef: {
                    kindId: 'error-issue', entryId: crudIssueRead.id,
                    collisionScope: `posthog:https://eu.posthog.com:${failure === 'scopeRefusal'
                        ? '00000000-0000-4000-8000-0000000000ff' : '00000000-0000-4000-8000-0000000000d1'}`,
                },
            }, { surface: 'ui', requestId }));
            expect(result).toMatchObject({ kind: 'unresolved', failure: { class: 'unsupportedContract', requestId } });
        } finally { await kit.dispose(); }
    });

    it('performs CRUD-first get and returns one strict present observation', async () => {
        const host = context([crudIssueRead, queryIssueDetail]);
        const instance = configuredInstance();
        const result = await getPosthogSourceEntry({
            v: 1,
            instance,
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
        }, host.value);

        expect(() => TriageGetResultV1Schema.parse(result)).not.toThrow();
        expect(result).toMatchObject({
            kind: 'present',
            localRef: { kindId: 'error-issue' },
            snapshot: { title: "Cannot read properties of undefined (reading 'id')", scopeLabel: 'Storefront production' },
        });
        if (result.kind !== 'present') return;
        expect(result.snapshot.facts.map((fact) => fact.id)).toEqual([
            'posthog/occurrences',
            'posthog/function',
            'posthog/top-frame',
            'posthog/release',
            'posthog/last-seen',
            'posthog/users',
            'posthog/sessions',
            'posthog/source',
            'posthog/library',
            'posthog/first-seen',
            'posthog/severity',
        ]);
        expect(result.snapshot.facts[0]?.value).toMatchObject({ kind: 'number', value: 1842 });
        expect(result.snapshot.projectionTruncated).not.toBe(true);
        expect(host.request.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST']);
    });

    it('reads an exact configured issue even when discovery returned no candidates', async () => {
        const host = context([crudIssueRead, queryIssueDetail]);
        host.listAccounts.mockResolvedValueOnce({ status: 'complete', accounts: [] });

        const discovered = await listPosthogInstances({ v: 1 }, host.value);
        expect(discovered).toEqual({ kind: 'complete', candidates: [], failures: [] });

        const result = await getPosthogSourceEntry({
            v: 1,
            instance: configuredInstance(),
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
        }, host.value);

        expect(result).toMatchObject({ kind: 'present', snapshot: { title: "Cannot read properties of undefined (reading 'id')" } });
        expect(host.listAccounts).toHaveBeenCalledTimes(1);
        expect(host.request.mock.calls.map(([input]) => input.method)).toEqual(['GET', 'POST']);
    });

    it('reads one bounded sampled page and pages it only through its own continuation', async () => {
        const host = context([queryIssueEventsPage, { ...queryIssueEventsPage, hasMore: false }]);
        const instance = configuredInstance();
        const localRef = {
            kindId: 'error-issue',
            collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
            entryId: '00000000-0000-4000-8000-000000000001',
        } as const;

        const first = await readPosthogSampledEvents({ v: 1, instance, localRef, limit: 3 }, host.value);
        expect(() => PosthogSampledEventsResultV1Schema.parse(first)).not.toThrow();
        expect(first.kind).toBe('sampled');
        if (first.kind !== 'sampled') return;
        expect(first.events).toHaveLength(3);
        expect(first.continuation).toBeDefined();
        // The continuation is invocation-local geometry only; it never carries a
        // credential, an account ref, or the configuration token.
        expect(first.continuation ?? '').not.toContain('Bearer');
        expect(first.continuation ?? '').not.toContain(instance.configuration.token);

        const second = await readPosthogSampledEvents(
            { v: 1, instance, localRef, limit: 3, continuation: first.continuation },
            host.value,
        );
        expect(second.kind).toBe('sampled');
        if (second.kind !== 'sampled') return;
        expect(second.continuation).toBeUndefined();
        // The provider's own `hasMore: false` ended it, so there is no gap to state.
        expect(second.incomplete).toBeUndefined();

        const bodies = host.request.mock.calls.map(([callInput]) => JSON.parse(
            new TextDecoder().decode(callInput.body),
        ) as Readonly<{ dateRange: unknown; offset: number }>);
        expect(bodies).toHaveLength(2);
        // The second page reuses the first page's frozen window. Resolving the relative
        // detail window again would move it, and the offset would then address rows the
        // first page was never measured against.
        expect(bodies[1]?.dateRange).toEqual(bodies[0]?.dateRange);
        expect(bodies[1]?.offset).toBe(3);
    });

    it('refuses a sampled read for an entry outside the invoked instance scope', async () => {
        const host = context([queryIssueEventsPage]);
        const instance = configuredInstance();

        const result = await readPosthogSampledEvents({
            v: 1,
            instance,
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-00000000dead',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
            limit: 3,
        }, host.value);

        expect(result.kind).toBe('unavailable');
        if (result.kind !== 'unavailable') return;
        expect(result.failure.class).toBe('unsupportedContract');
        // The refusal happens before the request boundary; no credential was materialized.
        expect(host.request).not.toHaveBeenCalled();
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
    });

    it('rereads only the confirmed occurrence and publishes only projected code variables', async () => {
        const localRef = {
            kindId: 'error-issue',
            collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
            entryId: '00000000-0000-4000-8000-000000000001',
        } as const;
        const selected = {
            ...queryIssueEventsPage.results[1],
            distinct_id: 'must-not-cross-the-action',
            properties: {
                sibling_must_not_cross_the_action: 'secret-adjacent',
                $exception_list: [{
                    type: 'TypeError',
                    sibling_must_not_cross_the_action: 'exception',
                    stacktrace: { frames: [{
                        function: 'renderSummary',
                        source: 'app/checkout/summary.tsx',
                        line: 128,
                        sibling_must_not_cross_the_action: 'frame',
                        code_variables: { token: 'captured-secret' },
                    }] },
                }],
            },
        };
        const host = context([{
            ...queryIssueEventsPage,
            results: [selected],
            limit: 1,
            offset: 1,
            hasMore: false,
            nextOffset: null,
        }]);

        if (!('uuid' in selected) || typeof selected.uuid !== 'string') throw new Error('selected event requires a UUID');
        const result = await readPosthogCodeVariablesForIssue({
            v: 1,
            instance: configuredInstance(),
            localRef,
            selectedUuid: selected.uuid,
            selectedOffset: 1,
            frozenRequest: {
                v: 1,
                issueId: localRef.entryId,
                from: '2026-07-16T00:00:00.000Z',
                to: '2026-08-15T00:00:00.000Z',
                filterTestAccounts: false,
                onlyAppFrames: false,
                include: ['exception', 'stacktrace', 'navigation', 'correlation'],
                limit: 3,
                offset: 0,
            },
        }, host.value);

        expect(() => PosthogCodeVariablesResultV1Schema.parse(result)).not.toThrow();
        expect(result.kind).toBe('revealed');
        if (result.kind !== 'revealed') return;
        expect(JSON.parse(result.variablesText)).toEqual([{
            frame: {
                function: 'renderSummary',
                source: 'app/checkout/summary.tsx',
                line: 128,
            },
            variables: { token: 'captured-secret' },
        }]);
        expect(result.variablesText).not.toContain('must-not-cross-the-action');
        expect(host.materializeListedAccount).toHaveBeenCalledWith(
            expect.objectContaining({ purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE }),
            { signal: expect.any(AbortSignal) },
        );
        expect(host.request).toHaveBeenCalledTimes(1);
        const request = host.request.mock.calls[0]?.[0];
        expect(JSON.parse(new TextDecoder().decode(request?.body))).toEqual({
            issueId: localRef.entryId,
            dateRange: {
                date_from: '2026-07-16T00:00:00.000Z',
                date_to: '2026-08-15T00:00:00.000Z',
            },
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['code_variables'],
            limit: 1,
            offset: 1,
        });
    });

    it('refuses reveal geometry that was not minted by the sampled-query owner', async () => {
        const host = context([]);
        const localRef = {
            kindId: 'error-issue',
            collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
            entryId: '00000000-0000-4000-8000-000000000001',
        } as const;

        const result = await readPosthogCodeVariablesForIssue({
            v: 1,
            instance: configuredInstance(),
            localRef,
            selectedUuid: '00000000-0000-4000-8000-0000000000f1',
            selectedOffset: 0,
            frozenRequest: {
                v: 1,
                issueId: localRef.entryId,
                from: '2026-07-16T00:00:00.000Z',
                to: '2026-08-15T00:00:00.000Z',
                filterTestAccounts: false,
                onlyAppFrames: false,
                include: ['correlation', 'navigation', 'stacktrace', 'exception'],
                limit: 3,
                offset: 0,
            },
        }, host.value);

        expect(result).toEqual({
            kind: 'unavailable',
            failure: {
                class: 'unsupportedContract',
                code: POSTHOG_FAILURE_CODES.requestInvalid,
            },
        });
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('reports a continuation it did not mint as unavailable instead of guessing a page', async () => {
        const host = context([queryIssueEventsPage]);
        const instance = configuredInstance();

        const result = await readPosthogSampledEvents({
            v: 1,
            instance,
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
            limit: 3,
            continuation: 'not-a-continuation',
        }, host.value);

        expect(result.kind).toBe('unavailable');
        if (result.kind !== 'unavailable') return;
        expect(result.failure.class).toBe('unsupportedContract');
        expect(host.request).not.toHaveBeenCalled();
    });

});

describe('the PostHog provider-failure projection', () => {
    it('keeps a permanently rejected request out of the transient class', () => {
        // 400, 409, 410 and 422 all land here: PostHog's published contract declares no
        // meaning for them, so repeating the identical request cannot make it succeed.
        // `transient` says the opposite, and it is the class `resolveForDispatch` reports
        // to its caller as `retryable: true`.
        expect(toTriageSourceFailure({ kind: 'unexpectedStatus', status: 409 })).toEqual({
            class: 'unknown',
            code: POSTHOG_FAILURE_CODES.unexpectedStatus,
        });
    });

    it('names four distinct causes with four distinct codes', () => {
        // One `response-unreadable` code covered a readable 500, a timeout with no body
        // at all, an unexpected status and a genuinely unparseable body — true for one
        // of the four. A reader keying on `code` could not tell them apart.
        const projected = [
            toTriageSourceFailure({ kind: 'server', status: 503 }),
            toTriageSourceFailure({ kind: 'timeout' }),
            toTriageSourceFailure({ kind: 'unexpectedStatus', status: 409 }),
            toTriageSourceFailure({ kind: 'malformedResponse', at: 'schema' }),
        ];
        expect(new Set(projected.map((failure) => failure.code)).size).toBe(4);
        // A busy server and a bodyless deadline do clear on their own; they stay transient.
        expect(projected[0]).toMatchObject({ class: 'transient' });
        expect(projected[1]).toMatchObject({ class: 'transient' });
        expect(projected[3]).toMatchObject({ class: 'unsupportedContract' });
    });

    it('carries the same classification through an authoritative get', async () => {
        const host = context([{}], [409]);
        const result = await getPosthogSourceEntry({
            v: 1,
            instance: configuredInstance(),
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: '00000000-0000-4000-8000-000000000001',
            },
        }, host.value);

        expect(() => TriageGetResultV1Schema.parse(result)).not.toThrow();
        expect(result.kind).toBe('unresolved');
        if (result.kind !== 'unresolved') return;
        expect(result.failure).toEqual({
            class: 'unknown',
            code: POSTHOG_FAILURE_CODES.unexpectedStatus,
        });
    });
});

/**
 * A reader with no connected PostHog account has configured nothing. The host
 * declines to list an unbound purpose; propagating that decline made the Settings
 * page report a PostHog this source never contacted.
 */
describe('PostHog listInstances with no connected account', () => {
    function listingFailureContext(reasonCode: 'unselected' | 'target_unavailable') {
        const listAccounts = vi.fn(async () => {
            throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode } });
        });
        const getBinding = vi.fn(async () => null);
        const request = vi.fn(async () => {
            throw new Error('listInstances must reach no provider with nothing connected');
        });
        return {
            value: {
                signal: new AbortController().signal,
                services: {
                    connectedAccounts: { listAccounts, getBinding },
                    http: { request },
                },
            } as unknown as PluginInvocationContext,
            getBinding,
            request,
        };
    }

    it('reports an unbound purpose as a complete empty candidate set', async () => {
        const host = listingFailureContext('unselected');

        const result = await listPosthogInstances({ v: 1 }, host.value);

        expect(result).toEqual({ kind: 'complete', candidates: [], failures: [] });
        expect(host.getBinding).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('still propagates a refused listing while the purpose is bound', async () => {
        const host = listingFailureContext('target_unavailable');

        await expect(listPosthogInstances({ v: 1 }, host.value)).rejects.toMatchObject({
            code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' },
        });
    });
});

/**
 * The three boundaries every invoked operation crosses before it can answer:
 * the exact provider retry evidence, the account materialization signal, and the
 * shared authorization admission rule.
 */
describe('PostHog invocation boundaries', () => {
    const LOCAL_REF = {
        kindId: 'error-issue',
        collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
        entryId: '00000000-0000-4000-8000-000000000001',
    } as const;

    it('carries the provider retry deadline through an authoritative get', async () => {
        // An HTTP-date `Retry-After` is an absolute instant, so the deadline the
        // aggregate receives is exactly the one the provider named rather than a
        // value derived from when this test happened to run.
        const retryAt = 'Wed, 21 Oct 2099 07:28:00 GMT';
        const host = context([{ detail: 'slow down' }], [429], {
            responseHeaders: [{ 'retry-after': retryAt }],
        });

        const result = await getPosthogSourceEntry({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
        }, host.value);

        expect(() => TriageGetResultV1Schema.parse(result)).not.toThrow();
        expect(result.kind).toBe('unresolved');
        if (result.kind !== 'unresolved') return;
        // `scan` already publishes this evidence. A `get` that dropped it made the
        // aggregate retry a read the provider had explicitly deferred.
        expect(result.failure).toEqual({
            class: 'rateLimit',
            code: POSTHOG_FAILURE_CODES.throttled,
            retryNotBeforeMs: Date.parse(retryAt),
        });
    });

    it('aborts account materialization when the mounted invocation deadline elapses', async () => {
        let observed: AbortSignal | undefined;
        const host = context([], [], {
            materialize: async (_request, materializeOptions) => {
                observed = materializeOptions.signal;
                return await new Promise(() => {
                    // A host materialization that never settles: only the signal the
                    // source hands it can end this call.
                });
            },
        });

        const read = createPosthogSampledEventsReader(5);
        const result = await read({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
            limit: 3,
        }, host.value);

        expect(result).toEqual({
            kind: 'unavailable',
            failure: { class: 'transient', code: POSTHOG_FAILURE_CODES.timedOut },
        });
        // The caller's aggregate signal never aborts here, so a materialization
        // handed that signal keeps running against the account after this source has
        // already given up on it.
        expect(observed).toBeDefined();
        expect(observed).not.toBe(host.value.signal);
        expect(observed?.aborted).toBe(true);
    });

    it('keeps the code-variable reread inside the same positive mounted deadline', async () => {
        let observed: AbortSignal | undefined;
        const host = context([], [], {
            materialize: async (_request, materializeOptions) => {
                observed = materializeOptions.signal;
                return await new Promise(() => {
                    // The reveal owns no extra retry/timer path; its mounted invocation
                    // aborts this canonical account boundary when the deadline expires.
                });
            },
        });

        const read = createPosthogCodeVariablesReader(5);
        const result = await read({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
            selectedUuid: '00000000-0000-4000-8000-0000000000f1',
            selectedOffset: 0,
            frozenRequest: {
                v: 1,
                issueId: LOCAL_REF.entryId,
                from: '2026-07-16T00:00:00.000Z',
                to: '2026-08-15T00:00:00.000Z',
                filterTestAccounts: false,
                onlyAppFrames: false,
                include: ['exception', 'stacktrace', 'navigation', 'correlation'],
                limit: 3,
                offset: 0,
            },
        }, host.value);

        expect(result).toEqual({
            kind: 'unavailable',
            failure: { class: 'transient', code: POSTHOG_FAILURE_CODES.timedOut },
        });
        expect(observed).toBeDefined();
        expect(observed).not.toBe(host.value.signal);
        expect(observed?.aborted).toBe(true);
    });

    it('does not restart a mounted get deadline after CRUD succeeds just before it', async () => {
        vi.useFakeTimers();
        const caller = new AbortController();
        const signals: AbortSignal[] = [];
        let requestCount = 0;
        const host = context([], [], {
            request: async (_input, options) => {
                signals.push(options.signal);
                requestCount += 1;
                if (requestCount === 1) {
                    return await new Promise((resolve) => {
                        setTimeout(() => resolve({
                            status: 200,
                            finalUrl: 'https://eu.posthog.com/api/projects/4821/error_tracking/issues/00000000-0000-4000-8000-000000000001/',
                            headers: { 'content-type': 'application/json' },
                            body: new TextEncoder().encode(JSON.stringify(crudIssueRead)),
                        }), 4);
                    });
                }
                return await new Promise(() => {
                    // The query enrichment ignores cancellation. The owning invocation
                    // must nevertheless settle at its original five-millisecond limit.
                });
            },
            signal: caller.signal,
        });
        const read = createPosthogSourceEntryReader(5);
        let settled = false;
        const pending = read({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
        }, host.value).then((result) => {
            settled = true;
            return result;
        });

        try {
            await vi.advanceTimersByTimeAsync(4);
            expect(signals).toHaveLength(2);
            expect(signals[1]).toBe(signals[0]);

            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toBe(true);
            await expect(pending).resolves.toMatchObject({ kind: 'present' });
            expect(signals[0]?.aborted).toBe(true);
        } finally {
            caller.abort();
            await pending;
            vi.useRealTimers();
        }
    });

    it('applies one source invocation deadline to settings browsing and mounted live get', async () => {
        const neverMaterializes = () => context([], [], {
            materialize: async () => await new Promise(() => undefined),
        });
        const instance = configuredInstance();

        const directoryHost = neverMaterializes();
        await expect(createPosthogConfigurationDirectoryReader(5)({
            v: 1,
            kind: 'organizations',
            binding: instance.binding,
            page: { kind: 'initial' },
        }, directoryHost.value)).resolves.toEqual({
            kind: 'unavailable',
            failure: { class: 'transient', code: POSTHOG_FAILURE_CODES.timedOut },
        });

        const getHost = neverMaterializes();
        const get = await createPosthogSourceEntryReader(5)({
            v: 1,
            instance,
            localRef: LOCAL_REF,
        }, getHost.value);
        expect(get).toEqual({
            kind: 'unresolved',
            localRef: LOCAL_REF,
            failure: { class: 'transient', code: POSTHOG_FAILURE_CODES.timedOut },
        });
    });

    it('inherits the caller signal for mounted and aggregate reads when no real deadline is supplied', async () => {
        const instance = configuredInstance();
        const input = { v: 1, instance, localRef: LOCAL_REF };
        const observedSignals: AbortSignal[] = [];
        // A refused materialization settles the read immediately; the only fact
        // under test is which signal this source handed the account boundary.
        const materialize: MaterializeStub = async (_request, materializeOptions) => {
            observedSignals.push(materializeOptions.signal ?? new AbortController().signal);
            return { kind: 'oauthToken' as const, token: 'not-a-token' };
        };
        // The diagnostic provenance names `ui` in both cases; only the
        // host-stamped dispatch surface differs.
        const pluginCaller = {
            kind: 'plugin' as const,
            pluginId: POSTHOG_PLUGIN_ID,
            contribution: {
                id: POSTHOG_ACTION_IDS.get,
                qualifiedId: `${POSTHOG_PLUGIN_ID}:${POSTHOG_ACTION_IDS.get}`,
            },
            occurrenceId: 'posthog-under-test',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
            materialization: {
                machineId: 'machine-under-test',
                materializationId: 'materialization-under-test',
                pluginId: POSTHOG_PLUGIN_ID,
            },
            originSurface: 'ui' as const,
        };

        // The host stamps a mounted detail-body read `ui` and attributes it to
        // this plugin. With no external duration, that read inherits the host's
        // cancellation signal without arming a source-owned timer.
        const mounted = context([], [], {
            materialize,
            surface: 'ui',
            caller: pluginCaller,
        });
        const mountedResult = await getPosthogSourceEntry(input, mounted.value);
        expect(mountedResult.kind).toBe('unresolved');
        expect(observedSignals).toHaveLength(2);
        expect(observedSignals.every((signal) => signal === mounted.value.signal)).toBe(true);

        observedSignals.length = 0;
        // A plugin-surface dispatch is the aggregate's own call even when its
        // diagnostic provenance names `ui`: originSurface is caller data, never
        // inherited authority, so the aggregate's deadline passes through
        // unchanged in the same way and no second timer is armed over it.
        const aggregate = context([], [], {
            materialize,
            surface: 'plugin',
            caller: pluginCaller,
        });
        const aggregateResult = await getPosthogSourceEntry(input, aggregate.value);
        expect(aggregateResult.kind).toBe('unresolved');
        expect(observedSignals).toHaveLength(2);
        expect(observedSignals.every((signal) => signal === aggregate.value.signal)).toBe(true);
    });

    it.each([
        ['connected_service_credential_reconnect_required', 'authentication'],
        ['plugin_connected_account_settings_unavailable', 'transient'],
    ] as const)('preserves typed host refusal %s and request ID without HTTP', async (code, classification) => {
        const h = context([], [], { materialize: async () => {
            throw Object.assign(new Error('private credential'), {
                code, retryable: false, details: { requestId: 'posthog-host-refusal' },
            });
        } });
        expect(await getPosthogSourceEntry({ v: 1, instance: configuredInstance(), localRef: LOCAL_REF }, h.value))
            .toMatchObject({ kind: 'unresolved', failure: { class: classification, code, detail: 'Happier Request ID: posthog-host-refusal' } });
        expect(h.request).not.toHaveBeenCalled();
    });

    it('admits the materialized account through the shared authorization owner', async () => {
        const cancelled = context([], [], {
            materialize: async () => {
                throw Object.assign(new Error('withdrawn'), { name: 'AbortError' });
            },
        });

        const result = await getPosthogSourceEntry({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
        }, cancelled.value);

        expect(result.kind).toBe('unresolved');
        if (result.kind !== 'unresolved') return;
        // A withdrawn materialization is a cancellation, not a refused account. The
        // shared owner is what tells those apart; a local `catch` reported every one
        // of them as an authentication failure the reader was asked to fix.
        expect(result.failure).toEqual({
            class: 'transient',
            code: POSTHOG_FAILURE_CODES.cancelled,
        });
        expect(cancelled.request).not.toHaveBeenCalled();
    });

    it('refuses a materialization that carries no usable authorization', async () => {
        const wrongKind = context([], [], {
            materialize: async () => ({ kind: 'oauthToken' as const, token: 'nope' }),
        });

        const result = await getPosthogSourceEntry({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
        }, wrongKind.value);

        expect(result.kind).toBe('unresolved');
        if (result.kind !== 'unresolved') return;
        expect(result.failure).toEqual({
            class: 'authentication',
            code: POSTHOG_FAILURE_CODES.unauthorized,
        });
        expect(wrongKind.request).not.toHaveBeenCalled();
    });
});


/**
 * What one Activity page publishes about its own coverage.
 *
 * The provider advertises a `next` this source will not follow more often than the
 * happy path suggests — a URL naming another route, one that will not parse, one that
 * repeats the page just read. Every one of them used to leave the published page with
 * no continuation, which the panel reducer reads as the end of the walk. A reader was
 * shown "12 activity record(s) read." under a list PostHog had more of, and nothing on
 * screen said so.
 */
describe('PostHog issue activity coverage', () => {
    const LOCAL_REF = {
        kindId: 'error-issue',
        collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
        entryId: '00000000-0000-4000-8000-000000000001',
    } as const;

    async function readActivity(page: unknown) {
        const host = context([page]);
        const read = createPosthogIssueActivityReader(5_000);
        const result = await read({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
            limit: 50,
        }, host.value);
        expect(() => PosthogIssueActivityResultV1Schema.parse(result)).not.toThrow();
        return result;
    }

    it('carries a verified next page as a continuation and claims no incompleteness', async () => {
        const result = await readActivity(issueActivityPage);

        expect(result.kind).toBe('activity');
        if (result.kind !== 'activity') return;
        expect(result.continuation).toBeDefined();
        expect(result.incomplete).toBeUndefined();
    });

    it('states that the walk stopped short when the provider named a next it will not follow', async () => {
        const result = await readActivity({
            ...issueActivityPage,
            // The provider's own `next` for the page just read: a real response shape,
            // and one this source must not request again.
            next: 'https://eu.posthog.com/api/projects/4821/error_tracking/issues/'
                + '00000000-0000-4000-8000-000000000001/activity/?limit=50&page=1',
        });

        expect(result.kind).toBe('activity');
        if (result.kind !== 'activity') return;
        // No continuation, because there is no position this source trusts...
        expect(result.continuation).toBeUndefined();
        // ...but the absence of a continuation is not exhaustion, and the page says so.
        expect(result.incomplete).toBe(POSTHOG_ACTIVITY_WALK_STOPPED_SHORT_V1);
    });

    it('claims exhaustion only when the provider stated no next at all', async () => {
        const result = await readActivity({ ...issueActivityPage, next: null });

        expect(result.kind).toBe('activity');
        if (result.kind !== 'activity') return;
        expect(result.continuation).toBeUndefined();
        expect(result.incomplete).toBeUndefined();
        // The unreadable third fixture row is still charged to the page budget, so a
        // reader is never told a page covered fewer rows than it consumed.
        expect(result.omittedRowCount).toBe(1);
    });

    it('fits provider-valid Activity rows at the canonical Action envelope', async () => {
        const normal = issueActivityPage.results[0];
        const largeSource = issueActivityPage.results[1];
        if (normal === undefined || largeSource === undefined) {
            throw new Error('recorded Activity fixture must contain two valid rows');
        }
        const oversized = {
            ...largeSource,
            activity: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES),
        };
        const result = await readActivity({
            ...issueActivityPage,
            results: [normal, oversized],
            next: null,
            total_count: 2,
        });

        expect(result.kind).toBe('activity');
        if (result.kind !== 'activity') return;
        expect(isExternalActionResultWithinResponseEnvelopeLimitV1(result)).toBe(true);
        expect(result.records.map((record) => record.id)).toEqual([normal.id]);
        expect(result.omittedRowCount).toBe(1);
    });
});

/**
 * The sampled plane's half of the same coverage contract.
 *
 * `query/issue_events` is offset-paged rather than page-numbered, so the deviation looks
 * different — `hasMore: true` beside an offset that does not move — and the consequence
 * is identical: no continuation, no Load more, and a panel that reads the missing
 * affordance as the end of what PostHog offered.
 */
describe('PostHog sampled occurrence coverage', () => {
    const LOCAL_REF = {
        kindId: 'error-issue',
        collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
        entryId: '00000000-0000-4000-8000-000000000001',
    } as const;

    async function readSample(page: unknown) {
        const host = context([page]);
        const result = await readPosthogSampledEvents({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
            limit: 3,
        }, host.value);
        expect(() => PosthogSampledEventsResultV1Schema.parse(result)).not.toThrow();
        return result;
    }

    it('states the gap when the provider claims more rows at an offset that will not move', async () => {
        const result = await readSample({ ...queryIssueEventsPage, hasMore: true, nextOffset: 0 });

        expect(result.kind).toBe('sampled');
        if (result.kind !== 'sampled') return;
        expect(result.continuation).toBeUndefined();
        expect(result.incomplete).toBe(POSTHOG_SAMPLE_WALK_STOPPED_SHORT_V1);
    });

    it('claims the sample finished only on the provider\u2019s own end of it', async () => {
        const result = await readSample({ ...queryIssueEventsPage, hasMore: false, nextOffset: null });

        expect(result.kind).toBe('sampled');
        if (result.kind !== 'sampled') return;
        expect(result.continuation).toBeUndefined();
        expect(result.incomplete).toBeUndefined();
    });

    it('publishes the full explicit query that produced a sampled page for later evidence reread', async () => {
        const result = await readSample({ ...queryIssueEventsPage, hasMore: false, nextOffset: null });

        expect(result.kind).toBe('sampled');
        if (result.kind !== 'sampled') return;
        expect(result.frozenRequest).toMatchObject({
            v: 1,
            issueId: LOCAL_REF.entryId,
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['exception', 'stacktrace', 'navigation', 'correlation'],
            limit: 3,
            offset: 0,
        });
    });

    it('fits a complete sampled result through the canonical Action envelope and states omitted rows', async () => {
        const normal = queryIssueEventsPage.results[0];
        const largeSource = queryIssueEventsPage.results[1];
        if (normal === undefined || largeSource === undefined) {
            throw new Error('recorded sampled-event fixture must contain two valid rows');
        }
        const oversized = {
            ...largeSource,
            properties: {
                ...largeSource.properties,
                $exception_list: [{
                    type: 'TypeError',
                    value: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES),
                    stacktrace: { frames: [] },
                }],
            },
        };
        const host = context([{
            results: [normal, oversized],
            hasMore: false,
            limit: 2,
            offset: 0,
            nextOffset: null,
        }]);

        const result = await readPosthogSampledEvents({
            v: 1,
            instance: configuredInstance(),
            localRef: LOCAL_REF,
            limit: 2,
        }, host.value);

        expect(result.kind).toBe('sampled');
        if (result.kind !== 'sampled') return;
        expect(PosthogSampledEventsResultV1Schema.safeParse(result).success).toBe(true);
        expect(isExternalActionResultWithinResponseEnvelopeLimitV1(result)).toBe(true);
        expect(result.events.map((event) => event.uuid)).toEqual([normal.uuid]);
        expect(result.omittedRowCount).toBe(1);
    });
});


describe('PostHog source-global field ordering', () => {
    it.each([
        ['updated', 10, 400],
        ['created', 12, 190],
        ['updated', 4, 850],
    ] as const)('continues in ordinary order if %s cannot fit %s environment pages', async (field, environmentCount, descriptionLength) => {
        const base = configuredInstance();
        const configuration = decodePosthogConfiguration(base.configuration)!;
        const id = (number: number) => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
        const environments = Array.from({ length: environmentCount }, (_, index) => ({
            teamPathId: 4821 + index, teamUuid: id(9000 + index), displayName: 'Environment ' + index,
        }));
        const encoded = encodePosthogConfiguration({
            ...configuration,
            environments,
            include: { kind: 'selected', unitIds: environments.map(environment => environment.teamUuid) },
        });
        if (!encoded.ok) throw new Error('fixture config');
        const instance = { ...base, configuration: { v: 1, token: encoded.token } };
        const limit = 56;
        const host = context([], [], {
            request: async (request) => {
                const team = Number(new URL(request.url).pathname.split('/')[3]) - 4821;
                return {
                    status: 200, finalUrl: request.url, headers: { 'content-type': 'application/json' },
                    body: new TextEncoder().encode(JSON.stringify({
                        results: Array.from({ length: limit }, (_, index) => ({
                            ...queryIssuesPage2.results[0],
                            id: id(team * limit + index + 1),
                            description: 'x'.repeat(descriptionLength),
                        })),
                        hasMore: false, offset: 0, limit,
                    })),
                };
            },
        });
        const sort = { field, direction: 'desc' } as const;
        const scan = { v: 1, instance, sort } as const;
        let result = await scanPosthogSource({ ...scan, page: { kind: 'initial', limit } }, host.value);
        const ids: string[] = [];
        let ordinary = false;
        for (let call = 0; call <= 2 * environmentCount; call++) {
            expect(TriageScanResultV1Schema.safeParse(result).success).toBe(true);
            if (result.kind === 'failed') throw new Error(result.failure.code);
            ordinary ||= result.evidence.kind === 'partial' && result.evidence.failure?.code === TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1;
            ids.push(...result.observations.map(entry => entry.localRef.entryId));
            if (result.kind === 'complete') break;
            if (ordinary && ids.length === limit) {
                const page = { kind: 'continuation', continuation: result.continuation };
                await expect(scanPosthogSource({ v: 1, instance, page }, host.value)).resolves.toMatchObject({ kind: 'failed' });
                await expect(scanPosthogSource({ ...scan, sort: { ...sort, direction: 'asc' }, page }, host.value))
                    .resolves.toMatchObject({ kind: 'failed' });
            }
            result = await scanPosthogSource({ ...scan, page: { kind: 'continuation', continuation: result.continuation } }, host.value);
        }
        expect(ids).toEqual(Array.from({ length: environmentCount * limit }, (_, index) => id(index + 1)));
        expect(ordinary).toBe(true);
    });

    it.each([['updated', 'desc'], ['updated', 'asc'], ['created', 'desc'], ['created', 'asc']] as const)('merges native %s %s heads across environments and retains unshown rows', async (field, direction) => {
        const base = configuredInstance();
        const configuration = decodePosthogConfiguration(base.configuration);
        if (configuration === null) throw new Error('fixture config');
        const secondEnvironment = { ...configuration.environments[0]!, teamPathId: 4822, teamUuid: '00000000-0000-4000-8000-0000000000d2' };
        const encoded = encodePosthogConfiguration({ ...configuration, environments: [...configuration.environments, secondEnvironment], include: { kind: 'selected', unitIds: [...configuration.environments.map((environment) => environment.teamUuid), secondEnvironment.teamUuid] } });
        if (!encoded.ok) throw new Error('fixture config');
        const instance = { ...base, configuration: { v: 1, token: encoded.token } };
        const row = (id: number, day: number) => ({ ...queryIssuesPage2.results[0], id: '00000000-0000-4000-8000-' + String(id).padStart(12, '0'), first_seen: new Date(Date.UTC(2026, 7, day)).toISOString(), last_seen: new Date(Date.UTC(2026, 7, day)).toISOString() });
        const host = context([
            { results: direction === 'desc' ? [row(1, 8), row(2, 2)] : [row(2, 2), row(1, 8)], hasMore: true, nextOffset: 2, offset: 0, limit: 2 },
            { results: direction === 'desc' ? [row(3, 9), row(4, 3)] : [row(4, 3), row(3, 9)], hasMore: false, offset: 0, limit: 2 },
            { results: [row(5, direction === 'desc' ? 1 : 10)], hasMore: false, offset: 2, limit: 2 },
        ]);
        const sort = { field, direction };
        const preparation = await scanPosthogSource({ v: 1, instance, sort, page: { kind: 'initial', limit: 2 } }, host.value);
        expect(preparation.kind).toBe('page');
        if (preparation.kind !== 'page') return;
        expect(preparation.observations).toEqual([]);
        expect(host.request).toHaveBeenCalledTimes(1);
        const first = await scanPosthogSource({ v: 1, instance, sort, page: { kind: 'continuation', continuation: preparation.continuation } }, host.value);
        expect(first.kind).toBe('page');
        if (first.kind !== 'page') return;
        expect(first.observations.map((entry) => entry.localRef.entryId)).toEqual(direction === 'desc' ? [row(3, 9).id, row(1, 8).id] : [row(2, 2).id, row(4, 3).id]);
        const second = await scanPosthogSource({ v: 1, instance, sort, page: { kind: 'continuation', continuation: first.continuation } }, host.value);
        expect(second.kind).toBe('page');
        if (second.kind === 'failed') return;
        expect(second.observations.map((entry) => entry.localRef.entryId)).toEqual(direction === 'desc' ? [row(4, 3).id, row(2, 2).id] : [row(1, 8).id, row(3, 9).id]);
        expect(host.request).toHaveBeenCalledTimes(direction === 'desc' ? 2 : 3);
        if (second.kind !== 'page') return;
        const third = await scanPosthogSource({ v: 1, instance, sort, page: { kind: 'continuation', continuation: second.continuation } }, host.value);
        expect(third.kind).toBe('complete');
        if (third.kind === 'failed') return;
        expect(third.observations.map((entry) => entry.localRef.entryId)).toEqual([row(5, 1).id]);
        expect(host.request).toHaveBeenCalledTimes(3);
        for (const [request] of host.request.mock.calls) {
            const body = JSON.parse(new TextDecoder().decode((request as unknown as { body: Uint8Array }).body));
            expect(body).toMatchObject({ orderBy: field === 'created' ? 'first_seen' : 'last_seen', orderDirection: direction === 'desc' ? 'DESC' : 'ASC', limit: 2 });
        }
        expect(TriageScanResultV1Schema.safeParse(third).success).toBe(true);
    });
});

it.each([['malformed', 2, 2], ['advancing empty', 200, 0]] as const)('source-global field budget charges %s native positions before following another page', async (_shape, limit, rawCount) => {
    const base = configuredInstance();
    const configuration = decodePosthogConfiguration(base.configuration);
    if (configuration === null) throw new Error('fixture config');
    const encoded = encodePosthogConfiguration({ ...configuration, include: { kind: 'selected', unitIds: configuration.environments.map((environment) => environment.teamUuid) } });
    if (!encoded.ok) throw new Error('fixture config');
    const host = context([{ results: Array.from({ length: rawCount }, () => ({ id: 'unreadable' })), hasMore: true, nextOffset: Math.max(1, rawCount), offset: 0, limit: Math.min(limit, 100) }]);
    const result = await scanPosthogSource({ v: 1, instance: { ...base, configuration: { v: 1, token: encoded.token } }, sort: { field: 'updated', direction: 'desc' }, page: { kind: 'initial', limit } }, host.value);
    expect(result).toMatchObject({ kind: 'page', observations: [], evidence: { kind: 'partial' } });
    expect(host.request).toHaveBeenCalledTimes(1);
});

describe('saved PostHog trends through the portable Actions', () => {
    const binding = { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT };
    const listInput = { binding, teamPathId: 4821 };
    const listPath = '/api/projects/4821/insights/';
    it('lists saved trends and loads the selected Insight without a query', async () => {
        const host = context([savedInsightsPage, trend]);
        const kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount },
            services: host.value.services,
        });
        try {
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.listSavedInsights, listInput))
                .toEqual({ kind: 'page', rows: [{ id: 13, title: 'Daily activity' }], nextOffset: null });
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.readSavedInsight, { ...listInput, insightId: 13 })).toMatchObject({
                kind: 'ready', title: 'Daily activity', asOf: Date.parse(trend.last_refresh), sensitive: true,
                window: { start: Date.parse('2026-11-01'), end: Date.parse('2026-11-04') },
                series: [{ label: 'Sessions', points: [
                    { x: Date.parse('2026-11-01'), y: 4 },
                    { x: Date.parse('2026-11-02'), y: null },
                    { x: Date.parse('2026-11-03'), y: 0 },
                ] }],
            });
            expect(host.request.mock.calls.map(([request]) => [request.method, new URL(request.url).pathname]))
                .toEqual([['GET', listPath], ['GET', `${listPath}13/`]]);
            expect(new URL(host.request.mock.calls[0]![0].url).searchParams.get('saved')).toBe('true');
        } finally {
            await kit.dispose();
        }
    });

    it.each([
        { math: 'total', math_property: 'revenue', sensitive: false },
        { math: 'sum', math_property: 'items_in_cart', sensitive: false },
        { math: 'sum', math_property: 'revenue', sensitive: true },
        { math: 'avg', math_property: 'order_total', math_property_revenue_currency: { static: 'USD' }, sensitive: true },
    ])('applies lock-screen sensitivity to $math of $math_property', async ({ sensitive, ...aggregation }) => {
        const host = context([{
            ...trend,
            query: { kind: 'TrendsQuery', series: [{ kind: 'EventsNode', event: 'purchase', ...aggregation }] },
        }]);
        const kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount },
            services: host.value.services,
        });
        try {
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.readSavedInsight, { ...listInput, insightId: 13 }))
                .toMatchObject({ kind: 'ready', sensitive });
        } finally {
            await kit.dispose();
        }
    });

    it('preserves a provider throttle and does not follow a redirect', async () => {
        const host = context([savedInsightThrottled, {}], [429, 302]);
        const kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount },
            services: host.value.services,
        });
        try {
            const input = { ...listInput, insightId: 13 };
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.readSavedInsight, input)).toMatchObject({
                kind: 'unavailable', failure: { class: 'rateLimit', code: POSTHOG_FAILURE_CODES.throttled },
            });
            expect(await kit.invokeAction(POSTHOG_ACTION_IDS.readSavedInsight, input)).toMatchObject({ kind: 'unavailable' });
            expect(host.request).toHaveBeenCalledTimes(2);
        } finally {
            await kit.dispose();
        }
    });
});

describe('connected releases through the PostHog Account Actions', () => {
    const list = POSTHOG_ACTION_IDS.listConnectedReleases;
    const toggle = POSTHOG_ACTION_IDS.setConnectedFlagEnabled;
    const target = {
        binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
        scope: { projectId: '4821' },
    };
    const flag = {
        id: 53, version: 3, name: 'Checkout', key: 'checkout-v2', active: true, archived: false,
        filters: { groups: [{ rollout_percentage: 25, properties: [{ type: 'person', key: 'plan', operator: 'exact', value: ['pro'] }] }] },
    };
    const access = { surface: 'agent' } as const;
    async function withActions(host: ReturnType<typeof context>, run: (kit: Awaited<ReturnType<typeof createPluginTestkit>>) => Promise<void>) {
        const kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: { activate: POSTHOG_PLUGIN.activate, activateAccount },
            services: host.value.services,
        });
        try {
            await run(kit);
        } finally {
            await kit.dispose();
        }
    }

    it('returns one provider page, continues on request, and reads experiment traffic from its linked flag', async () => {
        const flagPath = '/api/projects/4821/feature_flags/';
        const host = context([
            { count: 101, next: `https://eu.posthog.com${flagPath}?limit=100&offset=0100`, results: [flag] },
            { count: 101, next: null, results: [{ ...flag, id: 89, active: false }] },
            { count: 1, next: null, results: [{
                id: 14, name: 'Checkout layout', start_date: '2025-12-01T00:00:00Z', end_date: null,
                archived: false, feature_flag_key: flag.key, feature_flag: flag,
            }] },
        ]);
        await withActions(host, async (kit) => {
            const first = await kit.invokeAction(list, { ...target, kind: 'flags' }, access);
            expect(first).toMatchObject({
                kind: 'page', nextCursor: '100',
                rows: [{ id: '53', title: 'Checkout', state: 'enabled', provider: 'happier.posthog', flagVersion: '3',
                    url: 'https://eu.posthog.com/project/4821/feature_flags/53',
                    audience: { kind: 'rules', rules: [{ rolloutPercentage: 25, conditions: flag.filters.groups[0]!.properties }] } }],
            });
            expect(host.request).toHaveBeenCalledTimes(1);
            expect(await kit.invokeAction(list, { ...target, kind: 'flags', cursor: '100' }, access))
                .toMatchObject({ kind: 'page', nextCursor: null, rows: [{ id: '89', state: 'disabled' }] });
            expect(await kit.invokeAction(list, { ...target, kind: 'experiments' }, access))
                .toMatchObject({ kind: 'page', rows: [{ id: '14', state: 'running', flagId: '53',
                    url: 'https://eu.posthog.com/project/4821/experiments/14',
                    audience: { kind: 'rules', rules: [{ rolloutPercentage: 25 }] } }] });
            expect(host.request.mock.calls.map(([request]) => new URL(request.url).pathname))
                .toEqual([flagPath, flagPath, '/api/projects/4821/experiments/']);
            expect(new URL(host.request.mock.calls[1]![0].url).searchParams.get('offset')).toBe('100');
        });
    });

    it('reads a counted last page with no next field and keeps good rows around a bad one', async () => {
        const host = context([{ count: 3, results: [flag, { id: 'broken' }, { ...flag, id: 89, active: false }] }]);
        await withActions(host, async (kit) => {
            const result = await kit.invokeAction(list, { ...target, kind: 'flags' }, access);
            expect(result).toMatchObject({
                kind: 'page', nextCursor: null, rows: [{ id: '53', state: 'enabled' }, { id: '89', state: 'disabled' }],
            });
        });
    });

    it('uses the experiment state and does not report the whole flag as the audience for a single rule', async () => {
        const host = context([{ count: 1, next: null, results: [{
            id: 14, name: 'Checkout layout', start_date: '2025-12-01T00:00:00Z', end_date: null,
            status: 'exposure_frozen', feature_flag_rule_id: '98cbf5da-2111-42a4-be96-0ee7db0c8b3c',
            feature_flag: flag,
        }] }]);
        await withActions(host, async (kit) => {
            expect(await kit.invokeAction(list, { ...target, kind: 'experiments' }, access))
                .toMatchObject({ kind: 'page', rows: [{ id: '14', state: 'exposureFrozen', audience: { kind: 'unknown' } }] });
        });
    });

    it('refuses a connection for a different origin before using its credential', async () => {
        const host = context([]);
        const wrongOrigin = { ...target, scope: { ...target.scope, origin: 'https://us.posthog.com' } };
        await withActions(host, async (kit) => {
            const failure = { code: 'posthog/connected-release-origin-mismatch' };
            expect(await kit.invokeAction(list, { ...wrongOrigin, kind: 'flags' }, access))
                .toMatchObject({ kind: 'unavailable', failure });
            expect(await kit.invokeAction(toggle, { ...wrongOrigin, flagId: '53', flagVersion: '3', enabled: false }, access))
                .toMatchObject({ kind: 'refused', failure });
            expect(host.request).not.toHaveBeenCalled();
            expect(host.materializeListedAccount).not.toHaveBeenCalled();
        });
    });

    it('reports an unavailable list and refuses a toggle with a read-only key', async () => {
        const host = context([{ detail: 'Unauthorized' }, { detail: 'Missing scope' }], [401, 403]);
        await withActions(host, async (kit) => {
            expect(await kit.invokeAction(list, { ...target, kind: 'experiments' }, access))
                .toMatchObject({ kind: 'unavailable', failure: { class: 'authentication' } });
            expect(await kit.invokeAction(toggle, { ...target, flagId: '53', enabled: false }, access))
                .toMatchObject({ kind: 'refused', failure: { class: 'permission' } });
        });
    });

    it.each([
        [400, 'refused'], [404, 'refused'], [409, 'refused'], [429, 'refused'],
        // Written by something between us and PostHog: the flag may have changed.
        [408, 'notKnown'], [499, 'notKnown'], [504, 'notKnown'],
    ] as const)('reports a toggle answered with %i as %s', async (status, kind) => {
        const host = context([{ detail: 'Synthetic answer' }], [status]);
        await withActions(host, async (kit) => {
            expect(await kit.invokeAction(toggle, { ...target, flagId: '53', enabled: false }, access)).toMatchObject({ kind });
            expect(host.request).toHaveBeenCalledTimes(1);
        });
    });

    it('confirms only the returned flag identity and state, and never replays an unknown write', async () => {
        const host = context([{ ...flag, active: false, version: 4 }, { ...flag, id: 54 }]);
        await withActions(host, async (kit) => {
            expect(await kit.invokeAction(toggle, { ...target, flagId: '53', flagVersion: '3', enabled: false }, access))
                .toEqual({ kind: 'confirmed', flagId: '53', flagVersion: '4', enabled: false });
            expect(await kit.invokeAction(toggle, { ...target, flagId: '53', enabled: true }, access))
                .toMatchObject({ kind: 'notKnown' });
            expect(host.request.mock.calls.map(([request]) => [request.method, new URL(request.url).pathname]))
                .toEqual([
                    ['POST', '/api/projects/4821/feature_flags/53/disable/'],
                    ['POST', '/api/projects/4821/feature_flags/53/enable/'],
                ]);
            expect(new TextDecoder().decode(host.request.mock.calls[0]![0].body)).toBe('{"version":3}');
        });
    });
});

describe('PostHog detail overview and discovery concurrency contracts', () => {
    async function flushMicrotasks(): Promise<void> {
        for (let i = 0; i < 16; i += 1) {
            await Promise.resolve();
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }

    function jsonResponse(url: string, body: unknown, status = 200) {
        return {
            status,
            finalUrl: url,
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify(body)),
        };
    }

    it('overlaps issue reads with members and roles assignee directories in one parallel wave', async () => {
        const roleId = '00000000-0000-4000-8000-000000000042';
        let releaseCrud!: () => void;
        let releaseMembers!: () => void;
        const crudGate = new Promise<void>((res) => { releaseCrud = res; });
        const membersGate = new Promise<void>((res) => { releaseMembers = res; });
        const startedPaths: string[] = [];

        const host = context([], [], {
            request: async (input) => {
                const path = new URL(input.url).pathname;
                startedPaths.push(path);
                if (path.includes('/error_tracking/issues/')) {
                    await crudGate;
                    return jsonResponse(input.url, { ...crudIssueRead, assignee: { type: 'user', id: 42 } });
                }
                if (path.includes('/error_tracking/query/issue/')) {
                    return jsonResponse(input.url, queryIssueDetail);
                }
                if (path.endsWith('/members/')) {
                    await membersGate;
                    return jsonResponse(input.url, {
                        results: [{ user: { id: 42, first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' } }],
                        next: null,
                    });
                }
                if (path.endsWith('/roles/')) {
                    return jsonResponse(input.url, {
                        results: [{ id: roleId, name: 'On call' }],
                        next: null,
                    });
                }
                throw new Error(`unexpected path: ${path}`);
            },
        });

        const pending = readPosthogNativeOverview({
            v: 1,
            instance: configuredInstance(),
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: crudIssueRead.id,
            },
            includeAssignees: true,
        }, host.value);

        await flushMicrotasks();

        // While both CRUD and members are still pending, all 4 requests (CRUD, query, members, roles)
        // must already have started in one parallel wave.
        expect(startedPaths).toContain(`/api/projects/4821/error_tracking/issues/${crudIssueRead.id}/`);
        expect(startedPaths).toContain('/api/projects/4821/error_tracking/query/issue/');
        expect(startedPaths).toContain('/api/organizations/00000000-0000-4000-8000-0000000000a1/members/');
        expect(startedPaths).toContain('/api/organizations/00000000-0000-4000-8000-0000000000a1/roles/');

        releaseMembers();
        releaseCrud();
        const result = PosthogNativeOverviewResultV1Schema.parse(await pending);
        expect(result).toMatchObject({
            assignment: {
                kind: 'ready',
                current: { type: 'user', id: 42 },
                choices: [
                    { assignee: { type: 'user', id: 42 }, name: 'Ada Lovelace' },
                    { assignee: { type: 'role', id: roleId }, name: 'On call' },
                ],
            },
        });
    });

    it('overlaps multi-account and multi-organization discovery in listPosthogInstances while preserving deterministic order', async () => {
        const accountA = { ...ACCOUNT, accountId: 'account-a' } as const;
        const accountB = { ...ACCOUNT, accountId: 'account-b' } as const;
        const orgA1 = '00000000-0000-4000-8000-0000000000a1';
        const orgA2 = '00000000-0000-4000-8000-0000000000a2';
        const orgB1 = '00000000-0000-4000-8000-0000000000b1';

        let releaseAccountAOrgs!: () => void;
        let releaseOrgA1Projects!: () => void;
        const accountAOrgsGate = new Promise<void>((res) => { releaseAccountAOrgs = res; });
        const orgA1ProjectsGate = new Promise<void>((res) => { releaseOrgA1Projects = res; });

        const startedRequests: string[] = [];
        const host = context([], [], {
            materialize: async (req) => {
                const accountId = (req as { account: { accountId: string } }).account.accountId;
                return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${accountId}` } };
            },
            request: async (input) => {
                const auth = ((input as { headers?: Record<string, string> }).headers?.['authorization']) ?? '';
                const path = new URL(input.url).pathname;
                startedRequests.push(`${auth}:${path}`);
                if (path === '/api/organizations/' && auth.includes('account-a')) {
                    await accountAOrgsGate;
                    return jsonResponse(input.url, {
                        next: null,
                        results: [
                            { ...organizationsPage.results[0], id: orgA1, name: 'Org A1' },
                            { ...organizationsPage.results[0], id: orgA2, name: 'Org A2' },
                        ],
                    });
                }
                if (path === '/api/organizations/' && auth.includes('account-b')) {
                    return jsonResponse(input.url, {
                        next: null,
                        results: [{ ...organizationsPage.results[0], id: orgB1, name: 'Org B1' }],
                    });
                }
                if (path === `/api/organizations/${orgA1}/projects/`) {
                    await orgA1ProjectsGate;
                    return jsonResponse(input.url, {
                        next: null,
                        results: [{ ...projectsPage.results[0], organization: orgA1 }],
                    });
                }
                if (path === `/api/organizations/${orgA2}/projects/`) {
                    return jsonResponse(input.url, {
                        next: null,
                        results: [{ ...projectsPage.results[0], id: 4822, uuid: '00000000-0000-4000-8000-0000000000d2', organization: orgA2 }],
                    });
                }
                if (path === `/api/organizations/${orgB1}/projects/`) {
                    return jsonResponse(input.url, {
                        next: null,
                        results: [{ ...projectsPage.results[0], id: 4823, uuid: '00000000-0000-4000-8000-0000000000d3', organization: orgB1 }],
                    });
                }
                throw new Error(`unexpected request: ${auth}:${path}`);
            },
        });
        host.listAccounts.mockResolvedValue({
            status: 'complete' as const,
            accounts: [
                {
                    account: accountB,
                    displayName: 'PostHog B',
                    state: 'connected' as const,
                    connectedAccountOrigins: ['https://eu.posthog.com'],
                    connectedAccountBases: ['https://eu.posthog.com'],
                },
                {
                    account: accountA,
                    displayName: 'PostHog A',
                    state: 'connected' as const,
                    connectedAccountOrigins: ['https://eu.posthog.com'],
                    connectedAccountBases: ['https://eu.posthog.com'],
                },
            ],
        });

        const pending = listPosthogInstances({ v: 1 }, host.value);
        await flushMicrotasks();

        // Account B must start while Account A's /api/organizations/ is still pending.
        expect(startedRequests).toContain('Bearer account-a:/api/organizations/');
        expect(startedRequests).toContain('Bearer account-b:/api/organizations/');

        releaseAccountAOrgs();
        await flushMicrotasks();

        // Org A2's /projects/ must start while Org A1's /projects/ is still pending.
        expect(startedRequests).toContain(`Bearer account-a:/api/organizations/${orgA1}/projects/`);
        expect(startedRequests).toContain(`Bearer account-a:/api/organizations/${orgA2}/projects/`);

        releaseOrgA1Projects();
        const result = TriageListInstancesResultV1Schema.parse(await pending);
        expect(result.kind).toBe('complete');
        if (result.kind === 'failed') return;
        expect(result.candidates.map((c) => [c.binding.account.accountId, c.locator.displayLabel])).toEqual([
            ['account-a', 'Org A1'],
            ['account-a', 'Org A2'],
            ['account-b', 'Org B1'],
        ]);
    });
});
