import { describe, expect, it } from 'vitest';
import { RpcError } from '../rpc/errors.js';
import { createActionExecutorBoundaryFixture } from '../../../tests/src/testkit/actionExecutorBoundary.js';
import { executeConnectedServiceConfigurationActionV1, type ConnectedServiceConfigurationActionHostV1 } from './executeConfigurationActionV1.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1, CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1, reorderConnectedServicePoolMembersV1 } from './configurationActionsV1.js';
import { buildAgentDefaultChoices } from './agentDefaultChoices.js';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings, resolveAgentConnectedAccountPurposeDefaults } from '../account/settings/connectedServicesSettings.js';
import { accountSettingsParse } from '../account/settings/accountSettings.js';
import { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountGroupMemberDeleteV4Schema, QualifiedConnectedAccountGroupMemberMutationV4Schema, QualifiedConnectedAccountGroupRefSchema } from './qualifiedConnectedAccountsV4.js';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from './qualifiedConnectedAccountsV4QueryCodec.js';
import { QualifiedConnectedAccountRefSchema } from './qualifiedConnectedAccountPersistence.js';
import { ConnectedServiceAuthGroupPolicyV2Schema } from './connectedServiceSchemas.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { ActionIdSchema } from '../actions/actionIds.js';
import { getActionSpec, PublicActionIdSchema, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '../actions/actionSpecs.js';
import { ActionsSettingsV1Schema, setActionApprovalOverride } from '../actions/actionSettings.js';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from './connectedAccountPurposeBindings.js';
import { isApprovalRequiredByActionsSettings } from '../actions/actionApprovalPolicy.js';
import { PluginConnectedAccountAuthenticationModeV2Schema } from './pluginConnectedAccountAuthenticationV2.js';
import type { ConnectedConfigurationCatalogV1 } from './connectedAccountConfigurationRowsV1.js';
import type { ConnectedServiceConfigurationCatalogWriteV1 } from './connectedServiceConfigurationCatalogV1.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { openQualifiedConnectedAccountContentEnvelope, resolveQualifiedConnectedAccountCredentialValuesV1, sealQualifiedConnectedAccountContentEnvelope } from './qualifiedConnectedAccountContentEnvelope.js';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from './legacyConnectedServiceCompatibility.js';
import { ProviderAccountUsageReadErrorV1 } from './providerAccountUsageHistory.js';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const agent = { agentId: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, connectedAccounts: [{ purpose: 'model', service }] };
const target = { kind: 'group' as const, service, groupId: 'work' };

function purposeCatalogBoundary() {
    let value: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
    let revision = 0;
    return { get value() { return value; }, get revision() { return revision; },
        async mutatePurposeBindings(mutate: Parameters<ConnectedServiceConfigurationActionHostV1['mutatePurposeBindings']>[0]) {
            const next = mutate(value);
            if (!next) return;
            value = next.purposeBindings;
            revision++;
        },
    };
}

describe('connected-service configuration Action owner', () => {
    it.each([undefined, 'selected-machine'])('tests the exact selected account through the shared public Action (machine %s)', async machineId => {
        const account = { service, accountId: 'non-default' };
        const result = { status: 'networkUnavailable' as const, reason: 'Provider cannot be reached', code: 'provider_unreachable' };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('no_unrelated_account_read'); },
            async mutatePurposeBindings() { throw new Error('connection_test_must_not_write'); },
            async resolveAgent() { return null; },
            async resetQuota() { throw new Error('connection_test_must_not_spend_usage'); },
            async controlCommand(selectedMachine, command) {
                expect(selectedMachine).toBe(machineId);
                expect(command).toEqual({ operation: 'testConnection', account });
                return { status: 'connectionTested', result };
            },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) }));
        const id = 'connectedServices.accounts.testConnection';
        expect(ActionIdSchema.safeParse(id).success).toBe(true);
        expect(getActionSpec(id).executionPlacementForInput?.({ account, ...(machineId ? { machineId } : {}) }, undefined, 'ui')).toBe(machineId ? 'machine' : 'account');
        expect(await executor.execute(id, { account, ...(machineId ? { machineId } : {}) }, { surface: 'cli', authority: 'account_automation' })).toEqual({ ok: true, result });
    });

    it('reads one selected pool through the public Account Action without inventory, secrets or approval', async () => {
        const id = 'connectedServices.pools.get';
        const ref = { service, groupId: 'selected' };
        const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref, incarnation: 'selected-incarnation',
            displayName: 'Selected pool', policy: { strategy: 'manual' }, activeConnectedAccountId: 'second',
            generation: 4, runtimeStateRevision: 2, state: {}, createdAt: 1, updatedAt: 2,
            members: [{ v: 1, connectedAccountId: 'second', priority: 100, enabled: true, state: {}, createdAt: 1, updatedAt: 1 },
                { v: 1, connectedAccountId: 'first', priority: 200, enabled: false, state: {}, createdAt: 1, updatedAt: 1 }] });
        const requests: string[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request(request) {
                expect(request.method).toBe('GET');
                const url = new URL(request.path, 'https://home.test');
                expect(url.pathname).toBe('/v4/connect/qualified/group');
                expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, url.searchParams.get('group'))).toEqual(ref);
                requests.push(request.path);
                return { group };
            },
            async mutatePurposeBindings() { throw new Error('read_must_not_write'); },
            async resolveAgent() { throw new Error('read_must_not_probe'); },
            async resetQuota() { throw new Error('read_must_not_refresh'); },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) }));
        expect(ActionIdSchema.safeParse(id).success).toBe(true);
        expect(await executor.execute(id, { group: ref }, { surface: 'agent', authority: 'account_automation' }))
            .toEqual({ ok: true, result: { group } });
        expect(requests).toHaveLength(1);
        expect(getActionSpec(id)).toMatchObject({ safety: 'safe', sideEffectClass: 'read', executionPlacement: 'account',
            requiredAuthority: 'account_automation', approval: { result: 'none' } });
        expect(isApprovalRequiredByActionsSettings(id, ActionsSettingsV1Schema.parse({ v: 1 }), { surface: 'agent', authority: 'account_automation' })).toBe(false);
        expect(getActionSpec(id).inputSchema.safeParse({ group: ref, machineId: 'unrelated-machine' }).success).toBe(false);
        expect(await executor.execute(id, { group: ref }, { surface: 'mcp', authority: 'account_automation' }))
            .toEqual({ ok: true, result: { group } });
    });

    it('preserves selected-pool refusals and rejects a mismatched qualified pool projection', async () => {
        const ref = { service, groupId: 'selected' };
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {},
            async request() { throw Object.assign(new Error('connect_group_not_found'), { code: 'connect_group_not_found' }); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; }, async resetQuota() {} };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) }));
        expect(await executor.execute('connectedServices.pools.get', { group: ref }, { surface: 'cli', authority: 'present_user' }))
            .toMatchObject({ ok: false, errorCode: 'connect_group_not_found' });
        const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { ...ref, service: { ...service, pluginId: 'another.person' } },
            incarnation: 'foreign', displayName: null, policy: {}, activeConnectedAccountId: null,
            generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1 });
        expect(await executeConnectedServiceConfigurationActionV1({ ...host, async request() { return { group }; } },
            'connectedServices.pools.get', { group: ref })).toMatchObject({ ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer' });
    });

    it('admits Account authentication inputs and keeps continuation routing exclusively attempt-addressed', async () => {
        const commands = [
            ['beginConnect', { service, modeId: 'device' }],
            ['beginReconnect', { account: { service, accountId: 'work' } }],
            ['continueConnect', { attemptId: 'attempt-1', expectedConfigurationRevision: 'revision-2' }],
            ['submitManual', { attemptId: 'attempt-1', fields: { token: 'private-token' } }],
            ['completeOAuth', { attemptId: 'attempt-1', completion: { code: 'private-code', state: 'private-state', callbackUrl: 'https://callback.test/' } }],
            ['pollDevice', { attemptId: 'attempt-1' }],
            ['resumeDevice', { attemptId: 'attempt-1' }],
            ['reconcile', { attemptId: 'attempt-1' }],
            ['cancel', { attemptId: 'attempt-1' }],
            ['read', { attemptId: 'attempt-1', waitForProviderStart: true }],
            ['pending.list', { service }],
        ] as const;
        const settings = ActionsSettingsV1Schema.parse({ v: 1 });
        const discovery = createActionExecutor({});
        for (const [operation, input] of commands) {
            const id = ActionIdSchema.parse(`connectedServices.authentication.${operation}`);
            const spec = getActionSpec(id);
            const discovered = await discovery.execute('action.spec.get', { id }, { surface: 'agent' });
            if (!discovered.ok) throw new Error(discovered.errorCode);
            const published = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(discovered.result).actionSpec;
            expect(published.inputSchema.required, operation).not.toContain('machineId');
            expect(spec.inputSchema.safeParse(input).success, operation).toBe(true);
            expect(spec.executionPlacement, operation).toBe('account');
            const permitsMachine = operation === 'beginConnect' || operation === 'beginReconnect' || operation === 'pending.list';
            expect(spec.inputSchema.safeParse({ ...input, machineId: 'native-machine' }).success, operation).toBe(permitsMachine);
            expect(spec.inputHints?.fields.some(field => field.path === 'machineId' && field.required), operation).toBe(false);
            expect(spec.approval.result, operation).toBe('required');
            // The steps of a started sign-in belong to the yes that started it.
            const requiresApproval = operation === 'beginConnect' || operation === 'beginReconnect'
                || operation === 'submitManual' || operation === 'completeOAuth';
            expect(isApprovalRequiredByActionsSettings(id, settings, { surface: 'agent', authority: 'account_automation' }), operation).toBe(requiresApproval);
            const explicitPolicy = setActionApprovalOverride({ settings, actionId: id, surface: 'agent', approvalRequired: !requiresApproval });
            expect(isApprovalRequiredByActionsSettings(id, explicitPolicy, { surface: 'agent', authority: 'account_automation' }), operation).toBe(!requiresApproval);
        }
        expect(getActionSpec('connectedServices.authentication.read').inputSchema.safeParse({
            attemptId: 'attempt-1', restoreKind: 'oauth',
        }).success).toBe(false);
    });
    it('keeps Account-direct key input live-only and secret-free on every public observation surface', () => {
        const spec = getActionSpec('connectedServices.accounts.credentials.save');
        const input = spec.inputSchema.parse({ account: { service, accountId: 'direct' }, modeId: 'api-key', fields: { token: 'private-key' } });
        expect(spec.executionPlacement).toBe('account');
        expect(spec.approvalInputCustody).toBe('live_only');
        expect(spec.surfaces).toMatchObject({ ui: true, cli: true, agent: true, mcp: true });
        expect(spec.bindings?.mcpToolName).toBe('connected_services_accounts_credentials_save');
        expect(spec.projectObservationInput?.(input)).not.toHaveProperty('fields');
        expect(JSON.stringify(spec.projectObservationInput?.(input))).not.toContain('private-key');
        expect(isApprovalRequiredByActionsSettings(spec.id, ActionsSettingsV1Schema.parse({ v: 1 }), { surface: 'agent', authority: 'account_automation' })).toBe(true);
        expect(spec.inputSchema.safeParse({ ...input, machineId: 'unrelated-machine' }).success).toBe(false);
        expect(spec.outputSchema.safeParse({ applied: true, account: { service, accountId: 'direct' }, fields: { token: 'private-key' } }).success).toBe(false);
    });
    it.each([
        [new TypeError('Failed to fetch'), 'connect_group_read_failed'],
        [Object.assign(new Error('server_unreachable'), { code: 'server_unreachable' }), 'connect_group_read_failed'],
        [Object.assign(new Error('connect_group_not_found'), { code: 'connect_group_not_found' }), 'connect_group_not_found'],
        [Object.assign(new Error('Read cancelled'), { name: 'AbortError' }), 'cancelled'],
    ] as const)('keeps a failed pool source read definite without masking its domain refusal (%s)', async (failure, errorCode) => {
        const requests: string[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request(request) {
                requests.push(request.method);
                throw failure;
            },
            async mutatePurposeBindings() { throw new Error('reorder_must_not_change_defaults'); },
            async resolveAgent() { throw new Error('reorder_must_not_probe'); },
            async resetQuota() { throw new Error('reorder_must_not_refresh_quota'); },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        expect(await executor.execute('connectedServices.pools.reorder', { group: { service, groupId: 'primary' },
            move: { accountId: 'second', position: { anchorId: 'first', placement: 'before' } },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }))
            .toMatchObject({ ok: false, errorCode });
        expect(requests).toEqual(['GET']);
    });

    it('writes the same safe Account label through rename and labels.set on every exposed surface', async () => {
        let label: string | null = null;
        const account = { service, accountId: 'work' };
        const subject = { kind: 'account' as const, account };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('label_must_not_fetch'); },
            async mutatePurposeBindings() { throw new Error('label_must_not_change_defaults'); },
            async resolveAgent() { throw new Error('label_must_not_probe'); },
            async resetQuota() { throw new Error('label_must_not_refresh'); },
            async setConnectedLabel(input) {
                expect(input.subject).toEqual(subject);
                label = input.label;
            },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
            const context = { surface, authority: 'account_automation' as const };
            const renamed = await executor.execute('connectedServices.accounts.rename', { account, label: surface }, context);
            expect(renamed, surface).toEqual({ ok: true, result: { applied: true } });
            expect(label).toBe(surface);
            if (!renamed.ok) throw new Error('expected_label_receipt');
            expect(getActionSpec('connectedServices.accounts.rename').outputSchema.parse(renamed.result)).toEqual({ applied: true });
            const alternateLabel = `Alternate ${surface}`;
            expect(await executor.execute('connectedServices.labels.set', { subject, label: alternateLabel }, context))
                .toEqual({ ok: true, result: { applied: true } });
            expect(label).toBe(alternateLabel);
        }
    });

    it('lists saved accounts and credential health through the Action dispatcher without a Machine or provider refresh', async () => {
        const id = 'connectedServices.accounts.list';
        expect(ActionIdSchema.safeParse(id).success).toBe(true);
        let current = true;
        const reads: string[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() { if (!current) throw new Error('scope-retired'); },
            async request(request) {
                reads.push(request.path);
                expect(request.method).toBe('GET');
                return { id: 'viewer', timestamp: 100, connectedAccountsV4: [{ ref: { service, accountId: 'work' },
                    status: 'needs_reauth', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
                    revisionSemantics: 'legacy_unfenced', credentialRevision: null }], connectedAccountGroupsV4: [] };
            },
            async mutatePurposeBindings() { throw new Error('read_must_not_write'); },
            async resolveAgent() { throw new Error('read_must_not_probe'); },
            async resetQuota() { throw new Error('read_must_not_refresh'); },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        const result = await executor.execute(id, {}, { surface: 'cli', authority: 'present_user' });
        expect(result).toMatchObject({ ok: true, result: {
            accounts: [{ account: { ref: { service, accountId: 'work' } }, health: 'error' }], pools: [],
            source: { completeness: 'complete', observedAtMs: 100 }, healthBasis: 'credentials',
        } });
        if (!result.ok) throw new Error('expected_summary');
        expect(CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1[id].safeParse(result.result).success).toBe(true);
        expect(reads).toEqual(['/v1/account/profile']);
        current = false;
        expect(await executor.execute(id, {}, { surface: 'cli', authority: 'present_user' })).toMatchObject({ ok: false });
        expect(reads).toHaveLength(1);
    });

    it('lists only purpose-usable accounts for a service when requested by a chooser', async () => {
        const id = 'connectedServices.accounts.list';
        const modes = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'token', kind: 'manual',
            title: 'Token', outcomeReconciliation: 'none', fields: [] });
        const credential = { status: 'connected', authenticationModeId: 'token', configurationReady: false,
            configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' };
        const accounts = [
            { ...credential, ref: { service, accountId: 'current' } },
            { ...credential, ref: { service, accountId: 'expired' }, expiresAt: 1 },
            { ...credential, ref: { service, accountId: 'needs-configuration' }, authenticationModeId: 'configured' },
        ];
        let descriptorAvailable = true;
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { return { id: 'viewer', connectedAccountsV4: accounts, connectedAccountGroupsV4: [] }; },
            async readSetupCatalog() {
                return { status: 'ready', gateways: [], services: descriptorAvailable ? [{
                    service, canAdd: false, reason: null,
                    descriptor: { id: service.localId, serviceId: service.localId, pluginId: service.pluginId,
                        title: 'Token account', provenance: 'first_party', sourceKind: 'bundled',
                        availability: { state: 'available', reason: 'resolved' }, diagnostics: [], capabilities: [],
                        authentication: { defaultModeId: 'token', modes: [
                            modes,
                            { ...modes, id: 'configured', configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [] } },
                        ] } },
                }] : [] };
            },
            async mutatePurposeBindings() { throw new Error('chooser_must_not_bind'); },
            async resolveAgent() { throw new Error('chooser_must_not_probe'); },
            async resetQuota() { throw new Error('chooser_must_not_refresh'); },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        const context = { surface: 'plugin', authority: 'present_user',
            actionCaller: { kind: 'plugin', pluginId: 'happier.scm.github', contributionLocalId: 'settings' } } as const;
        const result = await executor.execute(id, { service, usableOnly: true }, context);
        expect(result).toMatchObject({ ok: true, result: { accounts: [{ account: { ref: { service, accountId: 'current' } } }], pools: [] } });
        expect(await executor.execute(id, { service }, context)).toMatchObject({
            ok: true, result: { accounts: accounts.map(account => ({ account: { ref: account.ref } })) },
        });
        descriptorAvailable = false;
        expect(await executor.execute(id, { service, usableOnly: true }, context)).toMatchObject({
            ok: false, errorCode: 'connected_account_descriptor_unavailable',
        });
    });

    it('lists admitted setup descriptors with unavailable reasons and never starts authentication', async () => {
        const id = 'connectedServices.catalog.list';
        expect(ActionIdSchema.safeParse(id).success).toBe(true);
        const catalogReads: unknown[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('catalog_must_not_fetch'); },
            async mutatePurposeBindings() { throw new Error('catalog_must_not_write'); },
            async resolveAgent() { throw new Error('catalog_must_not_probe'); }, async resetQuota() {},
            async readSetupCatalog(...args: unknown[]) { catalogReads.push(args[0]); return { status: 'partial', services: [{ service, canAdd: false,
                reason: 'machine-unavailable', descriptor: null }], gateways: [] }; },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        const result = await executor.execute(id, {}, { surface: 'agent' });
        expect(result).toMatchObject({ ok: true, result: { status: 'partial', services: [{ service, canAdd: false, reason: 'machine-unavailable' }], gateways: [] } });
        expect(getActionSpec(id).safety).toBe('safe');
        const refreshed = await executor.execute(id, { refresh: true }, { surface: 'mcp' });
        expect(refreshed).toMatchObject({ ok: true, result: { status: 'partial' } });
        expect(catalogReads).toEqual([{}, { refresh: true }]);
    });

    it('changes only the selected declared Agent purpose and preserves another purpose on the same service', async () => {
        const catalog = purposeCatalogBoundary();
        const scopedAgent = { ...agent, connectedAccounts: [{ purpose: 'model', service }, { purpose: 'review', service }] };
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings, async resolveAgent() { return scopedAgent; }, async resetQuota() {} };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const id = ActionIdSchema.parse('connectedServices.accounts.purposeDefault.set');
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account' };
        expect(await executor.execute(id, { agentId: 'codex', service, selection: { source: 'connected', profileId: 'work' } }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(await executor.execute(id, { agentId: 'codex', service, purpose: 'review', selection: { source: 'native' } }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(catalog.value.bindings).toEqual([{ purpose: { consumer: agent.identity, purpose: 'model' },
            target: { kind: 'account', account: { service, accountId: 'work' } } }]);
        expect(await executor.execute(id, { agentId: 'codex', service, purpose: 'undeclared', selection: { source: 'native' } }, context))
            .toMatchObject({ ok: false });
        expect(catalog.value.bindings).toHaveLength(1);
    });
    it.each([['account', 'machine-1'], ['account', undefined], ['attempt', undefined]] as const)(
        'routes %s configuration with its admitted Machine scope %s', async (kind, machineId) => {
        const exactTarget = kind === 'account'
            ? { kind, account: { service, accountId: 'work' } }
            : { kind, attemptId: 'attempt-1' };
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'manual', kind: 'manual',
            outcomeReconciliation: 'none', fields: [], configuration: { scope: 'account', changeBehavior: 'reconnect',
                fields: [{ id: 'endpoint', title: 'Endpoint', schema: { type: 'string' }, secret: false }] } });
        const commands: unknown[] = [];
        let peerMatches = true;
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {},
            async request() { throw new Error('unexpected_http'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() {},
            async controlCommand(machineId, command) {
                commands.push({ machineId, command });
                return { status: command.operation === 'readConfiguration' ? 'configuration' : 'configurationCommitted',
                    target: kind === 'account' ? { ...exactTarget,
                        ...(!peerMatches ? { account: { service, accountId: 'other' } } : {}), modeId: 'manual' }
                        : { ...exactTarget, ...(!peerMatches ? { attemptId: 'other' } : {}), service, modeId: 'manual' },
                    mode, occurrenceId: 'occurrence-1', sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'archive' },
                    configuration: { status: 'ready', revision: 'revision-2', values: {}, configuredSecretFieldIds: [], missingFieldIds: [] } };
            },
        };
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            'connectedServices.configuration.replace': ['cli'],
        } });
        const executor = createActionExecutor({
            readActionsSettings: () => settings,
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        });
        const input = { ...(machineId ? { machineId } : {}), target: exactTarget, expectedRevision: 'revision-1', values: {}, secretValues: {} };
        const unapproved = createActionExecutor({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        });
        expect(await unapproved.execute('connectedServices.configuration.replace', input, { surface: 'cli' }))
            .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
        expect(commands).toEqual([]);
        expect(await executor.execute('connectedServices.configuration.replace', input, { surface: 'cli' }))
            .toEqual({ ok: true, result: { applied: true, revision: 'revision-2' } });
        expect(commands).toEqual([{ machineId, command: { operation: 'replaceConfiguration',
            target: exactTarget, expectedRevision: 'revision-1', values: {}, secretValues: {} } }]);
        expect(getActionSpec('connectedServices.configuration.replace').executionPlacementForInput?.(input, undefined, 'ui')).toBe(machineId ? 'machine' : 'account');
        const readInput = { ...(machineId ? { machineId } : {}), target: exactTarget };
        expect(await executor.execute('connectedServices.configuration.get', readInput, { surface: 'cli' }))
            .toMatchObject({ ok: true, result: { target: exactTarget, configuration: { revision: 'revision-2' } } });
        peerMatches = false;
        expect(await executor.execute('connectedServices.configuration.get', readInput, { surface: 'cli' }))
            .toMatchObject({ ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer' });
        expect(CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1['connectedServices.configuration.get']
            .safeParse({ target: exactTarget }).success).toBe(true);
        if (kind === 'attempt') {
            expect(CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1['connectedServices.configuration.get']
                .safeParse({ target: exactTarget, machineId: 'retargeted-machine' }).success).toBe(false);
        }
        expect(CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1['connectedServices.configuration.replace']
            .safeParse({ ...input, unreviewed: true }).success).toBe(false);
    });
    it('admits an exact Resource purpose choice before its canonical catalog CAS and rejects retired declaration authority', async () => {
        const catalog = purposeCatalogBoundary();
        const purpose = { consumer: { pluginId: 'example.resource', localId: 'models' }, purpose: 'model' };
        const account = { service, accountId: 'work' };
        let current = true;
        const host = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings, async resolveAgent() { return null; }, async resetQuota() {},
            // The daemon's installed Resource declaration is a genuine machine authority boundary.
            async admitPurposeTarget(input: unknown) {
                if (JSON.stringify(input) !== JSON.stringify({ machineId: 'machine', purpose, target: { kind: 'account', account } })) return null;
                return () => { if (!current) throw Object.assign(new Error('scope-retired'), { code: 'scope-retired' }); };
            },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const id = ActionIdSchema.parse('connectedServices.purposes.default.set');
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account' };
        expect(await executor.execute(id, { machineId: 'machine', purpose, target: { kind: 'account', account } }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(catalog.value.bindings).toEqual([{ purpose, target: { kind: 'account', account } }]);
        current = false;
        expect(await executor.execute(id, { machineId: 'machine', purpose, target: { kind: 'account', account } }, context)).toMatchObject({ ok: false });
        expect(await executor.execute(id, { machineId: 'machine', purpose: { ...purpose, purpose: 'undeclared' },
            target: { kind: 'account', account } }, context)).toMatchObject({ ok: false });
        expect(catalog.value.bindings).toEqual([{ purpose, target: { kind: 'account', account } }]);
    });
    it('takes one stored purpose choice back without its account or its declaration, and leaves every other choice', async () => {
        const catalog = purposeCatalogBoundary();
        const hosting = { consumer: { pluginId: 'example.forge', localId: 'forge' }, purpose: 'authentication' };
        const oneAction = { consumer: { pluginId: 'example.forge', localId: 'list-runs' }, purpose: 'scm-hosting-account' };
        const target = { kind: 'account' as const, account: { service, accountId: 'work' } };
        let declared = true;
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings, async resolveAgent() { return null; }, async resetQuota() {},
            async admitPurposeTarget() { return declared ? () => {} : null; } };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const id = ActionIdSchema.parse('connectedServices.purposes.default.set');
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account' };
        for (const purpose of [hosting, oneAction]) expect(await executor.execute(id, { purpose, target }, context)).toMatchObject({ ok: true });
        declared = false;
        expect(await executor.execute(id, { purpose: hosting, target: null }, context)).toEqual({ ok: true, result: { applied: true } });
        expect(catalog.value.bindings).toEqual([{ purpose: oneAction, target }]);
    });
    it('does not overwrite an intervening Agent default when accepting a new-account suggestion', async () => {
        const catalog = purposeCatalogBoundary();
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings, async resolveAgent() { return agent; }, async resetQuota() {} };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const id = ActionIdSchema.parse('connectedServices.accounts.purposeDefault.set');
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account' };
        expect(await executor.execute(id, { agentId: 'codex', service, selection: { source: 'connected', profileId: 'intervening' } }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(await executor.execute(id, { agentId: 'codex', service, selection: { source: 'connected', profileId: 'new' }, onlyIfUnset: true }, context))
            .toEqual({ ok: true, result: { applied: true, changed: false } });
        expect(catalog.value.bindings[0]?.target).toEqual({ kind: 'account', account: { service, accountId: 'intervening' } });
    });
    it('sets shared-resource and own-login defaults through the exact declared Agent purpose operation', async () => {
        const catalog = purposeCatalogBoundary();
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('unexpected_pool_transport'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_quota_reset'); },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const actionId = ActionIdSchema.parse('connectedServices.accounts.purposeDefault.set');
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account' };
        const purpose = { consumer: agent.identity, purpose: 'model' };
        const selection = { source: 'team_resource', resourceId: 'shared-model-account', deliveryMode: 'brokered' };
        expect(await executor.execute(actionId, { agentId: 'codex', service, selection, teamId: 'team-work' }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(catalog.value.teamResourceSelections).toEqual([{ purpose, teamId: 'team-work', selection }]);
        expect(await executor.execute(actionId, { agentId: 'codex', service, selection: { source: 'native' } }, context))
            .toEqual({ ok: true, result: { applied: true } });
        expect(catalog.value.bindings).toEqual([]);
        expect(catalog.value.teamResourceSelections ?? []).toEqual([]);
        expect(await executor.execute(actionId, { agentId: 'codex', service,
            selection, }, context)).toMatchObject({ ok: false });
        expect(catalog.value.teamResourceSelections ?? []).toEqual([]);
    });
    it('admits exact Account authentication Actions and preserves credential-input approval and secret custody', async () => {
        const commands = [
            { operation: 'beginConnect', service, modeId: 'manual', expectedConfigurationRevision: 'revision-1' },
            { operation: 'beginReconnect', account: { service, accountId: 'work' } },
            { operation: 'continueConnect', attemptId: 'attempt-1', expectedConfigurationRevision: 'revision-2' },
            { operation: 'submitManual', attemptId: 'attempt-1', fields: { token: 'private-token' } },
            { operation: 'completeOAuth', attemptId: 'attempt-1', completion: { code: 'private-code', state: 'private-state', callbackUrl: 'https://callback.test/' } },
            { operation: 'pollDevice', attemptId: 'attempt-1' },
            { operation: 'resumeDevice', attemptId: 'attempt-1' },
            { operation: 'reconcile', attemptId: 'attempt-1' },
            { operation: 'cancel', attemptId: 'attempt-1' },
            { operation: 'read', attemptId: 'attempt-1', waitForProviderStart: true },
        ] as const;
        let issued: unknown = null;
        const response = { status: 'awaitingOAuth', attemptId: 'attempt-1', authorizationUrl: 'https://oauth.test/?state=private-state', callbackUrl: 'https://callback.test/' };
        const host = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; }, async resetQuota() {},
            // The host invocation boundary; canonical Action admission and command codecs are real.
            async authenticationCommand(machineId: string | undefined, command: unknown) { issued = { machineId, command }; return response; },
        };
        for (const command of commands) {
            const id = ActionIdSchema.parse(`connectedServices.authentication.${command.operation}`);
            const spec = getActionSpec(id);
            const { operation: _operation, ...operands } = command;
            const input = operands;
            expect(spec).toMatchObject({ executionPlacement: 'account', approvalResultCustody: 'live_only' });
            expect(spec.projectObservationOutput?.(response)).toEqual({ status: 'awaitingOAuth', attemptId: 'attempt-1' });
            const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [id]: ['ui'] } });
            const observations: unknown[] = [];
            const approvalBoundary = {
                approvalsCreate: async () => ({ artifactId: 'approval-1' }),
                approvalsWaitForDecision: async ({ request }) => ({ decision: 'reject' as const, request }),
                approvalsUpdate: async () => ({ ok: true as const }),
            } satisfies Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsWaitForDecision' | 'approvalsUpdate'>;
            // The installed-plugin hook boundary enables the incumbent observation path.
            const hookBoundary = {
                interceptActionExecution: async ({ input }) => ({ status: 'continue' as const, input }),
            } satisfies Pick<ActionExecutorDeps, 'interceptActionExecution'>;
            const executor = createActionExecutor({ readActionsSettings: () => settings,
                ...approvalBoundary,
                ...hookBoundary,
                connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
                observeActionExecution: async observation => { observations.push(observation); },
            } as unknown as ActionExecutorDeps);
            issued = null;
            if (spec.safety === 'danger') {
                const approval = await executor.execute(id, input, { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
                    serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'request-1' });
                expect(approval, JSON.stringify(approval)).toMatchObject(spec.approvalInputCustody === 'live_only'
                    ? { ok: false, errorCode: 'approval_rejected' }
                    : { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-1' } });
                expect(issued).toBeNull();
            }
            observations.length = 0;
            const approvalOrigin = { kind: 'transcript_tool_call' as const, sessionId: 'session-1', toolCallId: 'call-1', toolInput: input };
            expect(await executor.execute(id, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                approvalOrigin }))
                .toEqual({ ok: true, result: response });
            expect(issued).toEqual({ machineId: undefined, command });
            expect(observations).toMatchObject([{ input: spec.projectObservationInput?.(input) ?? input,
                context: { approvalOrigin: { kind: 'transcript_tool_call', sessionId: 'session-1', toolCallId: 'call-1' } },
                result: { ok: true, result: { status: 'awaitingOAuth', attemptId: 'attempt-1' } } }]);
            expect(approvalOrigin.toolInput).toEqual(input);
            expect(JSON.stringify(observations)).not.toContain('private-');
            expect(spec.inputSchema.safeParse({ ...input, operation: 'cancel' }).success).toBe(false);
            if (command.operation === 'submitManual' || command.operation === 'completeOAuth') {
                expect(spec.approvalInputCustody).toBe('live_only');
                expect(JSON.stringify(spec.projectObservationInput?.(input))).not.toContain('private-');
            }
        }
    });
    it('keeps secret authentication input out of durable approval provenance while retaining the exact target and transcript correlation', async () => {
        const id = ActionIdSchema.parse('connectedServices.authentication.submitManual');
        const input = { attemptId: 'attempt-1', fields: { token: 'private-token' } };
        const persisted: unknown[] = [];
        const approvalBoundary = {
            // These substitute only the durable Artifact and human-decision boundaries.
            approvalsCreate: async ({ request }) => { persisted.push(request); return { artifactId: 'approval-1' }; },
            approvalsWaitForDecision: async ({ request }) => ({ decision: 'reject' as const, request }),
            approvalsUpdate: async ({ request }) => { persisted.push(request); return { ok: true as const }; },
        } satisfies Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsWaitForDecision' | 'approvalsUpdate'>;
        const executor = createActionExecutor({ readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { [id]: { approvalRequiredSurfaces: ['mcp'] } } }),
            ...approvalBoundary } as unknown as ActionExecutorDeps);
        expect(await executor.execute(id, input, { surface: 'mcp', serverId: 'home', runtimeAccountId: 'account',
            authority: 'account_automation', actionCaller: { kind: 'host' }, actionRequestId: 'request-1',
            approvalOrigin: { kind: 'transcript_tool_call', sessionId: 'session-1', toolCallId: 'call-1', toolInput: input } }))
            .toMatchObject({ ok: false, errorCode: 'approval_rejected' });
        expect(persisted).toMatchObject([{ actionId: id,
            actionArgs: { attemptId: 'attempt-1' },
            origin: { kind: 'transcript_tool_call', sessionId: 'session-1', toolCallId: 'call-1' },
            executionOriginV1: { serverId: 'home', accountId: 'account' },
        }, {}]);
        expect(JSON.stringify(persisted)).not.toContain('private-');
    });
    it('lists pending authentication attempts without beginning or resuming one and preserves typed daemon refusals', async () => {
        const id = ActionIdSchema.parse('connectedServices.authentication.pending.list');
        let response: unknown = { status: 'pendingAttempts', attempts: [
            { attemptId: 'attempt-1', kind: 'device', modeId: 'device',
                intent: 'connect', phase: 'awaitingDeviceAuthorization', createdAtMs: 1, expiresAtMs: 100 },
            { attemptId: 'manual-attempt', kind: 'manual', modeId: 'api-key',
                intent: 'connect', phase: 'awaitingManual', createdAtMs: 2, expiresAtMs: 100 },
            { attemptId: 'configuration-attempt', kind: 'manual', modeId: 'api-key',
                intent: 'reconnect', phase: 'configurationRequired', createdAtMs: 3, expiresAtMs: 100 },
        ] };
        const host = { assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; }, async resetQuota() {},
            async listPendingAuthenticationAttempts(input: unknown) {
                expect(input).toEqual({ service });
                return response;
            },
        };
        const spec = getActionSpec(id);
        expect(spec).toMatchObject({ safety: 'safe', executionPlacement: 'account' });
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const input = { service };
        expect(await executor.execute(id, input, { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } }))
            .toEqual({ ok: true, result: response });
        response = { status: 'unavailable', code: 'connected_account_daemon_runtime_unavailable' };
        expect(await executor.execute(id, input, { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } }))
            .toEqual({ ok: true, result: response });
    });
    it('admits subscription price writes with ordinary approval and refuses retired authority before the owner', async () => {
        const account = { service, accountId: 'personal' };
        let applied: unknown = null;
        let current = true;
        const host = { assertCurrent() { if (!current) throw Object.assign(new Error('scope-retired'), { code: 'scope-retired' }); },
            async request() { throw new Error('unexpected_transport'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() {},
            async setSubscriptionPrice(value: unknown) { applied = value; },
        };
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'connectedServices.subscription.price.set': ['ui'] } });
        const executor = createActionExecutor({ readActionsSettings: () => settings,
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        } as unknown as ActionExecutorDeps);
        const input = { account, price: { amount: 17, currency: 'EUR' } };
        expect(getActionSpec('connectedServices.subscription.price.set')).toMatchObject({ safety: 'danger', executionPlacement: 'account' });
        expect(await executor.execute('connectedServices.subscription.price.set', input, { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } }))
            .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
        expect(applied).toBeNull();
        expect(await executor.execute('connectedServices.subscription.price.set', input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }))
            .toMatchObject({ ok: true, result: { applied: true } });
        expect(applied).toEqual(input);
        applied = null; current = false;
        expect(await executor.execute('connectedServices.subscription.price.set', input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }))
            .toMatchObject({ ok: false });
        expect(applied).toBeNull();
    });
    it('chooses, replaces and clears existing configuration references without creating secret material', async () => {
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'manual', kind: 'manual', fields: [], outcomeReconciliation: 'none',
            configuration: { scope: 'service', changeBehavior: 'refresh', fields: [
                { id: 'endpoint', title: 'Endpoint', schema: { type: 'string' } },
                { id: 'token', title: 'Token', secret: true, schema: { type: 'string' } },
                { id: 'requiredToken', title: 'Required token', required: true, secret: true, schema: { type: 'string' } },
            ] } });
        const first = formatSharedSavedSecretRefV1('first');
        const second = formatSharedSavedSecretRefV1('second');
        const required = formatSharedSavedSecretRefV1('required');
        const sibling = { service: { ...service, localId: 'other' }, modeId: 'manual', revision: 'sibling', values: { endpoint: 'sibling' }, secretRefs: {} };
        let value: ConnectedConfigurationCatalogV1 = { v: 1, entries: [sibling, { service, modeId: 'manual', revision: 'before',
            values: { endpoint: 'selected' }, secretRefs: { requiredToken: required } }] };
        let catalogRevision = 3;
        const writes: ConnectedServiceConfigurationCatalogWriteV1[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = { assertCurrent() {}, async request() { throw new Error('unexpected_transport'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; }, async resetQuota() {}, configurationCatalog: {
                async read() { return { status: 'ready', revision: catalogRevision, record: { key: 'configurations', value } }; },
                async resolveMode() { return mode; }, async hasSecret(ref) { return [first, second, required].includes(ref); },
                createRevision() { return `revision-${catalogRevision + 1}`; },
                async write(write) {
                    writes.push(write);
                    value = write.record.value;
                    return { status: 'updated', revision: ++catalogRevision, cursor: catalogRevision };
                },
            } };
        const executor = createActionExecutor({ presentUserActionConfirmation: async () => true,
            connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const target = { service, modeId: 'manual' };
        const replace = (selectedSecrets: unknown, expectedRevision = `revision-${catalogRevision}`, secretValues = {}) => executor.execute(
            'connectedServices.configuration.replace', { ...target, expectedRevision, values: { endpoint: 'selected' }, secretValues, selectedSecrets }, context);
        expect(await replace({ token: { ref: first, resourceRevision: 7 } }, 'before')).toMatchObject({ ok: true, result: { applied: true } });
        expect(writes[0]?.newSecrets).toEqual([]);
        expect(writes[0]?.selectedSecrets).toEqual({ token: { ref: first, resourceRevision: 7 } });
        expect(await executor.execute('connectedServices.configuration.get', target, context)).toMatchObject({ ok: true,
            result: { target: { kind: 'service', ...target }, configuration: { secretRefs: { token: first, requiredToken: required } } } });
        expect(await replace({ token: { ref: second, resourceRevision: 9 } })).toMatchObject({ ok: true });
        expect(value.entries.find(entry => entry.service.localId === service.localId)?.secretRefs).toEqual({ token: second, requiredToken: required });
        expect(await replace({ token: null })).toMatchObject({ ok: true });
        expect(value.entries.find(entry => entry.service.localId === service.localId)?.secretRefs).toEqual({ requiredToken: required });
        const beforeInvalid = writes.length;
        expect(await replace({ requiredToken: null })).toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(await replace({ token: { ref: first, resourceRevision: 7 } }, `revision-${catalogRevision}`, { token: 'entered-secret' }))
            .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(await replace({ endpoint: { ref: first, resourceRevision: 7 } })).toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(await replace({ token: { ref: formatSharedSavedSecretRefV1('missing'), resourceRevision: 1 } }))
            .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(writes).toHaveLength(beforeInvalid);
        expect(value.entries.find(entry => entry.service.localId === 'other')).toEqual(sibling);
        for (const exactTarget of [{ kind: 'account', account: { service, accountId: 'work' } }, { kind: 'attempt', attemptId: 'attempt' }]) {
            expect(await executor.execute('connectedServices.configuration.replace', { target: exactTarget, expectedRevision: null,
                values: {}, secretValues: {}, selectedSecrets: { token: { ref: first, resourceRevision: 7 } } }, context)).toMatchObject({ ok: false });
        }
    });

    it.each([true, false])('retains live configuration records across a chosen Ask first (approve=%s)', async approve => {
        const account = { service, accountId: 'configured-account' };
        const input = { target: { kind: 'account' as const, account }, expectedRevision: 'before',
            values: { origin: 'https://after.test' }, secretValues: {} };
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'manual', kind: 'manual',
            outcomeReconciliation: 'none', fields: [], configuration: { scope: 'account', changeBehavior: 'reconnect',
                fields: [{ id: 'origin', title: 'Origin', required: true, schema: { type: 'string' } }] } });
        const writes: unknown[] = [];
        const reviews: unknown[] = [];
        const observations: unknown[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('unexpected_request'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; },
            async resetQuota() { throw new Error('unexpected_quota'); },
            // The physical configuration RPC is the system boundary; Action
            // admission, review, re-entry and command construction remain real.
            async controlCommand(_machineId, command) {
                writes.push(command);
                return { status: 'configurationCommitted', target: { ...input.target, modeId: mode.id }, mode,
                    occurrenceId: 'configuration-runtime', sourceCustody: { kind: 'development', registeredRootId: 'configuration-root' },
                    configuration: { status: 'ready', revision: 'after', values: input.values,
                        configuredSecretFieldIds: ['clientSecret'], missingFieldIds: [] } };
            },
        };
        const executor = createActionExecutor({
            presentUserActionConfirmation: async review => { reviews.push(review); return approve; },
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
                actions: { 'connectedServices.configuration.replace': { approvalRequiredSurfaces: ['ui'] } } }),
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
            observeActionExecution: async observation => { observations.push(observation); },
        });
        const result = await executor.execute('connectedServices.configuration.replace', input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'configuration-request',
        });
        expect(result, JSON.stringify(result)).toMatchObject(approve ? { ok: true, result: { applied: true, revision: 'after' } }
            : { ok: false, errorCode: 'approval_canceled' });
        expect(reviews).toHaveLength(1);
        expect(JSON.stringify([reviews, observations])).not.toContain('https://after.test');
        expect(writes).toEqual(approve ? [{ operation: 'replaceConfiguration', ...input }] : []);
    });

    it('reads and replaces service configuration through Account catalog CAS without a machine', async () => {
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'oauth', kind: 'oauthAuthorizationCode' as const, callbackUrl: 'https://provider.example/oauth/callback', pkce: 'required' as const,
            outcomeReconciliation: 'none' as const, configuration: { scope: 'service' as const, changeBehavior: 'reconnect' as const,
                fields: [{ id: 'origin', title: 'Origin', schema: { type: 'string' as const, minLength: 1, maxLength: 19 }, required: true, semantic: 'connectedAccountOrigin' as const },
                    { id: 'token', title: 'Token', secret: true, schema: { type: 'string', minLength: 10 } }] } });
        let revision = 3;
        let value: ConnectedConfigurationCatalogV1 = { v: 1 as const, entries: [{ service, modeId: 'oauth', revision: 'before',
            values: { origin: 'https://before.test' }, secretRefs: {} }] };
        let conflict = false;
        let current = true;
        let uncertain = false;
        let writes = 0;
        const secretMaterial = new Map<string, string>();
        const host = {
            assertCurrent() { if (!current) throw Object.assign(new Error('scope-retired'), { code: 'scope-retired' }); },
            async request() { throw new Error('unexpected_request'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('unexpected_reset'); },
            async controlCommand() { throw new Error('account_configuration_must_not_use_machine'); },
            configurationCatalog: {
                async resolveMode() { return mode; },
                async read() { return { status: 'ready' as const, revision, record: { key: 'configurations' as const, value } }; },
                createRevision() { return 'after'; }, async hasSecret(reference: string) { return secretMaterial.has(reference); },
                async write(input: ConnectedServiceConfigurationCatalogWriteV1) {
                    if (conflict || input.expectedRevision !== revision) return { status: 'conflict' as const, revision };
                    // This persistence boundary emulates the existing atomic SavedSecret transaction.
                    value = { ...input.record.value, entries: input.record.value.entries.map(entry => ({ ...entry,
                        secretRefs: Object.fromEntries(Object.entries(entry.secretRefs).map(([field, ref]) => {
                            const secret = input.newSecrets.find(candidate => candidate.id === ref);
                            if (!secret) return [field, ref];
                            const resourceRef = formatSharedSavedSecretRefV1(secret.id);
                            secretMaterial.set(resourceRef, secret.value);
                            return [field, resourceRef];
                        })),
                    })) };
                    writes += 1;
                    revision += 1;
                    if (uncertain) throw Object.assign(new Error('lost-receipt'), { code: 'outcome_unknown' });
                    return { status: 'updated' as const, revision, cursor: revision };
                },
            },
        };
        const settings = ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'connectedServices.configuration.replace': ['ui'] } });
        const executor = createActionExecutor({ presentUserActionConfirmation: async () => true,
            readActionsSettings: () => settings,
            connectedServiceAction: ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const input = { service, modeId: 'oauth' };
        expect(await executor.execute('connectedServices.configuration.get', input, context)).toMatchObject({ ok: true,
            result: { configuration: { revision: 'before', values: { origin: 'https://before.test' } } } });
        const replacement = { ...input, expectedRevision: 'before', values: { origin: '  after.test/  ' }, secretValues: {} };
        conflict = true;
        expect(await executor.execute('connectedServices.configuration.replace', replacement, context))
            .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_changed' });
        expect(value.entries[0]?.revision).toBe('before');
        conflict = false;
        for (const origin of ['http://after.test', 'after.test/path', 'person@after.test', 'after.test?query', 'over-limit.test']) {
            expect(await executor.execute('connectedServices.configuration.replace', { ...replacement, values: { origin } }, context))
                .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        }
        expect(await executor.execute('connectedServices.configuration.replace', replacement, context)).toMatchObject({ ok: true,
            result: { applied: true, revision: 'after' } });
        expect(value.entries[0]?.values).toEqual({ origin: 'https://after.test' });
        expect(await executor.execute('connectedServices.configuration.get', input, context)).toMatchObject({ ok: true,
            result: { configuration: { revision: 'after', values: { origin: 'https://after.test' } } } });
        expect(await executor.execute('connectedServices.configuration.replace', replacement, context))
            .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_changed' });
        expect(getActionSpec('connectedServices.configuration.replace')).toMatchObject({ safety: 'danger', executionPlacement: 'account' });
        expect(await executor.execute('connectedServices.configuration.replace', { ...replacement, expectedRevision: 'after',
            secretValues: { token: 'short' } }, context)).toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(writes).toBe(1);
        const secretReplacement = { ...replacement, expectedRevision: 'after', secretValues: { token: 'replacement-private-value' } };
        uncertain = true;
        expect(await executor.execute('connectedServices.configuration.replace', secretReplacement, context))
            .toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        expect(writes).toBe(2);
        const observed = await executor.execute('connectedServices.configuration.get', input, context);
        expect(observed).toMatchObject({ ok: true, result: { configuration: { configuredSecretFieldIds: ['token'] } } });
        expect(JSON.stringify(observed)).not.toContain('replacement-private-value');
        expect(JSON.stringify(value)).not.toContain('replacement-private-value');
        expect(secretMaterial.get(formatSharedSavedSecretRefV1('after'))).toBe('replacement-private-value');
        secretMaterial.clear();
        uncertain = false;
        expect(await executor.execute('connectedServices.configuration.replace', secretReplacement, context))
            .toMatchObject({ ok: true, result: { applied: true } });
        expect(writes).toBe(3);
        secretMaterial.clear();
        expect(await executor.execute('connectedServices.configuration.replace', { ...secretReplacement, secretValues: {} }, context))
            .toMatchObject({ ok: false, errorCode: 'connected_account_configuration_invalid' });
        expect(writes).toBe(3);
        current = false;
        await expect(executeConnectedServiceConfigurationActionV1(host, 'connectedServices.configuration.get', input))
            .rejects.toMatchObject({ code: 'scope-retired' });
    });
    it('opens only the admitted descriptor billing destination and refuses absent or retired account evidence', async () => {
        let current = true;
        const opened: string[] = [];
        const account = { service, accountId: 'default' };
        const described = { status: 'described', service, occurrenceId: 'runtime', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
            descriptor: { id: service.localId, title: 'ChatGPT', billingUrl: 'https://provider.test/billing',
                authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'https://provider.example/oauth/callback', pkce: 'required', outcomeReconciliation: 'none' }] } },
            accounts: [{ ref: account, status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
                configurationRevision: null, scopes: [], revisionSemantics: 'legacy_unfenced', credentialRevision: null }] };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() { if (!current) throw new Error('account_changed'); },
            async request() { throw new Error('billing_must_not_write'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('billing_must_not_reset'); },
            async controlCommand() { return described; },
            async openBillingDestination(url) { opened.push(url); },
        };
        const input = { account, machineId: 'machine' };
        const spec = getActionSpec('connectedServices.billing.open');
        expect(spec).toMatchObject({ safety: 'safe', sideEffectClass: 'read', executionPlacement: 'client', approval: { result: 'none' },
            surfaces: { ui: true, agent: true, cli: true, mcp: true } });
        expect(spec.inputSchema.safeParse({ ...input, url: 'https://attacker.test' }).success).toBe(false);
        expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.billing.open', input))
            .toEqual({ opened: true });
        expect(opened).toEqual(['https://provider.test/billing']);
        expect(await executeConnectedServiceConfigurationActionV1({ ...host, async controlCommand() { return { ...described,
            service: { ...service, pluginId: 'acme.other' } }; } }, 'connectedServices.billing.open', input))
            .toMatchObject({ ok: false, errorCode: 'connected_service_billing_unavailable' });
        expect(await executeConnectedServiceConfigurationActionV1({ ...host, async controlCommand() { return { ...described, accounts: [] }; } },
            'connectedServices.billing.open', input)).toMatchObject({ ok: false, errorCode: 'connected_service_billing_unavailable' });
        expect(await executeConnectedServiceConfigurationActionV1({ ...host, async controlCommand() { return { ...described,
            descriptor: { ...described.descriptor, billingUrl: undefined } }; } }, 'connectedServices.billing.open', input))
            .toMatchObject({ ok: false, errorCode: 'connected_service_billing_unavailable' });
        await expect(executeConnectedServiceConfigurationActionV1({ ...host, async controlCommand() { current = false; return described; } },
            'connectedServices.billing.open', input)).rejects.toThrow('account_changed');
        expect(opened).toEqual(['https://provider.test/billing']);
    });
    it('keeps recipient quota closed to the exact Team share and preserves the typed refusal', async () => {
        const selection = { resourceId: 'team-share-42' };
        const windows = [{ meterId: 'primary', label: 'Weekly', windowDurationMs: null, remainingPct: 47, resetsAt: 6000 }];
        let hidden = false;
        const host = { assertCurrent() {}, async request() { throw new Error('share_quota_must_not_read_account_usage'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return null; }, async resetQuota() {},
            async readTeamCredentialQuota(input: typeof selection) {
                expect(input).toEqual(selection);
                return hidden ? { ok: false as const, reasonCode: 'quota_hidden' as const } : { ok: true as const, windows };
            },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        }));
        const context = { surface: 'agent', authority: 'account_automation' } as const;
        expect(await executor.execute('connectedServices.quota.get', { teamCredential: selection }, context))
            .toEqual({ ok: true, result: { windows } });
        hidden = true;
        expect(await executor.execute('connectedServices.quota.get', { teamCredential: selection }, context))
            .toMatchObject({ ok: false, errorCode: 'quota_hidden' });
    });

    it('reads quota through the captured host and withholds a result after authority changes', async () => {
        let current = true;
        const input = { source: { bindingKind: 'account' as const, ref: { service, accountId: 'default' } } };
        const output = { source: input.source, current: null, pace: [], targets: [{ id: 'personal-advice',
            scope: { kind: 'personal' }, utilizationFraction: 1.2 }], waitingWork: { status: 'available', entries: [] } };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() { if (!current) throw new Error('account_changed'); },
            async request() { throw new Error('read_must_not_write'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('read_must_not_reset'); },
            async readQuota() { return output; },
        };
        expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.quota.get', input)).toEqual(output);
        await expect(executeConnectedServiceConfigurationActionV1({ ...host, async readQuota() { current = false; return output; } }, 'connectedServices.quota.get', input))
            .rejects.toThrow('account_changed');
    });
    it('returns the typed B content refusal from a qualified quota Action', async () => {
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('read_must_not_write'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('read_must_not_reset'); },
            async readQuota() { throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable'); },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        }));
        const input = { source: { bindingKind: 'account', ref: { service, accountId: 'default' } } };
        expect(await executor.execute('connectedServices.quota.get', input, { surface: 'cli' })).toMatchObject({
            ok: false, errorCode: 'provider_account_usage_content_unavailable', error: 'provider_account_usage_content_unavailable',
        });
    });
    it('rejects a read-only selector response for a different qualified pool', async () => {
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('read_must_not_write'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('read_must_not_reset'); },
            async readPoolSelection() { return { group: { service, groupId: 'other' }, observedAtMs: 10, selection: {
                selected: null, reason: 'manual_strategy', excluded: [], decisionTrace: { activeProfileId: null,
                    reason: 'manual_strategy', strategy: 'manual', selectionBasis: 'manual_strategy', sticky: false,
                    orderedEligibleCandidates: [], candidates: [] },
            } }; },
        };
        await expect(executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.selection.get', { machineId: 'machine', group: { service, groupId: 'work' } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer' });
    });
    it('admits quota and selector reads as safe public reads without account-switch authority', async () => {
        const executor = createActionExecutor({  } as ActionExecutorDeps);
        for (const [id, input] of [
            ['connectedServices.quota.get', { source: { bindingKind: 'account', ref: { service, accountId: 'default' } } }],
            ['connectedServices.pools.selection.get', { machineId: 'machine', group: { service, groupId: 'work' } }],
        ] as const) {
            const parsed = ActionIdSchema.safeParse(id);
            expect(parsed.success).toBe(true);
            if (!parsed.success) continue;
            const spec = getActionSpec(parsed.data);
            expect(spec.safety).toBe('safe');
            expect(spec.sideEffectClass).toBe('read');
            expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true, plugin: true });
            expect(PublicActionIdSchema.safeParse(parsed.data).success).toBe(true);
            expect(spec.approval.result).toBe('none');
            expect(spec.inputSchema.safeParse(input).success).toBe(true);
            expect(spec.inputSchema.safeParse({ ...input, credentials: 'caller-token' }).success).toBe(false);
            expect(await executor.execute(parsed.data, input, { surface: 'mcp', serverId: 'home' }))
                .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        }
    });
    it('requires the selector to acknowledge the hypothetical strategy and clock before showing a comparison', async () => {
        const input = { machineId: 'machine', group: { service, groupId: 'work' }, hypothetical: { strategy: 'manual', atMs: 20 } };
        const output = { group: input.group, observedAtMs: 10, selection: {
            selected: null, reason: 'manual_strategy', excluded: [], decisionTrace: { activeProfileId: null,
                reason: 'manual_strategy', strategy: 'manual', selectionBasis: 'manual_strategy', sticky: false,
                orderedEligibleCandidates: [], candidates: [] },
        } };
        let hypothetical: unknown = { strategy: 'manual', atMs: 20 };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('read_must_not_write'); }, async mutatePurposeBindings() {},
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('read_must_not_reset'); },
            async readPoolSelection() { return { ...output, ...(hypothetical ? { hypothetical } : {}) }; },
        };
        expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.selection.get', input))
            .toEqual({ ...output, hypothetical });
        for (const mismatch of [undefined, { strategy: 'priority', atMs: 20 }, { strategy: 'manual', atMs: 10 }]) {
            hypothetical = mismatch;
            await expect(executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.selection.get', input))
                .resolves.toMatchObject({ ok: false, errorCode: 'connected_account_daemon_response_invalid' });
        }
    });
    it('removes Account custody without a Machine and preserves the revision and metadata cleanup', async () => {
        const account = { service, accountId: 'default' };
        const effects: string[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async mutatePurposeBindings() {}, async resolveAgent() { return null; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async request(request) {
                expect(request.method).toBe('DELETE');
                const url = new URL(request.path, 'https://home.test');
                expect(url.pathname).toBe('/v4/connect/qualified/credential');
                expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema,
                    url.searchParams.get('ref')!)).toEqual(account);
                expect(url.searchParams.get('expectedCredentialRevision')).toBe('csr_abcdefghijklmnopqrstuv');
                expect(url.searchParams.get('cleanupGroupReferences')).toBe('false');
                effects.push('deleted');
                return { success: true };
            },
            async prepareConnectedMetadataCleanup() { effects.push('prepared'); },
            async cleanupConnectedMetadata() { effects.push('cleaned'); },
        };
        const result = await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.revoke', {
            account, cleanupGroupReferences: false, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
        });
        expect(result).toEqual({ status: 'revoked', account, remoteStatus: 'remoteNotAttempted', metadataCleanup: { status: 'complete' } });
        expect(effects).toEqual(['prepared', 'deleted', 'cleaned']);
    });
    it('reviews a Broker credential, then waits for signed withdrawal before deleting the Home record', async () => {
        const account = { service, accountId: 'broker-account' };
        const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
        const incumbent = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref: account, revisionSemantics: 'revisioned', credentialRevision, authenticationModeId: 'oauth',
            configurationRevision: null, content: { t: 'encrypted', c: 'opaque' },
            metadata: { kind: 'oauth', secretLocation: 'broker' },
        });
        const effects: string[] = [];
        let credentialReadUnavailable = true;
        let withdrawalRefused = true;
        const host = {
            assertCurrent() {}, async mutatePurposeBindings() {}, async resolveAgent() { return null; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async readAccountCredential() {
                if (credentialReadUnavailable) throw Object.assign(new Error('connected_account_control_unavailable'), { code: 'connected_account_control_unavailable' });
                return incumbent;
            },
            async controlCommand() { throw new Error('Machine must not revoke a Broker credential'); },
            async withdrawBrokerAccountCredential(row: typeof incumbent) {
                expect(row).toEqual(incumbent);
                effects.push('withdrawal');
                if (withdrawalRefused) throw Object.assign(new Error('broker_operation_unavailable'), { code: 'broker_operation_unavailable' });
            },
            async request({ method, path, expectedEffect }: Parameters<ConnectedServiceConfigurationActionHostV1['request']>[0]) {
                expect(method).toBe('DELETE');
                const url = new URL(path, 'https://home.test');
                expect(url.searchParams.get('expectedCredentialRevision')).toBe(credentialRevision);
                if (url.searchParams.get('reviewOnly') === 'true') {
                    expect(expectedEffect).toBeUndefined();
                    effects.push('review');
                    return { status: 'ready' };
                }
                effects.push('delete');
                return { success: true };
            },
        };
        const revoke = () => executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.revoke', {
            account, machineId: 'selected-machine', cleanupGroupReferences: false, expectedCredentialRevision: credentialRevision,
        });
        await expect(revoke()).rejects.toMatchObject({ code: 'connected_account_control_unavailable' });
        expect(effects).toEqual([]);
        credentialReadUnavailable = false;
        await expect(revoke()).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
        expect(effects).toEqual(['review', 'withdrawal']);
        withdrawalRefused = false;
        await expect(revoke()).resolves.toMatchObject({ status: 'revoked', account, remoteStatus: 'remoteNotAttempted' });
        expect(effects).toEqual(['review', 'withdrawal', 'review', 'withdrawal', 'delete']);
    });
    it.each(['Home', 'Machine'] as const)('deletes only connection-created secrets after %s revocation and keeps a reused one', async placement => {
        const account = { service, accountId: 'default' };
        const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
        const secrets = new Set(['created', 'reused', 'independent']);
        let removed = false;
        const host = {
            assertCurrent() {}, async mutatePurposeBindings() {}, async resolveAgent() { return null; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async readAccountCredential() {
                return { ref: account, revisionSemantics: 'revisioned' as const, credentialRevision,
                    authenticationModeId: 'api-key', configurationRevision: null,
                    content: { t: 'encrypted' as const, c: 'opaque' }, metadata: { scopes: [] },
                    createdSavedSecretResourceIds: ['created', 'reused'] };
            },
            async request({ method, path }: Parameters<ConnectedServiceConfigurationActionHostV1['request']>[0]) {
                expect(placement).toBe('Home');
                expect(method).toBe('DELETE');
                expect(new URL(path, 'http://home.test').searchParams.get('expectedCredentialRevision')).toBe(credentialRevision);
                removed = true;
                return { success: true };
            },
            async controlCommand(machineId: string, command: unknown) {
                expect(placement).toBe('Machine');
                expect(machineId).toBe('machine');
                expect(command).toMatchObject({ operation: 'revokeAccount', account, expectedCredentialRevision: credentialRevision });
                removed = true;
                return { status: 'revoked', account, remoteStatus: 'remoteRevoked' };
            },
            async deleteCreatedAccountSecrets({ resourceIds }: { resourceIds: readonly string[] }) {
                if (removed) for (const resourceId of resourceIds) {
                    if (resourceId !== 'reused') secrets.delete(resourceId);
                }
                return 'complete' as const;
            },
        };
        expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.revoke', {
            account, cleanupGroupReferences: false, ...(placement === 'Machine' ? { machineId: 'machine' } : {}),
        })).toMatchObject({ status: 'revoked' });
        expect([...secrets]).toEqual(['reused', 'independent']);
    });
    it('captures legacy metadata before revocation and keeps the definite effect when metadata cleanup fails', async () => {
        const account = { service, accountId: 'default' };
        const effects: string[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            async mutatePurposeBindings() {}, async resolveAgent() { return agent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async prepareConnectedMetadataCleanup({ subject }) {
                expect(subject).toEqual({ kind: 'account', account }); effects.push('qualified-before-delete');
            },
            async controlCommand() { effects.push('revoked'); return { status: 'revoked', account, remoteStatus: 'remoteRevoked' }; },
            async cleanupConnectedMetadata() { effects.push('cleanup'); throw new Error('row_conflict'); },
        };
        const result = await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.revoke', {
            account, machineId: 'machine', cleanupGroupReferences: false, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
        });
        expect(CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.revoke'].parse(result))
            .toMatchObject({ status: 'revoked', account, metadataCleanup: { status: 'cleanup-pending' } });
        expect(effects).toEqual(['qualified-before-delete', 'revoked', 'cleanup']);
    });
    it('does not advertise unused device-disclosure Actions', () => {
        for (const id of ['connectedServices.disclosure.set', 'connectedServices.disclosure.reset']) {
            expect(ActionIdSchema.safeParse(id).success).toBe(false);
        }
    });
    it('exposes safe typed acknowledgement and label Actions without changing credential authority', async () => {
        for (const id of ['connectedServices.acknowledgements.set', 'connectedServices.acknowledgements.reset',
            'connectedServices.labels.set', 'connectedServices.labels.reset']) {
            const parsed = ActionIdSchema.safeParse(id);
            expect(parsed.success).toBe(true);
            if (!parsed.success) continue;
            const spec = getActionSpec(parsed.data);
            expect(spec.safety).toBe('safe');
            expect(spec.executionPlacement).toBe('account');
        }
        const writes: unknown[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('metadata_must_not_mutate_credentials'); },
            async mutatePurposeBindings() { throw new Error('metadata_must_not_change_grants'); },
            async resolveAgent() { throw new Error('metadata_must_not_change_agents'); },
            async resetQuota() { throw new Error('metadata_must_not_change_quota'); },
            async setConnectedLabel(input) { writes.push(input); },
            async setConnectedAcknowledgement(input) { writes.push(input); },
        };
        const group = { kind: 'group' as const, service, groupId: 'work' };
        const warning = { kind: 'warning' as const, warningId: '', scope: { kind: 'machine' as const, machineId: 'exact:machine' } };
        for (const [id, input] of [
            ['connectedServices.labels.set', { subject: group, label: 'Personal group' }],
            ['connectedServices.labels.reset', { subject: group }],
            ['connectedServices.acknowledgements.set', { subject: warning, acknowledged: false }],
            ['connectedServices.acknowledgements.reset', { subject: warning }],
        ] as const) expect(await executeConnectedServiceConfigurationActionV1(host, id, input)).toEqual({ applied: true });
        expect(writes).toEqual([{ subject: group, label: 'Personal group' }, { subject: group, label: null },
            { subject: warning, acknowledged: false }, { subject: warning, acknowledged: null }]);
    });
    it('writes agent defaults through the purpose catalog while preserving Team selections and awaiting acknowledgement', async () => {
        const teamPurpose = { consumer: { pluginId: 'happier.resource.cloud', localId: 'worker' }, purpose: 'api' };
        let purposeBindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1 as const, bindings: [], teamResourceSelections: [{ purpose: teamPurpose,
            teamId: 'team-work', selection: { source: 'team_resource' as const, resourceId: 'cloud-api', deliveryMode: 'brokered' as const } }] };
        let acknowledge!: () => void;
        const pendingAck = new Promise<void>((resolve) => { acknowledge = resolve; });
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { throw new Error('unexpected_http'); },
            async mutatePurposeBindings(mutate) {
                const next = mutate(purposeBindings, {});
                await pendingAck;
                if (next) purposeBindings = next.purposeBindings;
            },
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_reset'); },
        };
        let settled = false;
        const pending = executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.default.set',
            { group: { service, groupId: 'work' }, agentId: 'codex', makeDefault: true }).then((value) => { settled = true; return value; });
        await Promise.resolve(); await Promise.resolve();
        expect(settled).toBe(false);
        acknowledge();
        expect(await pending).toEqual({ applied: true });
        expect(purposeBindings.teamResourceSelections).toEqual([{ purpose: teamPurpose, teamId: 'team-work',
            selection: { source: 'team_resource', resourceId: 'cloud-api', deliveryMode: 'brokered' } }]);
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings, target })[0]?.isDefault).toBe(true);
    });
    it('renames through Account-owned presentation without rewriting Settings', async () => {
        const raw = { connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Old' },
            connectedServicesQuotaPinnedMeterIdsByKey: { 'openai-codex/default': ['quota'] } };
        let settings = raw;
        let label: string | null = null;
        const host = {
            assertCurrent() {},
            async request() { throw new Error('unexpected_network'); },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_write'); },
            async setConnectedLabel(input: { subject: import('./connectedAccountPresentationRowsV1.js').QualifiedConnectedEntityRef; label: string | null }) {
                expect(input.subject).toEqual({ kind: 'account', account: { service, accountId: 'default' } });
                label = input.label;
            },
            async resolveAgent() { return agent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
        };
        expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.rename', {
            account: { service, accountId: 'default' }, label: 'Work',
        })).toEqual({ applied: true });
        expect(settings).toBe(raw);
        expect(label).toBe('Work');
    });
    it('reviews connected-account revocation through the same UI and headless Action owner before daemon effects', async () => {
        const parsedId = ActionIdSchema.safeParse('connectedServices.accounts.revoke');
        expect(parsedId.success).toBe(true);
        if (!parsedId.success) return;
        const actionId = parsedId.data;
        const spec = getActionSpec(actionId);
        expect(spec.executionPlacement).toBe('account');
        expect(spec.surfaces.voice).toBe(true);
        expect(spec.surfaces.api).toBe(true);
        expect(PublicActionIdSchema.safeParse(actionId).success).toBe(true);
        expect(spec.approval).toMatchObject({ result: 'required' });
        const account = { service, accountId: 'work-account' };
        const expectedCredentialRevision = 'csr_abcdefghijklmnopqrstuv';
        const input = { account, machineId: 'machine-work', cleanupGroupReferences: false, expectedCredentialRevision };
        expect(spec.inputSchema.safeParse({ ...input, accountId: 'caller-selected-custodian' }).success).toBe(false);
        let settings = ActionsSettingsV1Schema.parse({ v: 1 });
        let accountSettings: Record<string, unknown> = { other: 'retained',
            connectedServicesDefaultProfileByServiceId: { 'openai-codex': account.accountId },
            connectedServicesProfileLabelByKey: { [`openai-codex/${account.accountId}`]: 'Work' } };
        const catalog = purposeCatalogBoundary();
        const commands: Array<{ machineId: string; command: unknown }> = [];
        let response: unknown = { status: 'removalReviewRequired', account, resources: [] };
        // The daemon RPC is the external boundary; Action admission, approval
        // policy, strict command parsing and response settlement remain real.
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('unexpected_http'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
            async resolveAgent() { return agent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async controlCommand(machineId, command) { commands.push({ machineId, command }); return response; },
        };
        const deps: Pick<ActionExecutorDeps, 'connectedServiceAction' | 'readActionsSettings'> = {
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
            readActionsSettings: () => settings,
        };
        const executor = createActionExecutor(deps as ActionExecutorDeps);
        const reviewedExecutor = createActionExecutor({ ...deps, presentUserActionConfirmation: async () => true });
        await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.default.set',
            { account, agentId: 'codex', makeDefault: true });
        const beforeReview = accountSettings;
        const { expectedCredentialRevision: _revision, ...unpreparedInput } = input;
        expect(await executor.execute(actionId, unpreparedInput, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-work' }))
            .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(commands).toEqual([]);
        for (const surface of ['ui', 'cli', 'agent', 'mcp', 'voice'] as const) {
            settings = ActionsSettingsV1Schema.parse({ v: 1 });
            const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const,
                actionCaller: { kind: 'host' as const }, serverId: 'home-work', actionRequestId: `revoke:${surface}` };
            const before = commands.length;
            expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false,
                errorCode: surface === 'ui' ? 'action_interactive_review_required' : 'approvals_not_supported' });
            expect(commands).toHaveLength(before);
            settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
            expect(await reviewedExecutor.execute(actionId, input, context)).toEqual({ ok: true, result: response });
            expect(commands.at(-1)).toEqual({ machineId: 'machine-work', command: { operation: 'revokeAccount', account, expectedCredentialRevision, cleanupGroupReferences: false } });
        }
        response = { status: 'outcomeUnknown', account };
        const context = { surface: 'cli' as const, authority: 'account_automation' as const,
            actionCaller: { kind: 'host' as const }, serverId: 'home-work', actionRequestId: 'revoke:manual' };
        settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] } });
        const reviewedInput = { ...input, cleanupGroupReferences: true,
            managedResourceDispositions: [{ managedId: 'retained-machine', expectedIntentRevision: 3,
                expectedAllocation: 'may-exist', responsibility: 'manual' }] };
        expect(await executor.execute(actionId, reviewedInput, context)).toEqual({ ok: true, result: response });
        const { machineId, ...reviewedCommand } = reviewedInput;
        expect(commands.at(-1)).toEqual({ machineId, command: { operation: 'revokeAccount', ...reviewedCommand } });
        const emergencyInput = { ...input, emergencyRevoke: true };
        expect(await executor.execute(actionId, emergencyInput, context)).toEqual({ ok: true, result: response });
        expect(commands.at(-1)).toEqual({ machineId, command: { operation: 'revokeAccount', account, expectedCredentialRevision, cleanupGroupReferences: false, emergencyRevoke: true } });
        response = { status: 'revoked', account: { ...account, accountId: 'other-account' }, remoteStatus: 'remoteRevoked' };
        expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer' });
        expect(accountSettings).toBe(beforeReview);
        response = { status: 'revoked', account, remoteStatus: 'remoteRevoked' };
        expect(await executor.execute(actionId, input, context)).toEqual({ ok: true, result: { status: 'revoked', account, remoteStatus: 'remoteRevoked',
            metadataCleanup: { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } } });
        const currentSettings = accountSettingsParse(accountSettings);
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target: { kind: 'account', account } })[0]?.isDefault).toBe(false);
        // A retained profile preference does not make the native Agent default connected.
        expect(currentSettings.connectedServicesDefaultProfileByServiceId['openai-codex']).toBe(account.accountId);
        // Presentation labels are retired Settings source, not current parsed Settings.
        // A pending metadata cutover must retain that source until its owner acknowledges it.
        expect(accountSettings).toMatchObject({ connectedServicesProfileLabelByKey: { [`openai-codex/${account.accountId}`]: 'Work' } });
        expect(accountSettings.other).toBe('retained');
    });
    it('preserves transport dispositions through the canonical Action executor', async () => {
        let failure: Error = new RpcError('transport disposition', 'outcome_unknown');
        // HTTP is the boundary; connected-service parsing and executor settlement remain real.
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw failure; },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
            async resolveAgent() { throw new Error('unexpected_catalog'); },
            async resetQuota() { throw new Error('unexpected_reset'); },
        };
        const connectedServiceAction: NonNullable<ActionExecutorDeps['connectedServiceAction']> = ({ actionId, input }) =>
            executeConnectedServiceConfigurationActionV1(host, actionId, input);
        const executor = createActionExecutor({ connectedServiceAction } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        for (const [transportFailure, errorCode] of [
            [new RpcError('transport disposition', 'outcome_unknown'), 'outcome_unknown'],
            [new RpcError('transport disposition', 'cancelled'), 'cancelled'],
            [Object.assign(new Error('transport disposition'), { code: 'ECONNREFUSED' }), 'server_unreachable'],
            [new RpcError('transport disposition', 'unknown_transport_code'), 'unknown_transport_code'],
            [Object.assign(new Error('transport disposition'), { code: 'unknown_transport_code' }), 'action_failed'],
        ] as const) {
            failure = transportFailure;
            expect(await executor.execute('connectedServices.pools.create', { service, group: { groupId: 'work' } }, context))
                .toMatchObject({ ok: false, errorCode });
        }
    });
    const personalAccount = { service, accountId: 'personal' };
    const workAccount = { service, accountId: 'work' };
    const personalPool = { service, groupId: 'personal' };
    const workPool = { service, groupId: 'work' };

    it.each([
        { name: 'another account', work: { account: workAccount }, personal: { account: personalAccount },
            expected: { source: 'connected', selection: 'profile', profileId: 'work' } },
        { name: 'another pool', work: { group: workPool }, personal: { group: personalPool },
            expected: { source: 'connected', selection: 'group', groupId: 'work' } },
        { name: 'an account with the same ID as the pool', work: { group: workPool }, personal: { account: workAccount },
            expected: { source: 'connected', selection: 'group', groupId: 'work' } },
    ])('keeps the next launch selection when clearing $name', async ({ work, personal, expected }) => {
        const catalog = purposeCatalogBoundary();
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('unexpected_network'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
            async resolveAgent() { return agent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        }));
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const launchSelection = () => Object.values(projectAgentConnectedAccountPurposeDefaultsToSessionBindings(
            resolveAgentConnectedAccountPurposeDefaults({ purposeBindings: catalog.value, consumer: agent.identity, declarations: agent.connectedAccounts }),
        )?.bindingsByServiceId ?? {});
        expect(await executor.execute('account' in work ? 'connectedServices.accounts.default.set' : 'connectedServices.pools.default.set',
            { ...work, agentId: agent.agentId, makeDefault: true }, context)).toMatchObject({ ok: true });
        expect(launchSelection()).toEqual([expected]);
        const revisionBeforeClear = catalog.revision;
        expect(await executor.execute('account' in personal ? 'connectedServices.accounts.default.set' : 'connectedServices.pools.default.set',
            { ...personal, agentId: agent.agentId, makeDefault: false }, context)).toMatchObject({ ok: true });
        expect(launchSelection()).toEqual([expected]);
        expect(catalog.revision).toBe(revisionBeforeClear);
    });

    it('clears only the matching personal target among Agent purposes', async () => {
        const catalog = purposeCatalogBoundary();
        const mixedAgent = { ...agent, connectedAccounts: [...agent.connectedAccounts, { purpose: 'review', service }] };
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('unexpected_network'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
            async resolveAgent() { return mixedAgent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        }));
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const defaults = () => resolveAgentConnectedAccountPurposeDefaults({
            purposeBindings: catalog.value, consumer: mixedAgent.identity, declarations: mixedAgent.connectedAccounts,
        });
        expect(await executor.execute('connectedServices.pools.default.set',
            { group: workPool, agentId: mixedAgent.agentId, makeDefault: true }, context)).toMatchObject({ ok: true });
        expect(await executor.execute('connectedServices.accounts.purposeDefault.set', {
            service, agentId: mixedAgent.agentId, purpose: 'review',
            selection: { source: 'connected', selection: 'profile', profileId: personalAccount.accountId },
        }, context)).toMatchObject({ ok: true });
        expect(defaults().map(({ target }) => target)).toEqual([
            { kind: 'group', ...workPool }, { kind: 'account', account: personalAccount },
        ]);
        expect(await executor.execute('connectedServices.accounts.default.set',
            { account: personalAccount, agentId: mixedAgent.agentId, makeDefault: false }, context)).toMatchObject({ ok: true });
        expect(defaults().map(({ target }) => target)).toEqual([{ kind: 'group', ...workPool }, null]);
        expect(Object.values(projectAgentConnectedAccountPurposeDefaultsToSessionBindings(defaults())?.bindingsByServiceId ?? {}))
            .toEqual([{ source: 'connected', selection: 'group', groupId: workPool.groupId }]);
    });

    it('sets account defaults and applies pool CRUD and member edits through the existing fenced endpoints', async () => {
        let settings: Record<string, unknown> = { other: 'retained' };
        const catalog = purposeCatalogBoundary();
        const pool = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'work' }, incarnation: 'pool-life', displayName: 'Team',
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: null, generation: 1, runtimeStateRevision: 0,
            state: {}, createdAt: 0, updatedAt: 0, members: [],
        });
        const requests: Array<{ method: string; path: string; body?: unknown }> = [];
        let deletionAcknowledged = true;
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request(request) {
                requests.push(request);
                if (request.method === 'GET') throw Object.assign(new Error('connect_group_not_found'), { code: 'connect_group_not_found' });
                return request.method === 'DELETE' && request.path.startsWith('/v4/connect/qualified/group?') ? { success: deletionAcknowledged } : { group: pool };
            },
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_reset'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const accountTarget = { kind: 'account' as const, account: { service, accountId: 'personal' } };
        expect(await executor.execute('connectedServices.accounts.default.set', { account: accountTarget.account, agentId: 'codex', makeDefault: true }, context)).toEqual({ ok: true, result: { applied: true } });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target: accountTarget })[0]?.isDefault).toBe(true);
        expect(await executor.execute('connectedServices.accounts.default.set', { account: accountTarget.account, agentId: 'codex', makeDefault: false }, context)).toEqual({ ok: true, result: { applied: true } });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target: accountTarget })[0]?.isDefault).toBe(false);
        const revision = { expectedGeneration: 1, expectedIncarnation: 'pool-life', expectedRuntimeStateRevision: 0 };
        const cases = [
            ['connectedServices.pools.create', { service, group: { groupId: 'work', displayName: 'Team' } }, 'POST', '/v4/connect/qualified/groups'],
            ['connectedServices.pools.patch', { service, groupId: 'work', displayName: 'Renamed', policy: { ...pool.policy, autoSwitch: true }, ...revision }, 'PATCH', '/v4/connect/qualified/group'],
            ['connectedServices.pools.members.add', { group: pool.ref, connectedAccountId: 'personal', priority: 100, enabled: true, ...revision }, 'POST', '/v4/connect/qualified/group/members'],
            ['connectedServices.pools.members.patch', { group: pool.ref, connectedAccountId: 'personal', enabled: false, ...revision }, 'PATCH', '/v4/connect/qualified/group/member'],
            ['connectedServices.pools.members.remove', { group: pool.ref, connectedAccountId: 'personal', ...revision }, 'DELETE', '/v4/connect/qualified/group/member'],
        ] as const;
        for (const [id, input, method, path] of cases) {
            expect(await executor.execute(id, input, context)).toEqual({ ok: true, result: { group: pool } });
            const request = requests.at(-1)!;
            if (method === 'DELETE') {
                const url = new URL(request.path, 'https://home.test');
                expect({ method: request.method, path: url.pathname, body: request.body }).toEqual({ method, path, body: undefined });
                expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupMemberDeleteV4Schema, url.searchParams.get('mutation')!)).toEqual(input);
            } else {
                const body = id === 'connectedServices.pools.create'
                    ? { ...input, group: {
                        ...input.group,
                        state: {},
                        policy: expect.objectContaining({ autoSwitch: true }),
                    } }
                    : input;
                expect(request).toEqual({ method, path, body });
            }
        }
        await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.default.set', { group: pool.ref, agentId: 'codex', makeDefault: true });
        deletionAcknowledged = false;
        const beforeRejectedDelete = settings;
        expect(await executor.execute('connectedServices.pools.delete', { group: pool.ref, ...revision }, context))
            .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
        const confirmedDelete = { ...context, presentUserConfirmation: { actionId: 'connectedServices.pools.delete' as const } };
        expect(await executor.execute('connectedServices.pools.delete', { group: pool.ref, ...revision }, confirmedDelete)).toMatchObject({ ok: false });
        expect(settings).toBe(beforeRejectedDelete);
        deletionAcknowledged = true;
        expect(await executor.execute('connectedServices.pools.delete', { group: pool.ref, ...revision }, confirmedDelete)).toEqual({ ok: true, result: { applied: true,
            metadataCleanup: { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } } });
        const deletion = new URL(requests.findLast((request) => request.method === 'DELETE')!.path, 'https://home.test');
        expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, deletion.searchParams.get('group')!)).toEqual(pool.ref);
        expect(deletion.searchParams.get('expectedIncarnation')).toBe('pool-life');
        expect(deletion.searchParams.get('expectedGeneration')).toBe('1');
        expect(deletion.searchParams.get('expectedRuntimeStateRevision')).toBe('0');
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target })[0]?.isDefault).toBe(false);
        expect(settings.other).toBe('retained');
    });
    it('preserves a recreated pool default when the old deletion acknowledgement arrives late', async () => {
        let settings: Record<string, unknown> = {};
        const catalog = purposeCatalogBoundary();
        const replacement = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'work' }, incarnation: 'replacement-life', displayName: 'Replacement',
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: null, generation: 1, runtimeStateRevision: 0,
            state: {}, createdAt: 1, updatedAt: 1, members: [],
        });
        let acknowledge: (value: unknown) => void = () => { throw new Error('delete_not_started'); };
        const acknowledgement = new Promise<unknown>((resolve) => { acknowledge = resolve; });
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request(request) {
                return request.method === 'DELETE' ? acknowledgement : { group: replacement };
            },
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_reset'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
        };
        const pending = executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.delete', {
            group: replacement.ref, expectedGeneration: 1, expectedIncarnation: 'original-life', expectedRuntimeStateRevision: 0,
        });
        // The old DELETE has committed, but its HTTP acknowledgement is held while the
        // same id is recreated and the user explicitly selects that replacement.
        await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.default.set', { group: replacement.ref, agentId: 'codex', makeDefault: true });
        acknowledge({ success: true });
        await expect(pending).resolves.toEqual({ applied: true });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target })[0]?.isDefault).toBe(true);
        const unreadableHost: ConnectedServiceConfigurationActionHostV1 = {
            ...host,
            async request(request) {
                if (request.method === 'DELETE') return { success: true };
                throw Object.assign(new Error('transport_unavailable'), { code: 'transport_unavailable' });
            },
        };
        await expect(executeConnectedServiceConfigurationActionV1(unreadableHost, 'connectedServices.pools.delete', {
            group: replacement.ref, expectedGeneration: 1, expectedIncarnation: replacement.incarnation,
        })).resolves.toEqual({ applied: true,
            metadataCleanup: { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target })[0]?.isDefault).toBe(true);
    });
    it('lets an agent refresh the exact qualified account and rejects an unacknowledged refresh', async () => {
        const account = { service, accountId: 'work-account' };
        const requests: unknown[] = [];
        let response: unknown = { success: true };
        const describedAdmission = { status: 'described', service,
            descriptor: { id: 'openai-codex', title: 'Codex', authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'https://provider.example/oauth/callback', pkce: 'required', outcomeReconciliation: 'none' }] } },
            occurrenceId: 'occurrence-1', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
            accounts: [], operationTransport: { kind: 'v4' },
        };
        let admission: unknown = describedAdmission;
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request(request) {
                requests.push(request);
                if (response instanceof Error) throw response;
                return response;
            },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
            async resolveAgent() { throw new Error('unexpected_catalog'); },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async controlCommand(machineId, command) { requests.push({ machineId, command }); return admission; },
        };
        // HTTP is substituted; Action admission, input parsing and execution remain real.
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const actionId = 'connectedServices.quota.refresh';
        const context = { surface: 'agent' as const, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
        };
        const input = { account, machineId: 'machine-work' };
        expect(await executor.execute(actionId, input, context)).toEqual({ ok: true, result: { applied: true } });
        expect(requests).toEqual([{ machineId: 'machine-work', command: { operation: 'describeService', service, requiredOperation: 'quota_refresh' } },
            { method: 'POST', path: '/v4/connect/qualified/quotas/refresh', body: { ref: account } }]);
        response = { success: false };
        expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false });
        response = Object.assign(new Error('connect_quotas_not_found'), { code: 'connect_quotas_not_found' });
        expect(await executor.execute(actionId, input, context)).toMatchObject({
            ok: false, errorCode: 'connect_quotas_not_found', error: 'connect_quotas_not_found',
        });
        admission = { status: 'unavailable', code: 'quota_refresh_unavailable' };
        response = { success: true };
        expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'quota_refresh_unavailable' });
        for (const invalidAdmission of [
            { ...describedAdmission, service: { ...service, pluginId: 'other.plugin' } },
            { ...describedAdmission, operationTransport: { kind: 'legacy', peerClass: 'revisioned_v2_v3', serviceId: 'openai-codex' } },
            { ...describedAdmission, operationTransport: undefined },
        ]) {
            admission = invalidAdmission;
            expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'connected_account_v4_operation_unsupported' });
        }
        expect(requests.filter((request) => typeof request === 'object' && request !== null && 'method' in request)).toHaveLength(3);
        const beforeInvalid = requests.length;
        expect(await executor.execute(actionId, { ...input, accountId: 'foreign' }, context)).toMatchObject({ ok: false });
        expect(requests).toHaveLength(beforeInvalid);
    });
    it('refreshes an Account quota through its acquisition and preserves a typed refusal without a Machine', async () => {
        const account = { service, accountId: 'work-account' };
        let refreshes = 0;
        let outcome: { applied: true } | { ok: false; errorCode: string; error: string } = { applied: true };
        const accountHost = {
            assertCurrent() {},
            async request() { throw new Error('an Account refresh did not acquire a snapshot'); },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
            async resolveAgent() { throw new Error('unexpected_catalog'); },
            async resetQuota() { throw new Error('unexpected_reset'); },
            async refreshAccountQuota(ref: typeof account) {
                expect(ref).toEqual(account);
                refreshes += 1;
                return outcome;
            },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(accountHost, actionId, input) } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const action = 'connectedServices.quota.refresh';
        const input = { account, scope: 'account' as const };
        expect(await executor.execute(action, input, context)).toEqual({ ok: true, result: { applied: true } });
        expect(refreshes).toBe(1);
        outcome = { ok: false, errorCode: 'quota_refresh_unavailable', error: 'quota_refresh_unavailable' };
        expect(await executor.execute(action, input, context)).toEqual(outcome);
        expect(refreshes).toBe(2);
    });
    it('refuses a switch response for another pool rather than reporting success', async () => {
        const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'foreign' }, incarnation: 'life', displayName: null,
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: null, generation: 1, runtimeStateRevision: 0,
            state: {}, createdAt: 0, updatedAt: 0, members: [],
        });
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {}, async request() { return { group }; },
            async resolveAgent() { return null; }, async resetQuota() { throw new Error('unexpected_reset'); },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
        };
        await expect(executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.switchNow', {
            group: { service, groupId: 'work' }, connectedAccountId: 'personal', expectedGeneration: 1,
        })).resolves.toMatchObject({ ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer' });
    });
    it('keeps defaults and local privacy usable when the presentation writer is unavailable', async () => {
        let settings: Record<string, unknown> = { other: { retained: true }, connectedServicesProfileLabelByKey: { 'openai-codex/personal': 'Old' } };
        const catalog = purposeCatalogBoundary();
        let hidden = false;
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request() { throw new Error('unexpected_network'); },
            mutatePurposeBindings: catalog.mutatePurposeBindings,
            async resolveAgent() { return agent; },
            async resetQuota() { throw new Error('unexpected_reset'); },
            setIdentityPrivacy(value) { hidden = value; },
        };
        // The settings/network/device boundary is injected; admission, schema parsing and domain writers remain real.
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        expect(await executor.execute('connectedServices.accounts.rename', { account: { service, accountId: 'personal' }, label: ' Team ' }, context))
            .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(settings.connectedServicesProfileLabelByKey).toEqual({ 'openai-codex/personal': 'Old' });
        expect(settings.other).toEqual({ retained: true });
        await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.default.set', { group: { service, groupId: 'work' }, agentId: 'codex', makeDefault: true });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target })[0]?.isDefault).toBe(true);
        await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.pools.default.set', { group: { service, groupId: 'work' }, agentId: 'codex', makeDefault: false });
        expect(buildAgentDefaultChoices({ agents: [agent], purposeBindings: catalog.value, target })[0]?.isDefault).toBe(false);
        const beforePrivacy = settings;
        expect(await executor.execute('connectedServices.identityPrivacy.set', { hidden: true }, context)).toEqual({ ok: true, result: { applied: true } });
        expect(hidden).toBe(true);
        expect(settings).toBe(beforePrivacy);
    });

    it('rejects incomplete or duplicate member orders before writes, chains current revision responses, and stops on rejection', async () => {
        const group = { generation: 1, members: [{ accountId: 'a', priority: 100 }, { accountId: 'b', priority: 200 }] };
        const writes: number[] = [];
        const members = (current: typeof group) => current.members;
        const patch = async (current: typeof group, accountId: string, priority: number) => {
            writes.push(current.generation);
            return { generation: current.generation + 1, members: current.members.map((member) => member.accountId === accountId ? { accountId, priority } : member) };
        };
        for (const accountIds of [['a'], ['a', 'a'], ['a', 'foreign']]) {
            await expect(reorderConnectedServicePoolMembersV1({ group, accountIds, members, patch })).rejects.toMatchObject({ code: 'invalid_pool_member_order' });
        }
        expect(writes).toEqual([]);
        const updated = await reorderConnectedServicePoolMembersV1({ group, accountIds: ['b', 'a'], members, patch });
        expect(writes).toEqual([1, 2]);
        expect(updated?.members).toEqual([{ accountId: 'a', priority: 200 }, { accountId: 'b', priority: 100 }]);
        await expect(reorderConnectedServicePoolMembersV1({ group, accountIds: ['b', 'a'], members, patch: async () => null })).resolves.toBeNull();
    });

    it('accepts a semantic member move against current pool membership and preserves revision fences', async () => {
        const pool = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'work' },
            incarnation: 'pool-life', displayName: 'Work', policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}),
            activeConnectedAccountId: null, generation: 7, runtimeStateRevision: 2, state: {}, createdAt: 0, updatedAt: 0,
            members: ['a', 'new', 'b'].map((connectedAccountId, index) => ({ v: 1, connectedAccountId, priority: (index + 1) * 100, enabled: true, createdAt: 0, updatedAt: 0 })),
        });
        let current = pool;
        const writes: unknown[] = [];
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request(request) {
                if (request.method === 'GET') return { group: current };
                writes.push(request.body);
                const body = QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(request.body);
                expect(body.expectedGeneration).toBe(current.generation);
                current = { ...current, generation: current.generation + 1, members: current.members.map(member => 'connectedAccountId' in member && 'connectedAccountId' in body
                    && member.connectedAccountId === body.connectedAccountId ? { ...member, priority: body.priority! } : member) };
                return { group: current };
            },
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_reset'); },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
        };
        const executor = createActionExecutor({ connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input) } as unknown as ActionExecutorDeps);
        const result = await executor.execute('connectedServices.pools.reorder', {
            group: pool.ref, move: { accountId: 'b', position: { anchorId: 'a', placement: 'before' } },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
        expect(result).toEqual({ ok: true, result: { applied: true } });
        expect([...current.members].sort((a, b) => a.priority - b.priority).map(member => member.connectedAccountId)).toEqual(['b', 'a', 'new']);
        expect(writes).toHaveLength(3);
    });


    it('reorders owned and shared pool members even when their id strings match', async () => {
        const memberFields = { v: 1 as const, enabled: true, createdAt: 0, updatedAt: 0 };
        const teamCredential = { teamId: 'team-one', resourceId: 'shared-one' };
        let pool = QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service, groupId: 'mixed' },
            incarnation: 'pool-life', displayName: 'Mixed', policy: {},
            activeConnectedAccountId: null, generation: 7, runtimeStateRevision: 2, state: {}, createdAt: 0, updatedAt: 0,
            members: [
                { ...memberFields, connectedAccountId: 'same-id', priority: 100 },
                { ...memberFields, memberKey: 'same-id', teamCredential, priority: 200 },
            ],
        });
        const host: ConnectedServiceConfigurationActionHostV1 = {
            assertCurrent() {},
            async request(request) {
                if (request.method === 'GET') return { group: pool };
                const mutation = QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(request.body);
                expect(mutation.expectedGeneration).toBe(pool.generation);
                pool = { ...pool, generation: pool.generation + 1, members: pool.members.map(member => {
                    const matches = 'memberKey' in mutation
                        ? 'memberKey' in member && mutation.memberKey === member.memberKey
                        : 'connectedAccountId' in member && mutation.connectedAccountId === member.connectedAccountId;
                    return matches ? { ...member, priority: mutation.priority! } : member;
                }) };
                return { group: pool };
            },
            async resolveAgent() { return agent; }, async resetQuota() { throw new Error('unexpected_reset'); },
            async mutatePurposeBindings() { throw new Error('unexpected_purpose_mutation'); },
        };
        const executor = createActionExecutor({
            connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
        } as unknown as ActionExecutorDeps);
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
        const reordered = await executor.execute('connectedServices.pools.reorder', {
            group: pool.ref, memberOrder: [{ memberKey: 'same-id' }, { connectedAccountId: 'same-id' }],
        }, context);
        expect(reordered).toEqual({ ok: true, result: { applied: true } });
        expect(pool.members).toMatchObject([
            { connectedAccountId: 'same-id', priority: 200 },
            { memberKey: 'same-id', teamCredential, priority: 100 },
        ]);
        const moved = await executor.execute('connectedServices.pools.reorder', {
            group: pool.ref, move: { member: { memberKey: 'same-id' },
                position: { anchor: { connectedAccountId: 'same-id' }, placement: 'after' } },
        }, context);
        expect(moved).toEqual({ ok: true, result: { applied: true } });
        expect(pool.members).toMatchObject([
            { connectedAccountId: 'same-id', priority: 100 },
            { memberKey: 'same-id', teamCredential, priority: 200 },
        ]);
    });

    describe('Account-direct key custody (one credential record)', () => {
        const anthropic = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const apiKeyMode = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'api-key', kind: 'manual', outcomeReconciliation: 'none',
            accountDirectSave: true, credentialOrigin: 'authentication', apiKey: true,
            fields: [{ id: 'token', title: 'Anthropic API key', secret: true, schema: { type: 'string', minLength: 1 } }] });
        type Promotion = Parameters<NonNullable<ConnectedServiceConfigurationActionHostV1['promoteAccountCredentialSecrets']>>[0];
        function directHost(outcome: 'applied' | 'outcome_unknown' | 'conflict', promotions: Promotion[], rawWrites: unknown[]): ConnectedServiceConfigurationActionHostV1 {
            let id = 0;
            return {
                assertCurrent() {},
                async request(request) { rawWrites.push(request); return { success: true, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null }; },
                async mutatePurposeBindings() { throw new Error('save_must_not_change_defaults'); },
                async resolveAgent() { throw new Error('save_must_not_probe'); },
                async resetQuota() { throw new Error('save_must_not_refresh'); },
                configurationCatalog: { read: async () => { throw new Error('save_must_not_read_catalog'); }, resolveMode: async () => apiKeyMode,
                    hasSecret: async () => true, createRevision: () => 'r', write: async () => { throw new Error('save_must_not_write_catalog'); } },
                sealAccountCredential: async payload => sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', payload,
                    randomBytes: length => new Uint8Array(length) }),
                createSavedSecretResourceId: () => `cred-key-${++id}`,
                async promoteAccountCredentialSecrets(input) { promotions.push(input); return outcome; },
                readAccountCredential: async ref => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref,
                    authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { token: 'legacy-key' } } }, metadata: { scopes: [] } }),
                openAccountCredential: async content => openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: content }),
            };
        }

        it('saves a declared secret field into one Saved Secret resource and stores only its reference', async () => {
            const promotions: Promotion[] = [];
            const rawWrites: unknown[] = [];
            const account = { service: anthropic, accountId: 'direct' };
            const result = await executeConnectedServiceConfigurationActionV1(directHost('applied', promotions, rawWrites), 'connectedServices.accounts.credentials.save',
                { account, modeId: 'api-key', fields: { token: 'sk-ant-one-record' } });
            expect(result).toEqual({ applied: true, account });
            // No second raw credential write beside the resource transaction.
            expect(rawWrites).toEqual([]);
            expect(promotions).toHaveLength(1);
            const { secrets, credential } = promotions[0]!;
            expect(secrets).toEqual([{ resourceId: 'cred-key-1', displayName: 'Anthropic API key', kind: 'apiKey', value: 'sk-ant-one-record' }]);
            expect(credential).toMatchObject({ ref: account, authenticationModeId: 'api-key', expectedCredentialRevision: null,
                savedSecretResourceIds: ['cred-key-1'], metadata: { accessMode: 'apiKey', kind: 'token' } });
            // Double custody: the credential row holds the reference, never the key bytes.
            expect(JSON.stringify(credential)).not.toContain('sk-ant-one-record');
            const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account, authenticationModeId: 'api-key',
                plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: credential.content }) });
            expect(payload).toEqual({ v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1('cred-key-1') } });
            // Rotation divergence: rotating the one resource is what the credential's reader sees next.
            const resources = new Map(secrets.map(secret => [formatSharedSavedSecretRefV1(secret.resourceId), secret.value]));
            const read = async (ref: string) => resources.get(ref) ?? null;
            expect((await resolveQualifiedConnectedAccountCredentialValuesV1(payload, read)).values).toEqual({ token: 'sk-ant-one-record' });
            resources.set(formatSharedSavedSecretRefV1('cred-key-1'), 'sk-ant-rotated');
            expect((await resolveQualifiedConnectedAccountCredentialValuesV1(payload, read)).values).toEqual({ token: 'sk-ant-rotated' });
        });

        it('keeps two secrets saved together apart by their field titles, however long the chosen name is', async () => {
            const twoSecrets = PluginConnectedAccountAuthenticationModeV2Schema.parse({ id: 'keys', kind: 'manual', outcomeReconciliation: 'none',
                accountDirectSave: true, credentialOrigin: 'authentication', fields: [
                    { id: 'token', title: 'API token', secret: true, schema: { type: 'string', minLength: 1 } },
                    { id: 'signing', title: 'Signing secret', secret: true, schema: { type: 'string', minLength: 1 } }] });
            const save = async (savedSecretName: string) => {
                const promotions: Promotion[] = [];
                const host = directHost('applied', promotions, []);
                await executeConnectedServiceConfigurationActionV1({ ...host,
                    configurationCatalog: { ...host.configurationCatalog!, resolveMode: async () => twoSecrets } },
                    'connectedServices.accounts.credentials.save', { account: { service: anthropic, accountId: 'two' }, modeId: 'keys',
                        fields: { token: 'one', signing: 'two' }, savedSecretName });
                return promotions[0]?.secrets.map(secret => secret.displayName);
            };
            expect(await save('Build server')).toEqual(['Build server · API token', 'Build server · Signing secret']);
            const long = await save('n'.repeat(100));
            expect(new Set(long).size).toBe(2);
            expect(long?.every(name => name.length <= 100)).toBe(true);
        });

        it('converts an existing key on edit into one record, fenced by its current credential revision', async () => {
            const promotions: Promotion[] = [];
            const rawWrites: unknown[] = [];
            const account = { service: anthropic, accountId: 'released-key' };
            const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
            expect(await executeConnectedServiceConfigurationActionV1(directHost('applied', promotions, rawWrites), 'connectedServices.accounts.credentials.save',
                { account, modeId: 'api-key', fields: { token: 'sk-ant-edited' }, expectedCredentialRevision: revision })).toEqual({ applied: true, account });
            expect(rawWrites).toEqual([]);
            expect(promotions[0]?.credential).toMatchObject({ ref: account, expectedCredentialRevision: revision, expectedConfigurationRevision: null,
                savedSecretResourceIds: ['cred-key-1'] });
            expect(JSON.stringify(promotions[0]?.credential)).not.toContain('sk-ant-edited');
        });

        it('links a selected key without opening or copying its value, and acquires its next rotation late', async () => {
            const promotions: Promotion[] = [];
            const rawWrites: { body?: unknown }[] = [];
            const account = { service: anthropic, accountId: 'selected' };
            const selected = { ref: formatSharedSavedSecretRefV1('existing-key'), resourceRevision: 4 };
            const host = directHost('applied', promotions, rawWrites);
            const result = await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.credentials.save',
                { account, modeId: 'api-key', fields: {}, selectedSecrets: { token: selected } });
            expect(result).toEqual({ applied: true, account });
            expect(promotions).toEqual([]);
            expect(rawWrites).toHaveLength(1);
            const mutation = rawWrites[0]!.body;
            expect(mutation).toMatchObject({ savedSecretResourceIds: ['existing-key'] });
            const credential = QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutation);
            const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account, authenticationModeId: 'api-key',
                plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: credential.content }) });
            expect(payload).toEqual({ v: 1, values: {}, secretRefs: { token: selected.ref } });
            const material = new Map([[selected.ref, 'rotated-key']]);
            expect((await resolveQualifiedConnectedAccountCredentialValuesV1(payload, async ref => material.get(ref) ?? null)).values)
                .toEqual({ token: 'rotated-key' });
        });

        it('edits a held key in the credential write itself without creating a replacement resource', async () => {
            const promotions: Promotion[] = [];
            const rawWrites: { body?: unknown }[] = [];
            const rotations: (readonly Readonly<{ resourceId: string; value: string }>[])[] = [];
            const account = { service: anthropic, accountId: 'held' };
            const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
            // The resource owner seals the new value; the Action only carries it.
            const sealedRotation = { t: 'encrypted' as const, c: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH' };
            const host = { ...directHost('applied', promotions, rawWrites),
                readAccountCredential: async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account,
                    authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null,
                    content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1('held-key') } } }, metadata: { scopes: [] } }),
                prepareAccountCredentialSecretRotations: async ({ secrets }: Readonly<{ secrets: readonly Readonly<{ resourceId: string; value: string }>[] }>) => {
                    rotations.push(secrets);
                    return { status: 'prepared' as const, updates: secrets.map(secret => ({ resourceId: secret.resourceId, expectedRevision: 3,
                        displayName: 'Key', kind: 'apiKey' as const, storedContent: sealedRotation })) };
                },
            };
            expect(await executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.credentials.save',
                { account, modeId: 'api-key', fields: { token: 'rotated-key' }, expectedCredentialRevision: revision })).toEqual({ applied: true, account });
            expect(promotions).toEqual([]);
            expect(rotations).toEqual([[{ resourceId: 'held-key', value: 'rotated-key' }]]);
            expect(rawWrites).toHaveLength(1);
            expect(rawWrites[0]?.body).toMatchObject({ savedSecretResourceIds: ['held-key'], expectedCredentialRevision: revision,
                savedSecretResourceUpdates: [{ resourceId: 'held-key', expectedRevision: 3, storedContent: sealedRotation }] });
            expect(JSON.stringify(rawWrites)).not.toContain('rotated-key');
        });

        it.each(['outcome_unknown', 'conflict'] as const)('reports %s without a fallback raw credential write', async outcome => {
            const promotions: Promotion[] = [];
            const rawWrites: unknown[] = [];
            const result = await executeConnectedServiceConfigurationActionV1(directHost(outcome, promotions, rawWrites), 'connectedServices.accounts.credentials.save',
                { account: { service: anthropic, accountId: 'direct' }, modeId: 'api-key', fields: { token: 'sk-ant-one-record' } });
            expect(result).toMatchObject({ ok: false, errorCode: outcome === 'conflict' ? 'connected_account_credential_changed' : 'outcome_unknown' });
            expect(promotions).toHaveLength(1);
            expect(rawWrites).toEqual([]);
        });
    });
});
