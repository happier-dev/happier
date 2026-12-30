import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, getMachineSetupDesiredV1 } from '@happier-dev/protocol';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { PLUGIN_MANIFEST as MACHINE_RECIPES_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { BUILT_IN_REGISTRY_SOURCES_V1, createRegistryHostV1, DeploymentTemplateV1Schema, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
    type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { normalizeComposeTemplateV1 } from '@happier-dev/protocol/registries/formats/composeTemplateNormalizationV1';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readDeploymentCreationDefaultInputsForHost } from '@/deployments/readCreationDefaultsForHost';
import { createDeploymentTemplateInstantiationForHost } from '@/deployments/templates/instantiate';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createMachineSetupPlanAction } from './machineSetupAction';
import { MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { DeploymentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { createDeferred } from '@/testkit/async/deferred';
import { projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentPreparationAdmissionV1';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { readMachineSetupAppIdentityV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { prepareMachineSetupApps, type MachineSetupAppPreparationHost } from './prepareMachineSetupApps';
import { MachineSetupLocalPlanInputV1Schema, prepareMachineSetupPlanV1 } from './prepareMachineSetupPlan';

afterEach(() => vi.restoreAllMocks());

it.each(['none', 'missing', 'bound', 'selected', 'plaintext', 'required', 'parallel', 'parallel-refusal', 'uptime-kuma'] as const)('prepares saved catalog setup intent before effects, retaining template inputs: %s', async address => {
    const kuma = address === 'uptime-kuma';
    const requiredAddress = address !== 'none' && !kuma;
    const parallel = address === 'parallel' || address === 'parallel-refusal';
    const domainBindings = kuma ? [{ templateDomainId: 'SERVICE_URL_UPTIMEKUMA_3001', hostname: 'kuma.example.test' }]
        : requiredAddress && address !== 'missing'
        ? [{ templateDomainId: 'SERVICE_URL_REDISINSIGHT_5540', hostname: 'insight.example.test' }] : undefined;
    const bindings = address === 'selected' ? [
        { purpose: 'variable' as const, phase: 'runtime' as const, name: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY',
            source: { kind: 'secret' as const, ref: 'happier:shared-secret:v1:saved-encryption-key', resourceRevision: 1 } },
        { purpose: 'variable' as const, phase: 'runtime' as const, name: 'RI_LOG_LEVEL',
            source: { kind: 'value' as const, value: 'debug' } },
    ] : address === 'plaintext' ? [{ purpose: 'variable' as const, phase: 'runtime' as const,
        name: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY', source: { kind: 'value' as const, value: 'not-a-secret-reference' } }] : [];
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain',
        accountId: 'owner', homeId: 'home', machineId: 'target', serverHttpBaseUrl: 'https://home.test',
        token: `${token}-daemon`, ...(kuma ? { additionalPlugins: [{ manifest: MACHINE_RECIPES_MANIFEST, files: {} }] } : {}) });
    const identity = await readOrCreateInstallationIdentity();
    // The requester keeps its bearer; the installed daemon has independent custody.
    const credentials = { token, encryption: null };
    const scopeKey = runWithServerHttpBaseUrl('https://home.test', () => resolveAccountSettingsScopeKey(credentials));
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
        snapshot: { source: 'network', settings: accountSettingsParse({ deploymentDefaultsV1: { retainPreviousDeployments: 7 } }),
            settingsVersion: 1, loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
    const normalized = normalizeComposeTemplateV1({ title: 'Redis Insight', document:
        'services:\n  redisinsight:\n    image: redis/redisinsight:2.70\n    environment:\n      - SERVICE_URL_REDISINSIGHT_5540\n      - RI_ENCRYPTION_KEY=${SERVICE_PASSWORD_RI_ENCRYPTION_KEY}\n      - RI_LOG_LEVEL=${RI_LOG_LEVEL:-info}\n      - RI_PUBLIC_URL=${SERVICE_URL_REDISINSIGHT_5540}\n' });
    if (normalized.state !== 'ready') throw new Error(JSON.stringify(normalized.diagnostics));
    const descriptor = requiredAddress ? normalized.app : DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'App', compose: {
        document: 'services:\n  web:\n    image: nginx:1\n', profiles: [], services: ['web'] },
        variables: [], generatedSecrets: [], domains: [], volumes: [], firstRunSetup: true });
    if (address === 'required') descriptor.generatedSecrets = [];
    const source: RegistrySourceDescriptorV1 = { id: 'apps', title: 'Apps', format: 'happier-catalog', kinds: ['app'],
        url: 'https://apps.test/catalog.json', enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true };
    const catalog = { schemaVersion: 1, apps: (parallel ? ['app', 'second-app'] : ['app'])
        .map(itemId => ({ itemId, app: descriptor })) };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
        getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
        getText: async () => { throw new Error('No text fetch'); }, getBytes: async () => { throw new Error('No binary fetch'); },
    } });
    const readTemplateRef = async (itemId: string, registryHost = registry, sourceId = source.id) => {
        const selected = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await registryHost.execute('registries.items.read', {
            sourceId, kind: 'app', itemId })).item;
        if (selected.payload.kind !== 'app') throw new Error('Expected App');
        return { sourceId, itemId, version: selected.summary.version!, ref: selected.payload.ref };
    };
    const { origin: _origin, removable: _removable, ...sourceRow } = source;
    const kumaSource = BUILT_IN_REGISTRY_SOURCES_V1.find(candidate => candidate.id === 'builtin:compose-catalog');
    if (!kumaSource) throw new Error('Missing built-in service templates catalog');
    const kumaCommit = 'a'.repeat(40);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async request => {
        const url = new URL(request instanceof Request ? request.url : request);
        if (url.href === source.url) return Response.json(catalog);
        if (kuma && url.href === 'https://api.github.com/repos/coollabsio/coolify/commits/HEAD') return Response.json({ sha: kumaCommit });
        const catalogRoot = `https://raw.githubusercontent.com/coollabsio/coolify/${kumaCommit}/templates`;
        if (kuma && url.href === `${catalogRoot}/service-templates.json`) return Response.json([{ name: 'uptime-kuma' }]);
        if (kuma && url.href === `${catalogRoot}/compose/uptime-kuma.yaml`) return new Response([
            'services:', '  uptime-kuma:', '    image: louislam/uptime-kuma:2',
            '    environment:', '      - SERVICE_URL_UPTIMEKUMA_3001',
        ].join('\n'));
        throw new Error(`Unexpected registry read ${url.href}`);
    });
    fixture.setHomeRead(url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200,
            data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                key, revision: 1, content: key === 'registry-sources' ? { t: 'plain', v: { key,
                    value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } } : null,
            })) }) };
        return undefined;
    });
    const sourceTransport = vi.spyOn(axios, 'request').mockImplementation(async () => { throw new Error('No unsaved Source exists'); });
    let contentWrites = 0;
    let installationReads = 0;
    const releaseFirst = createDeferred();
    const finished: string[] = [];
    const refusals: ActionExecuteFailure[] = [];
    const templates = createDeploymentTemplateInstantiationForHost({ credentials, serverId: 'home', machineId: 'target',
        serverHttpBaseUrl: 'https://home.test', savedSecretOperationContext: operation, assertCurrent: async () => {},
        readInstallation: async () => {
            if (parallel && ++installationReads === 1) await releaseFirst.promise;
            return identity.installationId;
        },
        headers: async () => ({ Authorization: `Bearer ${token}` }),
        // These are the actual server storage/Artifact transport boundaries. Preview must issue neither.
        storage: async () => { throw new Error('Preview cannot write an Environment'); },
        createContent: async () => { contentWrites++; throw new Error('Preview cannot write content'); },
        readEnvironment: async () => { throw new Error('No Environment exists'); },
        readCreationDefaultInputs: request => readDeploymentCreationDefaultInputsForHost(request, {
            serverId: 'home', serverHttpBaseUrl: 'https://home.test', accountId: 'owner', expectedScopeKey: scopeKey,
            assertCurrent: async () => {}, headers: async () => ({ Authorization: `Bearer ${token}` }),
            open: async () => { throw new Error('No Project defaults Artifact'); },
            readAccountSnapshot: operation.readSnapshot,
        }),
    });
    const templateRef = kuma ? await readTemplateRef('uptime-kuma', createCliRegistryHostV1({ credentials, operationContext: operation }),
        kumaSource.id) : await readTemplateRef('app');
    // Normal Preset Use sends saved app intent, not preconstructed P45 operands.
    const appPreparation = { async prepareDeploymentTemplateInstantiation({ input, context }) {
        const prepared = await templates.prepare(input, context);
        if (input.environment.kind === 'create') finished.push(input.environment.name);
        if ('errorCode' in prepared) refusals.push(prepared);
        return prepared;
    } } satisfies MachineSetupAppPreparationHost;
    const setupPlan = createMachineSetupPlanAction({ homeId: 'home', machineId: 'target', installation: fixture.installation,
        apiMachine: fixture.client, appPreparation,
        ...(kuma ? { runNative: async ({ executable, args }) => {
            // Genuine guest OS outputs for the security recipe's read-only Debian facts.
            const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
            if (executable === 'apt-get' && args[0] === '--version') return ok('apt 2.6.1\n');
            if (executable === 'dpkg-query' && args[0] === '--listfiles' && args[1] === 'apt') {
                return ok('/usr/lib/systemd/system/apt-daily-upgrade.timer\n');
            }
            if (executable === 'cat' && args[1] === '/etc/os-release') return ok('ID=debian\nVERSION_CODENAME=bookworm\n');
            if (executable === 'apt-cache' && args.join(' ') === 'policy') {
                return ok('    release o=Debian,a=stable-security,n=bookworm-security,l=Debian-Security,c=main\n');
            }
            return { code: 1, stdout: '', stderr: '' };
        } } : {}) });
    const preset = { kind: 'accountPresetOpaque' as const, presetId: 'app-preset', presetRevision: 1,
        contentEncryptionMode: 'plain' as const };
    const direct = { kind: 'direct' as const, setup: {} };
    const request = { homeId: 'home', machineId: 'target', mode: 'effects' as const, sources: [preset, direct] };
    const appName = kuma ? 'Uptime Kuma' : 'App';
    const first = { kind: 'app', definition: { name: appName, project: { kind: 'create' },
        definition: { from: 'catalogApp', templateRef }, bindings,
        ...(domainBindings && address !== 'parallel-refusal' ? { domainBindings } : {}) } };
    const production = kuma ? MACHINE_RECIPES_MANIFEST.contributes.machineSetupPresets?.find(preset => preset.id === 'production-web-server-v1') : undefined;
    if (kuma) expect(production).toBeDefined();
    const reviewedRecipes = (production?.setup.items ?? []).map(item => {
        if (item.kind !== 'setupRecipe') throw new Error('Production web server only declares setup recipes');
        const recipe = MACHINE_RECIPES_MANIFEST.contributes.machineRecipes?.find(recipe => recipe.id === item.selection.ref.recipeId);
        if (!recipe) throw new Error(`Missing recipe ${item.selection.ref.recipeId}`);
        const inputs = item.selection.inputs;
        if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error(`Missing recipe inputs for ${recipe.id}`);
        const defaults = seedInputByFieldHints({ inputHints: normalizePluginActionInputHintsV2(recipe.inputHints, recipe.inputSchema) },
            inputs);
        return { ...item, selection: { ...item.selection, inputs: recipe.id === 'ssh-hardening'
            ? { ...defaults, administrator: { username: 'operator', host: 'operator.example.test', address: '192.0.2.10' } }
            : defaults } };
    });
    const items = [...reviewedRecipes, first];
    const appIndex = items.length - 1;
    // Home resolves the saved recipient carrier; opening and preparation stay real.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
        expect(body).toEqual({ homeId: 'home', machineId: 'target',
            candidatePreset: { presetId: preset.presetId, presetRevision: preset.presetRevision } });
        return { status: 200, data: { sources: [{ ...preset, presetContent: { content: { t: 'plain', v: { v: 1, name: 'App preset',
            setup: { items } } }, recipientEnvelope: null } }, direct] } };
    });
    const context = { ...fixture.context('machines.setup.plan'), runtimeAccountId: 'owner' };
    if (parallel) {
        const second = { ...first, definition: { ...first.definition, name: 'Second app',
            definition: { from: 'catalogApp', templateRef: await readTemplateRef('second-app') },
            ...(domainBindings ? { domainBindings } : {}),
            ...(address === 'parallel-refusal' ? { bindings: [{ purpose: 'variable', phase: 'runtime',
                name: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY', source: { kind: 'value', value: 'not-a-secret-reference' } }] } : {}) } };
        const input = MachineSetupLocalPlanInputV1Schema.parse({ ...request,
            sources: [{ kind: 'direct', setup: { items: [first, second] } }] });
        const current = await getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
            compareAndSwap: async () => { throw new Error('Planning must not write desired setup'); },
        });
        const plan = await prepareMachineSetupPlanV1({ input, current });
        if ('errorCode' in plan) throw new Error(JSON.stringify(plan));
        const pending = prepareMachineSetupApps(input, plan, context, { ...appPreparation, installationId: identity.installationId });
        try {
            // P45 must finish the second review while the first is held at the OS identity read.
            await expect.poll(() => ({ installationReads, finished: [...finished] }), { timeout: 5000 })
                .toEqual({ installationReads: 2, finished: ['Second app'] });
        } finally {
            releaseFirst.resolve();
            await pending;
        }
        const result = await pending;
        expect(finished).toEqual(['Second app', 'App']);
        if (address === 'parallel-refusal') {
            expect(refusals.map(value => value.errorCode)).toEqual(['template_secret_reference_required', 'template_domain_required']);
            expect(result).toEqual(refusals[1]);
        } else {
            expect(result).toMatchObject({
                appChildren: [{ itemIndex: 0, input: { environment: { name: 'App' } } },
                    { itemIndex: 1, input: { environment: { name: 'Second app' } } }],
                appReviews: [{ itemIndex: 0 }, { itemIndex: 1 }],
            });
        }
        expect(contentWrites).toBe(0);
        return;
    }
    const result = await setupPlan({ input: request, context });
    if (address === 'missing') {
        expect(result).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'template_domain_required',
            error: expect.stringContaining('SERVICE_URL_REDISINSIGHT_5540'),
            details: { key: 'SERVICE_URL_REDISINSIGHT_5540' } });
        expect(sourceTransport).not.toHaveBeenCalled();
        expect(contentWrites).toBe(0);
        return;
    }
    if (address === 'plaintext' || address === 'required') {
        expect(result).toMatchObject({ ok: false, effectAttempted: false,
            errorCode: address === 'plaintext' ? 'template_secret_reference_required' : 'template_variable_required',
            ...(address === 'required' ? { details: { key: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY' } } : {}) });
        if (address === 'required') {
            const refusal = normalizeActionExecuteResult(ActionExecuteFailureSchema.parse(result));
            if (refusal.ok) throw new Error('Expected required-input refusal');
            const output = projectCliActionFailure(refusal);
            expect(output).toMatchObject({ code: 'template_variable_required', effectAttempted: false });
            expect(output.details).toEqual({ key: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY' });
        }
        expect(sourceTransport).not.toHaveBeenCalled();
        expect(contentWrites).toBe(0);
        return;
    }
    const parsed = MachineSetupPlanResultV1Schema.safeParse(result);
    if (!parsed.success) throw new Error(JSON.stringify(result));
    const planned = parsed.data;
    expect(planned).toMatchObject({ appChildren: [{ sourceIndex: 0, itemIndex: appIndex,
        actionId: 'deployments.templates.instantiate', input: { mode: 'apply', serverId: 'home', machineId: 'target',
            newProject: { owner: { kind: 'account', accountId: 'owner' } }, templateRef,
            environment: { kind: 'create', name: appName }, target: { kind: 'new', installationId: identity.installationId },
            deploy: { requestKey: expect.any(String) } } }],
        appReviews: [{ sourceIndex: 0, itemIndex: appIndex, review: {
            creationDefaults: { values: { retainPreviousDeployments: 7 } } } }] });
    if (kuma) {
        const app = planned.appReviews?.[0]?.review;
        expect(app).toMatchObject({ firstRunSetup: true, generatedSecrets: [], services: ['uptime-kuma'], domains: [
            { key: 'SERVICE_URL_UPTIMEKUMA_3001', hostname: 'kuma.example.test' },
        ] });
        expect(templateRef.ref).toMatchObject({ kind: 'gitTree', commit: kumaCommit });
        const recipeIds = planned.recipePlans?.flatMap(({ plan: { basis } }) =>
            basis.kind === 'setup' && basis.selection ? [basis.selection.ref.recipeId] : []);
        expect(recipeIds?.filter(id => id === 'docker-engine' || id === 'caddy')).toEqual(['docker-engine', 'caddy']);
    } else expect(planned.support).toMatchObject([{ sourceIndex: 0, itemIndex: 0, status: 'drifted' }]);
    expect(planned.appChildren?.[0]?.input).toMatchObject(domainBindings ? { domainBindings } : {});
    expect(planned.appChildren?.[0]?.input).toMatchObject({ bindings });
    if (requiredAddress) expect(planned.appReviews?.[0]?.review).toMatchObject({
        generatedSecrets: address === 'selected' ? [] : [expect.objectContaining({ name: 'SERVICE_PASSWORD_RI_ENCRYPTION_KEY' })],
    });
    if (address === 'selected') expect(planned.appReviews?.[0]?.review.bindings).toEqual(expect.arrayContaining(bindings));
    else if (requiredAddress) {
        // Compose expression fallbacks stay local to their sites, without a global binding.
        expect(planned.appReviews?.[0]?.review.bindings.some(binding => binding.name === 'RI_LOG_LEVEL')).toBe(false);
        expect(planned.appReviews?.[0]?.review.document).toContain('${RI_LOG_LEVEL:-info}');
    }
    if (!requiredAddress) expect(planned.appReviews?.[0]?.review).toMatchObject({ firstRunSetup: true });
    expect(sourceTransport).not.toHaveBeenCalled();
    expect(contentWrites).toBe(0);
    const repeated = await setupPlan({ input: request, context });
    expect(repeated).toEqual(planned);
    const reviewed = await setupPlan({ input: { ...request, appChildren: planned.appChildren },
        context });
    expect(reviewed).toEqual(planned);
    if (domainBindings) {
        const changed = structuredClone(planned.appChildren!);
        const child = changed[0]!;
        if (child.actionId !== 'deployments.templates.instantiate') throw new Error('Expected catalog app');
        child.input.domainBindings = [{ ...domainBindings[0]!, hostname: 'changed.example.test' }];
        expect(await setupPlan({ input: { ...request, appChildren: changed }, context }))
            .toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
    }
    expect(sourceTransport).not.toHaveBeenCalled();
    expect(contentWrites).toBe(0);
});

it('rejects a data-cleanup receipt as stored-Compose setup intent without dereferencing absent source provenance', async () => {
    const content = DeploymentContentV1Schema.parse({ machines: [], images: [], machineResults: [], steps: [], platform: {
        credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
            consumer: { pluginId: 'happier.deployment-supabase', localId: 'projects-link' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account: { service: { pluginId: 'happier.deployment-supabase', localId: 'supabase' }, accountId: 'connected' } } },
        providerIdentity: { providerAccountId: 'organization', providerResourceId: 'parent', providerEnvironment: 'child' },
        providerEnvironment: { kind: 'native', selection: { id: 'child' } }, targetLinkRevision: 2,
        observation: { v: 1, state: 'queued', observedAtMs: 1000 }, dataCreation: { retainedProviderResource: true,
            reference: { runId: 'run', invocationId: 'invocation' },
            deleteAction: { pluginId: 'happier.deployment-supabase', localId: 'branches-delete' }, operands: {} },
    } });
    const plan = createMachineSetupPlanAction({ homeId: 'home', machineId: 'target',
        apiMachine: { getMachineSetupDesiredSnapshot: () => getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
            compareAndSwap: async () => { throw new Error('Plan cannot save desired setup'); },
        }) }, appPreparation: {
            deploymentAction: async () => { throw new Error('Mismatched receipt cannot read an Environment'); },
            readArtifact: async () => ({ artifactId: 'receipt', revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Data cleanup' }, body: JSON.stringify(content) }),
        } });
    await expect(plan({ context: { runtimeAccountId: 'owner' }, input: { homeId: 'home', machineId: 'target', mode: 'effects',
        sources: [{ kind: 'direct', setup: { items: [{ kind: 'app', authoredKey: 'stored-app', definition: { name: 'App',
            project: { kind: 'existing', projectSourceId: 'project' }, bindings: [],
            definition: { from: 'compose', document: 'services: {}', profiles: [], services: [] } } }] } }],
        appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'deployments.deploy', input: { serverId: 'home',
            environmentId: 'environment', expectedRevision: 1, requestKey: 'deploy', targetLinkId: 'target-link',
            expectedTargetLinkRevision: 1, contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1 } }],
    } })).resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
});

it('refuses with a typed cause and never substitutes its own set when admitted appChildren disagree with the opened preset copy', async () => {
    const newTemplateRef = {
        sourceId: 'apps', itemId: 'redis-insight', version: '1.0.0',
        ref: { kind: 'gitTree' as const, repo: 'https://github.com/example/apps.git', commit: 'b'.repeat(40), path: 'apps/redis-insight', treeSha: 'c'.repeat(40) },
    };
    const retainedTemplateRef = {
        sourceId: 'apps', itemId: 'postgres', version: '1.0.0',
        ref: { kind: 'gitTree' as const, repo: 'https://github.com/example/apps.git', commit: 'b'.repeat(40), path: 'apps/postgres', treeSha: 'e'.repeat(40) },
    };
    const newAppItem = {
        kind: 'app' as const,
        definition: {
            name: 'New App',
            project: { kind: 'existing' as const, projectSourceId: 'proj-new' },
            definition: { from: 'catalogApp' as const, templateRef: newTemplateRef },
            bindings: [],
        },
    };
    const retainedAppItem = {
        kind: 'app' as const,
        definition: {
            name: 'Retained App',
            project: { kind: 'existing' as const, projectSourceId: 'proj-retained' },
            definition: { from: 'catalogApp' as const, templateRef: retainedTemplateRef },
            bindings: [],
        },
    };
    const installationId = 'inst-receiver-1';
    const key = (item: typeof newAppItem, phase: string) => deriveWorkflowReplacementId([
        'machines.setup.apply', 'home', 'target', '1', readMachineSetupAppIdentityV1(item)!, phase,
    ]);
    const makeChild = (sourceIndex: number, itemIndex: number, item: typeof newAppItem, overrides: Record<string, unknown> = {}) => ({
        sourceIndex,
        itemIndex,
        actionId: 'deployments.templates.instantiate' as const,
        input: {
            mode: 'apply' as const,
            serverId: 'home',
            machineId: 'target',
            projectSourceId: item.definition.project.projectSourceId,
            templateRef: item.definition.definition.templateRef,
            environment: {
                kind: 'create' as const,
                name: item.definition.name,
                requestKey: key(item, 'environment'),
                protection: 'nonProduction' as const,
                purpose: 'standard' as const,
                deployerMode: 'managers' as const,
                controllerMachineId: 'target',
            },
            target: { kind: 'new' as const, installationId },
            destination: { kind: 'stored' as const },
            bindings: [],
            deploy: { requestKey: key(item, 'deploy') },
            ...overrides,
        },
    });
    const currentSources = [
        { kind: 'direct' as const, setup: { items: [retainedAppItem] } },
    ];
    const proposedSources = [
        { kind: 'accountPreset' as const, presetId: 'saved-preset', presetRevision: 2, contentEncryptionMode: 'plain' as const, setup: { items: [newAppItem] } },
        { kind: 'direct' as const, setup: { items: [retainedAppItem] } },
    ];
    const current = await getMachineSetupDesiredV1({
        read: async () => ({
            status: 'ready',
            metadata: { setup: { version: 1, revision: 1, sources: currentSources, exclusions: [] } },
            metadataVersion: 1,
        }),
        compareAndSwap: async () => { throw new Error('Plan cannot write desired setup'); },
    });
    const baseInput = MachineSetupLocalPlanInputV1Schema.parse({
        homeId: 'home', machineId: 'target', mode: 'effects', sources: proposedSources,
    });
    const plan = await prepareMachineSetupPlanV1({ input: baseInput, current });
    if ('errorCode' in plan) throw new Error(JSON.stringify(plan));

    let preparedCalls = 0;
    const host: MachineSetupAppPreparationHost = {
        installationId,
        prepareDeploymentTemplateInstantiation: async ({ input }) => {
            preparedCalls += 1;
            return {
                input,
                preview: {
                    templateRef: input.templateRef,
                    firstRunSetup: true,
                    services: ['web'],
                    profiles: [],
                    generatedSecrets: [],
                    bindings: [],
                    domains: [],
                    document: 'services: {}',
                    creationDefaults: { values: { retainPreviousDeployments: 3 }, sources: { retainPreviousDeployments: 'builtin' } },
                    capacity: [],
                },
            } as never;
        },
    };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: 'requester' };

    // 1. Extra child pointing to a retained app must be refused (never silently dropped).
    const extraRetained = [makeChild(0, 0, newAppItem), makeChild(1, 0, retainedAppItem)];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: extraRetained }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 2. Omitted new app in client-derived appChildren must be refused with machine_setup_app_plan_changed.
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: [] }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 3. Mismatched installationId must be refused.
    const wrongInstallation = [makeChild(0, 0, newAppItem, { target: { kind: 'new', installationId: 'inst-other' } })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: wrongInstallation }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 4. Existing environment kind instead of create must be refused.
    const existingEnvironment = [makeChild(0, 0, newAppItem, { environment: { kind: 'existing', environmentId: 'env-1', expectedRevision: 1 } })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: existingEnvironment }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 5. Wrong projectSourceId must be refused.
    const wrongProject = [makeChild(0, 0, newAppItem, { projectSourceId: 'proj-other' })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: wrongProject }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 6. Mutated deployerMode / deployerPrincipals on deployments.templates.instantiate must be refused.
    const baseChild = makeChild(0, 0, newAppItem);
    const mutatedDeployer = [makeChild(0, 0, newAppItem, {
        environment: { ...baseChild.input.environment, deployerMode: 'selected' as const,
            deployerPrincipals: [{ kind: 'account' as const, accountId: 'outsider' }] },
    })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: mutatedDeployer }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 7. Mutated protection on deployments.templates.instantiate must be refused.
    const mutatedProtection = [makeChild(0, 0, newAppItem, {
        environment: { ...baseChild.input.environment, protection: 'production' as const },
    })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: mutatedProtection }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 8. Mutated request keys (environment.requestKey and deploy.requestKey) must be refused.
    const mutatedEnvRequestKey = [makeChild(0, 0, newAppItem, {
        environment: { ...baseChild.input.environment, requestKey: 'tampered-environment-key' },
    })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: mutatedEnvRequestKey }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
    const mutatedDeployRequestKey = [makeChild(0, 0, newAppItem, {
        deploy: { requestKey: 'tampered-deploy-key' },
    })];
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: mutatedDeployRequestKey }, plan, context, host))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    // 9. Missing host.installationId must refuse instead of skipping target comparison.
    const { installationId: _omitted, ...hostWithoutInstallation } = host;
    await expect(prepareMachineSetupApps({ ...baseInput, appChildren: [baseChild] }, plan, context, hostWithoutInstallation))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });

    expect(preparedCalls).toBe(0);
});

it('refuses mutated deployments.deploy and machines.agents.install appChildren before any preparation side reads', async () => {
    const emptyDesired = await getMachineSetupDesiredV1({
        read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
        compareAndSwap: async () => { throw new Error('Plan cannot write desired setup'); },
    });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: 'requester' };

    // 1. Mutated deployments.deploy child must be refused with machine_setup_app_plan_changed before reading artifacts/environments.
    const composeInput = MachineSetupLocalPlanInputV1Schema.parse({
        homeId: 'home', machineId: 'target', mode: 'effects',
        sources: [{ kind: 'direct', setup: { items: [{ kind: 'app', authoredKey: 'stored-app', definition: {
            name: 'Stored App', project: { kind: 'existing', projectSourceId: 'project' }, bindings: [],
            definition: { from: 'compose', document: 'services: {}', profiles: [], services: [] },
        } }] } }],
    });
    const composePlan = await prepareMachineSetupPlanV1({ input: composeInput, current: emptyDesired });
    if ('errorCode' in composePlan) throw new Error(JSON.stringify(composePlan));
    let readArtifactCalls = 0;
    let deploymentActionCalls = 0;
    const composeHost: MachineSetupAppPreparationHost = {
        installationId: 'inst-receiver-1',
        readArtifact: async () => { readArtifactCalls += 1; return null; },
        deploymentAction: async () => { deploymentActionCalls += 1; throw new Error('Unexpected deployment Action'); },
    };
    await expect(prepareMachineSetupApps({
        ...composeInput,
        appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'deployments.deploy', input: {
            serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'tampered-deploy',
            targetLinkId: 'target-link', expectedTargetLinkRevision: 1, contentArtifactId: 'receipt',
            contentHeaderVersion: 1, contentBodyVersion: 1, whenBusy: 'supersede',
        } }],
    }, composePlan, context, composeHost)).resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
    expect(readArtifactCalls).toBe(0);
    expect(deploymentActionCalls).toBe(0);

    // 2. Mutated field on machines.agents.install child must be refused with machine_setup_app_plan_changed.
    const agentInput = MachineSetupLocalPlanInputV1Schema.parse({
        homeId: 'home', machineId: 'target', mode: 'effects',
        sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'catalog/agent' }] } }],
    });
    const agentPlan = await prepareMachineSetupPlanV1({ input: agentInput, current: emptyDesired });
    if ('errorCode' in agentPlan) throw new Error(JSON.stringify(agentPlan));
    await expect(prepareMachineSetupApps({
        ...agentInput,
        appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'machines.agents.install', input: {
            machineId: 'target', agentId: 'catalog/agent', intent: 'install', waitForTerminal: false, consent: { vendorRecipe: true },
        } }],
    }, agentPlan, context, { installationId: 'inst-receiver-1' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
});

it('admits first saved-preset Plan appChildren when requester differs from installed Account and refuses cross-person operands', async () => {
    const custodianToken = `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
    const fixture = await createNativeSoftwareInstallFixture({
        scenario: 'apt',
        accountEncryptionMode: 'plain',
        accountId: 'custodian',
        homeId: 'home',
        machineId: 'target',
        serverHttpBaseUrl: 'https://home.test',
        token: custodianToken,
    });
    const existingTemplateRef = {
        sourceId: 'apps', itemId: 'nginx', version: '1.0.0',
        ref: { kind: 'gitTree' as const, repo: 'https://github.com/example/apps.git', commit: 'c'.repeat(40), path: 'apps/nginx', treeSha: 'd'.repeat(40) },
    };
    const newTemplateRef = {
        sourceId: 'apps', itemId: 'caddy', version: '1.0.0',
        ref: { kind: 'gitTree' as const, repo: 'https://github.com/example/apps.git', commit: 'c'.repeat(40), path: 'apps/caddy', treeSha: 'f'.repeat(40) },
    };
    const existingProjectApp = {
        kind: 'app' as const,
        definition: {
            name: 'Shared Project App',
            project: { kind: 'existing' as const, projectSourceId: 'proj-shared-1' },
            definition: { from: 'catalogApp' as const, templateRef: existingTemplateRef },
            bindings: [],
        },
    };
    const newProjectApp = {
        kind: 'app' as const,
        definition: {
            name: 'Requester Owned App',
            project: { kind: 'create' as const },
            definition: { from: 'catalogApp' as const, templateRef: newTemplateRef },
            bindings: [],
        },
    };
    const installationId = fixture.installation.installationId;
    const key = (item: typeof existingProjectApp | typeof newProjectApp, phase: string) => deriveWorkflowReplacementId([
        'machines.setup.apply', 'home', 'target', '0', readMachineSetupAppIdentityV1(item)!, phase,
    ]);
    const existingAppChild = {
        sourceIndex: 0,
        itemIndex: 0,
        actionId: 'deployments.templates.instantiate' as const,
        input: {
            mode: 'apply' as const,
            serverId: 'home',
            machineId: 'target',
            projectSourceId: 'proj-shared-1',
            templateRef: existingTemplateRef,
            environment: {
                kind: 'create' as const,
                name: 'Shared Project App',
                requestKey: key(existingProjectApp, 'environment'),
                protection: 'nonProduction' as const,
                purpose: 'standard' as const,
                deployerMode: 'managers' as const,
                controllerMachineId: 'target',
            },
            target: { kind: 'new' as const, installationId },
            destination: { kind: 'stored' as const },
            bindings: [],
            deploy: { requestKey: key(existingProjectApp, 'deploy') },
        },
    };
    const newAppChild = (ownerAccountId: string) => ({
        sourceIndex: 0,
        itemIndex: 1,
        actionId: 'deployments.templates.instantiate' as const,
        input: {
            mode: 'apply' as const,
            serverId: 'home',
            machineId: 'target',
            newProject: {
                name: 'target',
                requestKey: key(newProjectApp, 'project'),
                owner: { kind: 'account' as const, accountId: ownerAccountId },
            },
            templateRef: newTemplateRef,
            environment: {
                kind: 'create' as const,
                name: 'Requester Owned App',
                requestKey: key(newProjectApp, 'environment'),
                protection: 'nonProduction' as const,
                purpose: 'standard' as const,
                deployerMode: 'managers' as const,
                controllerMachineId: 'target',
            },
            target: { kind: 'new' as const, installationId },
            destination: { kind: 'stored' as const },
            bindings: [],
            deploy: { requestKey: key(newProjectApp, 'deploy') },
        },
    });
    const preset = {
        kind: 'accountPresetOpaque' as const,
        presetId: 'requester-preset',
        presetRevision: 1,
        contentEncryptionMode: 'plain' as const,
    };
    const direct = { kind: 'direct' as const, setup: {} };
    const seenRuntimeAccounts: Array<string | undefined> = [];
    const seenInputs: unknown[] = [];
    const setupPlan = createMachineSetupPlanAction({
        homeId: 'home',
        machineId: 'target',
        installation: fixture.installation,
        apiMachine: fixture.client,
        appPreparation: {
            prepareDeploymentTemplateInstantiation: async ({ input, context }) => {
                seenRuntimeAccounts.push(context.runtimeAccountId);
                seenInputs.push(input);
                return {
                    input,
                    preview: {
                        templateRef: input.templateRef,
                        firstRunSetup: true,
                        services: ['web'],
                        profiles: [],
                        generatedSecrets: [],
                        bindings: [],
                        domains: [],
                        document: 'services: {}',
                        creationDefaults: { values: { retainPreviousDeployments: 3 }, sources: { retainPreviousDeployments: 'builtin' } },
                        capacity: [],
                    },
                } as never;
            },
        },
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
        expect(body).toEqual({
            homeId: 'home',
            machineId: 'target',
            candidatePreset: { presetId: preset.presetId, presetRevision: preset.presetRevision },
        });
        return {
            status: 200,
            data: {
                sources: [
                    {
                        ...preset,
                        presetContent: {
                            content: { t: 'plain', v: { v: 1, name: 'Requester preset', setup: { items: [existingProjectApp, newProjectApp] } } },
                            recipientEnvelope: null,
                        },
                    },
                    direct,
                ],
            },
        };
    });

    // Requester ('requester') differs from installed custodian ('custodian').
    const requesterContext = {
        ...fixture.context('machines.setup.plan'),
        runtimeAccountId: 'requester',
        externalActionExecutionAuthorization: {
            ...fixture.context('machines.setup.plan').externalActionExecutionAuthorization!,
            binding: {
                ...fixture.context('machines.setup.plan').externalActionExecutionAuthorization!.binding,
                accountId: 'requester',
                custodianAccountId: 'custodian',
            },
        },
    };
    const validRequest = {
        homeId: 'home',
        machineId: 'target',
        mode: 'effects' as const,
        sources: [preset, direct],
        appChildren: [existingAppChild, newAppChild('requester')],
    };
    // Admission extracts the existing Project Source on the very first Plan call.
    expect(projectDeploymentPreparationAdmissionV1('machines.setup.plan', validRequest)).toMatchObject({
        operation: 'setup',
        catalogSources: [{ machineId: 'target', source: { id: 'proj-shared-1' } }],
        deployments: [],
    });

    const planned = await setupPlan({ input: validRequest, context: requesterContext });
    expect(planned).toMatchObject({
        desiredRevision: 0,
        appChildren: validRequest.appChildren,
    });
    expect(seenRuntimeAccounts).toEqual(['requester', 'requester']);
    expect(seenInputs).toEqual([existingAppChild.input, newAppChild('requester').input]);

    // Cross-person refusal: naming installed custodian ('custodian') or outsider as newProject owner
    // while requester is 'requester' must be refused and never fall back to custodian.
    seenRuntimeAccounts.length = 0;
    seenInputs.length = 0;
    await expect(setupPlan({
        input: { ...validRequest, appChildren: [existingAppChild, newAppChild('custodian')] },
        context: requesterContext,
    })).resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
    await expect(setupPlan({
        input: { ...validRequest, appChildren: [existingAppChild, newAppChild('outsider')] },
        context: requesterContext,
    })).resolves.toMatchObject({ ok: false, errorCode: 'machine_setup_app_plan_changed' });
    expect(seenInputs).toEqual([]);
});
