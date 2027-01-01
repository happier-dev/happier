// @vitest-environment jsdom
import { act, createElement } from 'react';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PullRequestWatchMenu } from '../../triage/src/sessions/pullRequestGlance/PullRequestGlance.js';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { computeCanonicalDomainSeparatedDigest, PluginError, type JsonValue, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createActionExecutorWithEmptyAutomationPort } from '../../../protocol/src/actions/executor/actionAutomationAdmission.testkit.js';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import { describeApprovalRequestFields } from '../../../protocol/src/actions/actionApprovalPresentation.js';
import { PluginActionConfirmationV2Schema } from '../../../protocol/src/plugins/actions/v2.js';
import { NormalizedPluginAccountCollectionContractV1Schema, preparePluginAccountCollectionContractV1 } from '../../../protocol/src/plugins/data/collectionsV1.js';
import { SessionPullRequestWatchListResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { CHANNELS_PLUGIN } from './manifest.js';
import { GITHUB_PLUGIN } from '../../scm-github/src/manifest.js';
import { GITHUB_CHANNEL_PULL_REQUESTS } from '../../scm-github/src/githubChannelContribution.js';
import { channelsProviderDescriptorFixture } from './testkit/operationOnlyTargetedContributionsFixture.js';
import { activate as activateAccount } from './accountRuntime.js';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_INDEX_ID, SessionPullRequestConfiguredFixCustodySchema } from './collections.js';
import { CHANNEL_COLLECTION_MIGRATIONS, withChannelStateSessionIdentity } from './collectionMigrations.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { assembleSessionPullRequestWatchMetadata, observeSessionPullRequestWatchAction,
    type SessionPullRequestWatchContext } from './sessionPullRequestWatch.js';
import { readConversationBindingUpdateRow } from './accountLocalBindingPolicy.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import type { ConversationConnectionPollFailureV1 } from './connectionLifecycle.js';
import type { ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { prepareConversationIngressObligationForBindingDeletion, prepareConversationIngressObligationForConnectionDeletion } from './ingress.js';

describe('portable Account PR Watch Action', () => {
    const heldByPerson = { status: 'held', localId: 'configured-input', code: 'session_input_target_unavailable',
        failureCause: { phase: 'session.message.send', errorClass: 'UnknownThrownValue',
            errorCode: 'held_by_person', httpStatus: null },
    } as const;

    async function configuredFixFixture(options: { enabled?: boolean; unconfiguredWatch?: boolean; watchFixAttemptLimit?: number; homeArchive?: boolean; head?: string; expectedHead?: string; closed?: boolean; exhausted?: boolean;
        send?: 'rejected' | 'heldByPerson' | 'unknownThenAccepted' | 'typedError' | 'fanoutFailure' | 'fanoutUnknownThenFailure'; endpointMetadata?: boolean;
        pollFailure?: ConversationConnectionPollFailureV1 | null; fixAttemptLimit?: () => number | null } = {}) {
        const declaration = GITHUB_PLUGIN.manifest.contributes.targetedPluginContributions?.find(entry => typeof entry.target === 'object' && entry.target !== null && 'pluginId' in entry.target && entry.target.pluginId === CHANNELS_PLUGIN.manifest.id);
        if (!declaration) throw new Error('Missing real GitHub Channels contribution');
        const state = new MemoryCollection<Record<string, JsonValue>>();
        const value = sessionPullRequestBindingFixture('pr-1', 'session-a', 12, options.closed ? 'closed' : 'open');
        const target = { ...value.payload.target, ...(options.unconfiguredWatch ? {} : { pullRequestWatch: {
            policy: { mode: 'address', archiveAfterMerge: false, ...(options.watchFixAttemptLimit === undefined ? {} : { fixAttemptLimit: options.watchFixAttemptLimit }) },
            progress: { roundsStarted: options.exhausted ? 3 : 0, continuationRounds: 0 },
        } }) } as const;
        if (value.payload.endpoint.kind !== 'githubPullRequest') throw new Error('Expected the PR endpoint');
        const { pullRequest: _duplicate, ...legacyEndpoint } = value.payload.endpoint;
        await state.put(withChannelStateSessionIdentity({ ...value, payload: { ...value.payload,
            endpoint: options.endpointMetadata === false ? legacyEndpoint : value.payload.endpoint, enabled: options.enabled ?? true, target } }, target), { expectedRevision: 'absent' });
        await state.put(createCurrentConversationConnectionFixture({ connectionId: 'connection-1', authority: {
            providerPluginId: GITHUB_PLUGIN.manifest.id, providerContributionSelection: { contributionId: declaration.id },
            providerSetupInput: {}, credentialRef: null, transportOrigin: { serverIdentityId: 'srv_example', machineId: 'machine-example' },
            providerConnectionKey: 'example:connection-1', providerConfig: {}, integrationPrincipal: { id: 'bot' },
            routingIdentityKey: 'r'.repeat(43), authorityEpoch: 1,
        }, pollFailure: options.pollFailure }), { expectedRevision: 'absent' });
        let witness: string | undefined;
        let completed = false;
        let sendAttempts = 0;
        const execute = vi.fn(async (id: string, _input?: JsonValue, _callOptions?: ActionExecutionOptions): Promise<unknown> => {
            if (id === 'settings.get') return { effective: {
                status: 'available', value: options.homeArchive ?? true, source: 'home', lock: null, groupConflict: false,
            } };
            if (id === 'session.targets.resolve') return { coverage: 'complete', addresses: [{ sessionId: 'session-a', serverId: 'srv_example' }], error: null };
            if (id === 'session.status.get') return { session: { id: 'session-a' }, acceptedWorkspace: {
                checkout: { serverId: 'srv_example', workspaceId: 'workspace-1', machineId: 'machine-example', rootPath: '/repo' },
            } };
            if (id === 'scm.pullRequest.get') return { success: true, pullRequest: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub' }, number: 12, title: 'Widgets',
                url: 'https://github.com/acme/widgets/pull/12', baseBranch: 'main', headBranch: 'feature',
                headRepositoryNameWithOwner: 'acme/widgets', headSha: options.head ?? 'head-1', state: 'open',
            } };
            if (id === 'session.message.send') {
                sendAttempts += 1;
                if (options.send === 'unknownThenAccepted' && sendAttempts === 1) throw new Error('Lost host acknowledgement');
                if (options.send === 'typedError') throw new PluginError({ code: 'machine_admission_transport_unavailable',
                    message: 'The Session transport is unavailable.', retryable: true });
                if (options.send === 'rejected') return { status: 'rejected', code: 'session_input_cancelled' };
                if (options.send === 'heldByPerson') return heldByPerson;
                if (options.send === 'fanoutUnknownThenFailure' && sendAttempts === 1) return { kind: 'fanout', results: [{
                    target: { serverId: 'srv_example', sessionId: 'session-a' },
                    result: { ok: true, result: { status: 'outcomeUnknown', localId: 'configured-input', code: 'lost_ack' } },
                }] };
                if (options.send === 'fanoutFailure' || options.send === 'fanoutUnknownThenFailure') return { kind: 'fanout', results: [{
                    target: { serverId: 'srv_example', sessionId: 'session-a' }, result: {
                        ok: false, errorCode: 'unavailable', error: 'Unavailable', effectAttempted: false,
                        failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null },
                    },
                }] };
                return { status: 'accepted', localId: 'configured-input' };
            }
            if (id === 'session.input.result.get') return { ok: true, sessionId: 'session-a', localId: 'configured-input',
                acceptedTurnId: 'turn-1', ...(witness ? { turnStartWitnessId: witness } : {}),
                result: completed ? { kind: 'final_text', text: 'Done' } : { kind: 'pending' } };
            throw new Error(`Unexpected host Action ${id}`);
        });
        const targetedContributions = channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest);
        const providerObservations = vi.spyOn(targetedContributions, 'observeForSelf');
        const services = {
            targetedContributions,
            storage: { account: { collection: () => state } } as unknown as PluginServices['storage'],
            actions: { execute: async (id: string, input: JsonValue, callOptions?: ActionExecutionOptions) => {
                if (id === 'session.status.get' && callOptions?.captureSessionAutomaticFixRounds
                    && input !== null && typeof input === 'object' && 'sessionId' in input) {
                    const sessionId = input.sessionId;
                    callOptions.captureSessionAutomaticFixRounds(sessionId === 'session-b' ? 0
                        : options.fixAttemptLimit ? options.fixAttemptLimit() : 3);
                    return { session: { id: sessionId } };
                }
                return await execute(id, input, callOptions);
            } } as unknown as PluginServices['actions'],
            settings: { forScope: () => ({ snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
                get: async <T extends JsonValue>() => 99 as T, describe: () => [], watch: () => ({ dispose() {} }),
                set: async () => { throw new Error('Read only'); }, reset: async () => { throw new Error('Read only'); } }) },
        };
        const kit = await createPluginTestkit({ manifest: CHANNELS_PLUGIN.manifest,
            module: { activate: CHANNELS_PLUGIN.activate, activateAccount }, services });
        const request = { kind: 'deliverConfiguredFix', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: 1,
            pullRequest: { repository: 'acme/widgets', number: 12 }, expectedHeadSha: options.expectedHead ?? 'head-1',
            delivery: { idempotencyKey: 'configured-fix-1', text: 'Fix this pull request.',
                attachments: [{ attachmentLocalId: 'entry', value: { key: 'entry-12', value: { entryId: '12' },
                    presentation: { label: 'Pull request 12' } } }],
                forgeEvidence: { v: 1, items: [{ source: { kind: 'hostedCi', label: 'CI' }, author: { kind: 'process' }, text: 'A check failed.' }] } },
        } as const;
        return { state, execute, request, kit, providerObservations,
            invoke: (input: JsonValue = request, surface: 'ui' | 'agent' = 'ui') => kit.invokeAction('session-pull-request-watch-v1', input, { surface }),
            start: (id = 'turn-1') => { witness = id; }, complete: () => { completed = true; },
            progress: async () => {
                const row = await state.get('pr-1');
                if (!row) throw new Error('Missing binding');
                const { binding } = readConversationBindingUpdateRow({ row, bindingId: row.rowId });
                return binding.target.kind === 'session' ? binding.target.pullRequestWatch?.progress : undefined;
            } };
    }
    it('holds a new configured fix when the watched Session admitted zero repair rounds', async () => {
        const f = await configuredFixFixture({ fixAttemptLimit: () => 0 });
        try {
            await expect(f.kit.invokeAction('session-pull-request-watch-v1', f.request, {
                surface: 'agent', accountScope: { serverId: 'srv_example', accountId: 'requester' },
            })).resolves.toEqual({ kind: 'configuredFixHeld', reason: 'exhausted' });
            await expect(f.invoke({ kind: 'retryFix', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: 1 }))
                .rejects.toMatchObject({ code: 'channels_pr_watch_not_exhausted' });
            expect(f.execute.mock.calls.some(([id]) => id === 'session.message.send')).toBe(false);
            const configure = async (fixAttemptLimit?: null, inheritFixAttemptLimit?: true) => {
                const row = await f.state.get('pr-1');
                if (!row) throw new Error('Expected retained Watch');
                await f.invoke({ kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: row.revision,
                    policy: { mode: 'address', archiveAfterMerge: false, ...(fixAttemptLimit === null ? { fixAttemptLimit } : {}) },
                    ...(inheritFixAttemptLimit ? { inheritFixAttemptLimit } : {}) });
            };
            await configure(null);
            await configure();
            await expect(f.invoke({ kind: 'get', sessionId: 'session-a' })).resolves.toMatchObject({
                bindings: [{ watch: { fixAttemptLimit: null, reason: null } }],
            });
            await configure(undefined, true);
            await expect(f.invoke({ kind: 'get', sessionId: 'session-a' })).resolves.toMatchObject({
                bindings: [{ watch: { fixAttemptLimit: 0, reason: 'exhausted' } }],
            });
        } finally { await f.kit.dispose(); }
    });
    it.each([false, true])('applies the Watch menu mode through Channels admission (running: %s)', async running => {
        const f = await configuredFixFixture({ enabled: running, unconfiguredWatch: !running, watchFixAttemptLimit: 2, exhausted: running });
        const policy = running
            ? { mode: 'address', archiveAfterMerge: false, fixAttemptLimit: 2 } as const
            : { mode: 'off', archiveAfterMerge: false } as const;
        let configured: Promise<unknown> | undefined;
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'watch-menu', mountNonce: 'watch-menu-nonce' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: defineUiSurface(() => createElement(PullRequestWatchMenu, { policy, agent: null,
                onChange: next => {
                    // This is the UI host transport boundary. Pass the menu's policy through to the real Account Action.
                    configured = f.invoke({ kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1',
                        expectedRevision: 1, policy: next });
                },
            })),
            surfaceContext: createSurfaceContextFixture({ target: { kind: 'session', sessionId: 'session-a' } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        });
        try {
            await act(async () => { await fixture.press(await fixture.findByRole('button',
                { name: running ? 'Watch mode: Address' : 'Watch mode: Off' })); });
            await fixture.findByRole('menu', { name: running ? 'Watch mode: Address' : 'Watch mode: Off' });
            const archiveControl = await fixture.queryByText('Archive the session too');
            const notify = (await fixture.getAllByRole('menuitemradio')).find(item => item.name?.startsWith('Notify · '));
            if (!notify) throw new Error('Missing Notify mode row');
            await act(async () => { await fixture.press(notify); });
            await expect(configured).resolves.toMatchObject({ kind: 'updated', revision: 2 });
            await expect(f.invoke({ kind: 'get', sessionId: 'session-a' })).resolves.toMatchObject({
                kind: 'ready', bindings: [{ watch: { policy: { mode: 'notify', archiveAfterMerge: !running,
                    ...(running ? { fixAttemptLimit: 2 } : {}) },
                    ...(running ? { progress: { roundsStarted: 3, continuationRounds: 0 } } : {}) } }],
            });
            expect(Boolean(archiveControl)).toBe(running);
            if (!running) expect(f.execute).toHaveBeenCalledWith(
                'settings.get', expect.anything(), expect.objectContaining({ refuseOnApprovalRequired: true }));
        } finally {
            await fixture.dispose();
            await f.kit.dispose();
        }
    });
    it('retains the requesting Account’s archive choice in an admitted Watch', async () => {
        const f = await configuredFixFixture({ enabled: false, homeArchive: false });
        const borrower = { serverId: 'srv_example', accountId: 'borrower' };
        const owner = { serverId: 'srv_example', accountId: 'machine-owner' };
        const fallback = f.execute.getMockImplementation()!;
        const input = { kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: 1,
            policy: { mode: 'notify' } } as const;
        const execute = vi.fn(async (id: string, value?: JsonValue, options?: ActionExecutionOptions) => {
            if (id !== 'settings.get') return fallback(id, value, options);
            return { effective: { status: 'available', value: true, source: 'home', lock: null, groupConflict: false } };
        });
        const configure = (expectedRevision: number, policy: Readonly<{ mode: 'notify' | 'off'; archiveAfterMerge?: boolean }>) =>
            f.kit.invokeAction('session-pull-request-watch-v1', { ...input, expectedRevision, policy }, {
                surface: 'agent', accountScope: borrower,
                services: { actions: { execute } as unknown as PluginServices['actions'] },
            });
        const read = () => f.invoke({ kind: 'get', sessionId: 'session-a' });
        try {
            await expect(configure(1, input.policy)).resolves.toMatchObject({ kind: 'updated', revision: 2 });
            await expect(configure(2, input.policy)).resolves.toMatchObject({ kind: 'updated', revision: 2 });
            await expect(read()).resolves.toMatchObject({ kind: 'ready',
                bindings: [{ watch: { policy: { mode: 'notify', archiveAfterMerge: true } } }] });
            expect(execute.mock.calls.filter(([id]) => id === 'settings.get')).toHaveLength(1);

            await expect(configure(2, { mode: 'off' })).resolves.toMatchObject({ kind: 'updated', revision: 3 });
            await expect(f.kit.invokeAction('session-pull-request-watch-v1', { ...input, expectedRevision: 3 }, {
                surface: 'agent', accountScope: owner,
            })).resolves.toMatchObject({ kind: 'updated', revision: 4 });
            await expect(read()).resolves.toMatchObject({ kind: 'ready',
                bindings: [{ watch: { policy: { mode: 'notify', archiveAfterMerge: false } } }] });
            expect(f.execute.mock.calls.filter(([id]) => id === 'settings.get')).toHaveLength(1);
        } finally { await f.kit.dispose(); }
    });
    it('retains the exact stored channel-state v19 writer digest', () => {
        // Authenticated public Data contracts captured on 2026-10-30; current
        // declarations can advance without rewriting this retained writer.
        const retained: unknown = JSON.parse(readFileSync(new NodeURL('./testkit/fixtures/channelContractsV19V5.json', import.meta.url), 'utf8'));
        if (retained === null || typeof retained !== 'object' || !('contracts' in retained) || !Array.isArray(retained.contracts)) {
            throw new Error('Missing retained public Collection contracts');
        }
        const writer = retained.contracts.map(value => NormalizedPluginAccountCollectionContractV1Schema.parse(value))
            .find(value => value.collectionId === CHANNEL_STATE_COLLECTION.id);
        if (!writer) throw new Error('Missing retained channel-state writer');
        const { pluginId, collectionId: id, contractDigest, ...declaration } = writer;
        const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId,
            contribution: { ...declaration, id } });
        expect(contract.schemaVersion).toBe(19);
        expect(contract.contractDigest).toBe(contractDigest);
    });
    it.each([
        { phase: 'account.apiTokens.list', fromVersion: 19, replayPhase: 'account.apiTokens.list' },
        { phase: 'deployments.environments.moveToRepository', fromVersion: null, replayPhase: 'deployments.environments.moveToRepository' },
        { phase: 'channels.futureAction', fromVersion: null, replayPhase: 'dispatch' },
    ])('restores a configured Fix failure with stored Action phase $phase', async ({ phase, fromVersion, replayPhase }) => {
        const f = await configuredFixFixture();
        try {
            const id = computeCanonicalDomainSeparatedDigest('happier:channels:configured-fix:v1',
                [f.request.bindingId, f.request.sessionId, f.request.delivery.idempotencyKey]);
            const value = { id, 'record-kind': 'ingress-obligation', v: 1,
                'connection-id': 'connection-1', 'binding-id': 'pr-1', 'session-id': 'session-a',
                terminal: true, attention: false, 'created-at': 1, 'updated-at': 1,
                payload: { kind: 'configuredFix', request: f.request, result: { kind: 'fanout', results: [{
                    target: { serverId: 'srv_example', sessionId: 'session-a' }, result: { ok: false,
                        errorCode: 'unavailable', error: 'Unavailable', effectAttempted: false,
                        cause: { phase, errorClass: 'Error', errorCode: null, httpStatus: null },
                    },
                }] } } } satisfies Record<string, JsonValue>;
            let stored: Readonly<Record<string, JsonValue>> = value;
            if (fromVersion !== null) {
                for (const edge of CHANNEL_COLLECTION_MIGRATIONS['channel-state'].filter(step => step.fromSchemaVersion >= fromVersion)) {
                    stored = await edge.migrate(stored, { currentRevision: 1 });
                }
            }
            expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema), stored)).toBe(true);
            expect(SessionPullRequestConfiguredFixCustodySchema.parse(stored.payload)).toEqual(value.payload);
            await f.state.put(stored, { expectedRevision: 'absent' });
            await expect(f.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { kind: 'fanout', results: [{
                result: { ok: false, errorCode: 'unavailable', failureCause: { phase: replayPhase } },
            }] } });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(0);
        } finally { await f.kit.dispose(); }
    });
    it.each(['fanoutFailure', 'fanoutUnknownThenFailure'] as const)('stores configured Fix fanout failure cause and replays its live failureCause without resending (%s)', async send => {
        const f = await configuredFixFixture({ send });
        try {
            if (send === 'fanoutUnknownThenFailure') {
                await expect(f.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { kind: 'fanout',
                    results: [{ result: { ok: true, result: { status: 'outcomeUnknown' } } }],
                } });
                const pending = [...f.state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
                expect(pending?.value.terminal).toBe(false);
                expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema), pending?.value)).toBe(true);
            }
            const first = await f.invoke();
            expect(first).toMatchObject({ kind: 'configuredFixResult', result: { kind: 'fanout', results: [{
                result: { ok: false, failureCause: { phase: 'dispatch' } },
            }] } });
            const row = [...f.state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
            expect(row?.value.terminal).toBe(true);
            expect(row?.value.payload).toMatchObject({ result: { kind: 'fanout', results: [{
                result: { ok: false, cause: { phase: 'dispatch' } },
            }] } });
            expect(JSON.stringify(row?.value.payload)).not.toContain('failureCause');
            expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema), row?.value)).toBe(true);
            expect(SessionPullRequestConfiguredFixCustodySchema.parse(row?.value.payload)).toEqual(row?.value.payload);
            await expect(f.invoke()).resolves.toEqual(first);
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(send === 'fanoutUnknownThenFailure' ? 2 : 1);
        } finally { await f.kit.dispose(); }
    });
    it('retains an Agent’s held receipt without starting a Fix round or sending the same input again', async () => {
        const f = await configuredFixFixture({ send: 'heldByPerson' });
        try {
            const held = { kind: 'configuredFixResult', result: heldByPerson };
            await expect(f.invoke(f.request, 'agent')).resolves.toEqual(held);
            await expect(f.invoke(f.request, 'agent')).resolves.toEqual(held);
            expect(await f.progress()).toMatchObject({ roundsStarted: 0, activeRound: { started: false } });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(1);

            const obligation = [...f.state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
            expect(obligation?.value.terminal).toBe(true);
            const validateRow = compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema);
            expect(isValidPluginJsonSchemaValue(validateRow, obligation?.value)).toBe(true);
            const payload = SessionPullRequestConfiguredFixCustodySchema.parse(obligation?.value.payload);
            const { failureCause: _cause, ...legacyResult } = heldByPerson;
            const legacyPayload = { ...payload, result: legacyResult };
            expect(SessionPullRequestConfiguredFixCustodySchema.parse(legacyPayload)).toEqual(legacyPayload);
            expect(isValidPluginJsonSchemaValue(validateRow, { ...obligation?.value, payload: legacyPayload })).toBe(true);
        } finally { await f.kit.dispose(); }
    });
    it('stores a Session start failure without copying the list of reasons, which grows', async () => {
        const stored = JSON.stringify(CHANNEL_STATE_COLLECTION.schema);
        for (const reason of ['profile_program_path_missing', 'model_not_allowed', 'member_setup_required']) expect(stored).not.toContain(reason);
    });
    it.each(['accepted', 'alreadyAccepted'] as const)('retains a queued %s Fix after Session startup fails', async status => {
        const f = await configuredFixFixture();
        try {
            const receipt = { status, localId: 'configured-input',
                startFailure: { kind: 'launch_error', code: 'resume_failed', message: 'Machine disconnected' } } as const;
            const execute = f.execute.getMockImplementation()!;
            f.execute.mockImplementation((id, input) => id === 'session.message.send'
                ? Promise.resolve(receipt) : execute(id, input));

            // Run the same closed JSON schema that guards the loaded Collection write.
            const validate = compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema);
            const put = f.state.put.bind(f.state);
            vi.spyOn(f.state, 'put').mockImplementation(async (value, options) => {
                if (!isValidPluginJsonSchemaValue(validate, value)) {
                    throw new PluginError({ code: 'plugin_collection_invalid_value', message: 'Invalid Collection value' });
                }
                return put(value, options);
            });

            const expected = { kind: 'configuredFixResult', result: receipt };
            await expect(f.invoke()).resolves.toEqual(expected);
            expect(await f.progress()).toMatchObject({ roundsStarted: 0, activeRound: { localId: receipt.localId, started: false } });
            f.start();
            await expect(f.invoke()).resolves.toEqual(expected);
            expect(await f.progress()).toMatchObject({ roundsStarted: 1, activeRound: { started: true } });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(1);
        } finally { await f.kit.dispose(); }
    });
    it('delivers configured Fix through the registered Account Action and charges only its exact host start witness once', async () => {
        const f = await configuredFixFixture();
        const query = vi.spyOn(f.state, 'query');
        try {
            await expect(f.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { status: 'accepted', localId: 'configured-input' } });
            expect(f.execute.mock.calls.find(([id]) => id === 'session.message.send')?.[1])
                .toMatchObject({ message: expect.stringContaining('A check failed.'), forgeEvidence: f.request.delivery.forgeEvidence,
                    attachments: f.request.delivery.attachments });
            expect(await f.progress()).toMatchObject({ roundsStarted: 0, activeRound: { localId: 'configured-input', started: false } });
            const schema = compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema);
            for (const row of f.state.rows.values()) {
                expect(isValidPluginJsonSchemaValue(schema, row.value)).toBe(true);
                if (row.value['record-kind'] === 'ingress-obligation') {
                    const custody = SessionPullRequestConfiguredFixCustodySchema.parse(row.value.payload);
                    expect(custody.request.sessionId).toBe(f.request.sessionId);
                    const unresolved = { ...custody, request: { ...custody.request, sessionId: { selector: 'self' } } };
                    expect(SessionPullRequestConfiguredFixCustodySchema.safeParse(unresolved).success).toBe(false);
                    expect(isValidPluginJsonSchemaValue(schema, { ...row.value, payload: unresolved })).toBe(false);
                    for (const prepare of [prepareConversationIngressObligationForBindingDeletion, prepareConversationIngressObligationForConnectionDeletion]) {
                        expect(prepare({ ...row, now: 20 })).toMatchObject({ kind: 'terminal', connectionId: 'connection-1', bindingId: 'pr-1' });
                    }
                }
            }
            f.start('another-turn');
            await f.invoke();
            expect(await f.progress()).toMatchObject({ roundsStarted: 0 });
            f.start();
            await expect(f.invoke(f.request, 'agent')).resolves.toMatchObject({ kind: 'configuredFixResult', result: { status: 'accepted' } });
            expect(await f.progress()).toMatchObject({ roundsStarted: 1, activeRound: { started: true } });
            await f.invoke();
            expect(await f.progress()).toMatchObject({ roundsStarted: 1 });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(1);
            expect(f.execute.mock.calls.filter(([id]) => id === 'scm.pullRequest.get')).toHaveLength(1);
            expect(query).not.toHaveBeenCalled();
            await expect(f.invoke({ ...f.request, expectedRevision: (await f.state.get('pr-1'))!.revision,
                delivery: { ...f.request.delivery, idempotencyKey: 'configured-fix-2' } })).resolves.toEqual({ kind: 'configuredFixHeld', reason: 'outstanding' });
            f.complete();
            await f.invoke();
            expect((await f.progress())?.activeRound).toBeUndefined();
            await f.invoke();
            expect(await f.progress()).toMatchObject({ roundsStarted: 1 });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(1);
        } finally { await f.kit.dispose(); }
    });
    it.each([
        { options: { head: 'new-head' }, code: 'channels_pr_watch_stale_head' },
        { options: { closed: true }, code: 'channels_pr_watch_not_fixing' },
    ])('refuses configured Fix with $code before sending', async ({ options, code }) => {
        const f = await configuredFixFixture(options);
        try {
            await expect(f.invoke()).rejects.toMatchObject({ code });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(0);
            expect(await f.progress()).toMatchObject({ roundsStarted: 0 });
        } finally { await f.kit.dispose(); }
    });
    it('refuses a missing binding and preserves the shared exhausted allowance', async () => {
        const f = await configuredFixFixture({ exhausted: true });
        try {
            await expect(f.invoke({ ...f.request, bindingId: 'missing' })).rejects.toMatchObject({ code: 'channels_pr_watch_binding_unavailable' });
            await expect(f.invoke()).resolves.toEqual({ kind: 'configuredFixHeld', reason: 'exhausted' });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(0);
            expect(await f.progress()).toEqual({ roundsStarted: 3, continuationRounds: 0 });
        } finally { await f.kit.dispose(); }
    });
    it('reserves one configured Fix for concurrent presses and rejects changed replay content', async () => {
        const f = await configuredFixFixture();
        try {
            const outcomes = await Promise.allSettled([f.invoke(), f.invoke()]);
            expect(outcomes.some(result => result.status === 'fulfilled')).toBe(true);
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(1);
            await expect(f.invoke({ ...f.request, delivery: { ...f.request.delivery, text: 'Different task' } }))
                .rejects.toMatchObject({ code: 'channels_pr_watch_delivery_conflict' });
            expect(await f.progress()).toMatchObject({ roundsStarted: 0 });
        } finally { await f.kit.dispose(); }
    });
    it('retains uncertain delivery for the same host idempotency key and releases a known rejection without charging', async () => {
        const f = await configuredFixFixture({ send: 'unknownThenAccepted' });
        const rejected = await configuredFixFixture({ send: 'rejected' });
        try {
            await expect(f.invoke()).resolves.toEqual({ kind: 'configuredFixUncertain' });
            expect(await f.progress()).toMatchObject({ roundsStarted: 0, activeRound: { started: false } });
            const pending = [...f.state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
            if (!pending) throw new Error('Missing configured input custody');
            expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema), pending.value)).toBe(true);
            expect(prepareConversationIngressObligationForBindingDeletion({ ...pending, now: 20 }))
                .toMatchObject({ kind: 'terminal', bindingId: 'pr-1' });
            await expect(f.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { status: 'accepted' } });
            const sends = f.execute.mock.calls.filter(([id]) => id === 'session.message.send');
            expect(sends).toHaveLength(2);
            expect(sends[0]?.[1]).toEqual(sends[1]?.[1]);
            await expect(rejected.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { status: 'rejected' } });
            expect(await rejected.progress()).toMatchObject({ roundsStarted: 0 });
            expect((await rejected.progress())?.activeRound).toBeUndefined();
        } finally { await f.kit.dispose(); await rejected.kit.dispose(); }
    });
    it('metadata reads used before compose neither reserve nor charge a fixing round', async () => {
        const f = await configuredFixFixture();
        try {
            await f.invoke({ kind: 'get', sessionId: 'session-a' });
            expect(await f.progress()).toEqual({ roundsStarted: 0, continuationRounds: 0 });
            expect(f.execute.mock.calls.filter(([id]) => id === 'session.message.send')).toHaveLength(0);
        } finally { await f.kit.dispose(); }
    });
    it('uses the canonical PR link and native head without requiring duplicate endpoint metadata', async () => {
        const f = await configuredFixFixture({ endpointMetadata: false });
        try {
            await expect(f.invoke()).resolves.toMatchObject({ kind: 'configuredFixResult', result: { status: 'accepted' } });
        } finally { await f.kit.dispose(); }
    });
    it('preserves the host typed failure and retained input custody without charging a round', async () => {
        const f = await configuredFixFixture({ send: 'typedError' });
        try {
            await expect(f.invoke()).rejects.toMatchObject({ code: 'machine_admission_transport_unavailable', retryable: true });
            expect(await f.progress()).toMatchObject({ roundsStarted: 0, activeRound: { started: false } });
        } finally { await f.kit.dispose(); }
    });
    it.each([1, 2, 3])('starts exactly %s more Fix rounds after one continuation', async limit => {
        let fixAttemptLimit = 3;
        const f = await configuredFixFixture({ fixAttemptLimit: () => fixAttemptLimit });
        try {
            const fallback = f.execute.getMockImplementation()!;
            const started = new Set<JsonValue>();
            let sends = 0;
            f.execute.mockImplementation(async (id, input) => {
                if (id === 'session.message.send') return { status: 'accepted', localId: `input-${++sends}` };
                if (id !== 'session.input.result.get') return fallback(id, input);
                if (!input || typeof input !== 'object' || !('localId' in input)) throw new Error('Expected the retained input');
                const { localId } = input;
                return { ok: true, sessionId: 'session-a', localId, acceptedTurnId: localId, ...(started.has(localId)
                    ? { turnStartWitnessId: localId, result: { kind: 'final_text', text: 'Done' } }
                    : { result: { kind: 'pending' } }) };
            });
            const readRevision = async () => {
                const row = await f.state.get('pr-1');
                if (!row) throw new Error('Missing binding');
                return row.revision;
            };
            const requestForRound = async (round: number) => ({
                ...f.request, expectedRevision: await readRevision(),
                delivery: { ...f.request.delivery, idempotencyKey: `round-${round}` },
            });
            const startRound = async (round: number) => {
                const request = await requestForRound(round);
                const localId = `input-${round}`;
                const receipt = { kind: 'configuredFixResult', result: { status: 'accepted', localId } };
                await expect(f.invoke(request)).resolves.toEqual(receipt);
                expect(await f.progress()).toMatchObject({ roundsStarted: round - 1 });
                started.add(localId);
                await expect(f.invoke(request)).resolves.toEqual(receipt);
                expect(await f.progress()).toMatchObject({ roundsStarted: round });
            };
            for (const round of [1, 2, 3]) await startRound(round);
            await expect(f.invoke(await requestForRound(4))).resolves.toEqual({ kind: 'configuredFixHeld', reason: 'exhausted' });
            fixAttemptLimit = limit;
            const retry = { kind: 'retryFix', sessionId: 'session-a', bindingId: 'pr-1',
                expectedRevision: await readRevision() } as const;
            const outcomes = await Promise.allSettled([f.invoke(retry), f.invoke(retry)]);
            expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
            for (let round = 4; round <= 3 + limit; round += 1) await startRound(round);
            await expect(f.invoke(await requestForRound(4 + limit))).resolves.toEqual({ kind: 'configuredFixHeld', reason: 'exhausted' });
            expect(sends).toBe(3 + limit);
        } finally { await f.kit.dispose(); }
    });
    it.each([2, 3, 5, null])('continues an exhausted fixing sequence once through the current binding CAS and effective limit %s', async limit => {
        const state = new MemoryCollection<Record<string, JsonValue>>();
        const value = sessionPullRequestBindingFixture('pr-1', 'session-a', 12);
        const progress = { roundsStarted: 3, continuationRounds: 0, cause: { kind: 'feedback' }, sourceHeadSha: 'head-3',
            activeRound: { obligationId: 'accepted-original', localId: 'input-original', started: true } } as const;
        const target = { ...value.payload.target, pullRequestWatch: {
            policy: { mode: 'address', archiveAfterMerge: false }, progress,
        } } as const;
        await state.put(withChannelStateSessionIdentity({ ...value, payload: { ...value.payload, enabled: true, target } }, target), { expectedRevision: 'absent' });
        await state.put(createCurrentConversationConnectionFixture({ connectionId: 'connection-1', authority: {
            providerPluginId: 'happier.channel.example', providerContributionSelection: { contributionId: 'example' },
            providerSetupInput: {}, credentialRef: null, transportOrigin: { serverIdentityId: 'srv_example', machineId: 'machine-example' },
            providerConnectionKey: 'example:connection-1', providerConfig: {}, integrationPrincipal: { id: 'bot' },
            routingIdentityKey: 'r'.repeat(43), authorityEpoch: 1,
        } }), { expectedRevision: 'absent' });
        const services = {
            storage: { account: { collection: () => state } } as unknown as PluginServices['storage'],
            actions: { execute: async (id: string, _input: JsonValue, callOptions?: ActionExecutionOptions) => {
                if (id === 'session.status.get') {
                    callOptions?.captureSessionAutomaticFixRounds?.(limit);
                    return { session: { id: 'session-a' } };
                }
                return { coverage: 'complete', addresses: [{ sessionId: 'session-a', serverId: 'srv_example' }], error: null };
            } } as unknown as PluginServices['actions'],
        };
        const kit = await createPluginTestkit({ manifest: CHANNELS_PLUGIN.manifest,
            module: { activate: CHANNELS_PLUGIN.activate, activateAccount }, services });
        const invoke = (request: JsonValue) => kit.invokeAction('session-pull-request-watch-v1', request, { surface: 'ui' });
        try {
        const request = { kind: 'retryFix', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: 1 } as const;
        const outcomes = await Promise.allSettled([invoke(request), invoke(request)]);
        const row = await state.get('pr-1');
        if (!row) throw new Error('Missing retained binding');
        const { binding } = readConversationBindingUpdateRow({ row, bindingId: 'pr-1' });
        if (binding.target.kind !== 'session') throw new Error('Expected Session binding');
        if (limit === null || limit > 3) {
            expect(outcomes.every(outcome => outcome.status === 'rejected')).toBe(true);
            for (const outcome of outcomes) {
                if (outcome.status === 'rejected') expect(outcome.reason).toMatchObject({ code: 'channels_pr_watch_not_exhausted' });
            }
            expect(row.revision).toBe(1);
            expect(binding.target.pullRequestWatch?.progress).toEqual(progress);
        } else {
            expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
            expect(binding.target.pullRequestWatch?.progress).toEqual({ ...progress, continuationRounds: progress.roundsStarted });
            expect(binding.authorityEpoch).toBe(1);
            await expect(invoke({ ...request, expectedRevision: row.revision }))
                .rejects.toMatchObject({ code: 'channels_pr_watch_not_exhausted' });
            // Stop remains ordinary configuration, without cancelling or granting the accepted round.
            await invoke({ kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1',
                expectedRevision: row.revision, policy: { ...target.pullRequestWatch.policy, mode: 'off' } });
            const stopped = await state.get('pr-1');
            if (!stopped) throw new Error('Missing stopped binding');
            await expect(invoke({ ...request, expectedRevision: stopped.revision }))
                .rejects.toMatchObject({ code: 'channels_pr_watch_not_fixing' });
        }
        } finally { await kit.dispose(); }
    });
    it('lets the machine of the connection take in messages when a watch is turned on, and only then', async () => {
        const { state, execute, kit, invoke } = await configuredFixFixture();
        try {
            const calls: JsonValue[] = [];
            const fallback = execute.getMockImplementation()!;
            const policy = { active: ['sessions'] };
            execute.mockImplementation(async (id, input) => {
                if (id !== 'machines.roles.get' && id !== 'machines.roles.set') return fallback(id, input);
                calls.push([id, input ?? null]);
                return { status: 'ready', policy, metadataVersion: 7 } as never;
            });
            const configure = async (mode: 'off' | 'address' | 'analyse') => {
                const row = await state.get('pr-1');
                await invoke({ kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: row!.revision,
                    policy: { mode, archiveAfterMerge: false } });
            };
            await configure('analyse');
            await configure('off');
            expect(calls).toEqual([]);
            await configure('address');
            expect(calls).toEqual([
                ['machines.roles.get', { machineId: 'machine-example' }],
                ['machines.roles.set', { machineId: 'machine-example', expectedPolicy: policy, expectedMetadataVersion: 7,
                    policy: { active: ['sessions', 'intake'] } }],
            ]);
        } finally { await kit.dispose(); }
    });
    it('asks about a watch by its pull request and the changed choices, and changes only that pull request', async () => {
        const { state, kit, invoke } = await configuredFixFixture();
        try {
            const input = { kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: (await state.get('pr-1'))!.revision,
                pullRequest: { repository: 'acme/widgets', number: 12 }, policy: { mode: 'autoFix', fixAttemptLimit: 2, archiveAfterMerge: true } };
            const action = CHANNELS_PLUGIN.manifest.contributes.actions!.find(entry => entry.id === 'session-pull-request-watch-v1')!;
            const { rows } = describeApprovalRequestFields({ kind: 'plugin_target_action', input,
                inputFields: PluginActionConfirmationV2Schema.parse(action.confirmation).inputFields ?? [], secretInputPaths: [] });
            const read = rows.flatMap(row => row.kind === 'value' && !row.technical ? [row.value] : []);
            expect(read).toEqual(['acme/widgets', '12', 'Auto-fix', '2', expect.any(String)]);
            await expect(invoke({ ...input, pullRequest: { repository: 'acme/widgets', number: 13 } }, 'agent'))
                .rejects.toMatchObject({ code: 'channels_pr_watch_scope_mismatch' });
            expect(await invoke(input, 'agent')).toMatchObject({ kind: 'updated', bindingId: 'pr-1' });
        } finally { await kit.dispose(); }
    });
    it('keeps the choice about strangers\' text until the person makes another one', async () => {
        const { state, kit, invoke } = await configuredFixFixture();
        try {
            const read = async () => {
                const result = await invoke({ kind: 'get', sessionId: 'session-a' }) as unknown as
                    { bindings: readonly { bindingId: string; watch: { visitorText?: 'run' | 'ask' } }[] };
                return result.bindings.find(binding => binding.bindingId === 'pr-1')?.watch.visitorText;
            };
            const configure = async (visitorText?: 'run' | 'ask') => {
                const row = await state.get('pr-1');
                await invoke({ kind: 'configure', sessionId: 'session-a', bindingId: 'pr-1', expectedRevision: row!.revision,
                    policy: { mode: 'analyse', archiveAfterMerge: false }, ...(visitorText ? { visitorText } : {}) });
            };
            expect(await read()).toBeUndefined();
            await configure('run');
            expect(await read()).toBe('run');
            await configure();
            expect(await read()).toBe('run');
            await configure('ask');
            expect(await read()).toBe('ask');
        } finally { await kit.dispose(); }
    });
    it('invalidates once for selected binding and latest changes', async () => {
        const state = new MemoryCollection();
        const value = sessionPullRequestBindingFixture('pr-1', 'session-a', 12);
        const controller = new AbortController();
        const invalidate = vi.fn();
        const watch = vi.spyOn(state, 'watch');
        const observation = await observeSessionPullRequestWatchAction({ kind: 'get', sessionId: 'session-a' }, invalidate, {
            invokedAtMs: 1, signal: controller.signal, services: {
                targetedContributions: channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest),
                storage: { account: { collection: () => state } } as unknown as PluginServices['storage'],
                actions: { execute: vi.fn() } as unknown as PluginServices['actions'],
                settings: undefined as unknown as PluginServices['settings'],
            },
        });
        await state.put(withChannelStateSessionIdentity(value, value.payload.target), { expectedRevision: 'absent' });
        await vi.waitFor(() => expect(watch).toHaveBeenCalledWith({ index: 'by-connection-binding-v2',
            prefix: ['connection-1', null, 'connection'], order: 'asc' }, expect.any(Function)));
        invalidate.mockClear();
        const foreign = sessionPullRequestBindingFixture('foreign-pr', 'foreign-session', 13);
        await state.put(withChannelStateSessionIdentity(foreign, foreign.payload.target), { expectedRevision: 'absent' });
        expect(invalidate).not.toHaveBeenCalled();
        await state.put(withChannelStateSessionIdentity({ ...value, payload: { ...value.payload, enabled: true } }, value.payload.target), { expectedRevision: 1 });
        await vi.waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
        invalidate.mockClear();
        await state.put({ id: 'latest', 'record-kind': 'ingress-obligation', 'session-id': 'session-a', 'binding-id': 'pr-1' }, { expectedRevision: 'absent' });
        expect(invalidate).toHaveBeenCalledOnce();
        invalidate.mockClear();
        await state.delete(value.id, { expectedRevision: 2 });
        expect(invalidate).toHaveBeenCalledOnce();
        controller.abort();
        observation.dispose();
    });
    it.each<Readonly<{ pollFailure: ConversationConnectionPollFailureV1 | null; reason: 'paused' | null }>>([
        { pollFailure: null, reason: null },
        { pollFailure: { phase: 'blocked', attemptCount: 1, retryNotBeforeMs: null,
            evidence: { kind: 'action', code: 'plugin_collection_invalid_value', message: 'Invalid Collection value' } }, reason: 'paused' },
        { pollFailure: { phase: 'retryDue', attemptCount: 1, retryNotBeforeMs: 2_000,
            evidence: { kind: 'provider', reason: 'network' } }, reason: 'paused' },
    ])('exposes a retained poll failure in the PR watch read ($reason)', async ({ pollFailure, reason }) => {
        const f = await configuredFixFixture({ pollFailure });
        try {
            await expect(f.invoke({ kind: 'get', sessionId: 'session-a' })).resolves.toMatchObject({
                kind: 'ready', bindings: [{ watch: { reason } }],
            });
        } finally { await f.kit.dispose(); }
    });
    it('projects retained connection credential loss independently from native PR status', () => {
        const value = sessionPullRequestBindingFixture('pr-1', 'session-a', 12);
        for (const stopWhenMerged of [true, false]) {
            const policy = { mode: 'notify', archiveAfterMerge: true } as const;
            const retained = { ...value, payload: { ...value.payload, enabled: true, target: { ...value.payload.target,
                pullRequestWatch: { policy: { ...policy, stopWhenMerged } } } } };
            const row = { rowId: value.id, revision: 1, value: retained };
            const { binding } = readConversationBindingUpdateRow({ row, bindingId: value.id });
            const metadata = assembleSessionPullRequestWatchMetadata({ sessionId: 'session-a', provider: GITHUB_CHANNEL_PULL_REQUESTS,
                admitted: [{ row, binding }],
                fixAttemptLimit: 3,
                connectionReasons: new Map([['connection-1', 'credentials']]),
            });
            expect(metadata.bindings[0]?.watch.reason).toBe('credentials');
            expect(metadata.bindings[0]?.watch.policy).toEqual(policy);
        }
    });
    it('reads shared connection and provider facts once per list request', async () => {
        const f = await configuredFixFixture();
        try {
            const second = sessionPullRequestBindingFixture('pr-2', 'session-b', 13);
            const target = { ...second.payload.target,
                pullRequestWatch: { policy: { mode: 'address', archiveAfterMerge: false } } } as const;
            await f.state.put(withChannelStateSessionIdentity({
                ...second, payload: { ...second.payload, enabled: true, target },
            }, target), { expectedRevision: 'absent' });
            f.execute.mockImplementation(async (id, input) => {
                if (id !== 'session.targets.resolve' || input === null || typeof input !== 'object'
                    || !('target' in input) || typeof input.target !== 'string') {
                    throw new Error('Watch metadata only resolves exact Session addresses');
                }
                return { coverage: 'complete', addresses: [{ sessionId: input.target, serverId: 'srv_example' }], error: null };
            });
            const get = vi.spyOn(f.state, 'get');

            await expect(f.invoke({ kind: 'list' })).resolves.toMatchObject({ kind: 'ready', sessions: [
                { session: { sessionId: 'session-a' }, bindings: [{ bindingId: 'pr-1', watch: { fixAttemptLimit: 3, watchingMachine: { machineId: 'machine-example' } } }] },
                { session: { sessionId: 'session-b' }, bindings: [{ bindingId: 'pr-2', watch: { fixAttemptLimit: 0, watchingMachine: { machineId: 'machine-example' } } }] },
            ] });
            expect(f.execute.mock.calls.map(([, input]) => input)).toEqual([
                { target: 'session-a', actionId: 'session.status.get' },
                { target: 'session-b', actionId: 'session.status.get' },
            ]);
            expect(get.mock.calls.filter(([id]) => id === 'connection-1')).toHaveLength(1);
            expect(f.providerObservations).toHaveBeenCalledOnce();
        } finally { await f.kit.dispose(); }
    });
    it('keeps readable PR watches and their next page when a Session disappears', async () => {
        const f = await configuredFixFixture();
        try {
            for (let index = 1; index < PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 - 2; index += 1) {
                const binding = sessionPullRequestBindingFixture(`retained-pr-${index}`, 'session-a', index + 20);
                await f.state.put(withChannelStateSessionIdentity(binding, binding.payload.target), { expectedRevision: 'absent' });
            }
            for (const [sessionId, number] of [['session-b', 13], ['session-c', 14], ['session-d', 15]] as const) {
                const binding = sessionPullRequestBindingFixture(`pr-${sessionId}`, sessionId, number);
                await f.state.put(withChannelStateSessionIdentity(binding, binding.payload.target), { expectedRevision: 'absent' });
            }
            const visible = new Set(['session-a', 'session-b', 'session-d']);
            let readFailure: 'incomplete' | 'throw' | undefined;
            const executor = createActionExecutorWithEmptyAutomationPort({
                resolveSessionReference: async ({ sessionId }) => {
                    if (sessionId === 'session-a' && readFailure === 'throw') throw new Error('Home read failed');
                    if (!sessionId || sessionId === 'session-a' && readFailure === 'incomplete') return { kind: 'incomplete' };
                    return visible.has(sessionId) ? { kind: 'unique', address: { sessionId, serverId: 'srv_example' } } : { kind: 'none' };
                },
            } as Parameters<typeof createActionExecutorWithEmptyAutomationPort>[0]);
            f.execute.mockImplementation(async (id, input) => {
                if (id !== 'session.targets.resolve') throw new Error(`Unexpected host Action ${id}`);
                const result = await executor.execute(id, input, {
                    serverId: 'srv_example', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                });
                if (!result.ok) throw new Error(result.errorCode);
                return result.result;
            });
            visible.delete('session-a');

            const first = SessionPullRequestWatchListResultV1Schema.parse(await f.invoke({ kind: 'list' }));
            expect(first).toMatchObject({ kind: 'ready', sessions: [{ session: { sessionId: 'session-b' } }] });
            if (first.kind !== 'ready' || !first.nextCursor) throw new Error('Expected the next page');
            await expect(f.invoke({ kind: 'list', cursor: first.nextCursor })).resolves.toMatchObject({
                kind: 'ready', sessions: [{ session: { sessionId: 'session-d' } }], nextCursor: null,
            });
            for (const failure of ['incomplete', 'throw'] as const) {
                readFailure = failure;
                await expect(f.invoke({ kind: 'list' })).resolves.toEqual({ kind: 'unavailable', reason: 'sessionUnavailable' });
            }
        } finally { await f.kit.dispose(); }
    });
    it('pages complete distinct Session groups without reading unrelated chat bodies or repeating full groups', async () => {
        const state = new MemoryCollection();
        // An earlier physical page of tombstones must not become the Session's
        // representative and suppress its later live, disabled/off bindings.
        for (let index = 0; index < PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1; index += 1) {
            const value = sessionPullRequestBindingFixture(`deleted-${String(index).padStart(6, '0')}`, 'session-a', index + 1);
            await state.put(withChannelStateSessionIdentity({ ...value,
                payload: { ...value.payload, deletionState: 'finalizingDelete' } }, value.payload.target), { expectedRevision: 'absent' });
        }
        for (let index = 0; index <= PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1; index += 1) {
            const value = sessionPullRequestBindingFixture(`pr-${String(index).padStart(6, '0')}`, 'session-a', index + 1);
            await state.put(withChannelStateSessionIdentity(value, value.payload.target), { expectedRevision: 'absent' });
        }
        const last = sessionPullRequestBindingFixture('last-pr', 'session-b', 10_000);
        await state.put(withChannelStateSessionIdentity(last, last.payload.target), { expectedRevision: 'absent' });
        for (let index = 0; index < 1_000; index += 1) {
            const value = sessionPullRequestBindingFixture(`chat-${index}`, 'session-a', index + 1);
            if (value.payload.target.kind !== 'session') throw new Error('Expected a Session target');
            const { pullRequestLink: _link, ...target } = value.payload.target;
            await state.put(withChannelStateSessionIdentity({ ...value, payload: { ...value.payload, target } }, target), { expectedRevision: 'absent' });
        }
        const queryStorage = state.query.bind(state);
        let returnedExactRows = 0;
        let decodedExactBodies = 0;
        const query = vi.spyOn(state, 'query').mockImplementation(async input => {
            const page = await queryStorage(input);
            if (input.index !== CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1
                || input.prefix?.[2] === undefined || input.limit !== PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) return page;
            returnedExactRows += page.rows.length;
            return { ...page, rows: page.rows.map(row => ({ ...row, value: { ...row.value,
                get payload() { decodedExactBodies += 1; return row.value.payload; },
            } })) };
        });
        const execute = vi.fn(async (id: string, input: unknown) => {
            if (id !== 'session.targets.resolve' || input === null || typeof input !== 'object' || !('target' in input)) {
                throw new Error('Watch metadata only resolves exact Session addresses');
            }
            return { coverage: 'complete', addresses: [{ sessionId: input.target, serverId: 'srv_plugin_testkit' }], error: null };
        });
        const kit = await createPluginTestkit({ manifest: CHANNELS_PLUGIN.manifest, module: CHANNELS_PLUGIN,
            services: {
                targetedContributions: channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest),
                storage: { account: { collection: (definition: { id: string }) => {
                    if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected Collection');
                    return state;
                } } } as unknown as PluginServices['storage'],
                settings: { forScope: () => ({ snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
                    get: async <T extends JsonValue>() => 3 as T, describe: () => [], watch: () => ({ dispose() {} }),
                    set: async () => { throw new Error('Read only'); }, reset: async () => { throw new Error('Read only'); } }) },
                actions: { execute: async (id: string, input: JsonValue, callOptions?: ActionExecutionOptions) => {
                    if (id === 'session.status.get' && input !== null && typeof input === 'object' && 'sessionId' in input) {
                        callOptions?.captureSessionAutomaticFixRounds?.(3);
                        return { session: { id: input.sessionId } };
                    }
                    return await execute(id, input);
                } } as unknown as PluginServices['actions'],
            },
        });
        try {
            const sessions = [];
            let cursor: string | null = null;
            do {
                const request: Record<string, JsonValue> = { kind: 'list' };
                if (cursor) request.cursor = cursor;
                const result: ReturnType<typeof SessionPullRequestWatchListResultV1Schema.parse> = SessionPullRequestWatchListResultV1Schema.parse(await kit.invokeAction('session-pull-request-watch-v1',
                    request, { surface: 'ui' }));
                if (result.kind !== 'ready') throw new Error('Expected portable Account metadata');
                sessions.push(...result.sessions);
                cursor = result.nextCursor;
            } while (cursor !== null);
            expect(sessions.map(session => session.session.sessionId)).toEqual(['session-a', 'session-b']);
            expect(sessions.map(session => session.bindings.length)).toEqual([PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 1, 1]);
            const pages = await Promise.all(query.mock.results.map(result => result.value));
            expect(pages.flatMap(page => page.rows).some(row => row.rowId.startsWith('chat-'))).toBe(false);
            const bindingReads = query.mock.calls.filter(([input]) => input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1
                && input.prefix?.[2] !== undefined && input.limit === PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1);
            // The complete live PR group spans two pages and is loaded once;
            // tombstones and unrelated chat bodies never enter that reader.
            expect(bindingReads.filter(([input]) => input.prefix?.[2] === 'session-a')).toHaveLength(2);
            expect(bindingReads.every(([input]) => input.prefix?.[2] === 'session-a' || input.prefix?.[2] === 'session-b')).toBe(true);
            expect(returnedExactRows).toBeGreaterThan(1);
            expect(decodedExactBodies).toBe(returnedExactRows);
            expect(query.mock.calls.some(([input]) => input.index === CHANNEL_STATE_INDEX_ID.byKind)).toBe(false);
        } finally { await kit.dispose(); }
    });
});
