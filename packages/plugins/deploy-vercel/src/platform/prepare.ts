import { withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentTargetPreparationBaseV1, JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetPreparationBaseV1ProtocolSchema, ScmHostingRepositoryIdentityV1ProtocolSchema, projectNativeJsonValueForTransport, type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { prepareVercelProject, readVercelProjectCoordinates, type VercelAccountIo } from './operations.js';
import { targetInputHints } from './options.js';
import { vercelRoleSchema, type VercelRoleInput } from './selection.js';

const base = vercelRoleSchema(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema);
const repositorySchema = ScmHostingRepositoryIdentityV1ProtocolSchema.jsonSchema;
export const projectPrepareInputSchema: PluginJsonSchema = { type: 'object', additionalProperties: false,
  properties: { ...base.properties, repository: repositorySchema, projectId: { type: 'string', minLength: 1 } },
  required: [...base.required ?? []],
  // Preparation selects native coordinates; only Inspect produces the comparison identity.
  // Complete identities remain accepted for existing CLI and reinspection callers.
  oneOf: [{ required: ['providerAccountId', 'projectId'] }, { required: ['providerIdentity'] }] };
export const projectPrepareResultSchema: PluginJsonSchema = { type: 'object', additionalProperties: false,
  properties: { credentialPrincipal: base.properties!.credentialPrincipal!,
    providerIdentity: base.properties!.providerIdentity!, providerEnvironment: base.properties!.providerEnvironment!,
    sourceMethod: base.properties!.sourceMethod!,
    repositoryAccess: base.properties!.repositoryAccess!, preparedNative: base.properties!.preparedNative! },
  required: ['credentialPrincipal', 'providerIdentity', 'providerEnvironment', 'preparedNative'] };

type ProjectAccountAction = Omit<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>, 'inputSchema'> & {
  inputSchema: PluginJsonSchema;
  run(input: JsonValue, context: VercelAccountIo): Promise<JsonValue>;
};

/** Connect and Check again consume this same finite provider preparation. */
export const projectPrepareAction: ProjectAccountAction = {
  title: { key: 'plugins.deployVercel.text.prepareTheSelectedVercelProject', fallback: 'Prepare the selected Vercel project' },
  description: "Verify the selected Vercel project and environment and prepare their link to this Happier Environment.",
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  dangerLevel: 'safe', readOnly: true, returnsContent: 'none', inputSchema: projectPrepareInputSchema, resultSchema: projectPrepareResultSchema,
  inputHints: targetInputHints,
  async run(input: JsonValue, context: VercelAccountIo) {
    // Canonical shared custody and product input were validated by Action admission.
    const request = input as unknown as VercelRoleInput<Omit<DeploymentTargetPreparationBaseV1, 'providerIdentity' | 'providerAccountId'>> & {
      repository?: ReturnType<typeof ScmHostingRepositoryIdentityV1ProtocolSchema.parse>;
    } & ({ providerIdentity: NonNullable<DeploymentTargetPreparationBaseV1['providerIdentity']> }
      | { providerAccountId: string; projectId: string });
    // Both native Git and upload deploys consume a reviewed repository commit.
    // Missing Source configuration is a prerequisite, not malformed Action input.
    if (!request.repository) throw new PluginError({ code: 'repository_required', retryable: false,
      details: { phase: 'link' } });
    if (!context.services.http) throw new PluginError({ code: 'client_required' });
    const providerIdentity = readVercelProjectCoordinates(request);
    const prepared = await prepareVercelProject({ providerIdentity,
      providerEnvironment: request.providerEnvironment, repository: request.repository, sourceMethod: request.sourceMethod,
      purpose: request.environmentId === undefined ? 'publish' : 'link' },
    { http: context.services.http, signal: context.signal, now: () => Date.now() });
    if ('code' in prepared) throw withActionFailureDiagnostic(new PluginError({ code: prepared.code, retryable: prepared.retryable,
      details: { phase: prepared.phase } }), { phase: `deployment.vercel.${prepared.phase}`,
      causeKind: 'native_failure', error: prepared });
    return projectNativeJsonValueForTransport({ credentialPrincipal: request.credentialPrincipal,
      providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
      ...(request.sourceMethod !== undefined ? { sourceMethod: request.sourceMethod } : {}),
      ...(prepared.repositoryAccess ? { repositoryAccess: prepared.repositoryAccess } : {}),
      preparedNative: { projectName: prepared.projectName, ...(prepared.gitSource ? { gitSource: prepared.gitSource } : {}),
        ...(prepared.gitBranch ? { gitBranch: prepared.gitBranch } : {}),
        ...(prepared.reviewNotice ? { reviewNotice: prepared.reviewNotice } : {}) } });
  },
};

/** Linking consumes the existing Connect observation; only the host writes the association. */
const { inputHints: _inspectHints, ...preparedLinkBase } = projectPrepareAction;
export const projectLinkAction: ProjectAccountAction = {
  ...preparedLinkBase, surfaces: ['cli', 'plugin'], title: { key: 'plugins.deployVercel.text.linkThePreparedVercelProject', fallback: 'Link the prepared Vercel project' }, dangerLevel: 'writesLocal', readOnly: false,
  confirmation: { title: { key: 'plugins.deployVercel.text.linkThisVercelProjectQuestion', fallback: 'Link this Vercel project?' } },
  inputSchema: base,
  async run(input: JsonValue) {
    // Ordinary Action admission validated the shared custody input once.
    const request = input as unknown as DeploymentTargetPreparationBaseV1;
    if (!request.providerIdentity || !request.preparedNative) {
      throw new PluginError({ code: 'deployment_content_unavailable' });
    }
    return projectNativeJsonValueForTransport({ credentialPrincipal: request.credentialPrincipal, providerIdentity: request.providerIdentity,
      providerEnvironment: request.providerEnvironment, ...(request.repositoryAccess ? { repositoryAccess: request.repositoryAccess } : {}),
      ...(request.sourceMethod !== undefined ? { sourceMethod: request.sourceMethod } : {}),
      preparedNative: request.preparedNative });
  },
};
