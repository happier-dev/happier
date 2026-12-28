import type { PluginLocalizedStringV2 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { deploymentCreateBuildCommandPath as buildCommandPath, deploymentCreateOutputDirectoryPath as outputDirectoryPath, DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetLinkProviderContentV1ProtocolSchema as output, type DeploymentTargetCreateInputV1, type DeploymentTargetRepositoryAccessV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountActionContext, PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { failure, refuseCloudflareRole, request, type DeploymentContext } from './deploymentHttp.js';
import { isCloudflareTokenRefusal, isObject } from '../connectedAccounts/probe.js';
import { pagesWritePermission, workersBuildsEditPermission } from '../connectedAccounts/permissions.js';
import { verifyWorkerTag, workerEnvironmentKey } from './workers.js';
import { cloudflareGitGrantUrl, cloudflareGitRepository, pagesCreateSource, pagesRepositoryAccess, workerBuildsRepositoryMatches } from './pagesSource.js';
import { cloudflareReviewNotice } from './reviewNotice.js';
import { cloudflareRoleSchema, type CloudflareRoleInput } from './targetSelection.js';
import { relativeDirectory } from './pagesPrepare.js';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';
import { resolveWorkerBuildToken, workerBuildTokenChoicePath } from './buildTokens.js';

type CreateInput = CloudflareRoleInput<DeploymentTargetCreateInputV1>;
type ProductionBranchOutcome = NonNullable<NonNullable<ReturnType<typeof output.parse>['preparedNative']>['productionBranchOutcome']>;
type AccountAction = Extract<PluginActionDeclaration, { execution: { target: 'account' } }> & {
  run(value: JsonValue, context: PluginAccountActionContext): Promise<JsonValue>;
};
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function unknownOutcome(): never { throw new PluginError({ code: 'outcome_unknown', retryable: false, details: { phase: 'link' } }); }

type NativeReply = Awaited<ReturnType<typeof request>>;
function acknowledged(reply: NativeReply): unknown {
  return 'code' in reply ? refuseCloudflareRole(reply) : reply.value;
}

async function createPagesProject(io: DeploymentContext, accountId: string, name: string,
  branch: string | undefined, source: ReturnType<typeof pagesCreateSource> | null) {
  try {
    return acknowledged(await request(io, accountId, '/pages/projects', 'link', ['write', 'POST'], {
      name, production_branch: branch, ...(source ? { source } : {}),
    }));
  } catch (error) {
    if (!isPluginError(error)) throw error;
    const cause = error.data.failureCause;
    if (error.code === 'credential_unavailable' && cause?.phase === 'connected_account.http.execute') {
      throw new PluginError({ ...error.data, code: error.code,
        details: { ...(isObject(error.data.details) ? error.data.details : {}), phase: 'link', requiredPermission: pagesWritePermission } });
    }
    // Cloudflare Pages reports a missing or rejected GitHub installation as 8000011.
    // https://developers.cloudflare.com/pages/configuration/git-integration/troubleshooting/
    if (source && cause && 'nativeErrorCode' in cause && cause.nativeErrorCode === '8000011') {
      throw new PluginError({ code: 'needsGitAccess', retryable: false, effectAttempted: true,
        details: { phase: 'link', grantUrl: cloudflareGitGrantUrl('pages', accountId) }, failureCause: cause });
    }
    throw error;
  }
}

async function requireWorkersRepositoryAccess(io: DeploymentContext, accountId: string, branch: string,
  repository: Readonly<{ kind: 'github' | 'gitlab'; namespaceId: string; repositoryId: string }>) {
  const { kind, namespaceId, repositoryId } = repository;
  const query = new URLSearchParams({ branch });
  // Cloudflare analyzes the addressed repository and branch without creating a connection.
  // https://developers.cloudflare.com/api/builds/repos/config-autofill/methods/get/
  const path = `/builds/repos/${kind}/${encodeURIComponent(namespaceId)}/${encodeURIComponent(repositoryId)}/config_autofill?${query}`;
  try {
    const result = acknowledged(await request(io, accountId, path, 'source'));
    if (!isObject(result)) refuseCloudflareRole(failure('deployment_unavailable', 'source'));
  } catch (error) {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    // 12000 is a generic Not Found on this read, including for an unresolved branch.
    if (cause?.httpStatus === 404 && 'nativeErrorCode' in cause && cause.nativeErrorCode === '8000008') {
      throw new PluginError({ code: 'needsGitAccess', retryable: false, details: {
        phase: 'source', grantUrl: cloudflareGitGrantUrl('workers', accountId),
      }, failureCause: cause });
    }
    throw error;
  }
}

/** The v4 Builds write, checked 2026-11-23, is the edit permission boundary. */
async function buildsWrite(io: DeploymentContext, accountId: string, path: string, method: 'PUT' | 'POST' | 'PATCH', body: unknown) {
  try {
    return acknowledged(await request(io, accountId, path, 'link', ['write', method], body));
  } catch (error) {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    const nativeErrorCode = cause && 'nativeErrorCode' in cause ? cause.nativeErrorCode : undefined;
    if (cause && isCloudflareTokenRefusal(cause.httpStatus, nativeErrorCode)) {
      const code = 'cloudflare_builds_configuration_edit_required';
      throw new PluginError({ code, retryable: false,
        details: { phase: 'link', requiredPermission: workersBuildsEditPermission },
        failureCause: { ...cause, errorCode: code }, effectAttempted: true });
    }
    if (method === 'PUT' && cause?.httpStatus === 404
      && (nativeErrorCode === '12000' || nativeErrorCode === '8000008')) {
      throw new PluginError({ code: 'needsGitAccess', retryable: false,
        details: { phase: 'link', grantUrl: cloudflareGitGrantUrl('workers', accountId) }, failureCause: cause, effectAttempted: true });
    }
    throw error;
  }
}

/** Cloudflare stores the selection on the existing trigger. Only its acknowledgement leaves this function. */
export async function updateWorkerBuildTriggerToken(io: DeploymentContext, accountId: string, triggerUuid: string, choice: string) {
  const buildTokenUuid = await resolveWorkerBuildToken(io, accountId, choice);
  const result = await buildsWrite(io, accountId, `/builds/triggers/${encodeURIComponent(triggerUuid)}`, 'PATCH', {
    build_token_uuid: buildTokenUuid,
  });
  if (!isObject(result) || result.trigger_uuid !== triggerUuid) unknownOutcome();
}

async function createWorker(io: DeploymentContext, accountId: string, name: string, sourceMethod: ReturnType<typeof resolveDeploymentCreateSourceMethod>) {
  try {
    const native = acknowledged(await request(io, accountId, '/workers/workers', 'link', ['write', 'POST'], {
      name, subdomain: { enabled: true, previews_enabled: false },
    }));
    return { native, reused: false };
  } catch (error) {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    if (sourceMethod !== 'upload' || cause?.httpStatus !== 409 || !('nativeErrorCode' in cause)
      || cause.nativeErrorCode !== '10040') throw error;
    // The Workers scripts list omits a Worker that has never been uploaded. A name conflict identifies its exact resource.
    const path = `/workers/workers/${encodeURIComponent(name)}`;
    const found = await request(io, accountId, path, 'link');
    if ('code' in found || !isObject(found.value) || found.value.name !== name || !text(found.value.id)) throw error;
    const versions = await request(io, accountId, `${path}/versions`, 'link');
    if ('code' in versions || !Array.isArray(versions.value) || versions.value.length !== 0) throw error;
    return { native: found.value, reused: true };
  }
}

/** Native resource APIs, checked 2026-11-23. No deployment or retry.
 * https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/create/
 * https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/methods/create/
 * Neither endpoint documents an idempotency operand; the host retains recovery.
 */
async function create(input: CreateInput, context: PluginAccountActionContext, product: 'pages' | 'workers') {
  const sourceMethod = resolveDeploymentCreateSourceMethod(input);
  // An existing Worker is named by its provider identity and reviewed name. Only its Builds trigger is configured.
  const existing = input.existingResource === true;
  const repository = sourceMethod === 'gitIntegration' ? input.repository : undefined;
  const git = repository ? cloudflareGitRepository(repository) : null;
  const branch = input.productionBranch;
  if (sourceMethod === 'gitIntegration' && (!git || !branch)) throw new PluginError({ code: 'unsupported_action',
    details: { phase: 'source', reason: 'cloudflare_git_repository_and_branch_required' } });
  const source = product === 'pages' && git && branch ? pagesCreateSource(git, branch) : null;
  if (product === 'pages' && input.providerEnvironment.selection.kind !== 'production') {
    throw new PluginError({ code: 'unsupported_action', details: { phase: 'link', reason: 'pages_create_requires_production' } });
  }
  if (product === 'pages' && !input.productionBranch) throw new PluginError({ code: 'invalid_parameters',
    details: { phase: 'link', requiredDraftPath: 'productionBranch' } });
  if (product === 'workers' && input.providerEnvironment.selection.kind !== 'script') throw new PluginError({ code: 'unsupported_action',
    details: { phase: 'link', reason: 'worker_create_requires_script' } });
  const selection = input.providerEnvironment.selection;
  const outputDirectory = product === 'pages' && sourceMethod === 'upload' ? input[outputDirectoryPath]?.trim() : undefined;
  if (outputDirectory !== undefined && (!outputDirectory || !relativeDirectory(outputDirectory))) {
    throw new PluginError({ code: 'invalid_parameters', details: { phase: 'link', requiredDraftPath: outputDirectoryPath } });
  }
  const buildCommand = outputDirectory !== undefined ? input[buildCommandPath]?.trim() : undefined;
  // The reviewed provider identity is the exact Worker: its tag, Account and script key must agree with the selection.
  const identity = input.providerIdentity;
  const existingTag = existing && identity && selection.kind === 'script' && selection.scriptName === input.resourceName
    && identity.providerAccountId === input.providerAccountId && identity.providerEnvironment === workerEnvironmentKey(input.resourceName)
    && (selection.workerTag === undefined || selection.workerTag === identity.providerResourceId)
    ? identity.providerResourceId : undefined;
  if (existing && product !== 'workers') throw new PluginError({ code: 'unsupported_action',
    details: { phase: 'link', reason: 'existing_resource_create_unsupported' } });
  if (existing && (!git || !existingTag)) throw new PluginError({ code: 'invalid_parameters',
    details: { phase: 'link', requiredDraftPath: git ? 'providerIdentity' : 'repository' } });
  const http = context.services.http;
  if (!http) throw new PluginError({ code: 'client_required' });
  const io = { http, signal: context.signal, now: Date.now };
  const accountId = input.providerAccountId;
  if (existingTag) {
    const verified = await verifyWorkerTag(accountId, input.resourceName, existingTag, io);
    if (typeof verified !== 'string') refuseCloudflareRole(verified);
  }
  const builds = selection.kind === 'script' ? selection.builds : undefined;
  let repoConnectionUuid: string | undefined;
  let buildTokenUuid: string | undefined;
  if (product === 'workers' && git && repository && branch) {
    if (!builds?.repositoryId || !builds.namespaceId) throw new PluginError({ code: 'invalid_parameters',
      details: { phase: 'link', requiredDraftPath: 'providerEnvironment.selection.builds' } });
    const [token, access] = await Promise.allSettled([
      resolveWorkerBuildToken(io, accountId, builds.buildTokenChoice),
      requireWorkersRepositoryAccess(io, accountId, branch, { kind: git.kind,
        namespaceId: builds.namespaceId, repositoryId: builds.repositoryId }),
    ]);
    if (token.status === 'rejected') throw token.reason;
    if (access.status === 'rejected') throw access.reason;
    buildTokenUuid = token.value;
    // https://developers.cloudflare.com/api/resources/workers_builds/subresources/repos/subresources/connections/methods/upsert/
    const connection = await buildsWrite(io, accountId, '/builds/repos/connections', 'PUT', {
      provider_type: git.kind, provider_account_id: builds.namespaceId, provider_account_name: git.owner,
      repo_id: builds.repositoryId, repo_name: git.name,
    });
    if (!isObject(connection) || !text(connection.repo_connection_uuid)
      || !workerBuildsRepositoryMatches(connection, repository)) return unknownOutcome();
    repoConnectionUuid = connection.repo_connection_uuid;
  }
  const worker = product === 'workers' && !existingTag ? await createWorker(io, accountId, input.resourceName, sourceMethod) : null;
  const native = worker ? worker.native : existingTag ? { id: existingTag, name: input.resourceName }
    : await createPagesProject(io, accountId, input.resourceName, branch, source);
  if (!isObject(native) || !text(native.id) || !text(native.name)
    || product === 'pages' && !text(native.production_branch)) return unknownOutcome();
  const environment = product === 'pages' ? { kind: 'production' as const } : { kind: 'script' as const, scriptName: native.name };
  const providerResourceId = native.id;
  let triggerUuid: string | undefined;
  let productionBranchOutcome: ProductionBranchOutcome | undefined;
  let repositoryAccess: DeploymentTargetRepositoryAccessV1 | undefined;
  if (source && repository) repositoryAccess = pagesRepositoryAccess(native.source, repository, accountId);
  if (repoConnectionUuid && buildTokenUuid && branch && repository) {
    try {
      // The immutable Worker ID from Create is the tag used by the Builds API.
      // Configuring a trigger does not invoke the separate create-build endpoint.
      // https://developers.cloudflare.com/api/resources/workers_builds/subresources/triggers/methods/create/
      const trigger = await buildsWrite(io, accountId, '/builds/triggers', 'POST', {
        external_script_id: providerResourceId, repo_connection_uuid: repoConnectionUuid, build_token_uuid: buildTokenUuid,
        trigger_name: 'Production Deploy', branch_includes: [branch], branch_excludes: [], path_includes: ['*'], path_excludes: [],
        root_directory: '/', build_command: '', deploy_command: 'npx wrangler deploy',
      });
      if (!isObject(trigger) || !text(trigger.trigger_uuid)) unknownOutcome();
      triggerUuid = trigger.trigger_uuid;
      repositoryAccess = { status: 'ready', repository };
    } catch (error) {
      // Nothing was created for an existing Worker: its refusal is the outcome.
      if (existingTag) throw error;
      // The Worker already exists. Preserve the acknowledgment for the same link/recovery flow as Vercel.
      productionBranchOutcome = { status: 'unconfirmed', requestedBranch: branch,
        failureCause: projectActionFailureCauseV1(error, 'deployment.provider.branch') };
    }
  }
  return projectNativeJsonValueForTransport({ credentialPrincipal: input.credentialPrincipal,
    ...(worker?.reused ? { providerResourceOrigin: 'adopted' } : {}),
    providerIdentity: { providerAccountId: accountId, providerResourceId,
      providerEnvironment: product === 'pages' ? 'production' : workerEnvironmentKey(native.name) },
    providerEnvironment: { kind: 'native', selection: environment }, sourceMethod,
    ...(repositoryAccess ? { repositoryAccess } : {}),
    ...(product === 'pages' ? { providerUrl: `https://dash.cloudflare.com?to=/${encodeURIComponent(input.providerAccountId)}/pages/view/${encodeURIComponent(native.name)}` } : {}),
    preparedNative: { projectName: native.name, reviewNotice: worker?.reused
      ? 'This upload will use the existing Worker, which has no published version.'
      : cloudflareReviewNotice(product, sourceMethod),
      ...(triggerUuid ? { triggerUuid } : {}),
      ...(productionBranchOutcome ? { productionBranchOutcome } : {}),
      ...(product === 'pages' ? {
        pages: { projectMode: native.source ? 'gitIntegration' : 'directUpload', productionBranch: native.production_branch,
          ...(buildCommand ? { buildCommand } : {}),
          ...(sourceMethod === 'upload' && outputDirectory !== undefined ? { buildOutputDirectory: outputDirectory } : {}) } } : {}) } });
}

const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], placementBindings: [],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  dangerLevel: 'writesRemote', readOnly: false,
} as const;
const accountHint = { path: 'providerAccountId', title: { key: 'bundledPlugins.deployCloudflare.text.cloudflareAccount', fallback: 'Cloudflare Account' }, widget: 'select', required: true,
  optionsDraftDependencies: [],
  inputType: { pluginId: 'happier.deploy.cloudflare', localId: 'target-choice' } } as const;
const sourceMethodHint = { path: 'sourceMethod', title: { key: 'bundledPlugins.shared.sourceMethod', fallback: 'Source method' }, widget: 'select',
  options: [{ value: 'upload', label: { key: 'bundledPlugins.shared.upload', fallback: 'Upload' } }, { value: 'gitIntegration', label: { key: 'bundledPlugins.shared.gitIntegration', fallback: 'Git integration' } }] } as const;
const gitOnly = { op: 'eq', path: 'sourceMethod', value: 'gitIntegration' } as const;
const explicitRepositoryIds = { op: 'and', all: [gitOnly,
  { op: 'not', predicate: { op: 'eq', path: 'repository.kind', value: 'github' } }] } as const;
// The Pages Create API documents the alphabet. Its invalid-name response (8000003) specifies the length and dash placement.
// https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/create/
// https://github.com/cloudflare/workers-sdk/issues/3222
export const pagesCreateResourceField = { existingPath: 'preparedNative.projectName', namePath: 'resourceName', label: { key: 'bundledPlugins.shared.project', fallback: 'Project' },
  nameRule: { maxLength: 58, pattern: String.raw`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?![\s\S])`,
    description: { key: 'bundledPlugins.deployCloudflare.text.useUpTo58LowercaseLettersDigits', fallback: 'Use up to 58 lowercase letters, digits or dashes. Start and end with a letter or digit.' } } } as const;
// New Workers enable workers.dev. An existing Worker's name identifies the Worker that receives a build trigger.
// https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#limitations
export const workersCreateResourceField = { existingPath: 'providerEnvironment', namePath: 'resourceName', label: 'Worker',
  nameRule: { maxLength: 63, pattern: String.raw`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?![\s\S])`,
    description: { key: 'bundledPlugins.deployCloudflare.text.useUpTo63LettersDigitsOr', fallback: 'Use up to 63 letters, digits or dashes. Start and end with a letter or digit.' } } } as const;

export const pagesCreate: AccountAction = { ...common, changesAccount: true, title: { key: 'bundledPlugins.deployCloudflare.text.createACloudflarePagesProject', fallback: 'Create a Cloudflare Pages project' },
  description: "Create a Pages project in the selected Cloudflare account with the reviewed source method and production branch.",
  hostAccess: ['cloudflare-pages', 'deploy.manage'],
  inputSchema: cloudflareRoleSchema(inputs.create.jsonSchema, 'pages', pagesCreateResourceField.nameRule),
  resultSchema: cloudflareRoleSchema(output.jsonSchema, 'pages'),
  confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.createThisCloudflarePagesProjectProviderBilling', fallback: 'Create this Cloudflare Pages project? Provider billing may apply.' } },
  inputHints: { fields: [accountHint,
    { path: 'resourceName', title: { key: 'bundledPlugins.shared.projectName', fallback: 'Project name' }, widget: 'text', required: true },
    { path: 'productionBranch', title: { key: 'bundledPlugins.shared.productionBranch', fallback: 'Production branch' }, widget: 'text', required: true },
    sourceMethodHint,
    { path: 'providerEnvironment', title: { key: 'bundledPlugins.shared.environment', fallback: 'Environment' }, widget: 'select', required: true,
      inputType: { pluginId: 'happier.deploy.cloudflare', localId: 'new-pages-environment' },
      defaultValue: { kind: 'native', selection: { kind: 'production' } },
      options: [{ value: { kind: 'native', selection: { kind: 'production' } }, label: { key: 'bundledPlugins.shared.production', fallback: 'Production' }, icon: 'globe' }] },
    { path: buildCommandPath, title: { key: 'bundledPlugins.deployCloudflare.text.buildCommand', fallback: 'Build command' }, widget: 'text',
      visibleWhen: { op: 'eq', path: 'sourceMethod', value: 'upload' } },
    { path: outputDirectoryPath, title: { key: 'bundledPlugins.deployCloudflare.text.outputFolder', fallback: 'Output folder' }, widget: 'text', required: true,
      visibleWhen: { op: 'eq', path: 'sourceMethod', value: 'upload' } },
  ] },
  run: (value, context) => create(value as unknown as CreateInput, context, 'pages'),
};
function nativeDiscriminator(path: string, title: PluginLocalizedStringV2, value: string) {
  return { path, title, widget: 'select', defaultValue: value, options: [{ value, label: title }],
    visibleWhen: { op: 'not', predicate: { op: 'eq', path, value } } } as const;
}

export const workersCreate: AccountAction = { ...common, changesAccount: true, title: { key: 'bundledPlugins.deployCloudflare.text.createACloudflareWorker', fallback: 'Create a Cloudflare Worker' },
  description: "Create a Worker in the selected Cloudflare account and configure Git builds if the reviewed source method uses them.",
  hostAccess: ['cloudflare-workers', 'deploy.manage'],
  inputSchema: cloudflareRoleSchema(inputs.create.jsonSchema, 'workers', workersCreateResourceField.nameRule),
  resultSchema: cloudflareRoleSchema(output.jsonSchema, 'workers'),
  confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.createThisCloudflareWorkerProviderBillingMay', fallback: 'Create this Cloudflare Worker? Provider billing may apply.' } },
  inputHints: { fields: [accountHint,
    { path: 'resourceName', title: { key: 'bundledPlugins.deployCloudflare.text.workerName', fallback: 'Worker name' }, widget: 'text', required: true },
    sourceMethodHint,
    { path: 'productionBranch', title: { key: 'bundledPlugins.shared.productionBranch', fallback: 'Production branch' }, widget: 'text', requiredWhen: gitOnly, visibleWhen: gitOnly },
    nativeDiscriminator('providerEnvironment.kind', { key: 'bundledPlugins.deployCloudflare.create.nativeEnvironment', fallback: 'Native environment' }, 'native'),
    nativeDiscriminator('providerEnvironment.selection.kind', { key: 'bundledPlugins.deployCloudflare.create.workerScript', fallback: 'Worker script' }, 'script'),
    { path: 'providerEnvironment.selection.scriptName', title: { key: 'bundledPlugins.deployCloudflare.text.workerScript', fallback: 'Worker script' }, widget: 'select', required: true,
      optionsDraftDependencies: ['resourceName'],
      inputType: { pluginId: 'happier.deploy.cloudflare', localId: 'workers-target-choice' } },
    { path: 'providerEnvironment.selection.builds.repositoryId', title: { key: 'bundledPlugins.deployCloudflare.text.gitRepositoryId', fallback: 'Git repository ID' }, widget: 'text',
      requiredWhen: explicitRepositoryIds, visibleWhen: explicitRepositoryIds },
    { path: 'providerEnvironment.selection.builds.namespaceId', title: { key: 'bundledPlugins.deployCloudflare.text.gitRepositoryOwnerOrNamespaceId', fallback: 'Git repository owner or namespace ID' }, widget: 'text',
      requiredWhen: explicitRepositoryIds, visibleWhen: explicitRepositoryIds },
    { path: workerBuildTokenChoicePath, title: { key: 'bundledPlugins.deployCloudflare.text.buildToken', fallback: 'Build token' }, widget: 'select', visibleWhen: gitOnly, visibleWhenContextSlot: 'moreSettings',
      optionsDraftDependencies: ['providerAccountId'],
      inputType: { pluginId: 'happier.deploy.cloudflare', localId: 'workers-target-choice' } },
  ] },
  run: (value, context) => create(value as unknown as CreateInput, context, 'workers'),
};
