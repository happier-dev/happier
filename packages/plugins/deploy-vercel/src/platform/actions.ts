import { vercelRoleSchema, type VercelRoleInput } from './selection.js';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs, DeploymentTargetRoleResultV1ProtocolSchema as output,
  DeploymentTargetFindPreviewResultV1ProtocolSchema as findPreviewOutput,
  PluginError, type DeploymentTargetDeployInputV1, type DeploymentTargetFindPreviewInputV1, type DeploymentTargetFindPreviewResultV1,
  type DeploymentTargetObserveInputV1, type DeploymentTargetCancelInputV1, type DeploymentTargetRollbackInputV1, type DeploymentTargetTeardownInputV1, type DeploymentTargetRoleResultV1,
  type DeploymentTargetRoleFailureV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { cancelVercelDeployment, deployVercelCommit, findVercelPreviewDeployment, observeVercelDeployment,
  vercelAccountIo as context, type VercelAccountIo } from './operations.js';
import { changeVercelTraffic, observeVercelTraffic } from './traffic.js';
import { observeVercelTeardown, teardownVercelTarget } from './teardown.js';

const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  resultSchema: output.jsonSchema } as const;
function result<T extends DeploymentTargetRoleResultV1 | DeploymentTargetFindPreviewResultV1>(outcome: T | DeploymentTargetRoleFailureV1): T {
  if ('code' in outcome) throw withActionFailureDiagnostic(new PluginError({ code: outcome.code, retryable: outcome.retryable, details: { phase: outcome.phase },
    failureCause: projectActionFailureCauseV1(outcome, `deployment.vercel.${outcome.phase}`) }),
    { phase: `deployment.vercel.${outcome.phase}`, causeKind: 'native_failure', error: outcome });
  return outcome;
}
type DeployInput = VercelRoleInput<DeploymentTargetDeployInputV1>;

async function deploy(input: DeployInput, ctx: VercelAccountIo) {
  const io = context(ctx);
  if (!input.preparedNative) {
    if (input.providerDeploymentId) return result(await observeVercelDeployment(input, io));
    throw new PluginError({ code: 'deployment_content_unavailable' });
  }
  // Repository access is the commit producer's decision: a link without it settles as needsGitAccess.
  return result(await deployVercelCommit({ providerIdentity: input.providerIdentity,
    providerEnvironment: input.providerEnvironment,
    ...(input.repositoryAccess ? { repositoryAccess: input.repositoryAccess } : {}),
    ...input.preparedNative, environmentId: input.environmentId, sourceIntent: input.sourceIntent, actionOperationId: input.actionOperationId,
    ...(input.providerDeploymentId === undefined ? {} : { providerDeploymentId: input.providerDeploymentId }) }, io));
}
export const lifecycleActions = {
  deploy: { ...common, title: { key: 'plugins.deployVercel.text.deployTheReviewedVercelCommit', fallback: 'Deploy the reviewed Vercel commit' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.deployThisReviewedCommitToVercelQuestion', fallback: 'Deploy this reviewed commit to Vercel?' } },
    inputSchema: vercelRoleSchema(inputs.deploy.jsonSchema),
    // Ordinary Action admission already validated this exact canonical schema.
    run: (input: JsonValue, ctx: VercelAccountIo) => deploy(input as unknown as DeployInput, ctx) },
  observe: { ...common, title: { key: 'plugins.deployVercel.text.observeTheSelectedVercelDeployment', fallback: 'Observe the selected Vercel deployment' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: vercelRoleSchema(inputs.observe.jsonSchema),
    run: async (input: JsonValue, ctx: VercelAccountIo) => {
      const selection = input as unknown as VercelRoleInput<DeploymentTargetObserveInputV1>;
      if (selection.operation === 'teardown') return observeVercelTeardown(selection, context(ctx));
      return selection.operation === 'promote' || selection.operation === 'rollback'
        ? observeVercelTraffic(selection, selection.operation, context(ctx))
        : result(await observeVercelDeployment(selection, context(ctx),
          selection.credentialPrincipal.kind === 'account' && selection.credentialPrincipal.target.kind === 'hosted'
            ? { hosted: true } : undefined));
    } },
  'find-preview': { ...common, title: { key: 'plugins.deployVercel.text.findAMatchingVercelPreviewDeployment', fallback: 'Find a matching Vercel preview deployment' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: vercelRoleSchema(inputs.findPreview.jsonSchema),
    resultSchema: findPreviewOutput.jsonSchema,
    run: async (input: JsonValue, ctx: VercelAccountIo) =>
      result(await findVercelPreviewDeployment(input as unknown as DeploymentTargetFindPreviewInputV1, context(ctx))) },
  promote: { ...common, title: { key: 'plugins.deployVercel.text.promoteTheSelectedVercelDeployment', fallback: 'Promote the selected Vercel deployment' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.sendProductionTrafficToThisVercelDeploymentQuestion', fallback: 'Send production traffic to this Vercel deployment?' } }, inputSchema: vercelRoleSchema(inputs.promote.jsonSchema),
    run: async (input: JsonValue, ctx: PluginAccountActionContext) => result(await changeVercelTraffic(input as unknown as VercelRoleInput<DeploymentTargetRollbackInputV1>, 'promote', context(ctx))) },
  rollback: { ...common, title: { key: 'plugins.deployVercel.text.restoreTheSelectedVercelDeployment', fallback: 'Restore the selected Vercel deployment' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.restoreProductionTrafficToThisVercelDeploymentQuestion', fallback: 'Restore production traffic to this Vercel deployment?' } }, inputSchema: vercelRoleSchema(inputs.rollback.jsonSchema),
    run: async (input: JsonValue, ctx: VercelAccountIo) => result(await changeVercelTraffic(input as unknown as VercelRoleInput<DeploymentTargetRollbackInputV1>, 'rollback', context(ctx))) },
  teardown: { ...common, title: { key: 'plugins.deployVercel.text.deleteTheSelectedVercelProject', fallback: 'Delete the selected Vercel project' }, dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: { title: { key: 'plugins.deployVercel.text.deleteThisVercelProjectAndItsDeploymentsQuestion', fallback: 'Delete this Vercel project and its deployments?' } }, inputSchema: vercelRoleSchema(inputs.teardown.jsonSchema),
    run: (input: JsonValue, ctx: VercelAccountIo) => teardownVercelTarget(input as unknown as VercelRoleInput<DeploymentTargetTeardownInputV1>, context(ctx)) },
  cancel: { ...common, title: { key: 'plugins.deployVercel.text.cancelTheSelectedVercelDeployment', fallback: 'Cancel the selected Vercel deployment' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.cancelThisVercelDeploymentQuestion', fallback: 'Cancel this Vercel deployment?' } },
    inputSchema: vercelRoleSchema(inputs.cancel.jsonSchema),
    run: async (input: JsonValue, ctx: VercelAccountIo) => result(await cancelVercelDeployment(input as unknown as DeploymentTargetCancelInputV1, context(ctx))) },
} as const;
