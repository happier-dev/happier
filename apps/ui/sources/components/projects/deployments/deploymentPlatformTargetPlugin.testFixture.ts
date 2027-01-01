import { definePlugin, deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetPreparationBaseV1ProtocolSchema,
  DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema,
  type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { DeploymentTargetLinkProviderContentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/v2';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ScmHostingRepositoryIdentityV1ProtocolSchema } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { HomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';

export const DEPLOYMENT_TARGETS_TEST_SERVICE = { pluginId: 'com.example.cloud', localId: 'cloud-account' };
export const DEPLOYMENT_TARGETS_TEST_EXECUTION = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } } as const;

/** Remote Machine boundary: the real front door dispatches to the authored SDK Action. */
export async function answerDeploymentTargetInspectForHome(params: Readonly<{
  homes: HomeGovernanceHarness; serverId: string; accountId: string; machineId: string;
  plugin: ReturnType<typeof createDeploymentTargetsTestPlugin>;
  additionalMachines?: readonly Readonly<{ machineId: string }>[];
}>) {
  const kit = await createPluginTestkit({ manifest: params.plugin.manifest, module: params.plugin });
  await answerExternalActionAccountForHome(params.homes, params.serverId, {
    machineId: params.machineId, installationId: `${params.machineId}-installation`,
    actionId: 'action.invoke', tokenEpoch: 0,
    additionalMachines: params.additionalMachines?.map(({ machineId }) => ({ machineId, installationId: `${machineId}-installation` })),
    execute: async (raw, context) => {
      const input = getActionSpec('action.invoke').inputSchema.parse(raw);
      if (input.action.pluginId !== params.plugin.manifest.id) throw new Error('Unexpected remote plugin');
      if (context.invocation.surface !== 'ui' && context.invocation.surface !== 'cli') {
        throw new Error('Expected a declared UI or CLI deployment target inspection');
      }
      try {
        return await kit.invokeAction(input.action.localId, StrictJsonValueSchema.parse(input.input ?? null), {
          surface: context.invocation.surface,
          accountScope: { serverId: params.serverId, accountId: params.accountId },
          ...(context.signal ? { signal: context.signal } : {}),
        });
      } catch (error) {
        if (!(error instanceof PluginError)) throw error;
        // The daemon keeps a PluginError's details on the Action failure.
        return { ok: false, errorCode: error.code, error: error.message,
          ...(error.data?.details === undefined ? {} : { details: error.data.details }) };
      }
    },
    failure: result => typeof result === 'object' && result !== null && 'errorCode' in result
      && typeof result.errorCode === 'string' && 'error' in result && typeof result.error === 'string'
      ? { errorCode: result.errorCode, error: result.error, ...('details' in result ? { details: result.details } : {}) } : null,
  });
  return kit;
}

/** A third-party plugin declaring two runtime platforms, Alpha and Beta, through the public deployment target contract. */
export function createDeploymentTargetsTestPlugin(pluginId: string, runInspect: (name: string, input: JsonValue) => Promise<void> = async () => {},
  options: Readonly<{ emptyChoices?: boolean; upload?: boolean; create?: boolean; teardown?: boolean; database?: boolean; plans?: boolean; reviewNotice?: string; createProductionBranch?: boolean;
    /** The platform Beta stands in for; the private Broker serves Vercel's only. */
    betaTargetKind?: string;
    createSourceMethod?: 'gitIntegration' | 'upload';
    /** Beta declares its existing-resource field and Create's name field as one resource (Setup's card). */
    createResourceField?: boolean;
    createNameRule?: Parameters<typeof deploymentTargetRoleWithNativeSelectorV1>[2];
    /** Like Railway, use the same path for the existing resource and the new resource's environment. */
    sharedResourceAndEnvironmentPath?: boolean;
    /** Inspect of beta refuses with a declared Create recovery that asks for these production branch choices. */
    recoveryChoices?: readonly string[];
    buildRuntime?: Readonly<{ name: string; version: string; pin: string; tool: string; toolVersion: string }> }> = {}) {
  const createSourceMethod = options.createSourceMethod ?? 'upload';
  const betaResourcePath = options.sharedResourceAndEnvironmentPath ? 'providerEnvironment' : 'beta';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const execution = DEPLOYMENT_TARGETS_TEST_EXECUTION;
  const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
  const nativeSelectorSchema = { ...closed, properties: { kind: { type: 'string', const: 'production' } },
    required: ['kind'] } satisfies PluginJsonSchemaV2;
  const withSelector = (schema: PluginJsonSchemaV2) => deploymentTargetRoleWithNativeSelectorV1(schema, nativeSelectorSchema);
  const linkResult = withSelector(DeploymentTargetLinkProviderContentV1ProtocolSchema.jsonSchema);
  // Dated display facts, as a platform plugin declares them (Protocol DeploymentTargetPlanV1); both platforms declare them.
  const declaredPlans = options.plans ? { description: 'Hosting for web apps', plans: [{ id: 'free', title: 'Free',
          price: { amount: '0', currency: 'USD', unit: 'month' }, facts: [{ label: 'Requests', value: '100,000 a day' }],
          included: ['Automatic HTTPS'], source: { url: 'https://alpha.example/pricing', checkedAt: '2026-11-16' } },
        { id: 'pro', title: 'Pro', price: { amount: '20', currency: 'USD', unit: 'month' },
          facts: [{ label: 'Credit', price: { amount: '20', currency: 'USD', unit: 'month' } }],
          included: ['Preview deployments'], source: { url: 'https://alpha.example/pricing', checkedAt: '2026-11-16' } }] } : {};
  const inspect = (name: string) => ({
    title: `Inspect ${name}`, execution, surfaces: ['ui', 'cli'], dangerLevel: 'safe', readOnly: true,
    hostAccess: [`${name}.manage`],
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: `${name}.manage` }],
    inputSchema: withSelector({ ...DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema,
      properties: { ...DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema.properties, [name]: { type: 'string' },
        repository: ScmHostingRepositoryIdentityV1ProtocolSchema.jsonSchema } }),
    resultSchema: options.reviewNotice ? { anyOf: [linkResult,
      { type: 'object' as const, additionalProperties: false, required: ['preparedNative'], properties: { preparedNative: {
        type: 'object' as const, additionalProperties: false, required: ['reviewNotice'], properties: { reviewNotice: { type: 'string' as const },
          buildRuntime: { type: 'object' as const, additionalProperties: false, required: ['name', 'version', 'pin', 'tool', 'toolVersion'],
            properties: { name: { type: 'string' as const }, version: { type: 'string' as const }, pin: { type: 'string' as const }, tool: { type: 'string' as const },
              toolVersion: { type: 'string' as const } } } } } } }] }
      : linkResult,
    inputHints: { fields: [{ path: name === 'beta' ? betaResourcePath : name, title: `${name} region`, widget: 'select', required: true,
      ...(options.emptyChoices ? { inputType: { pluginId, localId: 'region-choice' } }
        : { options: [{ value: `${name}-west`, label: `${name} West` }] }) },
      { path: 'providerAccountId', title: 'Account', widget: 'text', required: true },
      ...(name === 'beta' && options.sharedResourceAndEnvironmentPath ? []
        : [{ path: 'providerEnvironment', title: 'Environment', widget: 'json', required: true }] as const)] },
    run: async (input: JsonValue): Promise<JsonValue> => {
      if (!isJsonObject(input)) throw new Error('Expected admitted object');
      const admitted = input;
      const credentialPrincipal = admitted.credentialPrincipal;
      if (credentialPrincipal === undefined) throw new Error('Expected admitted credential principal');
      await runInspect(name, input);
      if (options.recoveryChoices && name === 'beta' && typeof admitted.beta === 'string') {
        throw new PluginError({ code: 'beta_build_missing', details: { remedy: 'This project has no build yet.', createRecovery: {
          kind: 'create', fields: ['productionBranch'], providerCreate: { existingResource: true, resourceName: admitted.beta,
            providerIdentity: { providerAccountId: 'cloud', providerResourceId: admitted.beta, providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } } } });
      }
      // A draft before Create names no resource; the platform answers with what creating one will mean (U8 contract).
      if (options.reviewNotice && admitted[name] === undefined) return { preparedNative: { reviewNotice: options.reviewNotice,
        ...(options.buildRuntime ? { buildRuntime: options.buildRuntime } : {}) } };
      return { credentialPrincipal,
        ...(options.reviewNotice ? { preparedNative: { projectName: String(admitted[name]), reviewNotice: options.reviewNotice } } : {}),
        providerIdentity: { providerAccountId: 'cloud', providerResourceId: String(admitted[name]), providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } } };
    },
  } as const);
  const lifecycle = { title: 'Deploy', execution, surfaces: ['plugin'], dangerLevel: 'writesLocal', readOnly: false,
    resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema, run: async () => ({ v: 1, state: 'succeeded', observedAtMs: 1 }) } as const;
  return definePlugin({ id: pluginId, version: '1.0.0', displayName: 'Independent Cloud',
    ...(options.emptyChoices ? {
      inputTypes: { 'region-choice': { title: 'Region', semantic: 'region-choice', valueSchema: { type: 'string' },
        options: { resource: 'region-choices' } } },
      resources: { 'region-choices': { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global', execution,
        runtime: { async read() { return JSON.stringify({ options: [] }); }, observe() { return { dispose() {} }; } } } },
    } as const : {}),
    hostAccess: { required: ['alpha', 'beta'].map(name => ({ id: `${name}.manage`, capability: 'connectedAccounts', reason: `Use ${name}.`,
      scope: { serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] } } as const)), optional: [] },
    actions: { 'inspect-alpha': inspect('alpha'), 'inspect-beta': inspect('beta'),
      ...(options.create ? { 'create-beta': { ...inspect('beta'), title: 'Create Beta project', dangerLevel: 'writesRemote', readOnly: false,
        confirmation: { title: 'Create this provider project?' }, inputSchema: deploymentTargetRoleWithNativeSelectorV1(
          DeploymentTargetRoleInputProtocolSchemasV1.create.jsonSchema, nativeSelectorSchema, options.createNameRule),
        resultSchema: linkResult,
        inputHints: { fields: [
          { path: 'providerAccountId', title: 'Account', widget: 'text', required: true },
          { path: 'resourceName', title: 'Project name', widget: 'text', required: true },
          ...(options.createProductionBranch ? [{ path: 'productionBranch', title: 'Production branch', widget: 'text', required: true }] as const : []),
          ...(options.recoveryChoices ? [{ path: 'productionBranch', title: 'Production branch', widget: 'select',
            options: options.recoveryChoices.map(value => ({ value, label: value })) }] as const : []),
          { path: 'providerEnvironment', title: 'Environment', widget: 'json', required: true, defaultValue: { kind: 'native', selection: { kind: 'production' } } },
          { path: 'sourceMethod', title: 'Source method', widget: 'select', required: true, defaultValue: createSourceMethod,
            options: [{ value: createSourceMethod, label: createSourceMethod === 'gitIntegration' ? 'Git integration' : 'Upload' }] },
        ] },
        run: async (input: JsonValue): Promise<JsonValue> => {
          if (!isJsonObject(input) || input.credentialPrincipal === undefined)
            throw new Error('Expected admitted create input');
          return { credentialPrincipal: input.credentialPrincipal,
            providerIdentity: { providerAccountId: String(input.providerAccountId), providerResourceId: 'created-beta', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } } };
        },
      } } as const : {}),
      link: { ...inspect('alpha'), title: 'Link', dangerLevel: 'writesLocal', readOnly: false, confirmation: { title: 'Link this target?' } },
      deploy: { ...lifecycle, inputSchema: withSelector(DeploymentTargetRoleInputProtocolSchemasV1.deploy.jsonSchema) },
      ...(options.upload ? { upload: { ...lifecycle, execution: { target: 'daemon' },
        inputSchema: withSelector(DeploymentTargetRoleInputProtocolSchemasV1.uploadDeploy.jsonSchema) } } as const : {}),
      observe: { ...lifecycle, dangerLevel: 'safe', readOnly: true, inputSchema: withSelector(DeploymentTargetRoleInputProtocolSchemasV1.observe.jsonSchema) },
      ...(options.teardown ? { 'teardown-beta': { ...lifecycle, title: 'Delete the linked Beta project', dangerLevel: 'writesRemote',
        confirmation: { title: 'Delete this Beta project and its deployments?' },
        inputSchema: withSelector(DeploymentTargetRoleInputProtocolSchemasV1.teardown.jsonSchema) } } as const : {}) },
    deploymentTargets: {
      alpha: { role: 'runtime', title: 'Alpha runtime', targetKind: 'alpha', icon: 'server-outline', targetSchema: closed, linkSchema: closed, nativeSelectorSchema,
        ...declaredPlans,
        actions: { inspect: 'inspect-alpha', link: 'link', deploy: 'deploy', observe: 'observe' } },
      beta: { role: 'runtime', title: 'Beta runtime', targetKind: options.betaTargetKind ?? 'beta', icon: 'server-outline', targetSchema: closed, linkSchema: closed, nativeSelectorSchema,
        ...declaredPlans,
        ...(options.createResourceField ? { createResourceField: { existingPath: betaResourcePath, namePath: 'resourceName', label: 'Beta project',
          ...(options.createNameRule ? { nameRule: options.createNameRule } : {}) } } : {}),
        ...(options.upload ? { sources: { gitIntegration: [], upload: true } } : {}),
        actions: { inspect: 'inspect-beta', link: 'link', deploy: 'deploy', observe: 'observe',
          ...(options.create ? { create: 'create-beta' } : {}),
          ...(options.upload ? { uploadDeploy: 'upload' } : {}),
          ...(options.teardown ? { teardown: 'teardown-beta' } : {}) } },
      ...(options.database ? { database: { role: 'data', title: 'Managed Postgres', targetKind: 'database', icon: 'server-outline',
        targetSchema: closed, linkSchema: closed, nativeSelectorSchema } } as const : {}),
    },
  });
}
