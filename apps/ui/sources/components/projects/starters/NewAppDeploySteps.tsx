import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import {
  DeploymentEnvironmentDraft,
  type DeploymentDraftFrame,
  type DeploymentDraftStepsHost,
} from '@/components/projects/deployments/DeploymentEnvironmentDraft';
import { useDeploymentPlatformTargets } from '@/components/projects/deployments/DeploymentPlatformTargetSheet';
import { leafFolderName } from '@/utils/path/pathUtils';
import { useDeploymentProjectChoice } from '@/components/projects/deployments/DeploymentProjectChoice';
import { createDeploymentActions } from '@/components/projects/deployments/deploymentActions';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import {
  buildDeploymentEnvironmentHref,
  type DeploymentNewDefinitionKind,
} from '@/components/projects/deployments/deploymentNavigation';
import { DeploymentEnvironmentMark } from '@/components/projects/deployments/rows/DeploymentEnvironmentRow';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { FieldLayout } from '@/components/ui/lists/FieldRow';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readStoreAppTemplate } from '@/components/store/presets/storePresetDoor';
import { useRegistryItem } from '@/registries/useRegistryItem';
import type { QualifiedMachineV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import type { DeploymentRailpackPreparation } from '../deployments/DeploymentRailpackFields';

/**
 * What Deploy an app deploys once its source step is answered: a Project's repository, a stored definition, or a
 * catalog app (its exact pin read from the registry). `targetId` pre-selects Where; the person can still change it.
 */
export type NewAppDeploySource =
  | Readonly<{ kind: 'repository'; projectSourceId: string; projectName?: string; createdProjectName?: string;
      prepareRailpack?: DeploymentRailpackPreparation }>
  | Readonly<{ kind: 'pastedRepository'; repository: ProjectSourceRepositorySelectorV1; attachProjectSourceId?: string | null }>
  | Readonly<{
      kind: 'definition';
      definitionKind: DeploymentNewDefinitionKind;
      initialFolder?: Readonly<{ machineId: string; path: string }> | null;
      initialProjectName?: string | null;
    }>
  | Readonly<{ kind: 'catalogApp'; app: Readonly<{ sourceId: string; itemId: string; version?: string }>; targetId?: string }>;

/**
 * Deploy an app's Where → Configure → Review (journey-deploy D3): the one Environment draft, hosted as steps inside
 * the dialog. The draft owns every decision and Action; this host only binds its Home and says where it goes after.
 */
export function NewAppDeploySteps(
  props: Readonly<{
    serverId: string;
    /** One Home-bound lifetime owned by the entry; standalone callers fall back to resolving `serverId`. */
    lifetime?: ServerAccountScopeLifetime | null;
    source: NewAppDeploySource;
    /** A "Deploy an app here" door's qualified Machine; validated against the bound Home before preselection. */
    machine?: QualifiedMachineV1 | null;
    /** Standalone tests only; prefer `machine` with its Home identity. */
    machineId?: string | null;
    /** The Project the dialog was opened from: a definition or catalog app goes there unless the person changes it. */
    projectSourceId?: string | null;
    phone: boolean;
    steps: DeploymentDraftStepsHost;
    setupActive: boolean;
    /** Closes the flow before it navigates (a dialog steps aside; a page has nothing to close). */
    onLeave: () => void;
  }>,
) {
  const railpackScope = props.source.kind === 'repository' ? props.source.prepareRailpack?.scope : undefined;
  const resolved = useServerCredentialAccountScopeBinding(
    props.lifetime ? null : (railpackScope?.serverId ?? props.serverId),
  );
  const binding = props.lifetime ?? resolved.binding;
  if (!binding)
    return (
      <SurfaceStateCard
        testID="newApp.deploy.loading"
        kind="loading"
        layout="inline"
        title={t('common.loading')}
      />
    );
  if (railpackScope && !areServerAccountScopesEqual(railpackScope, binding.scope)) {
    return <SurfaceStateCard kind="unavailable" layout="inline" title={t('common.unavailable')} />;
  }
  const machineId = props.machine
    ? (areServerProfileIdentifiersEquivalent(props.machine.serverId, binding.scope.serverId) ? props.machine.machineId : null)
    : (props.machineId ?? null);
  return props.source.kind === 'repository' ? (
    <RepositoryDeploy
      key={`${binding.scope.serverId}:${binding.scope.accountId}`}
      {...props}
      machineId={machineId}
      lifetime={binding}
      projectSourceId={props.source.projectSourceId}
      prepareRailpack={props.source.prepareRailpack}
    />
  ) : props.source.kind === 'pastedRepository' ? (
    <RepositoryDeploy
      key={`${binding.scope.serverId}:${binding.scope.accountId}`}
      {...props}
      machineId={machineId}
      lifetime={binding}
      projectSourceId={null}
      pastedRepository={{
        selector: props.source.repository,
        attachProjectSourceId: props.source.attachProjectSourceId ?? null,
      }}
    />
  ) : props.source.kind === 'catalogApp' ? (
    <CatalogAppDeploy
      key={`${binding.scope.serverId}:${binding.scope.accountId}`}
      {...props}
      machineId={machineId}
      lifetime={binding}
      app={props.source.app}
      targetId={props.source.targetId ?? null}
    />
  ) : (
    <DefinitionDeploy
      key={`${binding.scope.serverId}:${binding.scope.accountId}`}
      {...props}
      machineId={props.source.initialFolder?.machineId ?? machineId}
      lifetime={binding}
      definitionKind={props.source.definitionKind}
      initialFolder={props.source.initialFolder ?? null}
      initialProjectName={props.source.initialProjectName ?? null}
    />
  );
}

type BoundProps = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  machineId: string | null;
  phone: boolean;
  steps: DeploymentDraftStepsHost;
  setupActive: boolean;
  onLeave: () => void;
  projectSourceId?: string | null;
}>;

/** The draft's Deployment Actions for this Home. */
function useDeployActions(lifetime: ServerAccountScopeLifetime, projectSourceId?: string) {
  return React.useMemo(() => createDeploymentActions(lifetime, projectSourceId), [lifetime, projectSourceId]);
}

function useDeployExits(props: BoundProps) {
  const router = useRouter();
  const { lifetime, onLeave } = props;
  const leaveTo = React.useCallback(
    (href: string) => {
      onLeave();
      router.push(href as never);
    },
    [onLeave, router],
  );
  // deploy-flow-final-1203 f-d13: approval wait stays inside the Deploy an app sheet rather than leaving it.
  const onApprovalRequested = React.useCallback((_artifactId: string) => {}, []);
  const onSaved: React.ComponentProps<typeof DeploymentEnvironmentDraft>['onSaved'] = (environmentId, { projectSourceId, tab }) => {
    leaveTo(buildDeploymentEnvironmentHref({ serverId: lifetime.scope.serverId, projectSourceId, environmentId, ...(tab ? { tab } : {}) }));
  };
  return { onSaved, onApprovalRequested };
}

function RepositoryDeploy(
  props: BoundProps & Readonly<{
    projectSourceId: string | null;
    pastedRepository?: React.ComponentProps<typeof DeploymentEnvironmentDraft>['pastedRepository'];
    prepareRailpack?: React.ComponentProps<typeof DeploymentEnvironmentDraft>['prepareRailpack'];
  }>,
) {
  const { lifetime, projectSourceId, pastedRepository } = props;
  const actions = useDeployActions(lifetime, projectSourceId ?? undefined);
  const { onSaved, onApprovalRequested } = useDeployExits(props);
  return (
    <DeploymentEnvironmentDraft
      lifetime={lifetime}
      sourceId={projectSourceId}
      pastedRepository={pastedRepository ?? null}
      phone={props.phone}
      actions={actions}
      platformAvailable
      initialMachineId={props.machineId}
      prepareRailpack={props.prepareRailpack}
      steps={props.steps}
      onApprovalRequested={onApprovalRequested}
      onDiscard={props.onLeave}
      onSaved={onSaved}
    />
  );
}

function DefinitionDeploy(
  props: BoundProps & Readonly<{
    definitionKind: DeploymentNewDefinitionKind;
    initialFolder?: Readonly<{ machineId: string; path: string }> | null;
    initialProjectName?: string | null;
  }>,
) {
  const { lifetime } = props;
  const initialNewProjectName = props.initialProjectName ?? leafFolderName(props.initialFolder?.path);
  const projectChoice = useDeploymentProjectChoice({
    lifetime,
    initiallyNew: true,
    ...(initialNewProjectName ? { initialNewProjectName } : {}),
    selectorsVisible: props.setupActive,
    ...(props.projectSourceId ? { initialProjectSourceId: props.projectSourceId } : {}),
  });
  const actions = useDeployActions(lifetime);
  const { onSaved, onApprovalRequested } = useDeployExits(props);
  return (
    <DeploymentEnvironmentDraft
      lifetime={lifetime}
      sourceId={null}
      projectChoice={projectChoice}
      definitionKind={props.definitionKind}
      phone={props.phone}
      actions={actions}
      // Every source reads the declared platforms: one it can't use is listed as unable to run it (whereM).
      platformAvailable
      initialMachineId={props.machineId}
      initialFolder={props.initialFolder ?? null}
      steps={props.steps}
      onApprovalRequested={onApprovalRequested}
      onDiscard={props.onLeave}
      onSaved={onSaved}
    />
  );
}

/**
 * The ready registry item supplies the App's exact pin and declared inputs to the draft.
 */
function CatalogAppDeploy(props: BoundProps & Readonly<{
  app: Extract<NewAppDeploySource, { kind: 'catalogApp' }>['app'];
  targetId: string | null;
}>) {
  const read = useRegistryItem({ kind: 'app', ...props.app }, true, { scope: props.lifetime.scope });
  // Platform target declarations need only the captured Account: start them in parallel with the catalog item read.
  const platforms = useDeploymentPlatformTargets(props.lifetime);
  const router = useRouter();
  const item = read.item;
  if (!read.stale && item?.payload.kind === 'app' && item.payload.state === 'needs_review') {
    const { summary, payload } = item;
    const { sourceId, itemId, version } = summary;
    return <SurfaceStateCard
      testID="newApp.deploy.catalogReview"
      kind="warning"
      layout="inline"
      title={t('capabilities.store.appPage.reviewTitle')}
      reason={t('capabilities.store.appPage.reviewDescription')}
      detail={payload.diagnostics.map(({ field }) => field).join(', ')}
      diagnosticCode={summary.problem?.code}
      diagnosticDetail={payload.diagnostics.map(({ field, reason }) => `${field} · ${reason}`).join('\n')}
      action={{
        label: t('capabilities.store.appPage.review'),
        onPress: () => {
          if (!props.lifetime.isCurrent()) return;
          props.onLeave();
          router.push(buildStoreListingRoute({ type: 'registryItem', kind: 'app', sourceId, itemId, ...(version ? { version } : {}) }));
        },
      }}
    />;
  }
  if (!read.item || read.stale) {
    return read.error && !read.loading
      // One line under the summary, as the start step's catalog outage reads; the read's own error stays behind Details.
      ? <SurfaceStateCard testID="newApp.deploy.catalogFailed" kind="error" size="line" title={t('capabilities.store.listing.failed')}
        diagnosticCode={read.error} action={{ label: t('common.retry'), onPress: read.refresh }} />
      : <SurfaceStateCard testID="newApp.deploy.loading" kind="loading" layout="inline" title={t('common.loading')} />;
  }
  const template = readStoreAppTemplate(read.item);
  if (!template) return <SurfaceStateCard testID="newApp.deploy.catalogUnavailable" kind="unavailable" layout="inline" title={t('common.unavailable')} />;
  return <CatalogAppDraft {...props} platforms={platforms} templateRef={template.templateRef} template={template.app} title={read.item.summary.title} />;
}

type CatalogTemplate = NonNullable<ReturnType<typeof readStoreAppTemplate>>;

function CatalogAppDraft(props: BoundProps & Readonly<{ platforms: ReturnType<typeof useDeploymentPlatformTargets>; templateRef: CatalogTemplate['templateRef'];
  title: string; template: CatalogTemplate['app']; targetId: string | null }>) {
  const { lifetime } = props;
  const projectChoice = useDeploymentProjectChoice({ lifetime, initiallyNew: true, initialNewProjectName: props.title,
    selectorsVisible: props.setupActive,
    ...(props.projectSourceId ? { initialProjectSourceId: props.projectSourceId } : {}) });
  const actions = useDeployActions(lifetime);
  const catalogApp = React.useMemo(() => ({ templateRef: props.templateRef, title: props.title, template: props.template }),
    [props.templateRef, props.title, props.template]);
  const { onSaved, onApprovalRequested } = useDeployExits(props);
  return <DeploymentEnvironmentDraft lifetime={lifetime} sourceId={null} projectChoice={projectChoice} catalogApp={catalogApp}
    phone={props.phone} actions={actions} platformAvailable platforms={props.platforms} initialMachineId={props.machineId} initialTargetKey={props.targetId}
    steps={props.steps} onApprovalRequested={onApprovalRequested} onDiscard={props.onLeave}
    onSaved={onSaved} />;
}

/**
 * The flow's one summary of answered steps (lab `jd-sum`): a label column, the answer, and Change on the same line.
 * Rendered by the host above the step, so every step reads the same facts in the same place.
 */
export function NewAppDeploySummary(
  props: Readonly<{
    phone: boolean;
    /** What deploys: its name, a quiet note (where it comes from), its kind (for the repository glyph) and, for a catalog app, its mark. */
    source: Readonly<{ title: string; note: string | null; mark?: React.ReactNode; kind?: 'repository' }>;
    frame: DeploymentDraftFrame | null;
    onChangeSource: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const runsOn =
    props.frame && props.frame.step !== 'where' ? props.frame.runsOn : null;
  const sourceMark = props.source.mark ?? (
    props.source.kind === 'repository' || props.frame?.source?.repository
      ? <Icon name="git-branch" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
      : null
  );
  const runsOnMark = runsOn?.kind === 'platform'
    ? (runsOn.pluginId ? <DeploymentEnvironmentMark platform={{ pluginId: runsOn.pluginId, title: runsOn.title ?? '' }} size="tree" /> : null)
    : runsOn?.kind === 'machine'
      ? <DeploymentEnvironmentMark platform={null} size="tree" />
      : null;
  return (
    // The summary leads every step: it takes no section space of its own, so it sits under the title band as the
    // start step's search does (one gap under the header in every step, lab jdF-catWhere / jdF-cfg).
    <ItemGroup testID="newApp.deploy.summary" header="none">
      <Item
        mode="info"
        testID="newApp.deploy.summary.source"
        showChevron={false}
        title={
          <FieldLayout label={t('newApp.deploy.source')} columns={!props.phone}>
            {/* One line: the app's mark, its name, then where it comes from (jdF-catWhere / jdF-catCfg); a phone keeps
                the name only (lab: summary facts hidden on phones) (DESIGN-ACCEPT W1). */}
            <View style={summaryStyles.sourceLine}>
              {sourceMark}
              <Text numberOfLines={1} style={[summaryStyles.sourceText, { color: theme.colors.text.primary }]}>
                {props.source.title}
                {props.source.note && !props.phone ? (
                  <Text style={{ color: theme.colors.text.secondary }}>{` · ${props.source.note}`}</Text>
                ) : null}
              </Text>
            </View>
          </FieldLayout>
        }
        rightElement={
          <TextLinkButton
            testID="newApp.deploy.changeSource"
            size="meta"
            label={t('newApp.deploy.change')}
            onPress={props.onChangeSource}
          />
        }
      />
      {runsOn && props.frame ? (
        <Item
          mode="info"
          testID="newApp.deploy.summary.runsOn"
          showChevron={false}
          title={
            <FieldLayout
              label={t('newApp.deploy.runsOn')}
              columns={!props.phone}
            >
              <View style={summaryStyles.sourceLine}>
                {runsOnMark}
                <Text numberOfLines={1} style={[summaryStyles.sourceText, { color: theme.colors.text.primary }]}>
                  {runsOn.title ?? t('newApp.deploy.onMachine')}
                </Text>
              </View>
            </FieldLayout>
          }
          rightElement={
            <TextLinkButton
              testID="newApp.deploy.changeTarget"
              size="meta"
              label={t('newApp.deploy.change')}
              onPress={props.frame.toWhere}
            />
          }
        />
      ) : null}
    </ItemGroup>
  );
}

const summaryStyles = StyleSheet.create((theme) => ({
  sourceLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
  // The value's role and face, as FieldValue draws it (FieldRow), on one line with its note.
  sourceText: { ...happierPageTextMetrics('rowTitle'), ...Typography.default(), flexShrink: 1, minWidth: 0 },
}));
