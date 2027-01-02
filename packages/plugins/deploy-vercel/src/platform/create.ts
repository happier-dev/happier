import { readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { vercelRoleSchema, vercelSelectorSchema, type VercelRoleInput } from './selection.js';
import { deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetLinkProviderContentV1ProtocolSchema as output,
  type DeploymentTargetCreateInputV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError, isPluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { normalizeScmBranchSourceRef } from '@happier-dev/plugin-sdk/scm';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountActionContext, PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import { vercelGitGrantUrl, supportsVercelGitRepository, readVercelGitLink, vercelProjectPreviewsAutoDeploy, vercelEndpoint, vercelRequest } from './operations.js';
import { productionEnvironment, targetInputHints } from './options.js';
import { pluginIdentity } from '../identity.js';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';

type CreateInput = VercelRoleInput<DeploymentTargetCreateInputV1>;
type ProductionBranchOutcome = NonNullable<NonNullable<ReturnType<typeof output.parse>['preparedNative']>['productionBranchOutcome']>;
type AccountAction = Extract<PluginActionDeclaration, { execution: { target: 'account' } }> & {
  run(input: JsonValue, context: PluginAccountActionContext): Promise<JsonValue>;
};
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function unknownOutcome(): never {
  throw new PluginError({ code: 'outcome_unknown', retryable: false, details: { phase: 'link' } });
}

// https://vercel.com/docs/project-configuration/general-settings#project-name
// https://vercel.com/docs/errors/error-list#project-name-validation
export const projectCreateResourceField = { existingPath: 'projectId', namePath: 'resourceName', label: { key: 'bundledPlugins.shared.project', fallback: 'Project' },
  nameRule: { maxLength: 100, pattern: String.raw`^(?!.*---)[a-z0-9._](?:[a-z0-9._-]*[a-z0-9._])?(?![\s\S])`,
    description: { key: 'plugins.deployVercel.text.useUpTo100LowercaseLettersDigits', fallback: 'Use up to 100 lowercase letters, digits, periods, underscores or dashes. Avoid dashes at either end and three consecutive dashes.' } } } as const;

/** Native resource creation with optional vendor-owned Git linking; never deploy or probe after dispatch.
 * https://vercel.com/docs/rest-api/projects/create-a-new-project (2026-11-12).
 * No documented idempotency key: the host owns persisted request-key recovery.
 */
export const projectCreateAction: AccountAction = {
  title: { key: 'plugins.deployVercel.text.createAVercelProject', fallback: 'Create a Vercel project' },
  description: "Create a project in the selected Vercel account or Team with the reviewed source method and branch.",
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  dangerLevel: 'writesRemote', changesAccount: true, readOnly: false,
  confirmation: { title: { key: 'plugins.deployVercel.text.createThisVercelProjectProviderBillingMay', fallback: 'Create this Vercel project? Provider billing may apply.' } },
  inputSchema: deploymentTargetRoleWithNativeSelectorV1(inputs.create.jsonSchema, vercelSelectorSchema, projectCreateResourceField.nameRule),
  resultSchema: vercelRoleSchema(output.jsonSchema),
  inputHints: { fields: [targetInputHints.fields[0],
    { path: 'resourceName', title: { key: 'bundledPlugins.shared.projectName', fallback: 'Project name' }, widget: 'text', required: true },
    { path: 'sourceMethod', title: { key: 'bundledPlugins.shared.sourceMethod', fallback: 'Source method' }, widget: 'select',
      options: [{ value: 'upload', label: { key: 'bundledPlugins.shared.upload', fallback: 'Upload' } }, { value: 'gitIntegration', label: { key: 'bundledPlugins.shared.gitIntegration', fallback: 'Git integration' } }] },
    { path: 'productionBranch', title: { key: 'bundledPlugins.shared.productionBranch', fallback: 'Production branch' }, widget: 'text',
      visibleWhen: { op: 'eq', path: 'sourceMethod', value: 'gitIntegration' } },
    { path: 'providerEnvironment', title: { key: 'bundledPlugins.shared.environment', fallback: 'Environment' }, widget: 'select', required: true,
      inputType: { pluginId: pluginIdentity.id, localId: 'new-project-environment' },
      defaultValue: productionEnvironment, options: [{ value: productionEnvironment, label: { key: 'bundledPlugins.shared.production', fallback: 'Production' }, icon: 'globe' }] },
  ] },
  async run(value, context) {
    const input = value as unknown as CreateInput;
    if (input.existingResource) throw new PluginError({ code: 'unsupported_action',
      details: { phase: 'link', reason: 'existing_resource_create_unsupported' } });
    const sourceMethod = resolveDeploymentCreateSourceMethod(input);
    if (sourceMethod === 'gitIntegration') {
      if (!input.repository) throw new PluginError({ code: 'repository_required', details: { phase: 'source' } });
      if (!supportsVercelGitRepository(input.repository)) {
        throw new PluginError({ code: 'unsupported_action', details: { phase: 'source', reason: 'vercel_git_provider_unsupported' } });
      }
    }
    if (input.providerEnvironment.selection.kind !== 'production') throw new PluginError({ code: 'unsupported_action',
      details: { phase: 'link', reason: 'new_project_requires_production' } });
    const http = context.services.http;
    if (!http) throw new PluginError({ code: 'client_required' });
    let response: HttpResponse;
    try {
      response = await vercelRequest({ http, signal: context.signal, now: Date.now },
        vercelEndpoint('/v11/projects', input.providerAccountId), ['write', 'POST'],
        { headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ name: input.resourceName,
          ...(sourceMethod === 'gitIntegration' ? { gitRepository: { type: input.repository!.kind, repo: input.repository!.repository } } : {}) })) }, 'link', input.repository?.kind);
    } catch (error) { if (isPluginError(error)) throw error; return unknownOutcome(); }
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(response.body)); } catch { body = undefined; }
    if (response.status < 200 || response.status >= 300) {
      const errorCode = record(body) && record(body.error) && text(body.error.code) ? body.error.code : null;
      throw new PluginError({ code: readDeploymentPlatformKeyRefusalV1(response.status) ?? 'provider_request_failed',
        retryable: false, details: { phase: 'link' }, failureCause: { phase: 'deployment.provider.link',
          errorClass: 'Error', errorCode, httpStatus: response.status } });
    }
    if (!record(body) || !text(body.id) || !text(body.accountId) || !text(body.name)) return unknownOutcome();
    let productionBranchOutcome: ProductionBranchOutcome | undefined;
    if (sourceMethod === 'gitIntegration') {
      const nativeBranch = record(body.link) && text(body.link.productionBranch)
        ? normalizeScmBranchSourceRef(body.link.productionBranch) : null;
      const defaultBranch = nativeBranch?.ok ? nativeBranch.sourceRef : undefined;
      const requestedBranch = input.productionBranch;
      if (requestedBranch === undefined || requestedBranch === defaultBranch) {
        if (defaultBranch) productionBranchOutcome = { status: 'set', branch: defaultBranch };
      } else {
        // The project is already acknowledged. Branch failure must never discard that identity or repeat Create.
        try {
          const branch = await vercelRequest({ http, signal: context.signal, now: Date.now },
            vercelEndpoint(`/v9/projects/${encodeURIComponent(body.id)}/branch`, input.providerAccountId), ['write', 'PATCH'],
            { headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ branch: requestedBranch })) }, 'branch');
          if (branch.status < 200 || branch.status >= 300) throw new PluginError({ code: 'provider_request_failed',
            failureCause: { phase: 'deployment.provider.branch', errorClass: 'Error', errorCode: null, httpStatus: branch.status } });
          productionBranchOutcome = { status: 'set', branch: requestedBranch };
        } catch (error) {
          const failureCause = projectActionFailureCauseV1(error, 'deployment.provider.branch');
          productionBranchOutcome = defaultBranch !== undefined && failureCause.httpStatus !== null && failureCause.httpStatus >= 400 && failureCause.httpStatus < 500
            ? { status: 'defaultKept', branch: defaultBranch, requestedBranch, failureCause }
            : { status: 'unconfirmed', ...(defaultBranch ? { previousBranch: defaultBranch } : {}), requestedBranch, failureCause };
        }
      }
    }
    // Vercel links `gitRepository` only through an integration that can read it and refuses
    // Create otherwise, so the acknowledged link is the same deployable fact Inspect observes.
    const gitLink = sourceMethod === 'gitIntegration' ? readVercelGitLink(body.link, input.repository!) : null;
    const previewsAutoDeploy = vercelProjectPreviewsAutoDeploy(body, gitLink);
    return projectNativeJsonValueForTransport({ credentialPrincipal: input.credentialPrincipal,
      providerIdentity: { providerAccountId: body.accountId, providerResourceId: body.id, providerEnvironment: 'production' },
      providerEnvironment: productionEnvironment, sourceMethod,
      ...(sourceMethod === 'gitIntegration' ? { repositoryAccess: gitLink
        ? { status: 'ready', repository: input.repository! }
        : { status: 'needsGitAccess', repository: input.repository!, grantUrl: vercelGitGrantUrl(input.repository!.kind) } } : {}),
      preparedNative: { projectName: body.name, ...(productionBranchOutcome ? { productionBranchOutcome } : {}),
        ...(gitLink ? { gitSource: gitLink.gitSource } : {}),
        ...(previewsAutoDeploy === undefined ? {} : { previewsAutoDeploy }) } });
  },
};
