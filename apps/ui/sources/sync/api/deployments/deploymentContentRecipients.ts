import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type {
  ActionExecutorContext,
  ActionExecutorDeps,
} from '@happier-dev/protocol/actions/executor/types';
import { prepareProjectSourceDeploymentRecipientsV1, prepareSourceTelemetryCollectorGrantV1, type DeploymentContentRecipientPortsV1 } from '@happier-dev/deployments';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readUiProjectDeploymentDefaults } from '@/sync/api/projects/projectDeploymentDefaultsRead';

/** The app is a keyholder only for its own signed-in Account; delegated or signed calls deliver nothing here. */
export function createUiDeploymentContentRecipientPorts(
  account: LazyActionAccountContext,
  deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']>,
) {
  return (
    context: ActionExecutorContext,
    shares?: ItemSharesV1,
  ): DeploymentContentRecipientPortsV1 | null => {
    if (
      account.credentialAuthorityKind === 'api_token' ||
      context.externalActionCredential ||
      context.externalActionExecutionAuthorization
    )
      return null;
    return {
      deploymentAction,
      readDefaults: (sourceId, readContext) =>
        readUiProjectDeploymentDefaults(account, sourceId, readContext),
      // A keyholding open runs the canonical census + key-envelope preparation for each Artifact.
      async prepareArtifactRecipients(artifactIds, prepareContext) {
        const opened = await account.readArtifactContents(artifactIds, {
          signal: prepareContext.signal,
          ...(shares ? { shares } : {}),
        });
        const refused = opened.find(
          (result: PromiseSettledResult<unknown>) => result.status === 'rejected' || result.value === null,
        );
        if (refused)
          throw refused.status === 'rejected'
            ? refused.reason
            : new Error('artifact_not_found');
      },
    };
  };
}

/** Source owner/audience edits made in the app deliver the Source's deployment content to the committed audience. */
export function createUiProjectSourceRecipientDelivery(account: LazyActionAccountContext,
    deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']>) {
    const portsFor = createUiDeploymentContentRecipientPorts(account, deploymentAction);
    return {
        async prepareDeploymentRecipients({ shares, ...input }: Readonly<{ serverId: string; projectSourceId: string; shares?: ItemSharesV1 }>, context?: ActionExecutorContext) {
            const ports = context ? portsFor(context, shares) : null;
            return ports && context ? prepareProjectSourceDeploymentRecipientsV1(ports, input, context) : null;
        },
        async prepareTelemetryCollectorGrant(input: Parameters<typeof prepareSourceTelemetryCollectorGrantV1>[0], context?: ActionExecutorContext, shares?: ItemSharesV1) {
            if (!context || !portsFor(context) || await account.resolveAccountMode(context.signal) !== 'e2ee') return undefined;
            return prepareSourceTelemetryCollectorGrantV1(input, context, {
                accountId: account.accountId, deploymentAction,
                readArtifacts: async ids => (await account.readArtifactContents(ids, { signal: context.signal }))
                    .map(result => result.status === 'fulfilled' ? result.value : null),
                createArtifact: request => account.workflowArtifacts.create(request),
                prepareRecipients: async (artifactId, patch) => !!await account.workflowArtifacts.read(artifactId,
                    { projectSourceId: input.sourceId, projectSourcePatch: patch, ...(shares ? { shares } : {}), signal: context.signal }),
            });
        },
    };
}
