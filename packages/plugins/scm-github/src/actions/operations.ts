import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { GithubHttpInvocationContextV1 } from '../observations/githubHttpInvocation.js';
import { ForgeCiActionInputSchemasV1, ForgeCiActionResultSchemasV1, type ForgeCiActionInputByOperationV1, type ForgeCiOperationIdV1 } from './contracts.js';
import { createGithubApiClient, resolveGithubBoundApiClient, type GithubBoundApiClientV1 } from '../observations/githubApiClient.js';
import { nameRefusedGithubSignIn } from '../observations/githubRefusedSignIn.js';
import { classifyGithubTransportFailure } from '../observations/githubResponseFailure.js';
import { GithubCiReadError, readGithubCiOperation } from './reads.js';
import { mutateGithubCi } from './mutations.js';
import { withGithubReadCadence } from '../observations/githubChannelPollCadence.js';

export type GithubCiInvocationContextV1<K extends ForgeCiOperationIdV1> =
  K extends 'downloadArtifact' | 'downloadJobLog' ? PluginInvocationContext : GithubHttpInvocationContextV1;

export async function executeGithubCiAction<K extends ForgeCiOperationIdV1>(operation: K, raw: unknown, context: GithubCiInvocationContextV1<K>): Promise<unknown> {
  // The declaration uses this exact executable schema's JSON projection. This
  // is the provider ingress, before credential materialization or any I/O.
  const schema = ForgeCiActionInputSchemasV1[operation];
  const input = schema.parse(raw);
  if (operation === 'downloadArtifact' || operation === 'downloadJobLog') return (await import('./download.js')).downloadGithubCiFile<'downloadArtifact' | 'downloadJobLog'>(
    // The operation-indexed public context requires native download services for these two operations.
    operation, input as ForgeCiActionInputByOperationV1['downloadArtifact' | 'downloadJobLog'], context as PluginInvocationContext);
  let bound: GithubBoundApiClientV1 | undefined;
  const result = await runGithubCiOperation(operation, input, context, async () => (bound = 'credentialRef' in input && input.credentialRef
    ? { client: await createGithubApiClient(context, input.credentialRef), source: 'github' }
    : await resolveGithubBoundApiClient(context)).client);
  return await nameRefusedGithubSignIn(result, bound, context);
}

async function runGithubCiOperation(operation: ForgeCiOperationIdV1, input: unknown,
  context: GithubHttpInvocationContextV1, openClient: () => Promise<GithubBoundApiClientV1['client']>): Promise<unknown> {
  try {
    const client = await openClient();
    switch (operation) {
      case 'listRuns': case 'readRun': case 'listJobs': case 'readJob': {
        const readOperation: 'listRuns' | 'readRun' | 'listJobs' | 'readJob' = operation;
        return await withGithubReadCadence(client, Date.now(), readOperation, async (admitted, readRefreshAfterMs) => {
          const result = ForgeCiActionResultSchemasV1[readOperation].parse(
            await readGithubCiOperation(readOperation, input as ForgeCiActionInputByOperationV1[typeof readOperation], admitted));
          if (result.kind === 'unavailable') return result;
          const refreshAfterMs = readRefreshAfterMs(result);
          return { ...result, ...(refreshAfterMs === undefined ? {} : { refreshAfterMs }) };
        });
      }
      case 'listWorkflows': case 'readWorkflow': case 'listArtifacts': case 'listEnvironments': case 'listAnnotations':
        return await readGithubCiOperation(operation, input as Parameters<typeof readGithubCiOperation>[1], client);
      case 'enableWorkflow': case 'disableWorkflow': case 'rerunAll': case 'rerunFailed': case 'rerunJob': case 'cancelRun': case 'forceCancelRun': case 'approveForkRun':
        return await mutateGithubCi(operation, input as Parameters<typeof mutateGithubCi>[1], client);
      case 'readTrigger': return await (await import('./dispatch.js')).readGithubTrigger(client, input as ForgeCiActionInputByOperationV1['readTrigger']);
      case 'dispatchWorkflow': return await (await import('./dispatch.js')).dispatchGithubWorkflow(client, input as ForgeCiActionInputByOperationV1['dispatchWorkflow']);
      case 'readJobLog': return await (await import('./evidence.js')).readGithubJobLog(client, input as ForgeCiActionInputByOperationV1['readJobLog']);
      case 'readFailureContext': return await (await import('./evidence.js')).readGithubFailureContext(client, input as ForgeCiActionInputByOperationV1['readFailureContext']);
      case 'listDeployments': case 'readDeploymentHistory': case 'approveDeployment': case 'rejectDeployment':
        return await (await import('./deploymentReviews.js')).executeGithubDeploymentActionV1(operation, input as Parameters<typeof import('./deploymentReviews.js').executeGithubDeploymentActionV1>[1], client, context);
      default: throw new RangeError('This CI operation belongs to its deployment owner');
    }
  } catch (error) {
    const failure = error instanceof GithubCiReadError ? error.failure : error instanceof RangeError
      ? { class: 'unsupportedContract' as const, code: 'github_ci_target_invalid' } : classifyGithubTransportFailure(error);
    // Select the failure envelope from L02's executable result contract rather
    // than maintaining another operation-family table. No write was dispatched
    // here: native write owners settle their own uncertain outcomes in place.
    const readFailure = ForgeCiActionResultSchemasV1[operation].safeParse({ kind: 'unavailable', failure });
    return readFailure.success ? readFailure.data : { kind: 'rejected', failure };
  }
}
