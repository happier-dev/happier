import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import axios from 'axios';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { applyEnvironmentSecretBindingsPatchV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { afterEach, expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { DeploymentEnvironmentContentStoredReadV1Schema, DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentDumpBackupSourceV1, readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { listActionSpecsForSurface } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { settleActionOutput } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createPrepareEnvironmentContentForHost } from '../prepareEnvironmentContentForHost';
import { createDeploymentTemplateInstantiationForHost } from './instantiate';
import { parseNativeComposeSource } from '@/workspaces/projectSetup/nativeComposeSource';
import { isNativeDefinitionRecord } from '@/workspaces/projectSetup/nativePackageScripts';
import { createRegistryHostV1, DeploymentTemplateV1Schema, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { accountSettingsParse, ProjectDeploymentDefaultsOutputV1Schema, DeploymentTemplateInstantiateInputV1Schema,
    DeploymentTemplateInstantiateResultV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreateInputV1Schema, DeploymentTargetLinkResultV1Schema, MachineSetupApplyInputV1Schema, ApprovalRequestV2Schema,
    decideApprovalRequestTransition, getMachineSetupDesiredV1, type ApprovalRequestV2, type DeploymentBindingsSetInputV1 } from '@happier-dev/protocol';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountArtifactStore, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readDeploymentCreationDefaultInputsForHost } from '../readCreationDefaultsForHost';
import { MachineVitalsSampleV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { createCombinedMachineSetupActionDeps } from '@/machines/setup/composeMachineSetup';
import { createMachineSetupPlanAction } from '@/machines/setup/machineSetupAction';
import { machineSetupApplyTargetFromPlanV1, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import { createSavedSecretsCliHttpFixture } from '@/cli/actions/adapters/savedSecretsCliHttpFixture';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import { PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { prepareDeploymentTemplateInstantiationV1 } from '@happier-dev/deployments';
import { readRequestedIntentPluginIds } from '@/testkit/http/accountPluginAvailability';
import { logger } from '@/ui/logger';

/** These fixtures store inline JSON bodies; a blob reference would be a different contract. */
function parseInlineBody(document: Readonly<{ body?: unknown }> | null | undefined): unknown {
    if (typeof document?.body !== 'string') throw new Error('Expected an inline Artifact body');
    return JSON.parse(document.body);
}

afterEach(() => vi.restoreAllMocks());

/** Applies reviewed bindings stop at Home before this child; its own owner is covered by the bindings writer tests. */
const unreachedReviewedChild: HostReviewedChildPortV1 = {
    invoke: async request => { throw new Error(`Reviewed child ${String(request.action)} is not reached`); },
};

it.each([false, true, 'metadata-unavailable', 'metadata-transaction-rolled-back', 'metadata-transaction-unconfirmed'] as const)('persists independent generated credentials from a bundled database (reviewed mapping=%s)', async scenario => {
    const reviewedMapping = scenario === true;
    const diagnosticLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    let metadataUnavailable = false;
    let metadataStorageRefused = false;
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
        const credentials = await fixture.deps.readCredentialsFn?.();
        if (!credentials) throw new Error('Fixture credentials unavailable');
        const identity = await readOrCreateInstallationIdentity();
        const catalog: unknown = JSON.parse(await readFile(new URL('../../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
        if (!catalog || typeof catalog !== 'object' || !('apps' in catalog) || !Array.isArray(catalog.apps)) throw new Error('Expected bundled catalog');
        const entry: unknown = catalog.apps.find((entry: { itemId: string }) => entry.itemId === 'postgresql');
        if (!entry || typeof entry !== 'object' || !('app' in entry)) throw new Error('Expected bundled PostgreSQL');
        const app = DeploymentTemplateV1Schema.parse(entry.app);
        const selectedCatalog = reviewedMapping ? { schemaVersion: 1, apps: [{ itemId: 'postgresql', app: { ...app,
            generatedSecrets: app.generatedSecrets.map(secret => ({ ...secret, profile: { kind: 'author-code' } })) } }] } : catalog;
        const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
            url: 'https://apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
        const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
            getJson: async () => ({ ok: true, value: selectedCatalog, fetchedAt: 1 }),
            getText: async () => { throw new Error('No text fetch'); }, getBytes: async () => { throw new Error('No binary fetch'); },
        } });
        const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
            sourceId: 'apps', kind: 'app', itemId: 'postgresql' })).item;
        if (selected.payload.kind !== 'app') throw new Error('Expected app producer');
        const { origin: _origin, removable: _removable, ...sourceRow } = source;
        const current = createDeploymentEnvironmentDetailV1();
        current.environment.projectSourceId = 'project';
        current.environment.controllerMachineId = 'target';
        const backup = { configRevision: 1, destinationRef: { pluginId: 'happier.backups-s3', localId: 's3' }, occurrenceId: 's3',
            config: {}, credentialBindings: [], ownership: { environmentId: current.environment.id, prefix: '' },
            sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
            retention: { kind: 'keep', last: 7 } };
        current.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.content, bindings: [], backup,
            definition: await normalizeStoredComposeDefinitionInput({ from: 'compose', document: 'services:\n  app:\n    image: nginx:1\n',
                profiles: [], services: ['app'] }) });
        const futureSettings = { retention: [null, { enabled: false }] };
        current.content = { ...current.content, futureSettings };
        const link = current.targetLinks[0]!.targetLink;
        current.environment.runtimeTargetLinkId = link.id;
        link.machines = ['target'];
        link.members = [{ machineId: 'target', installationId: identity.installationId, state: 'active' }];
        // Artifact and Home persistence are genuine process boundaries; the complete template writer stays real.
        const artifacts = new Map<string, unknown>();
        const persist = (raw: unknown) => {
            const body = readCarrierMutation(raw);
            current.content = DeploymentEnvironmentContentStoredReadV1Schema.parse(JSON.parse(JSON.stringify(artifacts.get(String(body.contentArtifactId)))));
            current.environment.revision++;
            return { ok: true as const, environmentId: current.environment.id, revision: current.environment.revision };
        };
        const originalGet = axios.get.bind(axios);
        const originalRequest = axios.request.bind(axios);
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(selectedCatalog));
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => url.endsWith('/v1/account/entity-rows/prompt-library')
            ? { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
                rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: key === 'registry-sources'
                    ? { t: 'plain', v: { key, value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null })) }) }
            : originalGet(url, config));
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = request.url ? new URL(request.url).pathname : '';
            if (request.method === 'GET' && path === '/v1/projects/sources/project') return { status: 200, data: { ok: true, canManage: true,
                source: { id: 'project', revision: 1, name: 'Project', owner: { kind: 'account', accountId: 'account-cli-fixture' }, createdByAccountId: 'account-cli-fixture', audience: [] } } };
            if (request.method === 'POST' && path.endsWith('/template')) {
                if (metadataUnavailable) throw new TypeError('PRIVATE-TEMPLATE-METADATA');
                if (metadataStorageRefused) return { status: 503,
                    data: { error: 'database_transaction_timeout', statusCode: 503,
                        ...(scenario === 'metadata-transaction-rolled-back' ? { transactionOutcome: 'rolled_back' } : {}) } };
                return { status: 200, data: persist(request.data) };
            }
            return originalRequest(request);
        });
        const operation = fixture.inHome(() => createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl: fixture.origin,
            snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
                scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] },
            isCurrent: async () => true,
        }));
        const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
            readInstallation: async () => identity.installationId, serverHttpBaseUrl: fixture.origin,
            savedSecretOperationContext: operation, assertCurrent: async () => {}, headers: async () => ({}),
            readEnvironment: async () => current, readCreationDefaultInputs: async () => ({}),
            createContent: async content => { const id = `content-${artifacts.size}`; artifacts.set(id, content);
                return { contentArtifactId: id, contentHeaderVersion: 1, contentBodyVersion: 1 }; },
            storage: async (_action, input) => persist(input),
        });
        for (const ordinal of [1, 2]) {
            const definition = current.content.definition;
            if (definition.kind !== 'stored') throw new Error('Expected stored definition');
            const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', intent: 'add', serverId: 'home', machineId: 'target',
                projectSourceId: 'project', templateRef: { sourceId: 'apps', itemId: 'postgresql', version: selected.summary.version!, ref: selected.payload.ref },
                ...(reviewedMapping ? { appMappingCorrection: { document: JSON.stringify(app) } } : {}),
                environment: { kind: 'existing', environmentId: current.environment.id, expectedRevision: current.environment.revision },
                target: { kind: 'existing', targetLinkId: link.id, expectedRevision: link.revision, installationId: identity.installationId },
                destination: ordinal === 1 ? { kind: 'stored' }
                    : { kind: 'stored', contentRevision: definition.contentRevision, composeDigest: definition.composeDigest },
                bindings: [],
                ...(ordinal === 1 ? {} : { generatedSecretAudience: { accountGrants: [], teamGrants: [], groupGrants: [] } }) });
            if (ordinal === 1) {
                const stalePin = await fixture.inHome(() => templates.instantiate({ ...input, mode: 'preview',
                    destination: { kind: 'stored', contentRevision: definition.contentRevision + 1,
                        composeDigest: definition.composeDigest } }, { runtimeAccountId: 'account-cli-fixture' }));
                expect(stalePin).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
                const staleEnvironment = await fixture.inHome(() => templates.instantiate({ ...input, mode: 'preview',
                    environment: { kind: 'existing', environmentId: current.environment.id,
                        expectedRevision: current.environment.revision + 1 } }, { runtimeAccountId: 'account-cli-fixture' }));
                expect(staleEnvironment).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
                expect(fixture.writes).toHaveLength(0);
            }
            const preview = await fixture.inHome(() => templates.instantiate({ ...input, mode: 'preview' }, { runtimeAccountId: 'account-cli-fixture' }));
            expect.soft(settleActionOutput('deployments.templates.instantiate', { ok: true, result: preview }))
                .toMatchObject({ ok: true, result: { kind: 'preview' } });
            expect(preview).toMatchObject({ kind: 'preview', review: { generatedSecrets: [{ name: ordinal === 1 ? 'DB_PASSWORD' : 'DB_PASSWORD_2' }] } });
            if ('kind' in preview && preview.kind === 'preview') {
                // A valid authored review is not yet valid persisted binding content.
                expect(DeploymentEnvironmentContentV1Schema.safeParse({ ...current.content, bindings: preview.review.bindings }).success).toBe(false);
            }
            if (ordinal === 1) {
                const createInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'project',
                    name: 'PostgreSQL', requestKey: 'catalog-create-preview', mode: 'preview', protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target',
                    firstTargetLink: { machines: [{ machineId: 'target', installationId: identity.installationId }] },
                    definition: { from: 'catalogApp', templateRef: input.templateRef,
                        ...(input.appMappingCorrection === undefined ? {} : { appMappingCorrection: input.appMappingCorrection }) },
                    bindings: input.bindings });
                const blankBinding = [{ purpose: 'variable' as const, phase: 'runtime' as const, name: 'DB_USER',
                    source: { kind: 'value' as const, value: '   ' } }];
                const refusal = { ok: false, effectAttempted: false, errorCode: 'template_variable_required', details: { key: 'DB_USER' } };
                // Both authoring Actions use the pinned template planner before publishing anything.
                expect(await fixture.inHome(() => templates.prepareCreate({ ...createInput, bindings: blankBinding },
                    { runtimeAccountId: 'account-cli-fixture' }))).toMatchObject(refusal);
                expect(await fixture.inHome(() => templates.instantiate({ ...input, mode: 'preview', bindings: blankBinding },
                    { runtimeAccountId: 'account-cli-fixture' }))).toMatchObject(refusal);
                const createPreview = await fixture.inHome(() => templates.prepareCreate(createInput, { runtimeAccountId: 'account-cli-fixture' }));
                if ('errorCode' in createPreview) throw new Error(JSON.stringify(createPreview));
                const diagnostics: unknown[] = [];
                const settled = settleActionOutput('deployments.environments.create', { ok: true,
                    result: { kind: 'preview', input: createPreview.input, review: createPreview.preview } },
                    undefined, undefined, diagnostic => { diagnostics.push(diagnostic); });
                expect(settled, JSON.stringify(diagnostics)).toMatchObject({ ok: true, result: { kind: 'preview', review: { template: {
                    bindings: expect.arrayContaining([expect.objectContaining({ name: 'DB_USER' })]),
                    generatedSecrets: [expect.objectContaining({ name: 'DB_PASSWORD' })],
                } } } });
                expect(fixture.writes).toHaveLength(0);
            }
            const prepared = await fixture.inHome(() => templates.prepare(input, { runtimeAccountId: 'account-cli-fixture' }));
            if ('errorCode' in prepared) throw new Error(JSON.stringify(prepared));
            expect(prepared.input).toEqual(input);
            // The reviewed bindings child commits at the same Home persistence boundary through
            // the real bindings patch owner, which mints each new variable's grant reference.
            let sealedBindings: typeof current.content.bindings = [];
            const bindingsChild: HostReviewedChildPortV1 = { invoke: async request => {
                const bindings = request.input as { set: typeof current.content.bindings; remove: [] };
                sealedBindings = applyEnvironmentSecretBindingsPatchV1(current.content.bindings, bindings, randomUUID);
                current.content = DeploymentEnvironmentContentStoredReadV1Schema.parse({ ...current.content, bindings: sealedBindings });
                current.environment.revision++;
                return { ok: true, result: { ok: true, environmentId: current.environment.id, revision: current.environment.revision } };
            } };
            metadataUnavailable = scenario === 'metadata-unavailable' && ordinal === 2;
            metadataStorageRefused = (scenario === 'metadata-transaction-rolled-back'
                || scenario === 'metadata-transaction-unconfirmed') && ordinal === 2;
            const result = await fixture.inHome(() => templates.instantiate(input, { runtimeAccountId: 'account-cli-fixture',
                hostReviewedChild: bindingsChild }));
            if (metadataUnavailable) {
                expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown', details: { kind: 'partial', phase: 'metadata' } });
                expect(diagnosticLog).toHaveBeenCalledWith(expect.any(String), { failureCause: {
                    phase: 'deployment.template.metadata', errorCode: null, httpStatus: null, errorClass: 'TypeError',
                } });
                expect(JSON.stringify({ result, diagnostics: diagnosticLog.mock.calls })).not.toContain('PRIVATE-TEMPLATE-METADATA');
                return;
            }
            if (metadataStorageRefused) {
                expect(result).toMatchObject({ ok: false, errorCode: scenario === 'metadata-transaction-rolled-back'
                    ? 'database_transaction_timeout' : 'outcome_unknown', effectAttempted: true,
                    details: { kind: 'partial', phase: 'metadata', environmentId: current.environment.id,
                        revision: current.environment.revision, savedSecrets: [{ name: 'DB_PASSWORD_2' }] } });
                expect(current.content.template?.data).toHaveLength(1);
                return;
            }
            expect(result).toMatchObject({ kind: 'applied', savedSecrets: [{ name: ordinal === 1 ? 'DB_PASSWORD' : 'DB_PASSWORD_2' }] });
            // Grants are sealed to the writer's references; the template commit must not replace them.
            expect(current.content.bindings).toEqual(sealedBindings);
            expect(current.content).toHaveProperty('futureSettings', futureSettings);
        }
        const stored = DeploymentEnvironmentContentStoredReadV1Schema.parse(current.content);
        expect(stored.template?.data?.map(data => ({ service: data.service, variables: data.variables, backup: data.logicalBackup })))
            .toEqual([1, 2].map(ordinal => ({ service: ordinal === 1 ? 'database' : 'database-2',
                variables: { username: ordinal === 1 ? 'DB_USER' : 'DB_USER_2', password: ordinal === 1 ? 'DB_PASSWORD' : 'DB_PASSWORD_2',
                    database: ordinal === 1 ? 'DB_NAME' : 'DB_NAME_2', host: ordinal === 1 ? 'DB_HOST' : 'DB_HOST_2',
                    port: ordinal === 1 ? 'DB_PORT' : 'DB_PORT_2' },
                backup: { adapter: 'postgres-v1', database: ordinal === 1 ? 'DB_NAME' : 'DB_NAME_2', username: ordinal === 1 ? 'DB_USER' : 'DB_USER_2' } })));
        // Each added database joins the backups the person set up, instead of standing beside them uncopied.
        expect(stored.backup).toEqual({ ...backup, configRevision: 3,
            sources: [...backup.sources, createDeploymentDumpBackupSourceV1('database'), createDeploymentDumpBackupSourceV1('database-2')] });
        expect(stored.bindings.filter(binding => binding.purpose === 'variable').map(binding => binding.name)).toEqual(['DB_USER', 'DB_NAME', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT',
            'DB_USER_2', 'DB_NAME_2', 'DB_PASSWORD_2', 'DB_HOST_2', 'DB_PORT_2']);
        if (stored.definition.kind !== 'stored') throw new Error('Expected stored output');
        const composed = await parseNativeComposeSource(stored.definition.document);
        expect(composed.services).toHaveProperty('database-2');
        expect(composed.services).toMatchObject({ 'database-2': { environment: {
            POSTGRES_USER: '${DB_USER_2}', POSTGRES_PASSWORD: '${DB_PASSWORD_2}', POSTGRES_DB: '${DB_NAME_2}' },
            volumes: ['postgres-data-2:/var/lib/postgresql/data'],
            healthcheck: { test: ['CMD-SHELL', 'pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'] } } });
        expect(composed.volumes).toEqual({ 'postgres-data': {}, 'postgres-data-2': {} });
        expect(stored.template?.exports?.DATABASE_URL).toMatchObject({ service: 'database-2',
            env: { DATABASE_URL: 'postgres://${DB_USER_2}:${DB_PASSWORD_2}@database-2:5432/${DB_NAME_2}' } });
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[0]).toMatchObject({ accountGrants: [], teamGrants: [], groupGrants: [] });
        expect(fixture.openedValue(fixture.writes[0]!) === fixture.openedValue(fixture.writes[1]!)).toBe(false);
    } finally { await fixture.close(); }
});

it.each(['template', 'environment', 'admittedTemplate'] as const)('retains generated secret outcomes through the %s entry and refuses a fresh disabled-source request', async entry => {
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
        const credentials = await fixture.deps.readCredentialsFn?.();
        if (!credentials) throw new Error('Fixture credentials unavailable');
        const identity = await readOrCreateInstallationIdentity();
        const secretKeys = ['APP_PASSWORD', 'DB_PASSWORD', 'ADMIN_PASSWORD'];
        const publicFiles = [{ path: 'files/config.json', content: '{"feature":true}\n' }];
        const app = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'App', compose: {
            document: `services:\n  web:\n    image: nginx:1\n    environment:\n${secretKeys.map(key => `      ${key}: \${${key}}\n`).join('')}`,
            profiles: [], services: ['web'], publicFiles },
            variables: secretKeys.map(key => ({ key, label: key, required: true, valueKind: 'string', secret: true,
                sites: [{ service: 'web', path: ['environment', key] }] })),
            generatedSecrets: secretKeys.map(key => ({ key, purpose: 'password', label: key, profile: { kind: 'hex-32-bytes' } })),
            domains: [], volumes: [] });
        const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
            url: 'https://apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
        const catalog = { schemaVersion: 1, apps: [{ itemId: 'app', app }] };
        const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
            getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
            getText: async () => { throw new Error('No selected text fetch'); }, getBytes: async () => { throw new Error('No binary fetch'); },
        } });
        const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
            sourceId: source.id, kind: 'app', itemId: 'app' })).item;
        if (selected.payload.kind !== 'app') throw new Error('Expected app producer output');
        const { origin: _origin, removable: _removable, ...sourceRow } = source;
        let sourceReads = 0;
        const originalGet = axios.get.bind(axios);
        const originalRequest = axios.request.bind(axios);
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(catalog), { status: 200 }));
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            if (url.endsWith('/v1/account/entity-rows/prompt-library')) {
                sourceReads++;
                return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
                    rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: key === 'registry-sources'
                        ? { t: 'plain', v: { key, value: { v: 2, sources: [{ ...sourceRow, enabled: fixture.writes.length === 0 }],
                            disabledSourceIds: [] } } } : null })) }) };
            }
            return originalGet(url, config);
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => request.method === 'GET'
            && request.url && new URL(request.url).pathname === '/v1/projects/sources/project' ? { status: 200, data: { ok: true, canManage: true,
                source: { id: 'project', revision: 1, name: 'Project', owner: { kind: 'account', accountId: 'account-cli-fixture' }, createdByAccountId: 'account-cli-fixture', audience: [] } } }
            : originalRequest(request));
        const operation = fixture.inHome(() => createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl: fixture.origin,
            snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
                scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] },
            isCurrent: async () => true,
        }));
        const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
            readInstallation: async () => identity.installationId,
            serverHttpBaseUrl: fixture.origin, savedSecretOperationContext: operation, assertCurrent: async () => {},
            headers: async () => ({ Authorization: `Bearer ${credentials.token}` }),
            storage: async () => { throw new Error('Interrupted before Environment storage'); },
            readEnvironment: async () => { throw new Error('No existing Environment'); }, readCreationDefaultInputs: async () => ({}),
            createContent: async content => {
                expect(content).toMatchObject({ definition: { publicFiles } });
                throw Object.assign(new Error('content_boundary_interrupted'), { code: 'content_boundary_interrupted' });
            },
        });
        const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', serverId: 'home', machineId: 'target',
            projectSourceId: 'project', templateRef: { sourceId: 'apps', itemId: 'app', version: selected.summary.version!, ref: selected.payload.ref },
            environment: { kind: 'create', name: 'App', requestKey: 'generated-app', protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: 'target' }, target: { kind: 'new', installationId: identity.installationId },
            destination: { kind: 'stored' }, generatedSecretAudience: { teamGrants: ['team-reviewed'] },
            bindings: [
                { purpose: 'variable', name: 'APP_PASSWORD', phase: 'build', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('build-only'), resourceRevision: 1 } },
                ...secretKeys.slice(1).map(name => ({ purpose: 'variable', name, phase: 'runtime', source: { kind: 'generated', key: name } })),
            ] });
        expect(await fixture.inHome(() => templates.instantiate({ ...input, templateRef: { ...input.templateRef,
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } }, { runtimeAccountId: 'account-cli-fixture' })))
            .toMatchObject({ ok: false, errorCode: 'template_changed', effectAttempted: false });
        expect(fixture.writes).toEqual([]);
        expect(await fixture.inHome(() => templates.instantiate({ ...input, mode: 'preview' }, { runtimeAccountId: 'account-cli-fixture' })))
            .toMatchObject({ kind: 'preview', review: { publicFiles, document: expect.stringContaining('services'),
                generatedSecrets: expect.arrayContaining([expect.objectContaining({ name: 'APP_PASSWORD', phase: 'runtime' })]) } });
        if (entry === 'template') {
            const invalid = { ...input, mode: 'preview' as const,
                bindings: [{ purpose: 'variable' as const, name: 'APP_PASSWORD', phase: 'runtime' as const,
                    source: { kind: 'generated' as const, key: 'requested-password' } }] };
            const invalidCreate = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ name: 'App', requestKey: 'generated-app',
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target',
                mode: 'preview', serverId: input.serverId, projectSourceId: input.projectSourceId,
                definition: { from: 'catalogApp', templateRef: input.templateRef },
                firstTargetLink: { machines: [{ machineId: 'target', installationId: identity.installationId }] },
                bindings: invalid.bindings, generatedSecretAudience: input.generatedSecretAudience });
            const context = { runtimeAccountId: 'account-cli-fixture' };
            for (const invoke of [() => templates.prepare(invalid, context), () => templates.prepareCreate(invalidCreate, context),
                () => templates.instantiate(invalid, context), () => templates.instantiateCreate(invalidCreate, context)]) {
                expect.soft(await fixture.inHome(async () => invoke())).toMatchObject({ ok: false, errorCode: 'template_generator_undeclared',
                    error: expect.stringContaining('requested-password'), details: { key: 'requested-password' } });
            }
            expect(fixture.writes).toEqual([]);
        }
        sourceReads = 0;
        const result = await fixture.inHome(async () => {
            const context = { runtimeAccountId: 'account-cli-fixture', hostReviewedChild: unreachedReviewedChild };
            if (entry === 'admittedTemplate') {
                const prepared = await templates.prepare(input, context);
                if ('errorCode' in prepared) return prepared;
                const execute = prepared.hostReviewedChildren.executeAdmittedAction;
                if (!execute) throw new Error('Missing admitted template continuation');
                return execute({ actionId: 'deployments.templates.instantiate', input, context,
                    execute: async () => { throw new Error('Captured template plan owns this effect'); } });
            }
            return entry === 'template' ? templates.instantiate(input, context)
                : templates.instantiateCreate(DeploymentEnvironmentCreateIntentInputV1Schema.parse({
                mode: 'apply', serverId: input.serverId, projectSourceId: input.projectSourceId,
                name: 'App', requestKey: 'generated-app', protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: 'target',
                definition: { from: 'catalogApp', templateRef: input.templateRef },
                firstTargetLink: { machines: [{ machineId: 'target', installationId: identity.installationId }] },
                bindings: input.bindings, generatedSecretAudience: input.generatedSecretAudience,
            }), context);
        });
        const partial = 'details' in result ? result.details : result;
        if ('ok' in result) expect.soft(result).toMatchObject({ ok: false, effectAttempted: true,
            errorCode: 'content_boundary_interrupted', error: 'content_boundary_interrupted' });
        expect.soft(partial).toMatchObject({ kind: 'partial', phase: 'environment', errorCode: 'content_boundary_interrupted',
            savedSecrets: secretKeys.map(name => ({ name, source: { kind: 'secret', resourceRevision: 1 } })) });
        expect.soft(sourceReads).toBe(1);
        expect.soft(fixture.writes).toHaveLength(secretKeys.length);
        for (const write of fixture.writes) {
            expect(write.teamGrants).toEqual(['team-reviewed']);
            const value = fixture.openedValue(write);
            expect(value).toMatch(/^[a-f0-9]{64}$/u);
            expect(JSON.stringify(result)).not.toContain(value);
        }
        expect(await fixture.inHome(() => templates.instantiate(input, { runtimeAccountId: 'account-cli-fixture',
            hostReviewedChild: unreachedReviewedChild })))
            .toMatchObject({ ok: false, errorCode: 'invalid_source', effectAttempted: false });
        expect(fixture.writes).toHaveLength(secretKeys.length);
    } finally { await fixture.close(); }
});

it('keeps reloaded template pins usable and retains a refused first content write as an attempted effect', async () => {
    const identity = await readOrCreateInstallationIdentity();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const origin = 'https://home.test';
    const scopeKey = runWithServerHttpBaseUrl(origin, () => resolveAccountSettingsScopeKey(credentials));
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: origin,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
            scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
    const pluginId = 'com.acme.template-reload';
    const authored = definePlugin({ id: pluginId, version: '1.0.0', displayName: 'Template reload', registrySources: {
        apps: { title: 'Apps', format: 'happier-catalog', kinds: ['app'], url: 'https://apps.test/reload.json' },
        packaged: { title: 'Packaged apps', format: 'happier-catalog', kinds: ['app'], packageContent: { path: 'resources/apps.json' } },
    } });
    const app = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'App', compose: {
        document: 'services:\n  web:\n    image: nginx:1\n', profiles: [], services: ['web'] },
        variables: [], generatedSecrets: [], domains: [], volumes: [] });
    const catalog = { schemaVersion: 1, apps: [{ itemId: 'app', app }] };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(catalog));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200,
            data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                key, revision: 1, content: key === 'registry-sources' ? { t: 'plain', v: { key,
                    value: { v: 2, sources: [], disabledSourceIds: [] } } } : null,
            })) }) };
        throw new Error('Unexpected Account transport');
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.method === 'GET' && request.url && new URL(request.url).pathname === '/v1/projects/sources/project') return { status: 200,
            data: { ok: true, canManage: true, source: { id: 'project', revision: 1, name: 'Project',
                owner: { kind: 'account', accountId: 'owner' }, createdByAccountId: 'owner', audience: [] } } };
        throw new Error('Preview cannot mutate storage');
    });
    const plugin = { manifest: authored.manifest, files: { 'resources/apps.json': JSON.stringify(catalog) } };
    let runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        plugins: [plugin], coldStart: true });
    try {
        const registry = createCliRegistryHostV1({ credentials, operationContext: operation });
        const selections = await Promise.all(['apps', 'packaged'].map(async localId => {
            const sourceId = `${pluginId}/${localId}`;
            const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
                sourceId, kind: 'app', itemId: 'app' })).item;
            if (selected.payload.kind !== 'app') throw new Error('Expected admitted app producer output');
            return { sourceId, selected, ref: selected.payload.ref };
        }));
        const occurrenceId = runtime.registry.contributes.occurrenceIdsByPluginId?.[pluginId];
        if (!occurrenceId) throw new Error('Expected admitted plugin occurrence');
        await runtime.dispose();
        runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            plugins: [plugin], coldStart: true });
        expect(runtime.registry.contributes.occurrenceIdsByPluginId?.[pluginId]).not.toBe(occurrenceId);
        let contentAttempts = 0;
        const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
            readInstallation: async () => identity.installationId,
            serverHttpBaseUrl: origin, savedSecretOperationContext: operation, assertCurrent: async () => {},
            headers: async () => ({ Authorization: `Bearer ${token}` }),
            storage: async () => { throw new Error('Preview cannot write'); },
            readEnvironment: async () => { throw new Error('No existing Environment'); }, readCreationDefaultInputs: async () => ({}),
            createContent: async () => {
                contentAttempts++;
                throw Object.assign(new Error('Content response lost'), { code: 'content_boundary_interrupted' });
            },
        });
        for (const { sourceId, selected, ref } of selections) {
            const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'preview', serverId: 'home', machineId: 'target',
                projectSourceId: 'project', templateRef: { sourceId, itemId: 'app',
                    version: selected.summary.version!, ref, expectedContributorOccurrenceId: occurrenceId },
                environment: { kind: 'create', name: 'App', requestKey: 'reloaded-app', protection: 'nonProduction', purpose: 'standard',
                    deployerMode: 'managers', controllerMachineId: 'target' }, target: { kind: 'new', installationId: identity.installationId },
                destination: { kind: 'stored' }, bindings: [] });
            expect.soft(await templates.instantiate(input, { runtimeAccountId: 'owner' })).toMatchObject({ kind: 'preview',
                review: { templateRef: input.templateRef, services: ['web'] } });
            const apply = { ...input, mode: 'apply' as const };
            const context = { runtimeAccountId: 'owner', hostReviewedChild: unreachedReviewedChild };
            const prepared = await templates.prepare(apply, context);
            if ('errorCode' in prepared) throw new Error(prepared.errorCode);
            const execute = prepared.hostReviewedChildren.executeAdmittedAction;
            if (!execute) throw new Error('Missing admitted template continuation');
            expect.soft(await execute({ actionId: 'deployments.templates.instantiate', input: apply, context,
                execute: async () => { throw new Error('Captured template plan owns this effect'); } }))
                .toMatchObject({ ok: false, effectAttempted: true, errorCode: 'content_boundary_interrupted',
                    details: { kind: 'partial', phase: 'environment', savedSecrets: [] } });
        }
        expect(contentAttempts).toBe(selections.length);
    } finally { await runtime.dispose(); }
});

it.each([false, true])('prepares a catalog upgrade and keeps local edits and bound secrets (mutable catalog=%s)', async mutable => {
    const identity = await readOrCreateInstallationIdentity();
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
    const custody = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
            scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
    const source: RegistrySourceDescriptorV1 = { id: 'upgrade-apps', title: 'Apps', format: mutable ? 'happier-catalog' : 'coolify-templates', kinds: ['app'],
        url: mutable ? 'https://apps.test/catalog.json' : 'https://github.com/example/upgrade-apps', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const oldCommit = 'a'.repeat(40), newCommit = 'b'.repeat(40);
    let baselineAvailable = true;
    let catalogVersion = '1';
    const catalog = () => ({ schemaVersion: 1, apps: [{ itemId: 'app', app: DeploymentTemplateV1Schema.parse({
        schemaVersion: 1, title: 'App', compose: { document: JSON.stringify({ services: { web: {
            image: `nginx:${catalogVersion}`, environment: { PASSWORD: '${SERVICE_PASSWORD_APP}' },
        } } }), profiles: [], services: ['web'], primaryService: 'web', publicFiles: [
            { path: 'files/app.conf', content: `upstream=${catalogVersion}` },
        ] }, variables: [{ key: 'SERVICE_PASSWORD_APP', label: 'Password', required: true, secret: true,
            valueKind: 'string', sites: [{ service: 'web', path: ['environment', 'PASSWORD'] }] }],
        generatedSecrets: [], domains: [], volumes: [],
    }) }] });
    const read = (url: string): { status: number; body: unknown } => {
        if (mutable && url === source.url) return { status: 200, body: catalog() };
        const commit = url.split('/').find(part => part === oldCommit || part === newCommit);
        if (commit === oldCommit && !baselineAvailable) return { status: 404, body: null };
        if (commit && url.includes('/commits/')) return { status: 200, body: { sha: commit } };
        if (commit && url.endsWith('/templates/service-templates.json')) return { status: 200, body: { app: { name: 'App' } } };
        if (commit && url.endsWith('/templates/compose/app.yaml')) return { status: 200, body:
            `services:\n  web:\n    image: nginx:${commit === oldCommit ? '1' : '2'}\n    environment:\n      SERVICE_PASSWORD_APP:\n      PASSWORD: \${SERVICE_PASSWORD_APP}\n` };
        throw new Error('Unexpected catalog boundary route');
    };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
        getJson: async url => { const result = read(url); return result.status === 200
            ? { ok: true, value: result.body, fetchedAt: 1 } : { ok: false, status: { state: 'invalid_source' } }; },
        getText: async url => { const result = read(url); return result.status === 200 && typeof result.body === 'string'
            ? { ok: true, value: result.body, fetchedAt: 1 } : { ok: false, status: { state: 'invalid_source' } }; },
        getBytes: async () => { throw new Error('No binary catalog read'); },
    } });
    const selection = async (version?: string) => {
        const item = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
            sourceId: source.id, kind: 'app', itemId: 'app', version })).item;
        if (item.payload.kind !== 'app' || item.payload.state !== 'ready') throw new Error('Expected canonical ready app');
        return { app: item.payload.app, ref: { sourceId: source.id, itemId: 'app', version: item.summary.version!, ref: item.payload.ref } };
    };
    const old = await selection(mutable ? undefined : oldCommit);
    catalogVersion = '2';
    const next = await selection(mutable ? undefined : newCommit);
    const { origin: _origin, removable: _removable, ...sourceRow } = source;
    const rows = PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: key === 'registry-sources' ? { t: 'plain', v: { key,
            value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null,
    })) });
    const requests: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        requests.push(String(url)); const response = read(String(url));
        return new Response(typeof response.body === 'string' ? response.body : JSON.stringify(response.body), { status: response.status });
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200, data: rows };
        if (url.endsWith(`/v1/artifacts/${current.environment.contentArtifactId}`)) return { status: 200, data: {
            id: current.environment.contentArtifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(current.content) }),
            headerVersion: current.environment.contentHeaderVersion, bodyVersion: current.environment.contentBodyVersion,
            seq: 1, createdAt: 1, updatedAt: 1,
        } };
        throw new Error('Unexpected Account read');
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.method === 'GET' && request.url?.includes('/v1/projects/sources/project')) return { status: 200, data: { ok: true,
            canManage: true, source: { id: 'project', revision: 1, name: 'Project', owner: { kind: 'account', accountId: 'owner' }, createdByAccountId: 'owner', audience: [] } } };
        throw new Error('Unexpected Project boundary request');
    });
    const current = createDeploymentEnvironmentDetailV1();
    current.environment.projectSourceId = 'project';
    current.environment.controllerMachineId = 'target';
    const local = await parseNativeComposeSource(old.app.compose.document);
    if (!isNativeDefinitionRecord(local.services) || !isNativeDefinitionRecord(local.services.web)) throw new Error('Missing normalized web service');
    local.services.web.labels = { team: 'operations' };
    local.services.cache = { image: 'redis:7' };
    const definition = { kind: 'stored' as const, contentRevision: 2, composeDigest: `sha256:${'c'.repeat(64)}`,
        document: JSON.stringify(local), profiles: [], services: ['web', 'cache'], primaryService: 'web',
        ...(mutable ? { publicFiles: [{ path: 'files/app.conf', content: 'upstream=1' },
            { path: 'files/local.conf', content: 'keep local' }] } : {}) };
    const binding = createDeploymentSecretVariableBindingV1({ name: 'SERVICE_PASSWORD_APP', phase: 'runtime', resourceId: 'password', resourceRevision: 1 });
    const appliedDefinition = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'d'.repeat(64)}` };
    const legacyProvenance = { templateRef: old.ref, services: ['web'], definition: appliedDefinition };
    // Retain the real install producer's private metadata through the Artifact/Home content parser.
    const installed = mutable ? prepareDeploymentTemplateInstantiationV1({ template: old.app, templateRef: old.ref,
        source: await parseNativeComposeSource(old.app.compose.document), bindings: [binding] }) : undefined;
    current.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.content, definition, bindings: [binding],
        template: installed ? { ...installed.template, definition: appliedDefinition } : legacyProvenance });
    const link = current.targetLinks[0]!.targetLink;
    link.machines = ['target']; link.members = [{ machineId: 'target', installationId: identity.installationId, state: 'active' }];
    const proposed: unknown[] = [];
    const artifacts = createCredentialedAccountArtifactStore(credentials);
    const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
        readInstallation: async () => identity.installationId,
        serverHttpBaseUrl: 'https://home.test', savedSecretOperationContext: custody, assertCurrent: async () => {}, headers: async () => ({}),
        storage: async () => { throw new Error('Interrupted before storage'); },
        readEnvironment: async () => {
            const opened = readDeploymentEnvironmentArtifactV1(current.environment, await runWithServerHttpBaseUrl('https://home.test',
                () => artifacts.read(current.environment.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false })));
            if (!opened.ok) throw new Error(opened.error);
            return { ...current, content: opened.content };
        },
        readCreationDefaultInputs: async () => { throw new Error('Existing app does not use creation defaults'); },
        createContent: async value => { proposed.push(value); throw new Error('Artifact boundary interrupted'); },
    });
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', serverId: 'home', machineId: 'target',
        projectSourceId: 'project', templateRef: next.ref,
        environment: { kind: 'existing', environmentId: current.environment.id, expectedRevision: current.environment.revision },
        target: { kind: 'existing', targetLinkId: link.id, expectedRevision: link.revision, installationId: identity.installationId },
        destination: { kind: 'stored', contentRevision: definition.contentRevision, composeDigest: definition.composeDigest }, bindings: [] });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"registries.items.read": Object.keys(ActionSurfaceSchema.shape), "deployments.bindings.set": Object.keys(ActionSurfaceSchema.shape), "deployments.templates.instantiate": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Metadata reader owns this query'); },
            async () => ({ ok: true, environment: { id: current.environment.id, projectSourceId: 'project', purpose: 'standard' } })),

        prepareDeploymentTemplateInstantiation: request => templates.prepare(request.input, request.context, request.executeCanonicalAction),
        deploymentTemplateInstantiate: (input, context) => templates.instantiate(input, context),
    });
    const context = { serverId: 'home', runtimeAccountId: 'owner', surface: 'cli' as const,
        authority: 'account_automation' as const, actionCaller: { kind: 'host' as const }, actionRequestId: 'upgrade-app',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'deployments.bindings.set': ['cli'] } }) };
    const upgradeResult = await executor.execute('deployments.templates.instantiate', input, context);
    expect(proposed, JSON.stringify(upgradeResult)).toHaveLength(1);
    const prepared = DeploymentEnvironmentContentV1Schema.parse(proposed[0]);
    if (prepared.definition.kind !== 'stored') throw new Error('Expected stored candidate');
    expect(JSON.parse(prepared.definition.document).services).toEqual({ ...local.services,
        web: { ...local.services.web, image: 'nginx:2' } });
    expect(prepared.bindings).toEqual([binding]);
    if (mutable) {
        expect(prepared.definition.publicFiles).toEqual([{ path: 'files/app.conf', content: 'upstream=2' },
            { path: 'files/local.conf', content: 'keep local' }]);
        // Historical records without a retained pristine source cannot infer one from hand-edited content.
        current.content.template = legacyProvenance;
    } else {
        expect(requests.some(url => url.includes(`/${oldCommit}/templates/compose/app.yaml`))).toBe(true);
        expect(requests.some(url => url.includes(`/${newCommit}/templates/compose/app.yaml`))).toBe(true);
        baselineAvailable = false;
    }
    const writesBeforeUnavailable = proposed.length;
    expect(await executor.execute('deployments.templates.instantiate', input, { ...context, actionRequestId: 'legacy-upgrade-app' })).toMatchObject({ ok: false, errorCode: 'template_source_unavailable' });
    expect(proposed).toHaveLength(writesBeforeUnavailable);
});

it('applies admitted Project defaults and preserves Team content audience through template create and apply', async ({ onTestFailed }) => {
    let phase = 'installation_identity';
    onTestFailed(() => { console.error(`template_owner_test_phase:${phase}`); });
    const identity = await readOrCreateInstallationIdentity();
    const requesterIdentity = selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'home',
        hostAccountAutomation: { accountId: 'owner', custodianAccountId: 'owner', machineId: 'target',
            installationId: identity.installationId } });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
            scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
    const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
        url: 'https://apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const app = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'App', compose: {
        document: 'services:\n  web:\n    image: nginx:1\n', profiles: [], services: ['web'] },
        variables: [], generatedSecrets: [], domains: [], volumes: [], firstRunSetup: true,
        minimumResources: { memoryBytes: 2048, freeDiskBytes: 4096 } });
    const catalog = { schemaVersion: 1, apps: [{ itemId: 'app', app }] };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
        getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
        getText: async () => { throw new Error('No selected text fetch'); }, getBytes: async () => { throw new Error('No selected binary fetch'); },
    } });
    phase = 'registry_selection';
    const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
        sourceId: 'apps', kind: 'app', itemId: 'app' })).item;
    if (selected.payload.kind !== 'app') throw new Error('Expected app producer output');
    const { origin: _origin, removable: _removable, ...sourceRow } = source;
    const rows = PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: key === 'registry-sources' ? { t: 'plain', v: { key,
            value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null,
    })) });
    let defaultsRevision = 1;
    let projectOwner: ProjectSourceOwnerV1 = { kind: 'account', accountId: 'owner' };
    let sourceRevision = 2;
    let canManageSource = true;
    let registrySourceReads = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        expect(String(url)).toBe(source.url);
        return new Response(JSON.stringify(catalog), { status: 200 });
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) {
            registrySourceReads++;
            return { status: 200, data: rows };
        }
        if (url.endsWith('/v1/artifacts/defaults')) return { status: 200, data: { id: 'defaults', ownerAccountId: 'owner', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: 'project-deployment-defaults.v1', title: 'Defaults' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ projectSourceId: 'project', deploymentDefaults: { retainPreviousDeployments: 0 } }) }),
            headerVersion: 1, bodyVersion: defaultsRevision, seq: 1, createdAt: 1, updatedAt: 1 } };
        throw new Error('Unexpected Account transport');
    });
    const setupPreset = { kind: 'accountPresetOpaque' as const, presetId: 'app-preset', presetRevision: 4,
        contentEncryptionMode: 'plain' as const };
    const setupApp = { kind: 'app' as const, definition: {
        name: 'App', project: { kind: 'existing' as const, projectSourceId: 'project' },
        definition: { from: 'catalogApp' as const, templateRef: { sourceId: 'apps', itemId: 'app', version: selected.summary.version!, ref: selected.payload.ref } }, bindings: [],
    } };
    let mutationRequests = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        // Home is the boundary: the real Setup owner opens this caller-relative content.
        if (url.endsWith('/v1/machines/setup/resolve')) return { status: 200, data: { sources: [
            { kind: 'direct', setup: {} }, { ...setupPreset, presetContent: {
                content: { t: 'plain', v: { v: 1, name: 'App preset', setup: { items: [setupApp] } } },
                recipientEnvelope: null,
            } },
        ] } };
        if (url.endsWith('/v1/plugins/availability/intents/list')) {
            const pluginIds = readRequestedIntentPluginIds(body);
            return { status: 200, data: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
                pluginIds, failedPluginIds: [], intentReads: pluginIds.map(pluginId => ({ pluginId, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [],
                } })) }) };
        }
        mutationRequests += 1;
        throw new Error('No HTTP mutation during setup review');
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.method !== 'GET') { mutationRequests += 1; throw new Error('No HTTP mutation during setup review'); }
        if (request.url?.includes('/v1/projects/sources/project')) return { status: 200, data: { ok: true, canManage: canManageSource,
            source: { id: 'project', revision: sourceRevision, name: 'Project', owner: projectOwner, audience: [], createdByAccountId: 'owner' } } };
        if (request.url?.includes('/v1/projects/project/deployment-defaults')) return { status: 200, data: ProjectDeploymentDefaultsOutputV1Schema.parse({
            ok: true, projectSourceId: 'project', sourceRevision: 2, revision: defaultsRevision,
            content: { contentArtifactId: 'defaults', contentHeaderVersion: 1, contentBodyVersion: defaultsRevision } }) };
        throw new Error('Unexpected Project transport');
    });
    const proposed: unknown[] = [];
    let current: ReturnType<typeof createDeploymentEnvironmentDetailV1> | undefined;
    const artifacts = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
        readInstallation: async () => identity.installationId,
        serverHttpBaseUrl: 'https://home.test', savedSecretOperationContext: operation, assertCurrent: async () => {},
        readMachineVitals: () => sample,
        headers: async () => ({ Authorization: `Bearer ${token}` }),
        storage: async () => { throw new Error('No storage effect after interrupted Artifact write'); },
        readEnvironment: async () => { if (current) return current; throw new Error('No existing Environment'); },
        readCreationDefaultInputs: request => readDeploymentCreationDefaultInputsForHost(request, { serverId: 'home',
            serverHttpBaseUrl: 'https://home.test', accountId: 'owner', expectedScopeKey: scopeKey,
            assertCurrent: async () => {}, headers: async () => ({ Authorization: `Bearer ${token}` }),
            open: (id, context) => artifacts.read(id, { signal: context.signal, prepareRecipients: false, includeSharedAudience: false }),
            readAccountSnapshot: operation.readSnapshot }),
        createContent: async content => { proposed.push(content); throw new Error('Interrupted at Artifact persistence'); },
    });
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', serverId: 'home', machineId: 'target',
        projectSourceId: 'project', templateRef: { sourceId: 'apps', itemId: 'app', version: selected.summary.version!, ref: selected.payload.ref },
        environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', controllerMachineId: 'target' }, target: { kind: 'new', installationId: identity.installationId },
        destination: { kind: 'stored' }, bindings: [] });
    let sampleReads = 0;
    let sample = MachineVitalsSampleV1Schema.parse({ v: 1, sampledAt: 100, intervalMs: 1000,
        cpu: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
        network: { reported: false, reason: 'unavailable' }, memory: { reported: true, totalBytes: 1024,
            availableBytes: 512, usedBytes: 512, pressure: { level: 'calm', source: 'none' } } });
    const deps = createDaemonDeploymentActionDeps({
        resolveRequesterIdentity: async () => requesterIdentity,
        credentials, serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        machineId: 'target', savedSecretOperationContext: operation, readMachineVitals: () => { sampleReads += 1; return sample; },
        runtime: { async acquire() { throw new Error('Preview cannot acquire native custody'); } } });
    // The reviewed bindings child runs the real bindings writer over the same HTTP boundary.
    const bindingsChild = (actionRequestId: string): HostReviewedChildPortV1 => ({ invoke: async request => {
        const applied = await deps.deploymentAction!('deployments.bindings.set', request.input as DeploymentBindingsSetInputV1,
            { runtimeAccountId: 'owner', actionRequestId });
        if ('errorCode' in applied) throw new Error(JSON.stringify(applied));
        return { ok: true, result: applied };
    } });
    phase = 'template_preview';
    const credentialed = createCliActionExecutorFromCredentials({ credentials, ...deps,
        serverId: configuration.activeServerId, serverIdentityId: 'home', serverApiUrl: 'https://home.test',
        pluginActionExecutionOwner: 'current_process', savedSecretOperationContext: operation,
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
    const executedPreview = await credentialed.execute('deployments.templates.instantiate', { ...input, mode: 'preview' },
        { surface: 'cli', runtimeAccountId: 'owner', actionCaller: { kind: 'host' } });
    expect(executedPreview).toMatchObject({ ok: true, result: { kind: 'preview' } });
    if (!executedPreview.ok) throw new Error(executedPreview.errorCode);
    const preview = DeploymentTemplateInstantiateResultV1Schema.parse(executedPreview.result);
    expect.soft(DeploymentTemplateInstantiateResultV1Schema.parse(preview)).toMatchObject({ kind: 'preview', review: { firstRunSetup: true, capacity: [
        { resource: 'memoryBytes', observedBytes: 1024, observedAt: 100, state: 'shortfall' },
        { resource: 'freeDiskBytes', observedBytes: null, observedAt: null, state: 'unknown' },
    ] } });
    expect(sampleReads).toBe(1);
    expect(await credentialed.prepare('deployments.templates.instantiate', { ...input,
        environment: { ...input.environment, controllerMachineId: 'another-machine' } },
        { surface: 'cli', runtimeAccountId: 'owner', actionCaller: { kind: 'host' } }))
        .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'target_mismatch' } });
    // Registry execution owns source admission. Preview does not reread the
    // Account catalog to re-admit the already selected immutable payload.
    expect.soft(registrySourceReads).toBe(1);
    let workflowRequests = 0;
    const setupTarget = { homeId: 'home', machineId: 'target' };
    const targetPlan = createMachineSetupPlanAction({ ...setupTarget,
        installation: { installationId: identity.installationId, privateKey: identity.privateKey }, apiMachine: {
        resolveMachineSetupRuntime: async () => ({ serverId: 'home', machineId: 'target', accountId: 'owner',
            credentials, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
            isCustodyCurrent: async () => true }),
        getMachineSetupDesiredSnapshot: () => getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
            compareAndSwap: async () => { mutationRequests += 1; throw new Error('Review cannot write Machine metadata'); },
        }),
    }, appPreparation: {
        prepareDeploymentTemplateInstantiation: deps.prepareDeploymentTemplateInstantiation,
        deploymentAction: deps.deploymentAction,
        readArtifact: deps.readSetupAppArtifact,
    } });
    const setup = createCombinedMachineSetupActionDeps({
        // A routing host has no target P45 preparer; only its target Plan does.
        readDeps: createUnavailableActionTransportDeps,
        // App-root review rechecks the target Plan against persisted Machine state.
        targetPlan,
        readHostFacts: async () => ({ machines: [{ machineId: 'routing-host', online: true }, { machineId: 'target', online: true }] }),
        orchestrationDirectory: '/setup-review',
        startCombined: async () => { workflowRequests += 1; throw new Error('Review cannot start a Workflow'); },
        waitForRun: async () => { workflowRequests += 1; throw new Error('Review cannot wait for a Workflow'); },
        readInvocations: async () => { workflowRequests += 1; throw new Error('Review cannot read child results'); },
    });
    const plannedSetup = MachineSetupPlanResultV1Schema.parse(await targetPlan({ input: { ...setupTarget, mode: 'effects',
        sources: [{ kind: 'direct', setup: {} }, setupPreset] }, context: { runtimeAccountId: 'owner' } }));
    const setupInput = MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'routing-host',
        targets: [machineSetupApplyTargetFromPlanV1(setupTarget, plannedSetup)] });
    phase = 'setup_review';
    expect(await setup.prepareMachineSetupApply!({ input: setupInput, context: { runtimeAccountId: 'owner' } }))
        .toMatchObject({ preview: { appReviews: [{ targetIndex: 0, homeId: 'home', machineId: 'target', sourceIndex: 1,
            itemIndex: 0, actionId: 'deployments.templates.instantiate', review: {
                firstRunSetup: true,
                creationDefaults: { values: { retainPreviousDeployments: 0 }, sources: { retainPreviousDeployments: 'project' } },
                capacity: [{ resource: 'memoryBytes', observedBytes: 1024, state: 'shortfall' },
                    { resource: 'freeDiskBytes', observedBytes: null, state: 'unknown' }],
            } }] } });
    expect(sampleReads).toBe(3);
    expect(workflowRequests).toBe(0);
    expect(mutationRequests).toBe(0);
    expect(proposed).toHaveLength(0);
    const approvalDeps = createDaemonDeploymentActionDeps({
        resolveRequesterIdentity: async () => requesterIdentity,
        credentials, serverId: 'srv_home', serverHttpBaseUrl: 'https://home.test',
        machineId: 'target', savedSecretOperationContext: operation, readMachineVitals: () => { sampleReads += 1; return sample; },
        runtime: { async acquire() { throw new Error('Preview cannot acquire native custody'); } } });
    // The confirming person approves these exact observed facts, including the
    // Project defaults owner's revision even when its effective value is equal.
    for (const path of ['prepared', 'durableAsk'] as const) for (const changed of ['capacity', 'defaultsRevision', 'observationTime'] as const) {
        defaultsRevision = 1;
        sample = { ...sample, sampledAt: 100, memory: { reported: true, totalBytes: 1024, availableBytes: 512,
            usedBytes: 512, pressure: { level: 'calm', source: 'none' } } };
        const mutationsBefore = mutationRequests;
        let stored: ApprovalRequestV2 | undefined;
        // Approval persistence is the external boundary; the installed registry,
        // defaults, preparation and replay owners remain real on both paths.
        const approvalStorage = {
            approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(structuredClone(request)); return { artifactId: 'review' }; },
            approvalsGet: async () => stored ?? null,
            approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true as const }; },
            isApprovalExecutionOriginCurrent: async () => true,
        } satisfies Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate' | 'isApprovalExecutionOriginCurrent'>;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...approvalDeps, ...approvalStorage });
        phase = `approval_prepare:${path}:${changed}`;
        const prepared = await executor.prepare('deployments.templates.instantiate', input, {
            surface: path === 'prepared' ? 'ui' : 'cli', authority: path === 'prepared' ? 'present_user' : 'account_automation',
            actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner',
            actionRequestId: `review-${path}-${changed}`, executionRunTargetMachineId: 'target',
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        if (path === 'prepared') {
            expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'ready' });
            if (prepared.kind !== 'ready') throw new Error('Expected reviewed template invocation');
        } else {
            const open = ApprovalRequestV2Schema.parse(stored);
            expect(open.preview).toMatchObject({ deploymentReview: { firstRunSetup: true,
                capacity: [{ resource: 'memoryBytes', observedBytes: 1024 },
                    { resource: 'freeDiskBytes', observedBytes: null }],
                creationDefaultsBasis: { projectDefaultsRevision: 1 } } });
            const approved = ApprovalRequestV2Schema.parse({ ...open, status: 'approved', updatedAtMs: open.updatedAtMs + 1,
                decision: { kind: 'approve', authority: 'present_user', decidedAtMs: open.updatedAtMs + 1 } });
            expect(decideApprovalRequestTransition(open, approved)).toMatchObject({ ok: true });
            stored = approved;
        }
        if (changed === 'capacity') sample = { ...sample, memory: { reported: false, reason: 'unavailable' } };
        else if (changed === 'defaultsRevision') defaultsRevision = 2;
        else sample = { ...sample, sampledAt: 200 };
        phase = `approval_apply:${path}:${changed}`;
        const result = path === 'prepared' && prepared.kind === 'ready' ? await prepared.invocation.run()
            : await executor.replayApprovedApprovalRequest({ artifactId: 'review', callerAuthority: 'present_user',
                currentAccount: { accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home',
                    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) } });
        if (path === 'prepared' || changed === 'observationTime') {
            // A finite prepared invocation consumes its admitted facts. Durable
            // replay admits again; unchanged capacity still reaches the write.
            expect.soft(mutationRequests, JSON.stringify(result)).toBe(mutationsBefore + 1);
        } else {
            expect.soft(stored?.execution).toMatchObject({ ok: false, errorCode: 'approval_stale' });
            expect.soft(mutationRequests).toBe(mutationsBefore);
        }
    }
    defaultsRevision = 1;
    const mutationsAfterApplyControls = mutationRequests;
    // Changing the external catalog cannot reuse the previously admitted app facts.
    const catalogFetch = vi.mocked(globalThis.fetch);
    catalogFetch.mockResolvedValueOnce(new Response(JSON.stringify({ schemaVersion: 1, apps: [] }), { status: 200 }));
    phase = 'setup_changed_catalog';
    expect(await setup.prepareMachineSetupApply!({ input: setupInput, context: { runtimeAccountId: 'owner' } }))
        .toMatchObject({ ok: false });
    expect(workflowRequests).toBe(0);
    expect(mutationRequests).toBe(mutationsAfterApplyControls);
    expect(proposed).toHaveLength(0);
    expect(DeploymentTemplateInstantiateResultV1Schema.parse(preview)).toMatchObject({ kind: 'preview', review: {
        creationDefaults: { values: { retainPreviousDeployments: 0 }, sources: { retainPreviousDeployments: 'project', controllerMachineId: 'explicit' } },
    } });
    expect(proposed).toHaveLength(0);
    if (!('kind' in preview) || preview.kind !== 'preview') throw new Error('Expected template review');
    sample = { ...sample, memory: { reported: false, reason: 'unavailable' } };
    // The semantic host rechecks after the generic owner's final preparation,
    // before entropy or Artifact writes. Ordinary unreviewed direct execution
    // below still uses its own freshly admitted facts.
    phase = 'semantic_review_currentness';
    expect(await templates.instantiate(input, { runtimeAccountId: 'owner' }, preview.review))
        .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
    expect(proposed).toHaveLength(0);
    phase = 'account_content_write';
    await runWithServerHttpBaseUrl('https://home.test', () => templates.instantiate(input,
        { runtimeAccountId: 'owner', hostReviewedChild: unreachedReviewedChild }));
    expect(proposed).toHaveLength(1);
    expect(DeploymentEnvironmentContentV1Schema.parse(proposed[0]).retainPreviousDeployments).toBe(0);
    expect(DeploymentEnvironmentContentV1Schema.parse(proposed[0]).ownServer).toEqual({
        rollout: 'recreate', autoRestorePreviousRelease: true, backupBeforeMigration: true, migrationFailurePolicy: 'ask', serviceExports: [],
    });
    // A template may add only metadata to an existing valid Compose definition.
    // The definition sub-revision must describe the output, not the invocation.
    current = createDeploymentEnvironmentDetailV1();
    current.environment.projectSourceId = 'project';
    current.environment.controllerMachineId = 'target';
    current.content = DeploymentEnvironmentContentV1Schema.parse(proposed[0]);
    const runtimeTargetLinkId = current.environment.runtimeTargetLinkId;
    const link = current.targetLinks.find(item => item.targetLink.id === runtimeTargetLinkId)!.targetLink;
    link.machines = ['target'];
    link.members = [{ machineId: 'target', installationId: identity.installationId, state: 'active' }];
    const incumbent = current.content.definition;
    if (incumbent.kind !== 'stored') throw new Error('Expected prepared stored definition');
    for (const changed of [false, true]) {
        phase = `existing_definition:${changed}`;
        // A new version with the same Compose changes metadata only.
        catalog.apps[0].app = DeploymentTemplateV1Schema.parse({ ...app, title: 'App, next version', compose: changed
            ? { document: 'services:\n  worker:\n    image: busybox:1\n', profiles: [], services: [] } : app.compose });
        const selectedAgain = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
            sourceId: 'apps', kind: 'app', itemId: 'app' })).item;
        if (selectedAgain.payload.kind !== 'app') throw new Error('Expected app producer output');
        await templates.instantiate(DeploymentTemplateInstantiateInputV1Schema.parse({ ...input,
            templateRef: { ...input.templateRef, version: selectedAgain.summary.version!, ref: selectedAgain.payload.ref },
            environment: { kind: 'existing', environmentId: current.environment.id, expectedRevision: current.environment.revision },
            target: { kind: 'existing', targetLinkId: link.id, expectedRevision: link.revision, installationId: identity.installationId },
            destination: { kind: 'stored', contentRevision: incumbent.contentRevision, composeDigest: incumbent.composeDigest },
        }), { runtimeAccountId: 'owner', hostReviewedChild: unreachedReviewedChild });
        expect(proposed).toHaveLength(changed ? 3 : 2);
        expect(DeploymentEnvironmentContentV1Schema.parse(proposed.at(-1)).definition)
            .toMatchObject({ kind: 'stored', contentRevision: incumbent.contentRevision + (changed ? 1 : 0) });
    }
    // Continue through the installed factory and HTTP boundary for a Team Source.
    // All regenerated content, including target and binding/template rewrites,
    // must retain the Source principal rather than the individual author.
    projectOwner = { kind: 'team', teamId: 'template-team' };
    catalog.apps[0].app = app;
    const originalGet = vi.mocked(axios.get).getMockImplementation()!;
    const originalRequest = vi.mocked(axios.request).getMockImplementation()!;
    const documents = new Map<string, Record<string, unknown>>();
    const grants = new Map<string, unknown>();
    const createdIds = new Set<string>();
    let afterContentCreate: (() => void) | undefined;
    let storageMutations = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const row = documents.get(decodeURIComponent(new URL(url).pathname.split('/').at(-1)!));
        return row ? { status: 200, data: row } : originalGet(url, config);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, value) => {
        expect(url).toBe('https://home.test/v1/artifacts');
        const mutation = readCarrierMutation(value);
        const id = String(mutation.id);
        createdIds.add(id);
        documents.set(id, { ...mutation, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        afterContentCreate?.();
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
    });
    vi.spyOn(axios, 'put').mockImplementation(async (url, value) => {
        const mutation = readCarrierMutation(value);
        const artifactId = String(mutation.artifactId);
        expect(url).toBe(`https://home.test/v1/artifacts/${artifactId}/access/grants`);
        grants.set(artifactId, { principal: mutation.principal, accessLevel: mutation.accessLevel });
        return { status: 200, data: { artifactId, ownerAccountId: 'owner', access: 'owner', changed: true,
            grants: [{ principal: mutation.principal, accessLevel: mutation.accessLevel, createdByAccountId: 'owner',
                createdAt: 1, display: { name: null } }] } };
    });
    for (const kind of ['create', 'existing'] as const) {
        const sourceReadsBefore = registrySourceReads;
        // An unrelated Project edit after the first admitted content write
        // cannot retire the finite install or its reviewed Team audience.
        afterContentCreate = () => { afterContentCreate = undefined; sourceRevision++; };
        const deployerPrincipals = [{ kind: 'account' as const, accountId: 'teammate' },
            { kind: 'group' as const, teamId: 'team', groupId: 'deployers' }];
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment.projectSourceId = 'project';
        environment.environment.owner = projectOwner;
        environment.environment.controllerMachineId = 'target';
        environment.environment.buildMachineId = 'target';
        const { template: _previousTemplate, ...baseContent } = DeploymentEnvironmentContentV1Schema.parse(proposed[0]);
        // Applying another template must retain the database already running in the definition.
        environment.content = kind === 'create' ? DeploymentEnvironmentContentV1Schema.parse(proposed[0])
            : DeploymentEnvironmentContentV1Schema.parse({ ...baseContent,
                template: { templateRef: { ...input.templateRef, itemId: 'postgres' }, services: ['postgres'],
                    definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
                    data: { engine: 'postgres', service: 'postgres', port: 5432 } },
                definition: await normalizeStoredComposeDefinitionInput({
                    from: 'compose', document: 'services:\n  postgres:\n    image: postgres:17\n', profiles: [], services: ['postgres'],
                }) });
        const link = environment.targetLinks[0]!;
        link.targetLink.machines = ['target'];
        link.targetLink.members = [{ machineId: 'target', installationId: identity.installationId, state: 'active' }];
        documents.set(environment.environment.contentArtifactId, { id: environment.environment.contentArtifactId, ownerAccountId: 'owner', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Template' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(environment.content) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        environment.targetLinks = [];
        delete environment.environment.runtimeTargetLinkId;
        let bindingWrites = 0;
        let templateWrites = 0;
        let receivedCreatePolicy: ReturnType<typeof DeploymentEnvironmentCreateInputV1Schema.parse> | undefined;
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = new URL(request.url!).pathname;
            if (path.endsWith('/secret-launch-admission')) return { status: 200, data: { ok: true, grants: [],
                bindingPreparation: { runtimeInstallations: [{ machineId: 'target', installationId: identity.installationId,
                    mlDsa65PublicKey: readInstallationMlDsa65PublicKey(identity), xWingPublicKey: await readInstallationXWingPublicKey(identity) }], buildInstallation: { machineId: 'target', installationId: identity.installationId,
                    mlDsa65PublicKey: readInstallationMlDsa65PublicKey(identity), xWingPublicKey: await readInstallationXWingPublicKey(identity) } } } };
            if (request.method === 'GET' && path.includes('/v1/deployments/environments/')) return { status: 200,
                data: { ok: true, environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink) } };
            if (request.method === 'GET') return originalRequest(request);
            storageMutations++;
            const body = readCarrierMutation(request.data);
            if (path === '/v1/deployments/environments') {
                receivedCreatePolicy = DeploymentEnvironmentCreateInputV1Schema.parse(body);
            }
            if (path.endsWith('/targets')) {
                link.targetLink.contentArtifactId = String(body.contentArtifactId);
                environment.targetLinks = [link];
                environment.environment.runtimeTargetLinkId = link.targetLink.id;
                environment.environment.revision++;
                return { status: 200, data: DeploymentTargetLinkResultV1Schema.parse({ ok: true, environmentId: environment.environment.id,
                    targetLinkId: link.targetLink.id, targetLinkRevision: link.targetLink.revision,
                    revision: environment.environment.revision }) };
            }
            if (!grants.has(String(body.contentArtifactId))) return { status: 400,
                data: { ok: false, error: 'deployment_content_unavailable' } };
            environment.environment.contentArtifactId = String(body.contentArtifactId);
            environment.environment.contentHeaderVersion = Number(body.contentHeaderVersion);
            environment.environment.contentBodyVersion = Number(body.contentBodyVersion);
            environment.environment.revision++;
            if (path === '/v1/deployments/environments') {
                const policy = DeploymentEnvironmentCreateInputV1Schema.parse(body);
                environment.environment.id = link.targetLink.environmentId = String(policy.preparedEnvironmentId);
                environment.environment.deployerMode = policy.deployerMode;
                environment.environment.deployerPrincipals = policy.deployerPrincipals;
            }
            if (body.firstTargetLink) {
                const first = readCarrierMutation(body.firstTargetLink);
                if (!grants.has(String(first.contentArtifactId))) return { status: 400,
                    data: { ok: false, error: 'deployment_content_unavailable' } };
                link.targetLink.contentArtifactId = String(first.contentArtifactId);
                environment.targetLinks = [link];
                environment.environment.runtimeTargetLinkId = link.targetLink.id;
            }
            if (path.endsWith('/bindings')) bindingWrites++;
            if (path.endsWith('/template')) templateWrites++;
            return { status: 200, data: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision } };
        });
        const definition = environment.content.definition;
        if (definition.kind !== 'stored') throw new Error('Expected stored template fixture');
        phase = `team_content_apply:${kind}`;
        if (input.environment.kind !== 'create') throw new Error('Expected the authored creation fixture');
        const result = await deps.deploymentTemplateInstantiate({ ...input,
            environment: kind === 'create' ? { ...input.environment, deployerMode: 'chosen', deployerPrincipals }
                : { kind: 'existing', environmentId: environment.environment.id,
                expectedRevision: environment.environment.revision },
            destination: kind === 'create' ? input.destination : { kind: 'stored', contentRevision: definition.contentRevision,
                composeDigest: definition.composeDigest } }, { runtimeAccountId: 'owner', actionRequestId: `template-${kind}`,
                hostReviewedChild: bindingsChild(`template-${kind}-bindings`) });
        const failurePhase = 'kind' in result && result.kind === 'partial'
            ? `template ${kind}: ${result.phase}/${result.errorCode}` : undefined;
        // The real HTTP create must retain the reviewed authority operands,
        // even when an independent Artifact-admission check refuses apply.
        if (kind === 'create') expect(receivedCreatePolicy).toMatchObject({ deployerMode: 'chosen', deployerPrincipals });
        expect(result, failurePhase).toMatchObject({ kind: 'applied', environmentId: environment.environment.id });
        if (kind === 'create') expect(environment.environment).toMatchObject({ deployerMode: 'chosen', deployerPrincipals });
        expect(bindingWrites).toBe(1);
        expect(templateWrites).toBe(kind === 'existing' ? 1 : 0);
        if (kind === 'existing') {
            const opened = await runWithServerHttpBaseUrl('https://home.test', () => createAccountArtifactStore({ credentials,
                // This HTTP fixture authors plain Account artifacts above.
                getAccountEncryptionMode: async () => 'plain' })
                .read(environment.environment.contentArtifactId));
            const stored = DeploymentEnvironmentContentV1Schema.parse(parseInlineBody(opened));
            expect(stored.template?.data).toEqual([{ engine: 'postgres', service: 'postgres', port: 5432 }]);
            expect(stored.definition.kind === 'stored' && stored.definition.services).toEqual(['postgres', 'web']);
        }
        expect.soft(registrySourceReads - sourceReadsBefore).toBe(1);
    }
    expect(createdIds.size).toBe(7);
    for (const id of createdIds) expect(grants.get(id)).toEqual({ principal: projectOwner, accessLevel: 'admin' });
    // A finite install retains the Project audience and Manage authority from
    // admission, even if either changes after its first content write.
    for (const change of ['owner', 'manage'] as const) {
        projectOwner = { kind: 'team', teamId: 'template-team' };
        sourceRevision = 2;
        canManageSource = true;
        const grantsBefore = grants.size;
        const mutationsBefore = storageMutations;
        const sourceReadsBefore = registrySourceReads;
        const admittedOwner = projectOwner;
        afterContentCreate = () => {
            afterContentCreate = undefined;
            if (change === 'owner') projectOwner = { kind: 'team', teamId: 'other-team' };
            else canManageSource = false;
        };
        phase = `writer_currentness:${change}`;
        const result = await deps.deploymentTemplateInstantiate(input, {
            runtimeAccountId: 'owner', actionRequestId: `template-stale-${change}`,
            hostReviewedChild: bindingsChild(`template-stale-${change}-bindings`),
        });
        expect(result).toMatchObject({ kind: 'applied' });
        expect(registrySourceReads - sourceReadsBefore).toBe(1);
        expect(grants.size).toBe(grantsBefore + 3);
        for (const grant of [...grants.values()].slice(grantsBefore)) expect(grant).toEqual({ principal: admittedOwner, accessLevel: 'admin' });
        expect(storageMutations).toBe(mutationsBefore + 2);
    }
});

it('exposes a read-only template preview and one reviewed apply through the installed Action composition', async () => {
    const spec = listActionSpecsForSurface('agent').find(row => String(row.id) === 'deployments.templates.instantiate');
    expect(spec, 'Template instantiation must enter the canonical Action executor').toBeDefined();
    if (!spec) return;
    expect(spec.executionPlacement).toBe('machine');
    expect(spec.serverTransport).toBeUndefined();
    const input = { mode: 'preview', serverId: 'home', machineId: 'target', projectSourceId: 'source',
        templateRef: { sourceId: 'builtin:apps', itemId: 'app', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
        target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [] };
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input, context: { surface: 'agent' } }).required).toBe(false);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input: { ...input, mode: 'apply' },
        context: { surface: 'agent' } }).required).toBe(true);
    const requesterIdentity = selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'home',
        hostAccountAutomation: { accountId: 'owner', custodianAccountId: 'owner', machineId: 'target', installationId: 'installed' } });
    const deps = createDaemonDeploymentActionDeps({
        resolveRequesterIdentity: async () => requesterIdentity,
        credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'target',
        runtime: { async acquire() { throw new Error('Preview cannot acquire native mutation custody'); } } });
    expect(typeof Reflect.get(deps, 'deploymentTemplateInstantiate')).toBe('function');
    // This installed deployment composition does not mount unrelated Action domains.
    const result = await createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps }).execute(spec.id, {
        ...input, environment: { ...input.environment, controllerMachineId: 'foreign' } }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_mismatch' });
});

it('keeps reserved template provenance behind its sole writer at the opened-content boundary', async () => {
    const current = createDeploymentEnvironmentDetailV1();
    const candidate = DeploymentEnvironmentContentV1Schema.parse({ ...current.content, template: {
        templateRef: { sourceId: 'builtin:apps', itemId: 'app', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, services: ['app'],
    } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        const candidateRead = url.endsWith('/candidate');
        return { status: 200, data: { id: candidateRead ? 'candidate' : current.environment.contentArtifactId,
            ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(candidateRead ? candidate : current.content) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true,
        environment: current.environment, targetLinks: current.targetLinks.map(item => item.targetLink) } });
    const prepare = createPrepareEnvironmentContentForHost({ credentials: { token: 'fixture', encryption: null },
        serverHttpBaseUrl: 'https://home.test', resolveRequestHeaders: async () => ({ Authorization: 'Bearer fixture' }) });
    expect(await prepare({ actionId: 'deployments.environments.update', input: { serverId: 'home',
        environmentId: current.environment.id, expectedRevision: current.environment.revision,
        contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 }, context: {} }))
        .toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
});

it('reattaches the exact copied PostgreSQL service without rewriting or deploying the definition', async () => {
    const source = createDeploymentEnvironmentDetailV1();
    const copy = createDeploymentEnvironmentDetailV1();
    source.environment.id = 'original';
    copy.environment.id = 'copied';
    copy.environment.controllerMachineId = 'target';
    const definition = await normalizeStoredComposeDefinitionInput({ from: 'compose',
        document: 'services:\n  web:\n    image: nginx:1\n  db:\n    image: postgres:17\n  unrelated:\n    image: postgres:17\n',
        profiles: [], services: ['web', 'db', 'unrelated'] });
    const templateRef = { sourceId: 'registry', itemId: 'postgresql', version: '17', ref: { kind: 'version' as const, version: '17' } };
    const data = { engine: 'postgres' as const, service: 'db', logicalBackup: { adapter: 'postgres-v1' as const } };
    source.content = DeploymentEnvironmentContentV1Schema.parse({ ...source.content, definition, template: {
        templateRef, definition: { kind: 'stored', composeDigest: definition.composeDigest, contentRevision: definition.contentRevision },
        services: ['db', 'unrelated'], data: [data, { ...data, service: 'unrelated' }],
    } });
    copy.content = DeploymentEnvironmentContentV1Schema.parse({ ...copy.content, definition });
    const link = copy.targetLinks[0]!.targetLink;
    link.environmentId = copy.environment.id;
    link.machines = ['target'];
    // A copy that was never deployed: its member joins with the first deploy.
    link.members = [{ machineId: 'target', installationId: 'installed', state: 'joining' }];
    copy.environment.runtimeTargetLinkId = link.id;
    const candidates: unknown[] = [];
    const updates: unknown[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = request.url ? new URL(request.url).pathname : '';
        if (request.method === 'GET' && path === `/v1/projects/sources/${copy.environment.projectSourceId}`) {
            return { status: 200, data: { ok: true, canManage: true, source: { id: copy.environment.projectSourceId,
                revision: 1, name: 'Project', createdByAccountId: 'owner', audience: [] } } };
        }
        if (request.method === 'POST' && path === '/v1/deployments/environments/copied/template') {
            updates.push(request.data);
            return { status: 200, data: { ok: true, environmentId: 'copied', revision: copy.environment.revision + 1 } };
        }
        throw new Error(`Unexpected request ${request.method} ${path}`);
    });
    const templates = createDeploymentTemplateInstantiationForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', machineId: 'target', serverHttpBaseUrl: 'https://home.test', readInstallation: async () => 'installed',
        assertCurrent: async () => {}, headers: async () => ({}),
        readEnvironment: async ({ environmentId }) => environmentId === source.environment.id ? source : copy,
        readCreationDefaultInputs: async () => { throw new Error('Already created'); },
        storage: async () => { throw new Error('Use the template CAS'); },
        createContent: async (content, _kind, _context, _authority, slot) => {
            expect(slot).toBe('templateMetadata');
            candidates.push(content);
            return { contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
        },
    });
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'preview', serverId: 'home', machineId: 'target',
        projectSourceId: copy.environment.projectSourceId, templateRef,
        environment: { kind: 'existing', environmentId: copy.environment.id, expectedRevision: copy.environment.revision },
        target: { kind: 'existing', targetLinkId: link.id, expectedRevision: link.revision, installationId: 'installed' },
        destination: { kind: 'copiedDefinition', source: { environmentId: source.environment.id, expectedRevision: source.environment.revision }, services: ['db'] },
        bindings: [],
    });
    const context = { runtimeAccountId: 'owner', hostReviewedChild: unreachedReviewedChild };
    const preview = await templates.instantiate(input, context);
    expect(preview).toMatchObject({ kind: 'preview', review: { services: ['db'], reattach: input.destination } });
    expect(candidates).toEqual([]);
    expect(updates).toEqual([]);
    const prepared = await templates.prepare({ ...input, mode: 'apply' }, context);
    expect(prepared).toMatchObject({ hostReviewedChildren: { children: [] } });
    expect(candidates).toEqual([]);
    if (!('hostReviewedChildren' in prepared)) throw new Error('Template preparation did not produce an admitted parent');
    await expect(prepared.hostReviewedChildren.executeAdmittedAction!({ context, actionId: 'deployments.templates.instantiate',
        input, execute: async () => { throw new Error('Use the admitted template effect'); } })).resolves.toMatchObject({
        ok: true, result: { kind: 'reattached', environmentId: 'copied', revision: copy.environment.revision + 1, targetLinkId: link.id },
    });
    expect(candidates).toEqual([{ ...copy.content, template: { templateRef, definition: source.content.template!.definition,
        services: ['db'], data: [data] } }]);
    expect(updates).toEqual([expect.objectContaining({ environmentId: 'copied', expectedRevision: copy.environment.revision })]);
    source.environment.revision++;
    await expect(templates.instantiate(input, context)).resolves.toMatchObject({ ok: false, errorCode: 'source_changed' });
    await expect(templates.prepare({ ...input, mode: 'apply' }, context)).resolves.toMatchObject({ ok: false, errorCode: 'source_changed' });
    expect(updates).toHaveLength(1);
});

it('returns runtimeTargetLinkId from instantiateCreate and preserves source_machine_access_missing diagnostics on machine refusal', async () => {
    const identity = await readOrCreateInstallationIdentity();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const descriptor = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'App', compose: {
        document: 'services:\n  web:\n    image: nginx:1\n', profiles: [], services: ['web'] },
        variables: [], generatedSecrets: [], domains: [], volumes: [] });
    const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
        url: 'https://apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const catalog = { schemaVersion: 1, apps: [{ itemId: 'app', app: descriptor }] };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
        getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
        getText: async () => { throw new Error('No text fetch'); }, getBytes: async () => { throw new Error('No binary fetch'); },
    } });
    const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
        sourceId: source.id, kind: 'app', itemId: 'app' })).item;
    if (selected.payload.kind !== 'app') throw new Error('Expected App');
    const { origin: _origin, removable: _removable, ...sourceRow } = source;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(catalog));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200,
            data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                key, revision: 1, content: key === 'registry-sources' ? { t: 'plain', v: { key,
                    value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null,
            })) }) };
        throw new Error(`Unexpected GET ${url}`);
    });
    const current = createDeploymentEnvironmentDetailV1();
    const link = current.targetLinks[0]!.targetLink;
    current.environment.projectSourceId = 'project';
    current.environment.runtimeTargetLinkId = link.id;
    link.machines = ['target'];
    link.members = [{ machineId: 'target', installationId: identity.installationId, state: 'active' }];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = request.url ? new URL(request.url).pathname : '';
        if (request.method === 'GET' && path === '/v1/projects/sources/project') return { status: 200, data: { ok: true, canManage: true,
            source: { id: 'project', revision: 1, name: 'Project', owner: { kind: 'account', accountId: 'owner' }, createdByAccountId: 'owner', audience: [] } } };
        throw new Error(`Unexpected request ${request.method} ${path}`);
    });
    const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
            scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
    let refusePlacement = false;
    const diagnostic = { reason: 'source_machine_access_missing' as const, requiredFact: 'source_machine_use' as const,
        remedy: 'share_machine_with_source_owner' as const };
    const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
        readInstallation: async () => identity.installationId, serverHttpBaseUrl: 'https://home.test',
        savedSecretOperationContext: operation, assertCurrent: async () => {}, headers: async () => ({ Authorization: `Bearer ${token}` }),
        readEnvironment: async () => current, readCreationDefaultInputs: async () => ({}),
        createContent: async () => ({ contentArtifactId: 'content-1', contentHeaderVersion: 1, contentBodyVersion: 1 }),
        storage: async () => refusePlacement
            ? { ok: false as const, error: 'machine_unavailable' as const, role: 'controller' as const,
                machineIds: ['target'], nextActions: ['chooseAnother' as const], diagnostic, effectAttempted: false as const }
            : { ok: true as const, environmentId: current.environment.id, revision: current.environment.revision,
                projectSourceId: 'project', runtimeTargetLinkId: link.id },
    });
    const createInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'project',
        name: 'App', requestKey: 'catalog-create-runtime-link', mode: 'apply', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target',
        firstTargetLink: { machines: [{ machineId: 'target', installationId: identity.installationId }] },
        definition: { from: 'catalogApp', templateRef: { sourceId: source.id, itemId: 'app',
            version: selected.summary.version!, ref: selected.payload.ref } }, bindings: [] });
    const bindingsChild: HostReviewedChildPortV1 = { invoke: async () => ({ ok: true, result: { ok: true,
        environmentId: current.environment.id, revision: current.environment.revision + 1 } }) };

    const created = await templates.instantiateCreate(createInput, {
        runtimeAccountId: 'owner', actionRequestId: 'create-ok', hostReviewedChild: bindingsChild,
    });
    expect(created).toMatchObject({ ok: true, environmentId: current.environment.id,
        projectSourceId: 'project', runtimeTargetLinkId: link.id });

    refusePlacement = true;
    const refused = await templates.instantiateCreate(createInput, {
        runtimeAccountId: 'owner', actionRequestId: 'create-refused', hostReviewedChild: bindingsChild,
    });
    expect(refused).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'machine_unavailable',
        details: { diagnostic, remedy: expect.stringMatching(/share the machine with the team/i) } });
    expect('details' in refused && refused.details && typeof refused.details === 'object' && 'kind' in refused.details).toBe(false);

    // Also verify refuseActionFailure preserves errorCode + details + effectAttempted through bindings.set (child result).
    refusePlacement = false;
    const conflictBindingsChild: HostReviewedChildPortV1 = { invoke: async () => ({ ok: true, result: {
        ok: false as const, errorCode: 'unsupported_action' as const, error: 'unsupported_action' as const,
        effectAttempted: false as const,
        details: { reason: 'deployment_teardown_action', requiredFact: 'deployment_teardown_action', remedy: 'Use the supported teardown action.' },
        failureCause: { phase: 'deployment.bindings.set', errorClass: 'Error' as const, errorCode: 'unsupported_action', httpStatus: 400 },
    } }) };
    const childRefusal = await templates.instantiateCreate(createInput, {
        runtimeAccountId: 'owner', actionRequestId: 'create-child-refusal', hostReviewedChild: conflictBindingsChild,
    });
    expect(childRefusal).toMatchObject({ ok: false, errorCode: 'unsupported_action',
        failureCause: { phase: 'deployment.bindings.set', errorCode: 'unsupported_action' },
        details: { kind: 'partial', phase: 'bindings', errorCode: 'unsupported_action', remedy: 'Use the supported teardown action.' } });
});
