import * as React from 'react';
import { View } from 'react-native';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import {
  applyDeploymentServiceDefinitionEditV1,
  type DeploymentEnvironmentProposedServiceEditV1,
  type DeploymentServiceDefinitionEditV1,
} from '@happier-dev/protocol/deployments/deploymentEnvironmentContentPatchV1';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { DeploymentActionOutput } from './deploymentActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { DeployOutcomeBanner, type DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import { useDeploymentChangePress } from './deploymentActionOutcome';
import { storedComposeDocumentText } from './storedComposeDocumentText';

type UpdateEnvironmentFn = (
  environment: DeploymentEnvironmentHeaderV1,
  patch: Readonly<{ serviceEdit: DeploymentServiceDefinitionEditV1 }>,
) => Promise<DeploymentActionOutput<'deployments.environments.update'>>;

type MergePreview =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; oldText: string; newText: string; changed: boolean }>
  | Readonly<{ status: 'invalid'; reason: 'not_stored' | 'invalid_compose' | 'service_not_found' }>;

function describeProposedEditSummary(edit: DeploymentServiceDefinitionEditV1, redeploy: boolean): string {
  const changeSummary = edit.change.kind === 'postgresSharedPreloadLibraries'
    ? `Add ${edit.change.add.join(', ')} to shared_preload_libraries on ${edit.service}`
    : `Update Compose definition for ${edit.service}`;
  return redeploy
    ? `${changeSummary} and redeploy (restarts ${edit.service}).`
    : `${changeSummary}.`;
}

function describeRepositoryRemedy(
  edit: DeploymentServiceDefinitionEditV1,
  composePath: string | null,
  ref: string,
): string {
  const fileRef = composePath ? `\`${composePath}\` on \`${ref}\`` : `the repository Compose file on \`${ref}\``;
  if (edit.change.kind === 'postgresSharedPreloadLibraries') {
    const libraries = edit.change.add.join(', ');
    return `This Environment deploys from a repository. Add ${libraries} to shared_preload_libraries on service ${edit.service} in ${fileRef} via a commit or pull request, then redeploy this Environment.`;
  }
  return `This Environment deploys from a repository. Update service ${edit.service} in ${fileRef} via a commit or pull request, then redeploy this Environment.`;
}

/**
 * Prefilled single-service Compose edit review hosted inside O-DEPLOY's ordinary Environment page.
 * Reuses `deployments.environments.update` (with `expectedRevision` CAS) and the page's existing
 * `deploy` + approval continuation. Adds no second deploy path or persistent state.
 */
export function DeploymentProposedServiceEditReview(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  proposedEdit: DeploymentEnvironmentProposedServiceEditV1;
  updateEnvironment: UpdateEnvironmentFn | null;
  onDeploy: (() => Promise<void>) | null;
  review: DeploymentReviewHandle;
  machine: string | null;
  onDismiss: () => void;
}>) {
  const { detail, proposedEdit, updateEnvironment, onDeploy, onDismiss } = props;
  const redeploy = proposedEdit.redeploy !== false;
  const staleRevision = detail.environment.revision !== proposedEdit.expectedRevision;
  const definition = detail.content?.definition;
  const repositoryDefinition = definition?.kind === 'repository' ? definition : null;
  const [preview, setPreview] = React.useState<MergePreview>({ status: 'loading' });

  React.useEffect(() => {
    if (staleRevision || repositoryDefinition) return;
    if (!definition || definition.kind !== 'stored') {
      setPreview({ status: 'invalid', reason: 'not_stored' });
      return;
    }
    let active = true;
    const oldText = storedComposeDocumentText(definition.document);
    void applyDeploymentServiceDefinitionEditV1(oldText, proposedEdit.edit).then(result => {
      if (!active) return;
      if (!result.ok) {
        setPreview({ status: 'invalid', reason: result.reason });
        return;
      }
      setPreview({ status: 'ready', oldText, newText: result.document, changed: result.changed });
    });
    return () => { active = false; };
  }, [definition, proposedEdit.edit, repositoryDefinition, staleRevision]);

  const change = useDeploymentChangePress(props.review, () => {
    if (redeploy && onDeploy) {
      void onDeploy();
    }
    onDismiss();
  });

  if (staleRevision) {
    const conflict = readDeploymentFailureRecoveryV1('deployment_conflict');
    return (
      <ItemGroup
        testID="project-deployments.environment.proposedServiceEdit"
        title={t('projects.deployments.overviewStatus.definitionTitle')}
      >
        <SurfaceStateCard
          testID="project-deployments.environment.proposedServiceEdit.conflict"
          size="line"
          kind="error"
          title={conflict.remedy}
          diagnosticCode="deployment_conflict"
          action={{
            label: t('common.close'),
            testID: 'project-deployments.environment.proposedServiceEdit.dismiss',
            onPress: onDismiss,
          }}
        />
      </ItemGroup>
    );
  }

  if (repositoryDefinition) {
    return (
      <ItemGroup
        testID="project-deployments.environment.proposedServiceEdit"
        title={t('projects.deployments.overviewStatus.definitionTitle')}
        description={describeProposedEditSummary(proposedEdit.edit, redeploy)}
      >
        <SurfaceStateCard
          testID="project-deployments.environment.proposedServiceEdit.repository"
          size="line"
          kind="unavailable"
          title={describeRepositoryRemedy(
            proposedEdit.edit,
            repositoryDefinition.compose?.path ?? null,
            repositoryDefinition.ref,
          )}
          diagnosticCode="repository_definition"
          action={{
            label: t('common.close'),
            testID: 'project-deployments.environment.proposedServiceEdit.dismiss',
            onPress: onDismiss,
          }}
        />
      </ItemGroup>
    );
  }

  const canManage = detail.environment.capabilities.manage;
  const canConfirm = !change.running
    && props.review.pendingId === null
    && updateEnvironment !== null
    && canManage
    && preview.status === 'ready'
    && (!redeploy || onDeploy !== null);

  const confirm = () => {
    if (!canConfirm || !updateEnvironment) return;
    const pinnedEnvironment: DeploymentEnvironmentHeaderV1 = {
      ...detail.environment,
      revision: proposedEdit.expectedRevision,
    };
    void change.press(() => updateEnvironment(pinnedEnvironment, { serviceEdit: proposedEdit.edit }));
  };

  return (
    <ItemGroup
      testID="project-deployments.environment.proposedServiceEdit"
      title={t('projects.deployments.overviewStatus.definitionTitle')}
      description={describeProposedEditSummary(proposedEdit.edit, redeploy)}
    >
      {change.outcome ? (
        <DeployOutcomeBanner
          controller={change.banner}
          machine={props.machine}
          copy="setting"
        />
      ) : null}
      {preview.status === 'invalid' ? (
        <SurfaceStateCard
          testID="project-deployments.environment.proposedServiceEdit.invalid"
          size="line"
          kind="error"
          title={readDeploymentFailureRecoveryV1('deployment_invalid').remedy}
          diagnosticCode="deployment_invalid"
        />
      ) : preview.status === 'ready' ? (
        <View testID="project-deployments.environment.proposedServiceEdit.diff">
          <DiffViewer
            mode="text"
            oldText={preview.oldText}
            newText={preview.newText}
            filePath="compose.yaml"
          />
        </View>
      ) : (
        <Item title={t('common.loading')} mode="info" />
      )}
      {!canManage ? (
        <SurfaceStateCard
          testID="project-deployments.environment.proposedServiceEdit.readOnly"
          size="line"
          kind="unavailable"
          title="Read-only access: only an Environment manager can apply this service edit."
        />
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, padding: 12, justifyContent: 'flex-end' }}>
        <RoundButton
          testID="project-deployments.environment.proposedServiceEdit.cancel"
          display="secondary"
          size="normal"
          title={t('common.cancel')}
          disabled={change.running}
          onPress={onDismiss}
        />
        {preview.status === 'ready' ? (
          <RoundButton
            testID="project-deployments.environment.proposedServiceEdit.confirm"
            size="normal"
            title={redeploy ? t('projects.deployments.deploy') : t('common.save')}
            loading={change.running}
            disabled={!canConfirm}
            onPress={confirm}
          />
        ) : null}
      </View>
    </ItemGroup>
  );
}
