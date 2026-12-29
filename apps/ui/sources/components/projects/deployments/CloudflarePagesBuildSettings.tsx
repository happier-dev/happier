import * as React from 'react';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { ConnectedAccountActionFormOwnOrTeamSelectionV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
  deploymentCreateBuildCommandPath as commandPath,
  deploymentCreateOutputDirectoryPath as outputPath,
  type DeploymentTargetLinkProviderContentV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { createActionInputForm } from '@/components/plugins/actions/actionInputForm';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { readDeploymentActionError } from './deploymentActionOutcome';
import { deploymentControllerActionTarget, type createDeploymentActions } from './deploymentActions';
import type { DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import { readDeploymentRefusalRecovery } from './deploymentPresentation';
import type { DeploymentPlatformTarget } from './platformTargetLink';

type PagesBuildSettingsProps = Readonly<{
  target: DeploymentPlatformTarget;
  lifetime: ServerAccountScopeLifetime;
  invoke: ReturnType<typeof createDeploymentActions>['invokePlatformAction'];
  machineId: string | null;
  projectName: string;
  identity: NonNullable<DeploymentTargetLinkProviderContentV1['providerIdentity']>;
  credentialRef: ConnectedAccountActionFormOwnOrTeamSelectionV1;
  review: DeploymentReviewHandle;
}>;

export function CloudflarePagesBuildSettings({ target, lifetime, invoke, machineId, projectName, identity, credentialRef, review }: PagesBuildSettingsProps) {
  const title = t('deploymentRecovery.action.cloudflare_pages_build_failed');
  const readFailed = t('pluginSurfaces.state.namedFailed', { name: target.title });
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string>();
  const address = { projectName, credentialRef, providerAccountId: identity.providerAccountId, providerResourceId: identity.providerResourceId };
  const actionId = (localId: string) => formatQualifiedPluginActionId({ pluginId: target.pluginId, localId });

  async function edit() {
    const fields = target.create?.fields.filter(field => field.path === commandPath || field.path === outputPath);
    if (!fields?.length) return;
    const operation = { externalActionTarget: deploymentControllerActionTarget(machineId) };
    setLoading(true);
    setErrorText(undefined);
    try {
      const current = await invoke(actionId('pages-build-settings-read'), address, operation);
      if (!lifetime.isCurrent()) return;
      if (!isRecord(current) || typeof current[commandPath] !== 'string' || typeof current[outputPath] !== 'string') {
        setErrorText(readFailed);
        return;
      }
      const update = actionId('pages-build-settings-update');
      const form = createActionInputForm({
        presentation: { title, description: projectName, inputHints: { fields, submitLabel: t('common.save') }, executionTarget: 'account' },
        initialInput: { sourceMethod: 'upload', [commandPath]: current[commandPath], [outputPath]: current[outputPath] },
        accountLifetime: lifetime,
        async submit(candidate) {
          const output = candidate[outputPath];
          if (typeof output !== 'string' || !output.trim()) return { ok: false, code: 'invalid_parameters' };
          const command = candidate[commandPath];
          try {
            const result = await invoke(update, { ...address, [commandPath]: typeof command === 'string' ? command.trim() : '',
              [outputPath]: output.trim() }, operation);
            return { ok: true, result };
          } catch (error) {
            const outcome = readDeploymentActionError(error);
            if (outcome.kind === 'approval') {
              review.request(outcome.artifactId);
              return { ok: true };
            }
            if (outcome.kind !== 'refused') return { ok: false };
            if (outcome.code === 'action_cancelled') return { ok: false, cancelled: true };
            return { ok: false, code: outcome.code, details: outcome.failure?.details,
              failureCause: outcome.failure?.failureCause, requestId: outcome.failure?.requestId };
          }
        },
      });
      presentActionInputForm({ form, actionId: update, validateInput: candidate => {
        const output = candidate[outputPath];
        return typeof output === 'string' && output.trim() ? undefined : { path: outputPath };
      } });
    } catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'approval') review.request(outcome.artifactId);
      else if (outcome.kind === 'refused') {
        setErrorText(readDeploymentRefusalRecovery(outcome.code, outcome.failure?.details)?.remedy
          ?? resolveActionExecutionErrorMessage(error, readFailed, { outcomeUnknownMessage: readFailed }));
      }
    } finally { setLoading(false); }
  }

  return <Item testID="project-deployments.environment.settings.pages-build" title={title}
    subtitle={errorText} loading={loading} onPress={() => { void edit(); }} />;
}
