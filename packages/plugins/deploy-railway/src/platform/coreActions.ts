import {
  DeploymentTargetLinkProviderContentV1ProtocolSchema,
  DeploymentTargetPreparationBaseV1ProtocolSchema,
  DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetRoleResultV1ProtocolSchema as output,
  deploymentTargetRoleWithNativeSelectorV1,
  settleDeploymentTargetResourceRemovalV1,
  type DeploymentTargetCancelInputV1,
  type DeploymentTargetCreateInputV1,
  type DeploymentTargetDeployInputV1,
  type DeploymentTargetObserveInputV1,
  type DeploymentTargetPreparationBaseV1,
  type DeploymentTargetRepositoryAccessV1,
  type DeploymentTargetRoleResultV1,
  type DeploymentTargetRollbackInputV1,
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ScmHostingRepositoryIdentityV1ProtocolSchema, type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { createRailwayProjectOperations, RailwayNativeError } from '@happier-dev/railway-api';
import { projectRailwayFailure, railwayAccountAction, railwayGraphql, railwayRequest, type RailwayAccountIo } from './account.js';
import { railwayCreateSelectorSchema, railwayRoleInput, readRailwayCoordinates, type RailwayCreateEnvironment, type RailwayEnvironment } from './coordinates.js';
import { createRailwayProject } from './createScope.js';
import { createOptionsInputHints, optionsInputHints, railwayEnvironmentOptionSchema } from './options.js';

type Preparation = Omit<DeploymentTargetPreparationBaseV1, 'providerEnvironment'> & {
  providerEnvironment: RailwayEnvironment;
  repository?: DeploymentTargetRepositoryAccessV1['repository'];
};
type Coordinates = ReturnType<typeof readRailwayCoordinates>;
// Railway accepts display names with spaces and documents a 32-character maximum.
// https://docs.railway.com/services#constraints
// https://docs.railway.com/infrastructure-as-code/reference#services
export const serviceCreateResourceField = { existingPath: 'providerEnvironment', namePath: 'resourceName', label: { key: 'bundledPlugins.shared.service', fallback: 'Service' },
  nameRule: { maxLength: 32, description: { key: 'plugins.deployRailway.text.useAServiceNameOf32Characters', fallback: 'Use a service name of 32 characters or fewer.' } } } as const;
type CreateInput = Omit<DeploymentTargetCreateInputV1, 'providerEnvironment'> & { providerEnvironment: RailwayCreateEnvironment };
const createService = `mutation CreateGitService($input: ServiceCreateInput!) {
  serviceCreate(input: $input) { id projectId name }
}`;

const serviceFields = 'environmentId serviceId service { projectId }';
const deploymentFields = 'id projectId serviceId environmentId status meta';
const inspectService = `query InspectRepository($environmentId: String!, $serviceId: String!, $repo: String!) {
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) { ${serviceFields} serviceName source { repo } }
  gitHubRepoAccessAvailable(fullRepoName: $repo) { hasAccess isPublic }
}`;
const readConnectedBranch = `query ReadConnectedBranch($projectId: String!, $environmentId: String!, $serviceId: String!) {
  deploymentTriggers(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId) {
    edges { node { branch } }
    pageInfo { hasNextPage }
  }
}`;
const submitDeploy = `mutation DeployReviewedCommit($environmentId: String!, $serviceId: String!, $commitSha: String) {
  serviceInstanceDeployV2(environmentId: $environmentId, serviceId: $serviceId, commitSha: $commitSha)
}`;
const observeDeployment = `query ObserveDeployment($id: String!, $environmentId: String!, $serviceId: String!) {
  deployment(id: $id) { ${deploymentFields} }
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) {
    ${serviceFields} latestDeployment { id } activeDeployments { id } domains { serviceDomains { domain syncStatus } }
  }
}`;
const readDeployment = `query ReadDeployment($id: String!) { deployment(id: $id) { ${deploymentFields} } }`;
const cancelDeployment = `mutation CancelDeployment($id: String!) { deploymentCancel(id: $id) }`;
const readRollbackSource = `query ReadDeploymentForRollback($id: String!, $environmentId: String!, $serviceId: String!) {
  deployment(id: $id) { ${deploymentFields} snapshotId }
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) { latestDeployment { id } }
}`;
const readLatestDeployment = `query ReadLatestDeployment($environmentId: String!, $serviceId: String!) {
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) { ${serviceFields} latestDeployment { ${deploymentFields} snapshotId } }
}`;
// Railway acknowledges a rollback with a Boolean only. The deployment it creates names its cause and restores the same snapshot.
const rollbackDeployment = `mutation RollbackDeployment($id: String!) { deploymentRollback(id: $id) }`;

const preparation = railwayRoleInput(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema);
export const railwayLinkContentSchema = railwayRoleInput(DeploymentTargetLinkProviderContentV1ProtocolSchema.jsonSchema);

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function exactService(value: unknown, scope: Coordinates) {
  const service = object(value);
  if (!service || service.environmentId !== scope.environmentId || service.serviceId !== scope.serviceId
    || object(service.service)?.projectId !== scope.projectId) throw new PluginError({ code: 'target_mismatch' });
  return service;
}

function exactDeployment(value: unknown, scope: Coordinates, deploymentId: string) {
  const deployment = object(value);
  if (!deployment || deployment.id !== deploymentId || deployment.projectId !== scope.projectId
    || deployment.environmentId !== scope.environmentId || deployment.serviceId !== scope.serviceId) {
    throw new PluginError({ code: 'target_mismatch' });
  }
  return deployment;
}

function linkedContent(input: Preparation, facts: Pick<Preparation, 'repositoryAccess' | 'preparedNative'>) {
  if (!facts.preparedNative || !input.providerIdentity) throw new PluginError({ code: 'deployment_content_unavailable' });
  return {
    credentialPrincipal: input.credentialPrincipal, providerIdentity: input.providerIdentity,
    providerEnvironment: input.providerEnvironment, sourceMethod: 'gitIntegration',
    ...(facts.repositoryAccess ? { repositoryAccess: facts.repositoryAccess } : {}),
    preparedNative: facts.preparedNative,
  };
}

function selectedScope(input: Preparation) {
  const { providerEnvironment } = input;
  // The closed Action schema owns operand shape. Only compare the supplied custody identities here.
  const { projectId, environmentId, serviceId } = providerEnvironment.selection;
  if (!serviceId) throw new PluginError({ code: 'target_mismatch' });
  const providerIdentity = input.providerIdentity
    ?? { providerAccountId: projectId, providerResourceId: serviceId, providerEnvironment: environmentId };
  if (input.providerAccountId !== undefined && input.providerAccountId !== projectId) {
    throw new PluginError({ code: 'target_mismatch' });
  }
  return { providerIdentity, coordinates: readRailwayCoordinates({ providerIdentity, providerEnvironment }) };
}

async function create(input: CreateInput, context: PluginAccountActionContext) {
  const { repository, productionBranch, resourceName, providerAccountId } = input;
  if (input.existingResource) throw new PluginError({ code: 'unsupported_action',
    details: { phase: 'link', reason: 'existing_resource_create_unsupported' } });
  if (!repository) throw new PluginError({ code: 'repository_required' });
  if (repository.kind !== 'github' || repository.deployment !== 'https://github.com') {
    throw new PluginError({ code: 'deployment_source_forge_unsupported' });
  }
  const selection = input.providerEnvironment.selection;
  if (!providerAccountId || ('projectId' in selection
    && (providerAccountId !== selection.projectId || selection.serviceId !== undefined))) throw new PluginError({ code: 'target_mismatch' });
  if (!productionBranch || (input.sourceMethod !== undefined && input.sourceMethod !== 'gitIntegration')) {
    throw new PluginError({ code: 'invalid_parameters' });
  }
  const scope = 'projectName' in selection
    ? await createRailwayProject({ name: selection.projectName, workspaceId: providerAccountId }, context)
        .then(({ project, environment }) => ({ projectId: project.id, environmentId: environment.id }))
    : selection;
  const { projectId, environmentId } = scope;
  try {
    const result = await railwayGraphql(context)(createService, { input: {
      projectId, environmentId, name: resourceName, source: { repo: repository.repository }, branch: productionBranch,
    } });
    const service = object(result.serviceCreate);
    if (!service || service.projectId !== projectId || typeof service.id !== 'string' || !service.id
      || typeof service.name !== 'string' || !service.name) throw new RailwayNativeError('railway_invalid_response');
    return linkedContent({ ...input,
      providerIdentity: { providerAccountId: projectId, providerEnvironment: environmentId, providerResourceId: service.id },
      providerEnvironment: { kind: 'native', selection: { projectId, environmentId, serviceId: service.id } },
    }, { repositoryAccess: { status: 'ready', repository }, preparedNative: { projectName: service.name } });
  } catch (error) {
    return projectRailwayFailure(error, context, 'create', true);
  }
}

async function inspect(value: JsonValue, context: RailwayAccountIo) {
  const input = value as unknown as Preparation;
  const { repository } = input;
  if (!repository) throw new PluginError({ code: 'repository_required' });
  if (repository.kind !== 'github' || repository.deployment !== 'https://github.com') {
    throw new PluginError({ code: 'deployment_source_forge_unsupported' });
  }
  const { providerIdentity, coordinates } = selectedScope(input);
  try {
    const { serviceInstance, gitHubRepoAccessAvailable } = await railwayGraphql(context)(inspectService, {
      environmentId: coordinates.environmentId, serviceId: coordinates.serviceId, repo: repository.repository,
    });
    const service = exactService(serviceInstance, coordinates);
    const grant = object(gitHubRepoAccessAvailable)?.hasAccess;
    if (typeof grant !== 'boolean' || typeof service.serviceName !== 'string' || !service.serviceName) {
      throw new PluginError({ code: 'provider_response_invalid' });
    }
    const repo = object(service.source)?.repo;
    const ready = grant && typeof repo === 'string' && repo.toLowerCase() === repository.repository.toLowerCase();
    return linkedContent({ ...input, providerIdentity }, {
      preparedNative: { projectName: service.serviceName },
      repositoryAccess: ready ? { status: 'ready', repository } : {
        status: 'needsGitAccess', repository,
        grantUrl: grant ? 'https://docs.railway.com/services#deploying-from-a-github-repo' : 'https://github.com/apps/railway-app',
      },
    });
  } catch (error) {
    return projectRailwayFailure(error, context, 'inspect');
  }
}

function statusOf(status: unknown, withdrawn: boolean): DeploymentTargetRoleResultV1['state'] {
  // Railway marks aborted attempts REMOVED. Normal deployments also move to REMOVED when superseded.
  if (withdrawn && status === 'REMOVED') return 'cancelled';
  switch (status) {
    case 'INITIALIZING': case 'QUEUED': case 'WAITING': case 'NEEDS_APPROVAL': return 'queued';
    case 'BUILDING': case 'DEPLOYING': case 'REMOVING': return 'running';
    case 'SLEEPING': case 'SUCCESS': return 'succeeded';
    case 'CRASHED': case 'FAILED': case 'SKIPPED': case 'REMOVED': return 'failed';
    default: return 'outcome_unknown';
  }
}

function projectDeployment(deployment: Record<string, unknown>, deploymentId: string,
  options: Readonly<{ withdrawn?: boolean; urls?: string[]; observedAtMs?: number }> = {}): DeploymentTargetRoleResultV1 {
  const builtSha = object(deployment.meta)?.commitHash;
  const status = deployment.status;
  const state = statusOf(status, options.withdrawn === true);
  return {
    v: 1, state,
    ...(state === 'failed' && typeof status === 'string' ? { failureCause: {
      phase: 'deployment.railway.observe', errorClass: 'Error', errorCode: 'deployment_failed',
      httpStatus: null, nativeErrorCode: status,
    } } : {}),
    providerDeploymentId: deploymentId, observedAtMs: options.observedAtMs ?? Date.now(),
    ...(typeof builtSha === 'string' && /^[0-9a-f]{40}$/i.test(builtSha) ? { builtSha } : {}),
    ...(options.urls?.length ? { urls: options.urls, builtInUrls: options.urls } : {}),
  };
}

function deploymentId(input: DeploymentTargetObserveInputV1): string {
  if (!input.providerDeploymentId) throw new PluginError({ code: 'deployment_content_unavailable' });
  return input.providerDeploymentId;
}

async function observe(input: DeploymentTargetObserveInputV1, context: RailwayAccountIo): Promise<DeploymentTargetRoleResultV1> {
  if (input.operation === 'teardown') return removeServiceInstance(input, context, true);
  if ((input.operation === 'deploy' || input.operation === 'rollback') && !input.providerDeploymentId) {
    return { v: 1, state: 'outcome_unknown', observedAtMs: context.now?.() ?? Date.now() };
  }
  const { environmentId, serviceId, ...project } = readRailwayCoordinates(input);
  const scope = { ...project, environmentId, serviceId };
  const id = deploymentId(input);
  try {
    const result = await railwayGraphql(context)(observeDeployment, { id, environmentId, serviceId });
    const deployment = result.deployment === null ? null : exactDeployment(result.deployment, scope, id);
    const service = result.serviceInstance === null ? null : exactService(result.serviceInstance, scope);
    const activeDeployments = service === null ? [] : service.activeDeployments;
    if (!Array.isArray(activeDeployments)) throw new PluginError({ code: 'provider_response_invalid' });
    // Another version serves in its place, so this one did not fail.
    const withdrawn = activeDeployments.some(entry => object(entry)?.id !== id);
    const observedAtMs = context.now?.() ?? Date.now();
    if (service === null || deployment === null || (service.latestDeployment === null && activeDeployments.length === 0)) {
      return { v: 1, state: withdrawn ? 'cancelled' : 'failed', providerDeploymentId: id, observedAtMs };
    }
    const serviceDomains = object(service.domains)?.serviceDomains;
    const urls = activeDeployments.some(entry => object(entry)?.id === id) && Array.isArray(serviceDomains)
      ? serviceDomains.flatMap(entry => {
        const domain = object(entry);
        return domain?.syncStatus === 'ACTIVE' && typeof domain.domain === 'string' && domain.domain.includes('.')
          ? ['https://' + domain.domain] : [];
      })
      : [];
    return projectDeployment(deployment, id, { withdrawn, urls, observedAtMs });
  } catch (error) {
    return projectRailwayFailure(error, context, 'observe');
  }
}

function removeServiceInstance(input: DeploymentTargetObserveInputV1, context: RailwayAccountIo, observeOnly: boolean) {
  const { projectId, environmentId, serviceId } = readRailwayCoordinates(input);
  const { deleteServiceInstance, observeServiceAbsent } = createRailwayProjectOperations(railwayRequest(context), context.signal);
  return settleDeploymentTargetResourceRemovalV1({
    ...(observeOnly ? {} : { remove: async () => {
      try {
        return await deleteServiceInstance({ serviceId, environmentId });
      } catch (error) {
        return projectRailwayFailure(error, context, 'teardown.send', true);
      }
    } }),
    observeAbsent: () => observeServiceAbsent({ projectId, environmentId, serviceId }),
    now: Date.now,
    providerDeploymentId: input.providerDeploymentId,
  });
}

async function deploy(input: DeploymentTargetDeployInputV1, context: RailwayAccountIo): Promise<DeploymentTargetRoleResultV1> {
  if (input.providerDeploymentId) return observe(input, context);
  const source = input.sourceIntent;
  if (source.kind !== 'repository' && source.kind !== 'repositoryRef') throw new PluginError({ code: 'repository_required' });
  const commitSha = source.kind === 'repository' ? source.sha : source.commitSha;
  const { projectId, environmentId, serviceId } = readRailwayCoordinates(input);
  const graphql = railwayGraphql(context);
  if (source.kind === 'repositoryRef' && source.branch && !commitSha) {
    let connectedBranch: unknown;
    try {
      const result = await graphql(readConnectedBranch, { projectId, environmentId, serviceId });
      const triggers = object(result.deploymentTriggers);
      const edges: unknown = triggers?.edges;
      if (object(triggers?.pageInfo)?.hasNextPage === false && Array.isArray(edges) && edges.length === 1) {
        connectedBranch = object(object(edges[0])?.node)?.branch;
      }
    } catch {
      context.signal.throwIfAborted();
    }
    if (!connectedBranch || connectedBranch !== source.branch.replace(/^refs\/heads\//, '')) {
      throw new PluginError({ code: 'deployment_source_unavailable', retryable: false, effectAttempted: false,
        details: { phase: 'source' } });
    }
  }
  try {
    // The source owner already reconciled the retained link with the reviewed repository.
    const result = await graphql(submitDeploy, { environmentId, serviceId, ...(commitSha ? { commitSha } : {}) });
    if (typeof result.serviceInstanceDeployV2 !== 'string' || !result.serviceInstanceDeployV2) {
      throw new PluginError({ code: 'outcome_unknown', retryable: false });
    }
    return { v: 1, state: 'queued', providerDeploymentId: result.serviceInstanceDeployV2, observedAtMs: context.now?.() ?? Date.now() };
  } catch (error) {
    return projectRailwayFailure(error, context, 'send', true);
  }
}

async function rollback(input: DeploymentTargetRollbackInputV1, context: RailwayAccountIo): Promise<DeploymentTargetRoleResultV1> {
  if (input.providerDeploymentId) return observe(input, context);
  const scope = readRailwayCoordinates(input);
  const { environmentId, serviceId } = scope;
  const id = input.priorDeployment.providerDeploymentId;
  const graphql = railwayGraphql(context);
  let snapshotId: unknown;
  let latestId: unknown;
  try {
    const { deployment, serviceInstance } = await graphql(readRollbackSource, { id, environmentId, serviceId });
    snapshotId = exactDeployment(deployment, scope, id).snapshotId;
    const latest = object(serviceInstance)?.latestDeployment;
    latestId = latest === null ? null : object(latest)?.id;
  } catch (error) {
    return projectRailwayFailure(error, context, 'rollback.read');
  }
  try {
    const result = await graphql(rollbackDeployment, { id });
    if (result.deploymentRollback === false) throw new PluginError({ code: 'provider_request_failed', retryable: false });
    if (result.deploymentRollback !== true) throw new PluginError({ code: 'outcome_unknown', retryable: false });
    const observedAtMs = context.now?.() ?? Date.now();
    if (typeof snapshotId === 'string' && (latestId === null || typeof latestId === 'string')) try {
      const { serviceInstance } = await graphql(readLatestDeployment, { environmentId, serviceId });
      const latest = object(exactService(serviceInstance, scope).latestDeployment);
      if (typeof latest?.id === 'string' && latest.id !== latestId && latest.snapshotId === snapshotId
        && object(latest.meta)?.reason === 'rollback') {
        return projectDeployment(exactDeployment(latest, scope, latest.id), latest.id, { observedAtMs });
      }
    } catch {
      // Railway accepted the rollback; a failed read leaves its result unknown.
      context.signal.throwIfAborted();
    }
    return { v: 1, state: 'outcome_unknown', observedAtMs };
  } catch (error) {
    return projectRailwayFailure(error, context, 'rollback.send', true);
  }
}

async function cancel(input: DeploymentTargetCancelInputV1, context: RailwayAccountIo): Promise<DeploymentTargetRoleResultV1> {
  const id = deploymentId(input);
  const scope = readRailwayCoordinates(input);
  const graphql = railwayGraphql(context);
  try {
    const acknowledgement = await graphql(cancelDeployment, { id });
    if (acknowledgement.deploymentCancel === true) {
      // The write acknowledges cancellation even when the exact deployment is no longer readable.
      return { v: 1, state: 'cancelled', providerDeploymentId: id, observedAtMs: Date.now() };
    }
    const { deployment } = await graphql(readDeployment, { id });
    return projectDeployment(exactDeployment(deployment, scope, id), id, { withdrawn: true });
  } catch (error) {
    return projectRailwayFailure(error, context, 'cancel', true);
  }
}

export const railwayLifecycleActions = {
  deploy: { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.deployTheReviewedCommitToRailway', fallback: 'Deploy the reviewed commit to Railway' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployRailway.text.deployThisReviewedCommitToRailwayQuestion', fallback: 'Deploy this reviewed commit to Railway?' } },
    inputSchema: railwayRoleInput(inputs.deploy.jsonSchema), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: RailwayAccountIo) => deploy(value as unknown as DeploymentTargetDeployInputV1, context) },
  observe: { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.observeTheSelectedRailwayDeployment', fallback: 'Observe the selected Railway deployment' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: railwayRoleInput(inputs.observe.jsonSchema), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: RailwayAccountIo) => observe(value as unknown as DeploymentTargetObserveInputV1, context) },
  rollback: { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.rollBackTheSelectedRailwayDeployment', fallback: 'Roll back the selected Railway deployment' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployRailway.text.rollBackToThisRailwayDeploymentQuestion', fallback: 'Roll back to this Railway deployment?' } },
    inputSchema: railwayRoleInput(inputs.rollback.jsonSchema), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: RailwayAccountIo) => rollback(value as unknown as DeploymentTargetRollbackInputV1, context) },
  cancel: { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.cancelTheSelectedRailwayDeployment', fallback: 'Cancel the selected Railway deployment' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployRailway.text.cancelThisRailwayDeploymentQuestion', fallback: 'Cancel this Railway deployment?' } },
    inputSchema: railwayRoleInput(inputs.cancel.jsonSchema), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: RailwayAccountIo) => cancel(value as unknown as DeploymentTargetCancelInputV1, context) },
} as const;

type RailwayInspectAction = Omit<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>, 'inputSchema'> & {
  inputSchema: PluginJsonSchema;
  run(value: JsonValue, context: RailwayAccountIo): Promise<JsonValue>;
};

export const railwayInspectAction: RailwayInspectAction = { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.checkTheSelectedRailwayService', fallback: 'Check the selected Railway service' },
  description: "Read the selected Railway service and verify its repository and environment before linking it for deploys.",
  surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'],
  dangerLevel: 'safe', readOnly: true, returnsContent: 'none', inputSchema: { ...preparation, properties: {
    ...preparation.properties, repository: ScmHostingRepositoryIdentityV1ProtocolSchema.jsonSchema,
    railwayEnvironmentId: railwayEnvironmentOptionSchema,
  } }, inputHints: optionsInputHints, resultSchema: railwayLinkContentSchema, run: inspect };

/** Annotated with the public declaration type so declaration emit names only SDK exports. */
export const coreActions: Readonly<Record<
  'service-create' | 'targets-inspect-v1' | 'service-link' | keyof typeof railwayLifecycleActions | 'teardown',
  PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>
>> = {
  ...railwayLifecycleActions,
  'service-create': { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.createARailwayService', fallback: 'Create a Railway service' },
  description: "Create a Git-connected service for the reviewed repository in the selected Railway project and environment.", surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'],
    dangerLevel: 'writesRemote', changesAccount: true, readOnly: false, confirmation: {
      title: { key: 'plugins.deployRailway.text.createThisGitConnectedRailwayServiceQuestion', fallback: 'Create this Git-connected Railway service?' },
      body: { key: 'plugins.deployRailway.text.railwayCreatesThisServiceInEveryNon', fallback: 'Railway creates this service in every non-fork environment if the selected environment is a non-fork. Selecting a fork keeps the service in that fork.' },
    },
    inputSchema: deploymentTargetRoleWithNativeSelectorV1(inputs.create.jsonSchema, railwayCreateSelectorSchema, serviceCreateResourceField.nameRule),
    resultSchema: railwayLinkContentSchema,
    inputHints: createOptionsInputHints,
    run: (value: JsonValue, context: PluginAccountActionContext) => create(value as unknown as CreateInput, context) },
  'targets-inspect-v1': railwayInspectAction,
  'service-link': { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.linkThePreparedRailwayService', fallback: 'Link the prepared Railway service' }, dangerLevel: 'writesLocal', readOnly: false,
    confirmation: { title: { key: 'plugins.deployRailway.text.linkThisRailwayServiceQuestion', fallback: 'Link this Railway service?' } }, inputSchema: preparation, resultSchema: railwayLinkContentSchema,
    async run(value: JsonValue) {
      const input = value as unknown as Preparation;
      return linkedContent({ ...input, providerIdentity: selectedScope(input).providerIdentity }, input);
    } },
  teardown: { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.removeTheSelectedRailwayService', fallback: 'Remove the selected Railway service' }, dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: { title: { key: 'plugins.deployRailway.text.deleteThisRailwayServiceAndItsDeploymentsQuestion', fallback: 'Delete this Railway service and its deployments? The Railway project stays, even when it is empty; delete it at Railway.' } },
    inputSchema: railwayRoleInput(inputs.teardown.jsonSchema), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: PluginAccountActionContext) => removeServiceInstance(value as unknown as DeploymentTargetObserveInputV1, context, false) },
};
