import axios from 'axios';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentTargetLinkActionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentTargetLinkSelectionConflictV1 } from '@happier-dev/protocol/deployments/targetLinkInput';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { WorkflowDefinitionV1Schema, type WorkflowActionFieldBindingV1, type WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { preparePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DeploymentBindingsPatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readWorkflowActionFieldTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { EnvironmentVariableBindingInputV1Schema, EnvironmentVariableBindingV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { requireLiveDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { normalizeGithubWebhookDelivery } from '../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { ScmHostingPullRequestLifecycleV1ProtocolSchema } from '@happier-dev/protocol/scm/pullRequestLifecycleV1';
import { PLUGIN_MANIFEST as neon } from '../../../../packages/plugins/deployment-neon/src/manifest';
import { PLUGIN_MANIFEST as supabase } from '../../../../packages/plugins/deployment-supabase/src/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { readBundledPluginManifestInput } from '@/plugins/projection/registry/builtIn/manifestFile';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { evaluateWorkflowCondition, resolveWorkflowActionFieldBinding } from '@/daemon/workflows/input';
import { readDeploymentTargetV1 } from './targets/deploymentTargetCatalog';
import { resolvePreviewWorkflowForHost, type PreviewLifecycleEventForHost } from './previewWorkflowForHost';
import { readPreviewUnfinishedCreationForHost } from './previewCopyReadinessForHost';
import { readPreviewCloseWorkflowForHost } from './previewCloseWorkflowForHost';
import { preparePreviewDomainForHost, readPreviewDomainForHost } from './previewDomainForHost';
import { DeploymentDomainContentV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { DeploymentBackupRestoreInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { createRegistryHostV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createSavedSecretsCliHttpFixture } from '@/cli/actions/adapters/savedSecretsCliHttpFixture';
import { preparePreviewNativeDataPlacementsForHost } from './templates/previewCreate';
import { prepareDeploymentTemplateInstantiationV1 } from '@happier-dev/deployments';
import { buildCatalogAppTemplateBindings } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { parseNativeComposeSource } from '@/workspaces/projectSetup/nativeComposeSource';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from '@happier-dev/protocol/automations/automationEventV1';

afterEach(() => vi.restoreAllMocks());

async function nativeCatalogFixture() {
    const home = await createSavedSecretsCliHttpFixture();
    const credentials = await home.deps.readCredentialsFn?.();
    if (!credentials) throw new Error('Missing credentials');
    const catalog: unknown = JSON.parse(await readFile(new URL('../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
    const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
        url: 'https://preview-apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
        getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
        getText: async () => { throw new Error('Unexpected catalog text'); }, getBytes: async () => { throw new Error('Unexpected catalog bytes'); },
    } });
    const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registry.execute('registries.items.read', {
        sourceId: source.id, kind: 'app', itemId: 'postgresql' })).item;
    if (selected.payload.kind !== 'app' || !('app' in selected.payload)) throw new Error('Expected PostgreSQL catalog item');
    const templateRef = { sourceId: source.id, itemId: 'postgresql', version: selected.summary.version!, ref: selected.payload.ref };
    const { origin: _origin, removable: _removable, ...sourceRow } = source;
    const originalGet = axios.get.bind(axios);
    // Home metadata and catalog HTTP are boundaries; pinned-template admission remains real.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(catalog));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account-cli-fixture' } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200,
            data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                key, revision: 1, content: key === 'registry-sources'
                    ? { t: 'plain', v: { key, value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null,
            })) }) };
        return originalGet(url, config);
    });
    const destinationBackup = { prefix: 'previews', configuration: { configRevision: 1,
        destinationRef: { pluginId: 'example.storage', localId: 'local' }, occurrenceId: 'selected', config: { path: '/backups' },
        credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }],
        retention: { kind: 'keepEverything' } }, bindings: [] };
    return { home, templateRef, app: selected.payload.app, destinationBackup, placements: (selections: Parameters<typeof preparePreviewNativeDataPlacementsForHost>[0]['selections'],
        existingTemplate: Parameters<typeof preparePreviewNativeDataPlacementsForHost>[0]['existingTemplate']) => home.inHome(() =>
        preparePreviewNativeDataPlacementsForHost({ selections, existingTemplate, context: {} }, { credentials, serverHttpBaseUrl: home.origin })) };
}

const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
const event: PreviewLifecycleEventForHost = { id: '77', number: 12, action: 'opened', headSha: 'b'.repeat(40), headRef: 'feature/preview', baseRef: 'main',
    baseRepository: repository, headRepository: repository, author: { id: '19', login: 'alice', kind: 'human' }, authorAssociation: 'unknown' };
const sourceEnrollment = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: 'automation-1',
    triggerId: 'preview-trigger', triggerRevision: 7, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' });

function githubPreviewDelivery(action: 'opened' | 'synchronize' | 'closed' | 'reopened', headSha = event.headSha) {
    const repo = { id: 501, full_name: 'acme/widgets' };
    const timestamp = '2026-04-04T12:00:00Z';
    const rawBody = new TextEncoder().encode(JSON.stringify({
        action, repository: repo, pull_request: {
            id: 435, number: 87, title: 'Preview change', user: { id: 92, login: 'chris', type: 'User' },
            base: { ref: 'main', repo }, head: { sha: headSha, ref: 'topic/new-preview', repo },
            created_at: timestamp, updated_at: timestamp, closed_at: timestamp,
        },
    }));
    const delivery = normalizeGithubWebhookDelivery({ rawBody, eventType: 'pull_request',
        providerDeliveryId: `delivery-${action}`, receivedAtMs: Date.parse(timestamp) });
    const occurrence = delivery.automationEvents.find(value =>
        value.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle);
    if (!occurrence || !('pullRequest' in occurrence.payload)) throw new Error('Expected GitHub to produce a preview lifecycle occurrence');
    return { occurrenceKey: occurrence.occurrenceId, event: ScmHostingPullRequestLifecycleV1ProtocolSchema.parse(occurrence.payload.pullRequest) };
}

function fixture(manifest: Parameters<typeof normalizePluginManifestV2>[0]) {
    const parsed = normalizePluginManifestV2(manifest);
    const loaded: LoadedPlugin = { pluginId: parsed.id, pluginRootPath: '/plugins/data', manifestPath: '/plugins/data/plugin.json',
        daemonEntryPath: '/plugins/data/daemon.js', devDaemonEntryPath: null,
        sourceSpec: { kind: 'package', locator: parsed.id, trustPolicy: 'local_trusted', installPolicy: 'copy' }, manifest: parsed };
    const projected = projectLoadedPluginContributes({ loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external' });
    const registry = createResolvedContributionRegistry({ ...projected, occurrenceIdsByPluginId: { [parsed.id]: createPluginRuntimeOccurrenceId(parsed.id) } });
    const environment = requireLiveDeploymentEnvironmentForHost(createDeploymentEnvironmentHeaderV1());
    const header = createDeploymentTargetLinkHeaderV1({ id: 'template-database', role: 'data',
        source: { kind: 'plugin', contribution: { pluginId: parsed.id, localId: 'database' } },
        targetKind: parsed.contributes.deploymentTargets![0]!.targetKind, machines: [], members: [] });
    const parentBranchId = parsed.id === neon.id ? 'saved-parent-branch-uuid' : 'project-1';
    const linkedProjectId = parsed.id === neon.id ? 'project-1' : 'root-project-1';
    const provider = DeploymentTargetLinkProviderContentV1Schema.parse({
        credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: parsed.id, localId: 'database' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account: { service: { pluginId: parsed.id, localId: parsed.id === neon.id ? 'neon' : 'supabase' }, accountId: 'selected-account' } } },
        providerIdentity: { providerAccountId: 'org-1', providerResourceId: linkedProjectId, providerEnvironment: parentBranchId },
        providerEnvironment: { kind: 'native', selection: { branchId: parentBranchId } },
        repositoryAccess: { status: 'ready', repository }, preparedNative: { projectName: 'widgets' },
        data: { engine: 'postgresql', version: '16', providerConsole: { url: 'https://console.neon.tech/app/projects/project-1', label: 'Neon' } },
    });
    const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Staging', bindings: [], retainPreviousDeployments: 1,
        definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [], primaryService: 'app' } },
        previewTemplate: { v: 1, enabled: true, forkPreviews: 'off', repository, runtimeTargetLinkId: environment.runtimeTargetLinkId,
            domain: null, bindingBlueprints: [], data: [{ kind: 'managed', ownership: 'happierManaged', dataTargetLinkId: header.id,
                parentBranchRef: { providerProjectId: linkedProjectId, branchId: parentBranchId } }] } });
    const saved = AutomationStoredWorkflowDefinitionV2Schema.parse({ workspace: { directory: '/workspace/widgets' }, executionTarget: { kind: 'session' },
        deploymentPreview: { serverId: environment.serverId, environmentId: environment.id } });
    const detail = { environment, content, targetLinks: [header] };
    let reads = 0;
    return { detail, provider, parsed, registry, input: { templateRef: saved.deploymentPreview!, event, occurrenceKey: 'delivery-1', sourceEnrollment,
        readCurrentPullRequest: async ({ event }: { event: PreviewLifecycleEventForHost }) => event,
        readEnvironment: async () => { reads++; return detail; }, readTargetLink: async () => ({ header, provider }),
        readTargetDeclaration: async (source: Parameters<typeof readDeploymentTargetV1>[0]) => readDeploymentTargetV1(source, registry.deploymentTargets) },
        reads: () => reads };
}

async function bindings(input: Readonly<Record<string, WorkflowActionFieldBindingV1>>, results: Readonly<Record<string, unknown>> = {},
    schema?: unknown) {
    const resolve = (name: string, reference: WorkflowActionFieldBindingV1) => resolveWorkflowActionFieldBinding(reference, {
        inputs: {}, resolveResult: async producer => StrictJsonValueSchema.parse(results[producer.blockId]),
        resolveWorkspace: async () => { throw new Error('Unexpected workspace'); },
    }, undefined, reference.kind === 'text' ? readWorkflowActionFieldTextEncodingV1(schema, name) : undefined);
    return Object.fromEntries(await Promise.all(Object.entries(input).map(async ([name, value]) => [name, await resolve(name, value)])));
}

describe('saved deployment preview Workflow composition', () => {
    it('sets the connection in an exact linked Vercel Preview branch before the owned deploy', async () => {
        const fixtureData = fixture(neon);
        const { detail, input } = fixtureData;
        const runtime = createDeploymentTargetLinkHeaderV1({ id: detail.environment.runtimeTargetLinkId!,
            environmentId: detail.environment.id, role: 'runtime', targetKind: 'vercel',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
            machines: [], members: [] });
        detail.targetLinks.push(runtime);
        const vercel = DeploymentTargetLinkProviderContentV1Schema.parse({ ...fixtureData.provider,
            providerIdentity: { providerAccountId: 'team-one', providerResourceId: 'linked-project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository },
            sourceMethod: 'gitIntegration', preparedNative: { projectName: 'widgets', gitSource: { type: 'github', repoId: '123' } },
        });
        const workflow = await resolvePreviewWorkflowForHost({ ...input,
            readTargetLink: async reference => reference.targetLinkId === runtime.id ? { header: runtime, provider: vercel } : input.readTargetLink(),
        });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        const actions = workflow.definition.blocks.filter(block => block.kind === 'action');
        const link = actions.find(block => block.id === 'preview-runtime-link');
        const deploy = actions.find(block => block.id === 'preview-deploy');
        expect(link).toBeDefined();
        expect(await bindings(link!.input, { 'preview-create': { environmentId: 'child', revision: 1 } })).toMatchObject({
            environmentId: 'child', provider: { providerIdentity: { providerResourceId: 'linked-project' },
                providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: event.headRef } } },
        });
        expect(actions.map(action => action.id)).toEqual([
            'preview-create', 'preview-runtime-link', 'preview-data-0', 'preview-data-link-0',
            'preview-data-bind-0', 'preview-deploy',
        ]);
        expect(await bindings(deploy!.input, { 'preview-create': { environmentId: 'child' },
            'preview-runtime-link': { targetLinkId: 'child-runtime' } })).toMatchObject({ sha: event.headSha, targetLinkId: 'child-runtime' });
        const canDeploy = (providerVariables: { persisted: boolean; failures: { key: string }[] }) =>
            evaluateWorkflowCondition(deploy!.onlyWhen!, { inputs: {}, resolveWorkspace: async () => { throw new Error('Unexpected workspace'); }, resolveResult: async ({ blockId }) =>
                StrictJsonValueSchema.parse(blockId === 'preview-data-0' ? { connectionSave: { status: 'complete' } } : { providerVariables }) });
        await expect(canDeploy({ persisted: true, failures: [] })).resolves.toBe(true);
        await expect(canDeploy({ persisted: true, failures: [{ key: 'DATABASE_URL' }] })).resolves.toBe(false);

        const child = { ...detail.environment, id: 'existing-child', runtimeTargetLinkId: 'child-runtime', revision: 6 };
        const push = { ...event, action: 'synchronize' as const, headSha: 'b'.repeat(40) };
        const resolvePush = (unfinished?: Readonly<Record<string, JsonValue>>) =>
            resolvePreviewWorkflowForHost({ ...input, event: push, readCurrentPullRequest: async () => push,
                readExistingPreview: async () => ({ environment: child, nativeData: unfinished ? 'incomplete' : 'ready', unfinished }),
            });
        const next = await resolvePush();
        if (next.kind !== 'available') throw new Error(next.reason);
        expect(next.definition.blocks).toMatchObject([{ id: 'preview-deploy', input: {
            environmentId: { kind: 'literal', value: child.id }, targetLinkId: { kind: 'literal', value: 'child-runtime' },
            sha: { kind: 'literal', value: push.headSha },
        } }]);
        const connection = { purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime',
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('connection'), resourceRevision: 1 } };
        const retried = await resolvePush({
            'preview-create': { environmentId: child.id, revision: 1 },
            hostedBindings: { environmentId: child.id, serverId: child.serverId, expectedRevision: 3, set: [connection], remove: [] },
        });
        if (retried.kind !== 'available') throw new Error(retried.reason);
        expect(retried.definition.blocks).toMatchObject([
            { id: 'preview-variables', input: { set: { kind: 'literal', value: [connection] } } },
            { id: 'preview-deploy', onlyWhen: { kind: 'all' } },
        ]);
    });

    it('reconciles an empty hosted preview before the first deploy and after a failed cleanup', async () => {
        const { detail, input, provider } = fixture(neon);
        detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...detail.content,
            previewTemplate: { ...detail.content.previewTemplate!, data: [], bindingBlueprints: [] } });
        const runtime = createDeploymentTargetLinkHeaderV1({ id: detail.environment.runtimeTargetLinkId!,
            environmentId: detail.environment.id, role: 'runtime', targetKind: 'vercel',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
            machines: [], members: [] });
        detail.targetLinks.push(runtime);
        const vercel = DeploymentTargetLinkProviderContentV1Schema.parse({ ...provider,
            providerIdentity: { providerAccountId: 'team-one', providerResourceId: 'linked-project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository },
            sourceMethod: 'gitIntegration', preparedNative: { projectName: 'widgets', gitSource: { type: 'github', repoId: '123' } },
        });
        const hostedInput = { ...input, readTargetLink: async () => ({ header: runtime, provider: vercel }) };
        const first = await resolvePreviewWorkflowForHost(hostedInput);
        const child = { ...detail.environment, id: 'existing-child', runtimeTargetLinkId: 'child-runtime', revision: 6 };
        const next = await resolvePreviewWorkflowForHost({ ...hostedInput, readExistingPreview: async () => ({
            environment: child, nativeData: 'incomplete', unfinished: {
                'preview-create': { environmentId: child.id, revision: 1 },
                hostedBindings: { environmentId: child.id, serverId: child.serverId, expectedRevision: 3, set: [], remove: [] },
            },
        }) });
        for (const workflow of [first, next]) {
            if (workflow.kind !== 'available') throw new Error(workflow.reason);
            const sync = workflow.definition.blocks.find(block => block.id === 'preview-variables');
            const deploy = workflow.definition.blocks.find(block => block.id === 'preview-deploy');
            expect(sync).toMatchObject({ kind: 'action', input: { set: { kind: 'literal', value: [] } } });
            if (deploy?.kind !== 'action') throw new Error('Missing hosted deployment');
            const canDeploy = (failures: { key: string }[]) => evaluateWorkflowCondition(deploy.onlyWhen!, {
                inputs: {}, resolveWorkspace: async () => { throw new Error('Unexpected workspace'); },
                resolveResult: async ({ blockId }) => StrictJsonValueSchema.parse(blockId === 'preview-variables'
                    ? { providerVariables: { persisted: true, failures } } : {}),
            });
            await expect(canDeploy([])).resolves.toBe(true);
            await expect(canDeploy([{ key: 'STALE' }])).resolves.toBe(false);
        }
    });

    it('refuses a provider Domain awaiting an assigned hostname as a preview route', () => {
        const domain = DeploymentDomainContentV1Schema.parse({ hostname: null, target: { kind: 'provider' } });

        expect(() => preparePreviewDomainForHost({ domain, pullRequestNumber: 12,
            selection: { domainId: 'template-domain', templateSlug: 'app', hostnamePattern: 'pr-{number}-{template-slug}' },
        })).toThrow(expect.objectContaining({ errorCode: 'target_mismatch' }));
    });
    it('refuses a removed template Domain even when its artifact remains', async () => {
        const domain = { v: 1, id: 'template-domain', environmentId: 'template', targetLinkId: 'template-runtime',
            revision: 1, state: 'active', contentArtifactId: 'domain-content', contentHeaderVersion: 1,
            contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 2, deletedAtMs: 2 };

        await expect(readPreviewDomainForHost({ serverId: 'home', templateEnvironmentId: domain.environmentId,
            pullRequestNumber: 12, selection: { domainId: domain.id, templateSlug: 'app',
                hostnamePattern: 'pr-{number}-{template-slug}' } }, {
            readMetadata: async () => ({ ok: true, environmentId: domain.environmentId, revision: 1, domain }),
            open: async artifactId => ({ artifactId, access: 'owner', encryptionMode: 'plain',
                header: { kind: 'deployment-domain.v1', title: 'Preview' }, revision: { headerVersion: 1, bodyVersion: 1 },
                body: JSON.stringify({ hostname: '*.preview.test', target: { service: 'app', containerPort: 8080 } }) }),
        }, { authority: 'account_automation' })).rejects.toMatchObject({ errorCode: 'deployment_content_unavailable' });
    });
    it.each([undefined, 7])('activates the planned preview Domain after Deploy using the selected fresh runtime Link (retained revision: %s)', async domainRevision => {
        const current = fixture(neon);
        current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
            previewTemplate: { ...current.detail.content.previewTemplate!, data: [],
                domain: { domainId: 'template-domain', templateSlug: 'app', hostnamePattern: 'pr-{number}-{template-slug}' } } });
        const planned = { content: { hostname: 'pr-12-app.preview.test', target: { service: 'app', containerPort: 8080 } },
            url: 'https://pr-12-app.preview.test/' };
        // Template Domain transport is the boundary; Workflow composition and bindings remain real.
        const domainBoundary = { readPreviewDomain: async () => planned };
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input, ...domainBoundary,
            ...(domainRevision === undefined ? {} : { readExistingPreview: async () => ({
                environment: createDeploymentEnvironmentHeaderV1({ id: 'child', runtimeTargetLinkId: 'runtime' }), domainRevision,
            }) }),
        });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        const domain = workflow.definition.blocks.find(block => block.id === 'preview-domain-links');
        expect(domain?.kind).toBe('loop');
        if (domain?.kind !== 'loop') throw new Error('Missing selected Domain continuation');
        expect(workflow.definition.blocks.findIndex(block => block.id === 'preview-deploy'))
            .toBeLessThan(workflow.definition.blocks.findIndex(block => block.id === 'preview-domain-current'));
        const add = domain.body.find(block => block.kind === 'action' && block.actionId === 'deployments.domains.add');
        if (add?.kind !== 'action') throw new Error('Missing ordinary Domain add');
        const resolved = Object.fromEntries(await Promise.all(Object.entries(add.input).map(async ([key, binding]) => [key,
            await resolveWorkflowActionFieldBinding(binding, { inputs: {},
                item: { value: { id: 'runtime', revision: 19 }, index: 1, position: 2, count: 2 },
                resolveResult: async () => ({ environment: { id: 'child', revision: 23, runtimeTargetLinkId: 'runtime' } }),
                resolveWorkspace: async () => { throw new Error('Unexpected workspace'); } })])));
        expect(resolved).toMatchObject({ environmentId: 'child', targetLinkId: 'runtime', expectedRevision: 23,
            expectedTargetLinkRevision: 19, content: planned.content,
            ...(domainRevision === undefined ? {} : { expectedDomainRevision: domainRevision }) });
    });
    it.each(['copy', 'copy-without-release', 'empty', 'missing-backup'] as const)('prepares catalog companion data before the app: %s', async mode => {
        const catalog = await nativeCatalogFixture();
        try {
            const current = fixture(neon);
            const runtime = createDeploymentTargetLinkHeaderV1({ id: current.detail.environment.runtimeTargetLinkId,
                environmentId: current.detail.environment.id, role: 'runtime', targetKind: 'ownServer',
                source: { kind: 'host', id: 'own-server' }, machines: ['machine-a'],
                members: [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }] });
            current.detail.targetLinks.push(runtime);
            current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
                previewTemplate: { ...current.detail.content.previewTemplate!, data: [{ kind: 'template',
                    templateRef: catalog.templateRef, dataExportNames: ['DATABASE_URL'], connectTo: { service: 'app' },
                    ...(mode === 'copy' || mode === 'copy-without-release' ? { destinationBackup: catalog.destinationBackup } : {}),
                    ...(mode === 'empty' ? {} : { copyFrom: { environmentId: 'source', targetLinkId: 'source-runtime',
                        ...(mode === 'copy-without-release' ? {} : { deploymentId: 'source-release' }), snapshotId: 'c'.repeat(64) } }) }] } });
            const workflow = await resolvePreviewWorkflowForHost({ ...current.input,
                readNativeDataPlacements: ({ selections, existingTemplate }) => catalog.placements(selections, existingTemplate) });
            if (mode === 'missing-backup') {
                expect(workflow).toEqual({ kind: 'refused', reason: 'backup_required' });
                return;
            }
            expect(workflow.kind).toBe('available');
            if (workflow.kind !== 'available') throw new Error(workflow.reason);
            const actions = workflow.definition.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action');
            const action = (id: string) => {
                const found = actions.find(block => block.id === id);
                expect(found, `Expected ${id}`).toBeDefined();
                if (!found) throw new Error(`Missing ${id}`);
                return found;
            };
            const results = { 'preview-create': { environmentId: 'main-child', runtimeTargetLinkId: 'app-runtime', revision: 2 },
                'preview-data-create': { environmentId: 'companion', runtimeTargetLinkId: 'data-runtime', revision: 2,
                    previewNativeData: [{ service: 'database', database: 'app' }], previewNativeBindings: [] },
                'preview-data-current': { environment: { revision: 3 } }, 'preview-data-connect-current': { environment: { revision: 2 } } };
            const companion = DeploymentEnvironmentCreateIntentInputV1Schema.parse(await bindings(action('preview-data-create').input, results));
            expect(companion).toMatchObject({ purpose: 'standard', protection: 'nonProduction', previewCompanionOfEnvironmentId: 'main-child',
                preview: { templateEnvironmentId: current.detail.environment.id, pullRequestId: event.id, headSha: event.headSha } });
            expect(await bindings(action('preview-data-companion-provision').input, results))
                .toMatchObject({ environmentId: 'companion', targetLinkId: 'data-runtime', services: ['database'] });
            expect(await bindings(action('preview-data-companion-provision').input, results)).not.toHaveProperty('sha');
            if (mode === 'empty') {
                expect(actions.some(block => block.actionId === 'deployments.backups.restore')).toBe(false);
                for (const id of ['preview-data-connect', 'preview-deploy']) {
                    const condition = action(id).onlyWhen;
                    if (!condition) throw new Error(`${id} must wait for the companion`);
                    for (const state of ['failed', 'succeeded', 'running_unverified']) {
                        const eligible = await evaluateWorkflowCondition(condition, {
                            inputs: {}, resolveResult: async producer => {
                                if (producer.blockId !== 'preview-data-companion-provision') throw new Error('Unexpected producer');
                                return { state };
                            },
                            resolveWorkspace: async () => { throw new Error('Unexpected workspace'); },
                        });
                        expect(eligible, `${id} after ${state}`).toBe(state !== 'failed');
                    }
                }
            } else {
                const restore = await bindings(action('preview-copy-0-prepare').input, results);
                expect(DeploymentBackupRestoreInputV1Schema.parse(restore))
                    .toMatchObject({ environmentId: 'companion', targetLinkId: 'data-runtime', destination: { service: 'database', database: 'app' } });
                if (mode === 'copy-without-release') expect(restore).not.toHaveProperty('deploymentId');
            }
            expect(await bindings(action('preview-data-connect').input, results))
                .toMatchObject({ environmentId: 'main-child', expectedRevision: 2, set: [], remove: [] });
            expect(await bindings(action('preview-deploy').input, results))
                .toMatchObject({ environmentId: 'main-child', targetLinkId: 'app-runtime', sha: event.headSha });
        } finally { await catalog.home.close(); }
    });
    it.each([false, true])('copies the child database before deploying the app (managed selection: %s)', async managed => {
        const catalog = await nativeCatalogFixture();
        try {
            const current = fixture(neon);
            const runtime = createDeploymentTargetLinkHeaderV1({ id: current.detail.environment.runtimeTargetLinkId,
                environmentId: current.detail.environment.id, role: 'runtime', targetKind: 'ownServer',
                source: { kind: 'host', id: 'own-server' }, machines: ['machine-a'],
                members: [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }] });
            current.detail.targetLinks.push(runtime);
            const copyFrom = { environmentId: 'source-database', targetLinkId: 'source-runtime', deploymentId: 'source-release',
                backupOperationId: 'source-backup', snapshotId: 'c'.repeat(64) };
            const selection = { kind: 'template', templateRef: catalog.templateRef, dataExportNames: ['DATABASE_URL'], copyFrom,
                destinationBackup: catalog.destinationBackup };
            const prepared = prepareDeploymentTemplateInstantiationV1({ template: catalog.app, templateRef: catalog.templateRef,
                source: await parseNativeComposeSource(catalog.app.compose.document), bindings: buildCatalogAppTemplateBindings(catalog.app).bindings });
            current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
                template: { ...prepared.template, definition: current.detail.content.definition },
                previewTemplate: { ...current.detail.content.previewTemplate!, data: [selection,
                    ...(managed ? current.detail.content.previewTemplate!.data : [])] } });
            const source = { ...current.detail, environment: { ...current.detail.environment, id: copyFrom.environmentId },
                targetLinks: [{ ...runtime, id: copyFrom.targetLinkId, environmentId: copyFrom.environmentId }] };
            const workflow = await resolvePreviewWorkflowForHost({ ...current.input,
                readNativeDataPlacements: ({ selections, existingTemplate }) => catalog.placements(selections, existingTemplate),
                readEnvironment: async reference => reference.environmentId === copyFrom.environmentId ? source : current.detail });
            expect(workflow.kind).toBe('available');
            if (workflow.kind !== 'available') throw new Error(workflow.reason);
            const actions = workflow.definition.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action');
            if (!managed) expect(actions.map(action => action.actionId)).toEqual(['deployments.environments.create', 'deployments.deploy',
                'deployments.environments.get', 'deployments.backups.restore', 'deployments.backups.restore', 'deployments.deploy']);
            const results = { 'preview-create': { environmentId: 'child', runtimeTargetLinkId: 'child-runtime', revision: 5,
                previewNativeData: [{ service: 'database', database: 'app' }],
                previewDataTargets: [{ targetLinkId: 'child-managed-data', targetLinkRevision: 1 }] },
                'preview-data-current': { environment: { revision: 6 } }, 'preview-copy-0-prepare': { operationId: 'prepared-copy' } };
            const action = (id: string) => actions.find(block => block.id === id)!;
            if (managed) expect(await bindings(action('preview-data-1').input, results))
                .toMatchObject({ environmentId: 'child', targetLinkId: 'child-managed-data', expectedTargetLinkRevision: 1 });
            expect(await bindings(action('preview-data-provision').input, results))
                .toMatchObject({ environmentId: 'child', services: ['database'], sha: event.headSha });
            const prepare = DeploymentBackupRestoreInputV1Schema.parse(await bindings(action('preview-copy-0-prepare').input, results));
            expect(prepare).toMatchObject({ mode: 'prepare', environmentId: 'child', targetLinkId: 'child-runtime', expectedRevision: 6,
                machineId: 'machine-a', installationId: 'installation-a', deploymentId: copyFrom.deploymentId,
                source: { kind: 'repository', backupOperationId: copyFrom.backupOperationId, snapshotId: copyFrom.snapshotId,
                    origin: { environmentId: copyFrom.environmentId, targetLinkId: copyFrom.targetLinkId } },
                destination: { kind: 'database', service: 'database', database: 'app' } });
            expect(DeploymentBackupRestoreInputV1Schema.parse(await bindings(action('preview-copy-0-confirm').input, results)))
                .toEqual({ ...prepare, mode: 'confirm', prepareOperationId: 'prepared-copy' });
            expect(await bindings(action('preview-deploy').input, results)).not.toHaveProperty('services');
        } finally { await catalog.home.close(); }
    });
    it.each(['repository', 'companion'] as const)('copies the data again into the first %s database when the first copy never finished', async placement => {
        const catalog = await nativeCatalogFixture();
        try {
            const current = fixture(neon);
            current.detail.targetLinks.push(createDeploymentTargetLinkHeaderV1({ id: current.detail.environment.runtimeTargetLinkId,
                environmentId: current.detail.environment.id, role: 'runtime', targetKind: 'ownServer',
                source: { kind: 'host', id: 'own-server' }, machines: ['machine-a'],
                members: [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }] }));
            current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
                previewTemplate: { ...current.detail.content.previewTemplate!, data: [{ kind: 'template',
                    templateRef: catalog.templateRef, dataExportNames: ['DATABASE_URL'], connectTo: { service: 'app' },
                    destinationBackup: catalog.destinationBackup, copyFrom: { environmentId: 'source', targetLinkId: 'source-runtime',
                        snapshotId: 'c'.repeat(64) } }] } });
            const database = { service: 'database', database: 'app' };
            const main = { environmentId: 'existing-child', runtimeTargetLinkId: 'existing-runtime', revision: 2,
                ...(placement === 'repository' ? { previewNativeData: [database] } : { previewCompanionRequired: true }) };
            const companion = { environmentId: 'existing-data', runtimeTargetLinkId: 'data-runtime', revision: 2,
                previewNativeData: [database], previewNativeBindings: [] };
            const resolve = (unfinished?: Readonly<Record<string, typeof main>>) => resolvePreviewWorkflowForHost({ ...current.input,
                event: { ...event, action: 'synchronize' },
                readNativeDataPlacements: async () => [{ selectionIndex: 0, placement, ...database }],
                readExistingPreview: async () => ({ environment: createDeploymentEnvironmentHeaderV1({ id: 'existing-child',
                    runtimeTargetLinkId: 'existing-runtime' }), nativeData: 'incomplete' as const,
                    ...(unfinished ? { unfinished } : {}) }) });
            // While the first Run can still finish or be retried, the data is its own.
            expect(await resolve()).toEqual({ kind: 'refused', reason: 'restore_prepare_required' });
            const workflow = await resolve({ 'preview-create': main, ...(placement === 'companion' ? { 'preview-data-create': companion } : {}) });
            expect(workflow, JSON.stringify(workflow)).toMatchObject({ kind: 'available' });
            if (workflow.kind !== 'available') throw new Error(workflow.reason);
            const actions = workflow.definition.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action');
            expect(actions.some(block => block.actionId === 'deployments.environments.create')).toBe(false);
            const results = { 'preview-data-current': { environment: { revision: 6 } }, 'preview-copy-0-prepare': { operationId: 'prepared-copy' },
                'preview-data-connect-current': { environment: { revision: 7 } } };
            const owner = placement === 'repository' ? main : companion;
            expect(await bindings(actions.find(block => block.id === 'preview-copy-0-confirm')!.input, results)).toMatchObject({
                environmentId: owner.environmentId, targetLinkId: owner.runtimeTargetLinkId, destination: { kind: 'database', ...database } });
            expect(await bindings(actions.at(-1)!.input, results)).toMatchObject({ environmentId: 'existing-child',
                targetLinkId: 'existing-runtime', sha: event.headSha });
        } finally { await catalog.home.close(); }
    });
    it.each(['opened', 'synchronize'] as const)('deploys the current child on %s without re-creating its data', async action => {
        const current = fixture(neon);
        const child = createDeploymentEnvironmentHeaderV1({ id: 'existing-child', runtimeTargetLinkId: 'existing-runtime', purpose: 'preview',
            previewTemplateEnvironmentId: current.detail.environment.id, previewRepositoryId: 'repository-1',
            previewPullRequestId: event.id, previewTargetLinkId: current.detail.content.previewTemplate!.runtimeTargetLinkId });
        current.input.readTargetLink = async () => { throw new Error('Existing PR data must be reused'); };
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, action },
            readServingHead: async () => 'a'.repeat(40), readExistingPreview: async () => ({ environment: child }) });
        expect(result.kind).toBe('available');
        if (result.kind !== 'available') throw new Error(result.reason);
        expect(result.definition.blocks).toHaveLength(1);
        const deploy = result.definition.blocks[0];
        if (deploy?.kind !== 'action') throw new Error('Expected the ordinary Deploy Action');
        expect(deploy.actionId).toBe('deployments.deploy');
        expect(await bindings(deploy.input)).toMatchObject({ environmentId: 'existing-child', targetLinkId: 'existing-runtime', sha: event.headSha, whenBusy: 'supersede' });
    });

    it('gives an existing preview the changed secrets and references of its template, but keeps its own database connection', async () => {
        const current = fixture(neon);
        const child = createDeploymentEnvironmentHeaderV1({ id: 'existing-child', runtimeTargetLinkId: 'existing-runtime', purpose: 'preview',
            previewTemplateEnvironmentId: current.detail.environment.id, previewRepositoryId: 'repository-1',
            previewPullRequestId: event.id, previewTargetLinkId: current.detail.content.previewTemplate!.runtimeTargetLinkId });
        const secret = (name: string, id: string, resourceRevision = 1) => ({ purpose: 'variable' as const, phase: 'runtime' as const, name,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(id), resourceRevision } });
        const reference = (name: string, environmentId: string) => ({ purpose: 'variable' as const, phase: 'runtime' as const, name,
            source: { kind: 'reference' as const, environmentId, export: 'url', via: 'auto' as const } });
        const grantRef = '55555555-5555-4555-8555-555555555555';
        const blueprints = [secret('API_KEY', 'new'), secret('SAME_KEY', 'same'), reference('API_URL', 'new-api'),
            secret('DATABASE_URL', 'production')].map(row => EnvironmentVariableBindingInputV1Schema.parse(row));
        current.detail.content.previewTemplate!.bindingBlueprints = blueprints;
        const stored = [secret('API_KEY', 'old'), secret('SAME_KEY', 'same'), reference('API_URL', 'old-api'),
            secret('DATABASE_URL', 'preview-branch')].map(row => EnvironmentVariableBindingV1Schema.parse({ ...row, grantRef }));
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, action: 'synchronize' },
            readServingHead: async () => 'a'.repeat(40), readExistingPreview: async () => ({ environment: child, bindings: stored }) });
        if (result.kind !== 'available') throw new Error(result.reason);
        const update = result.definition.blocks[0];
        if (update?.kind !== 'action') throw new Error('Expected the variables before the deploy');
        expect(update.actionId).toBe(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1);
        expect(await bindings(update.input)).toMatchObject({ environmentId: 'existing-child', set: [blueprints[0], blueprints[2]], remove: [] });
        expect(result.definition.blocks).toHaveLength(2);
    });

    it('resolves exact current PR head with whenBusy: supersede and skips when already serving that current head', async () => {
        const current = fixture(neon);
        current.detail.content.previewTemplate!.data = [];
        const latestSha = 'c'.repeat(40);
        const delivered = githubPreviewDelivery('synchronize');
        const live = githubPreviewDelivery('synchronize', latestSha).event;
        const child = createDeploymentEnvironmentHeaderV1({ id: 'existing-child', runtimeTargetLinkId: 'existing-runtime', purpose: 'preview',
            previewTemplateEnvironmentId: current.detail.environment.id, previewRepositoryId: '501',
            previewPullRequestId: '435', previewTargetLinkId: current.detail.content.previewTemplate!.runtimeTargetLinkId });
        const updated = await resolvePreviewWorkflowForHost({ ...current.input, ...delivered,
            readCurrentPullRequest: async () => live,
            readServingHead: async () => event.headSha ?? null,
            readExistingPreview: async () => ({ environment: child }) });
        expect(updated.kind).toBe('available');
        if (updated.kind !== 'available') throw new Error(updated.reason);
        const deploy = updated.definition.blocks[0];
        if (deploy?.kind !== 'action') throw new Error('Expected preview-deploy Action');
        expect(await bindings(deploy.input)).toMatchObject({
            environmentId: 'existing-child', targetLinkId: 'existing-runtime', sha: latestSha, whenBusy: 'supersede',
        });
        const alreadyServing = await resolvePreviewWorkflowForHost({ ...current.input, ...delivered,
            readCurrentPullRequest: async () => live,
            readServingHead: async () => latestSha,
            readExistingPreview: async () => { throw new Error('Already serving current head must skip before reading existing child'); } });
        expect(alreadyServing).toEqual({ kind: 'skipped', reason: 'already_deployed' });
    });

    it('refuses to deploy a newer head for an approved pull request occurrence', async () => {
        const { input } = fixture(neon);
        const admitted = { ...input, expectedHeadSha: event.headSha!,
            readCurrentPullRequest: async () => ({ ...event, headSha: 'c'.repeat(40) }) };
        expect(await resolvePreviewWorkflowForHost(admitted)).toEqual({
            kind: 'refused', reason: 'committed_revision_unavailable',
        });
    });

    it.each(['opened', 'reopened', 'synchronize'] as const)('skips %s when the exact PR reader reports the PR is no longer open', async action => {
        const current = fixture(neon);
        current.input.readTargetLink = async () => { throw new Error('Closed PR must not read template data'); };
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, action },
            readCurrentPullRequest: async () => null,
            readExistingPreview: async () => { throw new Error('Closed PR must not read existing child'); } });
        expect(result).toEqual({ kind: 'skipped', reason: 'pull_request_closed' });
    });

    it('skips a stale closed delivery when the exact PR reader reports the PR was reopened', async () => {
        const current = fixture(neon);
        const result = await resolvePreviewWorkflowForHost({ ...current.input, ...githubPreviewDelivery('closed'),
            readCurrentPullRequest: async () => githubPreviewDelivery('reopened').event,
            readCloseDefinition: async () => { throw new Error('Reopened PR must not compose close teardown'); } });
        expect(result).toEqual({ kind: 'skipped', reason: 'pull_request_reopened' });
        expect(current.reads()).toBe(0);
    });

    it('composes teardown and deletion of the persisted child from a confirmed GitHub close', async () => {
        const current = fixture(neon);
        const closed = githubPreviewDelivery('closed');
        const child = createDeploymentEnvironmentDetailV1();
        child.environment.id = 'preview-child';
        child.environment.purpose = 'preview';
        const result = await resolvePreviewWorkflowForHost({
            ...current.input, ...closed,
            readCloseDefinition: ({ event }) => readPreviewCloseWorkflowForHost({
                readEnvironments: async () => [child.environment],
                readEnvironment: async id => id === child.environment.id && event.id === '435' ? child : null,
                readInvocations: async () => { throw new Error('This child has no captured creation Run'); },
            }),
        });
        const childBinding = { kind: 'literal', value: child.environment.id };
        expect(result).toMatchObject({ kind: 'available', definition: { blocks: [
            { actionId: 'deployments.teardown', input: { environmentId: childBinding } },
            { actionId: 'deployments.environments.delete', input: { environmentId: childBinding } },
        ] } });
        expect(current.reads()).toBe(0);
    });

    it('pins an opted-in fork Create approval root to the exact current PR head', async () => {
        const current = fixture(neon);
        current.detail.content.previewTemplate!.forkPreviews = 'approveEachCommit';
        const latestSha = 'd'.repeat(40);
        const fork = { ...event, headRepository: { ...repository, repository: 'contributor/widgets' } };
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input, event: fork,
            readCurrentPullRequest: async () => ({ ...fork, action: 'synchronize', headSha: latestSha }) });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        const root = workflow.definition.blocks[0];
        if (root?.kind !== 'action') throw new Error('Expected fork Create approval root');
        expect(await bindings(root.input)).toMatchObject({ preview: { headSha: latestSha, sourceEnrollment } });
    });

    it('skips a synchronize delivery for the head its preview is already serving', async () => {
        const current = fixture(neon);
        expect(await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, action: 'synchronize' },
            readServingHead: async () => event.headSha ?? null })).toEqual({ kind: 'skipped', reason: 'already_deployed' });
    });

    it('creates a fresh request identity when a deleted PR child reopens at the same head', async () => {
        const current = fixture(neon);
        current.detail.content.previewTemplate!.data = [];
        const opened = await resolvePreviewWorkflowForHost({ ...current.input, ...githubPreviewDelivery('opened') });
        const reopened = await resolvePreviewWorkflowForHost({ ...current.input, ...githubPreviewDelivery('reopened') });
        if (opened.kind !== 'available' || reopened.kind !== 'available') throw new Error('Expected preview creation');
        const first = opened.definition.blocks[0];
        const next = reopened.definition.blocks[0];
        if (first?.kind !== 'action' || next?.kind !== 'action') throw new Error('Expected create Actions');
        const firstCreate = await bindings(first.input);
        const reopenedCreate = await bindings(next.input);
        expect(firstCreate).toMatchObject({ preview: { headSha: event.headSha,
            provenance: { pullRequestId: '435', pullRequestNumber: 87 } } });
        expect(reopenedCreate).toMatchObject({ preview: firstCreate.preview });
        expect(reopenedCreate.requestKey).not.toBe(firstCreate.requestKey);
    });
    it('uses the bundled Neon declaration to save the preview connection during branch Create', async () => {
        const manifest = readBundledPluginManifestInput(
            { manifestRelativePath: 'assets/bundled-plugin-manifests/deployment-neon.json' },
            fileURLToPath(new URL('../../', import.meta.url)),
        );
        const current = fixture(manifest);
        const source = current.detail.targetLinks[0]!.source;
        const target = readDeploymentTargetV1(source, current.registry.deploymentTargets);
        if (target?.role !== 'data') throw new Error('Expected bundled Neon data target');
        expect(target.dataV1?.connectionSecret?.previewSaveDuringBranchCreate).toBe(true);

        const preview = await resolvePreviewWorkflowForHost(current.input);
        if (preview.kind !== 'available') throw new Error(preview.reason);
        const actions = preview.definition.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action');
        const branch = actions.find(block => block.id === 'preview-data-0');
        expect(branch?.input).toHaveProperty('audience');
        expect(actions.some(block => block.id === 'preview-data-save-0')).toBe(false);
    });

    it.each([neon, supabase])('composes real $id branch declarations from saved template.data and exact occurrence', async manifest => {
        const current = fixture(manifest);
        const managed = current.detail.content.previewTemplate!.data.find(selection => selection.kind === 'managed');
        if (!managed || managed.kind !== 'managed') throw new Error('Expected saved managed parent');
        Object.assign(managed.parentBranchRef, { displayName: 'Production database' });
        const selected = { database: 'preview-app', ...(manifest.id === neon.id ? { role: 'app-role' } : {}) };
        current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
            previewTemplate: { ...current.detail.content.previewTemplate!, data: [{ ...managed, ...selected }] } });
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, title: 'Add ranger station hours' } });
        expect(result.kind).toBe('available');
        if (result.kind !== 'available') throw new Error(result.reason);
        const definition = WorkflowDefinitionV1Schema.parse(result.definition);
        const actions = definition.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action');
        expect(current.reads()).toBe(1);
        const create = DeploymentEnvironmentCreateIntentInputV1Schema.parse(await bindings(actions[0]!.input));
        expect(create).toMatchObject({ purpose: 'preview', protection: 'nonProduction', preview: { headSha: event.headSha,
            pullRequestId: event.id, pullRequestTitle: 'Add ranger station hours',
            provenance: { pullRequestNumber: 12, author: { id: '19', login: 'alice' } } } });
        expect(create).not.toHaveProperty('definition');
        const child = { environmentId: 'child', revision: 2, runtimeTargetLinkId: 'child-runtime', previewDataTargets: [
            { templateDataTargetLinkId: 'template-database', targetLinkId: 'child-database', targetLinkRevision: 1 }] };
        const branch = await bindings(actions[1]!.input, { 'preview-create': child });
        const declaration = current.parsed.contributes.actions!.find(action => actions[1]!.actionId.endsWith(`/actions/${action.id}`));
        expect(declaration).toBeDefined();
        expect(preparePluginJsonSchema(declaration!.inputSchema!).validate(branch)).toBe(true);
        expect(branch).toMatchObject({ environmentId: 'child', targetLinkId: 'child-database', expectedRevision: 2, expectedTargetLinkRevision: 1, name: 'pr-12' });
        expect(branch).toHaveProperty('parentBranchRef', { providerProjectId: managed.parentBranchRef.providerProjectId, branchId: managed.parentBranchRef.branchId });
        expect(branch).toMatchObject(manifest.id === neon.id ? { initialization: 'parent-schema', correlation: { repository, pullRequestId: '77' } }
            : { gitBranch: 'feature/preview', withData: false });
        const createdProvider = { ...current.provider, providerIdentity: { ...current.provider.providerIdentity, providerEnvironment: 'branch-new' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'branch-new' } } };
        const link = DeploymentTargetLinkActionInputV1Schema.parse(await bindings(actions[2]!.input, { 'preview-create': child,
            'preview-data-0': { providerIdentity: createdProvider.providerIdentity, providerEnvironment: createdProvider.providerEnvironment } }));
        expect(link).toMatchObject({ environmentId: 'child', replacesLinkId: 'child-database', provider: createdProvider });
        const saveAction = actions.find(block => block.id === 'preview-data-save-0');
        const nextLink = { environmentId: 'child', revision: 3, targetLinkId: 'child-database', targetLinkRevision: 2 };
        const saveIntent = { ...selected, id: 'database', purpose: 'data.connection', audience: { accountGrants: ['owner'] } };
        if (manifest.id === neon.id) {
            expect(saveAction).toBeUndefined();
            expect(branch).toMatchObject(saveIntent);
        } else {
            expect(saveAction?.actionId).toBe(`${manifest.id}/actions/connections-save`);
            const savedConnection = await bindings(saveAction!.input, {
                'preview-create': child,
                'preview-data-0': { providerIdentity: createdProvider.providerIdentity, providerEnvironment: createdProvider.providerEnvironment },
                'preview-data-link-0': nextLink,
            });
            const saveDeclaration = current.parsed.contributes.actions!.find(action => saveAction!.actionId.endsWith(`/actions/${action.id}`));
            expect(preparePluginJsonSchema(saveDeclaration!.inputSchema!).validate(savedConnection)).toBe(true);
            expect(savedConnection).toMatchObject({ ...saveIntent,
                environmentId: 'child', expectedRevision: 3, targetLinkId: 'child-database', expectedTargetLinkRevision: 2,
                providerIdentity: createdProvider.providerIdentity, providerEnvironment: createdProvider.providerEnvironment,
            });
        }
        const bindAction = actions.find(block => block.id === 'preview-data-bind-0');
        expect(bindAction?.actionId).toBe(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1);
        const connections = {
            DATABASE_URL: { ref: formatSharedSavedSecretRefV1('pooled'), resourceRevision: 4 },
            DIRECT_URL: { ref: formatSharedSavedSecretRefV1('direct'), resourceRevision: 5 },
        };
        const expectedBindings = [
            { purpose: 'variable', phase: 'runtime', name: 'DATABASE_URL', source: { kind: 'secret', ...connections.DATABASE_URL } },
            { purpose: 'variable', phase: 'runtime', name: 'DIRECT_URL', source: { kind: 'secret', ...connections.DIRECT_URL } },
        ];
        const bindContract = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1)));
        const bound = await bindings(bindAction!.input, {
            'preview-create': child,
            'preview-data-link-0': nextLink,
            ...(manifest.id === neon.id ? { 'preview-data-0': { connectionSave: { status: 'complete', connections } } }
                : { 'preview-data-save-0': { status: 'complete', connections } }),
        }, bindContract?.inputSchema);
        expect(DeploymentBindingsPatchInputV1Schema.parse(bound)).toMatchObject({
            environmentId: 'child', expectedRevision: 3, remove: [],
            set: expectedBindings,
        });
        expect(actions.findIndex(block => block.id === 'preview-data-bind-0'))
            .toBeLessThan(actions.findIndex(block => block.id === 'preview-deploy'));
        current.detail.content.previewTemplate!.data = [];
        const noData = await resolvePreviewWorkflowForHost(current.input);
        expect(noData.kind === 'available' && noData.definition.blocks.some(block => block.kind === 'action' && block.actionId === actions[1]!.actionId)).toBe(false);
    });

    it.each([
        { manifest: neon, coordinates: { providerProjectId: 'foreign-project', branchId: 'saved-parent-branch-uuid' } },
        { manifest: neon, coordinates: { providerProjectId: 'project-1', branchId: 'foreign-branch' } },
        { manifest: supabase, coordinates: { providerProjectId: 'foreign-project', branchId: 'project-1' } },
        { manifest: supabase, coordinates: { providerProjectId: 'root-project-1', branchId: 'foreign-branch' } },
    ])('refuses a saved parent outside the installed $manifest.id data link at admission', async ({ manifest, coordinates }) => {
        const current = fixture(manifest);
        const template = current.detail.content.previewTemplate!;
        const managed = template.data[0];
        if (managed?.kind !== 'managed') throw new Error('Expected saved managed parent');
        current.detail.content = DeploymentEnvironmentContentV1Schema.parse({ ...current.detail.content,
            previewTemplate: { ...template, data: [{ ...managed, parentBranchRef: coordinates }] } });

        await expect(resolvePreviewWorkflowForHost(current.input)).resolves.toEqual({ kind: 'refused', reason: 'target_mismatch' });
    });

    it('carries the installed provider’s shared Save operands into the reviewed Workflow', async () => {
        const target = neon.contributes.deploymentTargets?.[0];
        if (target?.role !== 'data') throw new Error('Expected Neon data target');
        const { dataV1 } = target;
        const connection = dataV1?.connectionSecret;
        if (!dataV1 || !connection) throw new Error('Expected Neon connection Save declaration');
        const audience = { accountGrants: ['preview-reader'], teamGrants: ['preview-team'] };
        const current = fixture({ ...neon, contributes: { ...neon.contributes, deploymentTargets: [{ ...target, dataV1: {
            ...dataV1, connectionSecret: { ...connection, previewInput: { ...connection.previewInput,
                id: { kind: 'literal', value: 'preview-application' },
                purpose: { kind: 'literal', value: 'data.preview' },
                audience: { kind: 'literal', value: audience },
            } },
        } }] } });
        const workflow = await resolvePreviewWorkflowForHost(current.input);
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        const action = workflow.definition.blocks.find(block => block.id === 'preview-data-0');
        if (action?.kind !== 'action') throw new Error('Missing installed branch Create Action');
        expect(action.input).toMatchObject({
            id: { kind: 'literal', value: 'preview-application' },
            purpose: { kind: 'literal', value: 'data.preview' },
            audience: { kind: 'literal', value: audience },
            credentialPrincipal: { kind: 'literal', value: current.provider.credentialPrincipal },
        });
    });

    it('does not deploy the preview or write bindings for a partial managed Save', async () => {
        const workflow = await resolvePreviewWorkflowForHost(fixture(neon).input);
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        for (const id of ['preview-data-bind-0', 'preview-deploy']) {
            const block = workflow.definition.blocks.find(candidate => candidate.id === id);
            if (block?.kind !== 'action' || !block.onlyWhen) throw new Error(`${id} runs without a completed Save`);
            expect(await evaluateWorkflowCondition(block.onlyWhen, {
                inputs: {}, resolveResult: async ({ blockId }) => {
                    if (blockId !== 'preview-data-0') throw new Error(`Unexpected dependency ${blockId}`);
                    return { connectionSave: { status: 'partial', connections: { DATABASE_URL: { ref: 'saved:1', resourceRevision: 1 } },
                        code: 'plugin_secret_custody_unavailable' } };
                }, resolveWorkspace: async () => { throw new Error('Unneeded workspace'); },
            })).toBe(false);
        }
    });

    it.each([neon, supabase])('uses an exact $id provider-owned branch without creating it', async manifest => {
        const current = fixture(manifest);
        const [selection] = current.detail.content.previewTemplate!.data;
        if (selection?.kind !== 'managed') throw new Error('Expected the linked parent');
        current.detail.content.previewTemplate!.data = [{ ...selection, ownership: 'providerNative' }];
        const nativeBranch = {
            providerIdentity: { ...current.provider.providerIdentity, providerEnvironment: 'provider-branch' },
            providerEnvironment: { kind: 'native' as const, selection: { branchId: 'provider-branch' } },
        };
        const read = vi.fn(async () => ({ kind: 'found' as const, branch: nativeBranch }));
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input, readProviderPreviewBranch: read });
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({
            providerNativePreview: expect.objectContaining({ pullRequestNumber: 12, headRef: 'feature/preview', repository }),
        }) }));
        expect(workflow.definition.blocks.map(block => block.id)).toEqual([
            'preview-create', 'preview-data-link-0', 'preview-data-save-0', 'preview-data-bind-0', 'preview-deploy',
        ]);
        const link = workflow.definition.blocks[1];
        expect(link).toMatchObject({ input: { provider: { fields: {
            providerIdentity: { kind: 'literal', value: nativeBranch.providerIdentity },
            providerEnvironment: { kind: 'literal', value: nativeBranch.providerEnvironment },
        } } } });
        const missing = await resolvePreviewWorkflowForHost({ ...current.input,
            readProviderPreviewBranch: async () => ({ kind: 'refused', reason: 'deployment_preview_provider_branch_missing' }),
        });
        expect(missing).toEqual({ kind: 'refused', reason: 'deployment_preview_provider_branch_missing' });
    });

    it.each([
        ['own server', 'connection save'],
        ['Vercel', 'connection save'],
        ['Vercel', 'runtime link'],
    ] as const)('continues a %s preview after a failed %s', async (target, failedStep) => {
        const current = fixture(supabase);
        const [selection] = current.detail.content.previewTemplate!.data;
        if (selection?.kind !== 'managed') throw new Error('Expected the linked parent');
        current.detail.content.previewTemplate!.data = [{ ...selection, ownership: 'providerNative' }];
        const runtime = createDeploymentTargetLinkHeaderV1({ id: current.detail.environment.runtimeTargetLinkId!,
            environmentId: current.detail.environment.id, role: 'runtime', targetKind: 'vercel',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
            machines: [], members: [] });
        if (target === 'Vercel') current.detail.targetLinks.push(runtime);
        const vercel = DeploymentTargetLinkProviderContentV1Schema.parse({ ...current.provider,
            providerIdentity: { providerAccountId: 'team-one', providerResourceId: 'linked-project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository },
            sourceMethod: 'gitIntegration', preparedNative: { projectName: 'widgets', gitSource: { type: 'github', repoId: '123' } },
        });
        const branch = {
            providerIdentity: { ...current.provider.providerIdentity, providerEnvironment: 'new-native-branch' },
            providerEnvironment: { kind: 'native' as const, selection: { branchId: 'new-native-branch' } },
        };
        const runtimeNotYetLinked = failedStep === 'runtime link';
        const child = { ...current.detail.environment, id: 'existing-preview',
            revision: runtimeNotYetLinked ? 2 : 4,
            runtimeTargetLinkId: runtimeNotYetLinked ? undefined : 'child-runtime', purpose: 'preview' as const };
        const childData = { ...current.detail.targetLinks[0]!, id: 'child-data', environmentId: child.id, revision: runtimeNotYetLinked ? 1 : 2 };
        const childRuntime = target === 'Vercel'
            ? { ...runtime, id: 'child-runtime', environmentId: child.id }
            : createDeploymentTargetLinkHeaderV1({ id: 'child-runtime', environmentId: child.id });
        const index = { id: 'create', runId: 'creation-run', sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
            contentRevision: '0', lifecycle: 'completed', createdAt: '2026-11-10T00:00:00.000Z', updatedAt: '2026-11-10T00:00:01.000Z' };
        const creation = WorkflowInvocationListResultV1Schema.parse({ invocations: [index], parentRevision: 1,
            invocationDetails: [{ index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: 'preview-create', scope: [] }, logicalInvocationRecordId: index.id, attempt: '0',
                execution: { kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, actionRequestId: 'request',
                    localInputId: 'create', input: {}, output: { ok: true, environmentId: child.id, projectSourceId: child.projectSourceId,
                        revision: target === 'Vercel' ? 2 : 3,
                        ...(target === 'own server' ? { runtimeTargetLinkId: childRuntime.id } : {}),
                        previewDataTargets: [{ templateDataTargetLinkId: selection.dataTargetLinkId,
                            targetLinkId: childData.id, targetLinkRevision: 1 }] } } } }] });
        const unfinished = await readPreviewUnfinishedCreationForHost({
            content: { ...current.detail.content, previewCreationRunId: index.runId },
        }, { readInvocations: async () => creation, readCreationState: async () => 'failed' },
        target === 'Vercel' && !runtimeNotYetLinked ? child : undefined);
        const event = { ...current.input.event, action: 'synchronize' as const, headSha: 'b'.repeat(40) };
        const lookup = vi.fn(async () => ({ kind: 'found' as const, branch }));
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input, event,
            readCurrentPullRequest: async () => event, readProviderPreviewBranch: lookup,
            readTargetLink: async reference => reference.targetLinkId === runtime.id ? { header: runtime, provider: vercel } : current.input.readTargetLink(),
            readExistingPreview: async () => ({ environment: child,
                targetLinks: runtimeNotYetLinked ? [childData] : [childRuntime, childData], nativeData: 'incomplete', unfinished }),
        });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        expect(lookup).toHaveBeenCalledOnce();
        const first = workflow.definition.blocks[0];
        if (first?.kind !== 'action') throw new Error('Expected a Link action');
        const linkInput = DeploymentTargetLinkActionInputV1Schema.parse(await bindings(first.input, {}));
        expect(readDeploymentTargetLinkSelectionConflictV1(linkInput, child, linkInput.role === 'data' ? childData : undefined)).toBeNull();
        expect(workflow.definition.blocks.filter(block => block.id === 'preview-runtime-link')).toHaveLength(runtimeNotYetLinked ? 1 : 0);
        const runtimeResults = runtimeNotYetLinked
            ? { 'preview-runtime-link': { targetLinkId: childRuntime.id, revision: child.revision + 1 } } : {};
        const link = workflow.definition.blocks.find(block => block.id === 'preview-data-link-0');
        if (link?.kind !== 'action') throw new Error('Expected relink');
        expect(await bindings(link.input, runtimeResults)).toMatchObject({
            environmentId: child.id, expectedRevision: runtimeNotYetLinked ? child.revision + 1 : child.revision, replacesLinkId: childData.id,
            expectedTargetLinkRevision: childData.revision, provider: branch,
        });
        const deploy = workflow.definition.blocks.find(block => block.id === 'preview-deploy');
        if (deploy?.kind !== 'action' || !deploy.onlyWhen) throw new Error('Expected gated deploy');
        expect(await bindings(deploy.input, runtimeResults)).toMatchObject({
            environmentId: child.id, targetLinkId: childRuntime.id, sha: event.headSha,
        });
        await expect(evaluateWorkflowCondition(deploy.onlyWhen, {
            inputs: {}, resolveResult: async () => ({ status: 'partial' }),
            resolveWorkspace: async () => { throw new Error('Unneeded workspace'); },
        })).resolves.toBe(false);
    });

    it('overlaps managed artifact reads and sequences a branch that does not save automatic connections', async () => {
        const current = fixture(neon);
        const second = fixture(supabase);
        const policy = current.detail.content.previewTemplate!;
        const first = policy.data[0]!;
        if (first.kind !== 'managed') throw new Error('Expected managed data');
        const secondHeader = { ...second.detail.targetLinks[0]!, id: 'second-database' };
        current.detail.targetLinks.push(secondHeader);
        const secondChoice = second.detail.content.previewTemplate!.data[0];
        if (secondChoice?.kind !== 'managed') throw new Error('Expected second managed data choice');
        policy.data.push({ ...secondChoice, dataTargetLinkId: secondHeader.id });
        let opened = 0;
        let peak = 0;
        let inFlight = 0;
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input,
            readTargetLink: async reference => {
                opened++;
                peak = Math.max(peak, ++inFlight);
                await Promise.resolve();
                inFlight--;
                return reference.targetLinkId === secondHeader.id ? { header: secondHeader, provider: second.provider }
                    : current.input.readTargetLink();
            },
            readTargetDeclaration: async source => {
                const firstTarget = await current.input.readTargetDeclaration(source);
                if (firstTarget) return firstTarget;
                const target = await second.input.readTargetDeclaration(source);
                if (target?.role !== 'data' || !target.dataV1) throw new Error('Expected branch target');
                const { connectionSecret: _connectionSecret, ...dataV1 } = target.dataV1;
                return { ...target, dataV1 };
            },
        });
        expect.soft({ opened, peak }).toEqual({ opened: 2, peak: 2 });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        expect(workflow.definition.blocks.find(block => block.id === 'preview-data-1')).toMatchObject({
            input: { expectedRevision: { producer: { blockId: 'preview-data-bind-0', scope: { kind: 'current' } } } },
        });
        expect(workflow.definition.blocks.some(block => block.id === 'preview-data-bind-1')).toBe(false);
    });

    it('refuses fork occurrences through canonical preview admission before data reads', async () => {
        const current = fixture(neon);
        current.input.readTargetLink = async () => { throw new Error('Data must not be read'); };
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event,
            action: 'synchronize', headRepository: { ...repository, repository: 'someone/widgets' } },
            readServingHead: async () => { throw new Error('Refuse the fork before reading a deployment'); } });
        expect(result).toEqual({ kind: 'refused', reason: 'deployment_access_denied' });
    });

    it.each([false, true])('routes an opted-in fork exact head through Create before any data effects (existing: %s)', async existing => {
        const current = fixture(neon);
        current.detail.content.previewTemplate!.forkPreviews = 'approveEachCommit';
        current.input.readTargetLink = async () => { throw new Error('Forks never acquire template data'); };
        const fork = { ...event, headRepository: { ...repository, repository: 'contributor/widgets' } };
        const workflow = await resolvePreviewWorkflowForHost({ ...current.input, event: fork,
            ...(existing ? { readExistingPreview: async () => ({ environment: createDeploymentEnvironmentHeaderV1({
                id: 'existing-preview', purpose: 'preview', runtimeTargetLinkId: 'existing-runtime',
            }) }) } : {}) });
        expect(workflow.kind).toBe('available');
        if (workflow.kind !== 'available') throw new Error(workflow.reason);
        expect(workflow.definition.blocks).toHaveLength(1);
        const root = workflow.definition.blocks[0];
        if (root?.kind !== 'action') throw new Error('Expected the fork Create approval root');
        expect(root.actionId).toBe('deployments.environments.create');
        expect(await bindings(root.input)).toMatchObject({ protection: 'nonProduction', purpose: 'preview',
            preview: { headSha: fork.headSha, provenance: { headRepository: fork.headRepository } } });
    });

    it.each(['closed', 'merged'] as const)('uses the authenticated cleanup reader for %s even after disabling template enrollment', async action => {
        const current = fixture(neon);
        current.detail.content.previewTemplate!.enabled = false;
        const cleanup = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ id: 'cleanup', kind: 'action', actionId: 'deployments.environments.delete', input: {} }] });
        const result = await resolvePreviewWorkflowForHost({ ...current.input, event: { ...event, action }, readCloseDefinition: async () => cleanup });
        expect(result).toEqual({ kind: 'available', definition: cleanup });
        expect(current.reads()).toBe(0);
    });

    it.each([
        ['opened', { headSha: null }],
        ['reopened', { headSha: undefined }],
        ['synchronize', { headRef: null }],
        ['opened', { headRef: undefined }],
        ['synchronize', { headRepository: null }],
    ] as const)('fails active %s preview admission closed with zero mutations when head metadata is missing (%j)', async (action, override) => {
        const current = fixture(neon);
        current.input.readTargetLink = async () => { throw new Error('Data must not be read when head is missing'); };
        const candidate = { ...event, action, ...override } as PreviewLifecycleEventForHost;
        const result = await resolvePreviewWorkflowForHost({
            ...current.input,
            event: candidate,
            readCurrentPullRequest: async () => candidate,
            readExistingPreview: async () => { throw new Error('Existing preview must not be read when head is missing'); },
            readServingHead: async () => { throw new Error('Serving head must not be read when head is missing'); },
        });
        expect(result).toEqual({ kind: 'refused', reason: 'deployment_content_unavailable' });
    });

    it.each(['closed', 'merged'] as const)('settles %s preview teardown with an opaque PR id and absent or null head metadata', async action => {
        const current = fixture(neon);
        const cleanup = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ id: 'cleanup', kind: 'action', actionId: 'deployments.environments.delete', input: {} }] });
        const headlessNull = { ...event, id: 'gitlab:12345', action, headSha: null, headRef: null, headRepository: null } as PreviewLifecycleEventForHost;
        const headlessOmitted = {
            id: 'pr-uuid-abc', number: event.number, action, baseRef: event.baseRef,
            baseRepository: event.baseRepository, headRepository: null, author: event.author, authorAssociation: event.authorAssociation,
        } as PreviewLifecycleEventForHost;
        for (const terminalEvent of [headlessNull, headlessOmitted]) {
            const result = await resolvePreviewWorkflowForHost({
                ...current.input,
                event: terminalEvent,
                readCurrentPullRequest: async () => terminalEvent,
                readCloseDefinition: async () => cleanup,
            });
            expect(result).toEqual({ kind: 'available', definition: cleanup });
        }
        expect(current.reads()).toBe(0);
    });
});
