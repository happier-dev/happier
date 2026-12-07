import { DeploymentAddReview, showDeploymentAppSourcesSheet } from './DeploymentAddReview';
import { ProjectSourceWorkspaceChoice, useProjectSourceWorkspaceChoice } from '@/components/projects/sources/ProjectSourceWorkspaceChoice';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';
import { randomUUID } from '@/platform/randomUUID';
import type { DeploymentTemplateInstantiateInputV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
export { DeploymentAddRefusal, showDeploymentAppSourcesSheet } from './DeploymentAddReview';
import * as React from 'react';
import { View } from 'react-native';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import type {
  DeploymentEnvironmentDestinationV1,
  DeploymentEnvironmentReadDetailV1,
  DeploymentReadControllerV1,
  DeploymentReadDemandV1,
} from '@happier-dev/deployments';

import { SharedSavedSecretValueItem } from '@/components/secrets/SharedSavedSecretValueItem';
import { useSavedSecretCatalogEntries } from '@/components/secrets/useSavedSecretCatalog';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import {
  PageHeader,
  type PageHeaderMetaFact,
} from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SubjectTriggersSection, SubjectTriggersSectionReadState } from '@/components/workflows/triggers/SubjectTriggersSection';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { StatusWord } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { DeploymentBackupControls, DeploymentBackupSectionActions, deploymentBackupAttention, useDeploymentBackupFacts,
  useDeploymentBackupOperations, useDeploymentRestoreDrill } from './DeploymentBackupControls';
import { databaseEngineTitle, describeDatabaseSize } from './databasePresentation';
import {
  DeployOutcomeBanner,
  type DeploymentReviewHandle,
} from './DeploymentEnvironmentDetail';
import { useDeploymentTargetDeclarations } from './DeploymentPlatformTargetSheet';
import { StoreRegistryItemPicker } from '@/components/store/StoreKindPage';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { StoreMachineScopeContext } from '@/components/settings/plugins/model/useStoreMachineScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { DeploymentEnvironmentChooser } from './DeploymentEnvironmentCollection';
import { deploymentDatabaseMoveReview } from './DeploymentDatabaseMoveSheet';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { deploymentActionRefusalRemedy, deploymentDeployAvailability } from './deploymentPresentation';
import { isPrivateServiceExport, privateServiceExportAuthoring } from './privateServiceExport';
import { privateServiceExportReachLabel, privateServiceExportUnavailableReason } from './DeploymentPrivateServiceExports';
import { type DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { DeploymentManagedDataSheet, type DeploymentManagedDataInput } from './DeploymentManagedData';
import { useDeploymentChangePress, useDeploymentPress } from './deploymentActionOutcome';
import { createDeploymentActions } from './deploymentActions';
import {
  deploymentBackupCaptureChoices,
  deploymentRestoreDatabaseUploadDestination,
  deploymentRestoreOperands,
  retainedBackupFromSummary,
} from './deploymentRestore';
import { deploymentDataTargetOperands, selectDeploymentTargetRemovalChoicesV1 } from '@happier-dev/deployments';
import { useDeploymentEnvironmentDeletion } from './useDeploymentEnvironmentDeletion';
import { showDeploymentDispositionSheet } from './DeploymentDispositionSheet';
import { managedDataTargets } from './managedData';
import { readDeploymentPlatformTargets, readPlatformResourceName } from './platformTargetLink';
import {
  showDeploymentRestoreSheet,
  type DeploymentRestoreChoice,
  type DeploymentRestoreSheetInput,
} from './DeploymentRestoreSheet';
import {
  useDeploymentDataServicePage,
  useEnvironmentBackupSummary,
} from './useDeploymentReads';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { useDeploymentEnvironmentPluginPages } from './DeploymentEnvironmentPluginPages';

type Detail = DeploymentEnvironmentReadDetailV1;
type TemplateData = NonNullable<
  NonNullable<NonNullable<Detail['content']>['template']>['data']
>[number];

const noop = () => {};

/**
 * P9: one database of an Environment, pushed in place like a receipt. Identity, how apps reach it, its backups,
 * and (for a managed database) who runs it. Every control is an existing Action through the page's facades.
 */
export function DeploymentDatabasePage(
  props: Readonly<{
    controller: DeploymentReadControllerV1 | null;
    environmentId: string;
    /** The template data service, or the linked data target's id. */
    database: string;
    demand: DeploymentReadDemandV1;
    phone: boolean;
    lifetime: ServerAccountScopeLifetime | null;
    sourceAudience?: readonly PrincipalRefV1[];
    review: DeploymentReviewHandle;
    deploy?: ReturnType<typeof createDeploymentActions>['deploy'] | null;
    restore: DeploymentRestoreSheetInput['restore'] | null;
    /** Adds the reference binding on the chosen app's Environment (Connect to an app). */
    setBindings: DeploymentSetBindings | null;
    onBack: () => void;
    onNavigate: (destination: DeploymentEnvironmentDestinationV1) => void;
    onOpenReceipt?: (deploymentId: string) => void;
  }>,
) {
  const databaseRead = useDeploymentDataServicePage(props.controller, props.demand, { environmentId: props.environmentId, database: props.database });
  const dataRead = databaseRead.snapshot;
  const dataItem = dataRead.value?.items[0];
  const detail = dataItem?.selected?.detail ?? null;
  const database = dataItem?.selected?.address ?? null;
  const redacted = detail?.content === null;
  const activeId = !redacted && database?.kind === 'selfHosted' ? detail?.runtimeTargetLink?.activeDeploymentId ?? null : null;
  const retained = useEnvironmentBackupSummary(
    props.controller,
    props.environmentId,
    activeId,
    props.demand,
  );
  const presented = props.demand.mounted && props.demand.visible && props.demand.focused;
  const backupConfiguration =
    detail?.content?.backup && 'configRevision' in detail.content.backup
      ? detail.content.backup
      : null;
  // The Environment's configured backup stream also runs here: its triggers read under Also runs here (Plan 05).
  const backupEnvironmentId = backupConfiguration ? detail?.environment.id ?? null : null;
  const backupServerId = detail?.environment.serverId ?? null;
  const backupContext = React.useMemo(() => backupEnvironmentId && backupServerId
    ? [{ kind: 'backup' as const, serverId: backupServerId, environmentId: backupEnvironmentId }] : undefined,
  [backupEnvironmentId, backupServerId]);
  const lifetime = props.lifetime;
  const projectSourceId = detail?.environment.projectSourceId ?? null;
  const actions = React.useMemo(
    () =>
      lifetime && projectSourceId
        ? createDeploymentActions(lifetime, projectSourceId)
        : null,
    [lifetime, projectSourceId],
  );
  const target =
    detail && database?.kind === 'selfHosted'
      ? deploymentDataTargetOperands(detail)
      : null;
  const factsInput =
    target && activeId && backupConfiguration
      ? {
          ...target,
          deploymentId: activeId,
          configRevision: backupConfiguration.configRevision,
        }
      : null;
  // The kept restore points the destination reports for this database's own dump sources (the facts row's count).
  const restorePointSourceIds = database?.kind === 'selfHosted' && backupConfiguration
    ? backupConfiguration.sources.filter((source) => source.kind === 'dump' && source.service === database.data.service)
      .map((source) => source.sourceId)
    : null;
  const backup = useDeploymentBackupFacts(actions, factsInput, presented, restorePointSourceIds);
  const activeSelfHosted = !redacted && database?.kind === 'selfHosted' && !database.neverDeployed;
  // One controller for Back up now (section title and missed notice), a backup's checks and Remove old backups now.
  const backupOperations = useDeploymentBackupOperations({ detail: activeSelfHosted ? detail ?? null : null,
    configuration: activeSelfHosted ? backupConfiguration ?? null : null, actions,
    review: props.review, onSettled: backup.reload });
  const restoreDrill = useDeploymentRestoreDrill(lifetime && activeSelfHosted ? detail?.environment.serverId ?? null : null);
  // Use the section's existing outcome banner for target and navigation refusals.
  const consoleOpen = useDeploymentChangePress(props.review, noop);
  const deployPress = useDeploymentPress(props.review, props.onOpenReceipt ?? noop);
  const machineIds = React.useMemo(
    () => (target ? [target.machineId] : []),
    [target?.machineId],
  );
  const machineNames = useMachineDisplayNamesById(machineIds);
  const machineName = (machineId: string) =>
    machineNames[machineId] ?? t('projects.deployments.aMachine');
  const dataLink = database && database.kind !== 'selfHosted' ? database.link : null;
  const targetDeclarations = useDeploymentTargetDeclarations(dataLink ? lifetime : null);
  // Unlink or delete a managed project through the same removal review and action owner as a runtime target.
  const disposition = useDeploymentEnvironmentDeletion({ environmentId: props.environmentId, lifetime,
    snapshot: { ...dataRead, value: detail }, actions, controller: props.controller, demand: props.demand });
  const catalog = useSavedSecretCatalogEntries({
    scope: activeSelfHosted ? lifetime?.scope ?? null : null,
  });
  const backControl = usePageBackControl(
    'project-deployments.database.back',
    props.onBack,
  );
  const environment = detail?.environment;
  const workbenchTargetScope = React.useMemo(() => environment?.controllerMachineId && environment.deletedAtMs === undefined ? {
    kind: 'deploymentEnvironment' as const, serverId: environment.serverId, projectSourceId: environment.projectSourceId,
    environmentId: environment.id, controllerMachineId: environment.controllerMachineId,
  } : null, [environment?.serverId, environment?.projectSourceId, environment?.id, environment?.controllerMachineId, environment?.deletedAtMs]);
  const { binding: workbenchNavigation } = useDeploymentEnvironmentPluginPages({
    target: workbenchTargetScope, lifetime, targetPluginIdsKey: '',
  });
  const id = 'project-deployments.database';
  const { theme } = useUnistyles();

  if (!detail) {
    return (
      <ItemList testID={`${id}.state`}>
        {dataRead.status === 'unavailable' ? (
          <SurfaceStateCard
            kind="error"
            title={t('projects.deployments.environmentErrorTitle')}
            diagnosticCode={dataRead.failure?.code ?? null}
            action={{
              label: t('common.retry'),
              onPress: () => {
                databaseRead.refresh();
              },
            }}
          />
        ) : (
          <SurfaceStateCard
            kind="loading"
            title={t('projects.deployments.loading')}
          />
        )}
      </ItemList>
    );
  }
  if (!database) {
    return (
      <NavigationBackChromeProvider control={backControl}>
        <ItemList testID={`${id}.gone`}>
          <SurfaceStateCard
            kind="empty"
            title={t('projects.deployments.databaseGoneTitle')}
            action={{
              label: t('projects.deployments.databaseBackToOverview'),
              onPress: props.onBack,
            }}
          />
        </ItemList>
      </NavigationBackChromeProvider>
    );
  }

  const facts = backup.facts;
  const ready = facts?.status === 'ready' ? facts : null;
  const { missed, failed: failedBackup } = deploymentBackupAttention(facts);
  const failed = failedBackup !== null;
  const status = missed
    ? {
        variant: 'warning' as const,
        label: t('projects.deployments.databaseStatusMissed'),
      }
    : failed
      ? {
          variant: 'danger' as const,
          label: t('projects.deployments.databaseStatusFailed'),
        }
      : null;

  const providerConsole = database.kind === 'managed' ? database.link.content.data?.providerConsole : undefined;
  const managedTarget = dataLink?.targetLink.source.kind === 'plugin'
    && targetDeclarations.state.status === 'ready' ? (() => {
      const source = dataLink.targetLink.source.contribution;
      return managedDataTargets(targetDeclarations.state.declarations)
        .find(target => target.pluginId === source.pluginId && target.targetId === source.localId) ?? null;
    })() : null;
  // A managed database names its platform by the target's title (a runtime platform's, else its data target's);
  // its target kind is an identifier, never a name.
  const managedPlatform = dataLink?.targetLink.source.kind === 'plugin'
    && targetDeclarations.state.status === 'ready' ? (() => {
      const source = dataLink.targetLink.source.contribution;
      return managedTarget?.title
        ?? readDeploymentPlatformTargets(targetDeclarations.state.declarations)
          .find(target => target.pluginId === source.pluginId
            && target.targetId === source.localId)?.title
        ?? null;
    })() : null;
  const managedResource = dataLink ? readPlatformResourceName(dataLink.content) : null;
  const title =
    database.kind === 'selfHosted'
      ? databaseEngineTitle(database.data)
      : database.link.content.data ? databaseEngineTitle(database.link.content.data)
      : managedPlatform ?? t('projects.deployments.services.columnDatabase');
  // The removal owner decides which choices exist and where the review starts (created: Delete; linked: Unlink).
  const openRemoval = dataLink && managedTarget && disposition.canDelete ? () => {
    const link = dataLink;
    const removal = selectDeploymentTargetRemovalChoicesV1(link.targetLink.source, [managedTarget],
      link.content.providerResourceOrigin);
    showDeploymentDispositionSheet({
      subject: { kind: 'target', targetLinkId: link.targetLink.id },
      name: detail.content?.name ?? title, machine: null, provider: managedTarget.title, running: false,
      hasRetainedAssociations: true, canRemove: removal.choices.includes('delete'),
      providerResource: { name: readPlatformResourceName(link.content, managedPlatform) ?? title,
        consequence: managedTarget.teardownConsequence ?? null, defaultChoice: removal.defaultChoice, role: 'data' },
      // A project's removal is one teardown of its data link; the Environment stays.
      run: choice => disposition.stopAndRemove(link.targetLink.id, undefined, undefined,
        { providerRemoval: choice === 'remove' ? 'delete' : 'unlink', removeEnvironment: false }),
      onApproval: props.review.request,
      onRemovalReceipt: props.onOpenReceipt,
      onDone: () => {},
    });
  } : null;
  const removalRow = openRemoval ? <Item testID={`${id}.remove`} title={t('projects.deployments.platformLink.removalTitle',
    { resource: managedResource ?? title })} onPress={openRemoval} /> : null;
  if (database.kind === 'detached') {
    return <NavigationBackChromeProvider control={backControl}>
      <View style={styles.page}>
        <ItemList testID={`${id}.cleanup`}>
          <PageHeader testID={`${id}.header`} title={title} alwaysShowTitle leading={<PageHeaderMarkIcon name="stack" />} />
          {removalRow ? <ItemGroup title={t('projects.deployments.databaseProviderTitle')}>{removalRow}</ItemGroup> : null}
        </ItemList>
      </View>
    </NavigationBackChromeProvider>;
  }
  const meta: PageHeaderMetaFact[] =
    database.kind === 'selfHosted'
      ? [
          {
            key: 'where',
            text: target
              ? t('projects.deployments.databaseWhere', {
                  service: database.data.service,
                  machine: machineName(target.machineId),
                })
              : database.data.service,
          },
        ]
      // Where it lives, as the header's identity fact ("Railway · orders-service"): the platform, then its resource.
      : [
          ...(managedPlatform ? [{ key: 'where', text: managedPlatform }] : []),
          ...(managedResource ? [{ key: 'resource', text: managedResource }] : []),
        ];

  if (database.kind === 'selfHosted' && database.neverDeployed) {
    const deployAction = props.deploy === undefined ? actions?.deploy ?? null : props.deploy;
    const availability = deploymentDeployAvailability(detail);
    const canDeploy = availability.kind === 'ready' && deployAction !== null;
    const reason = availability.kind === 'denied'
      ? t('projects.deployments.managersOnly')
      : availability.kind === 'noTarget'
        ? t('projects.deployments.runsOnNone')
        : target
          ? t('projects.deployments.nothingDeployedBody', { machine: machineName(target.machineId) })
          : t('projects.deployments.nothingDeployedBodyAny');
    const backAction = {
      label: t('projects.deployments.databaseBackToOverview'),
      testID: `${id}.backToOverview`,
      onPress: props.onBack,
    };
    return (
      <NavigationBackChromeProvider control={backControl}>
        <View style={styles.page}>
          <ItemList testID={`${id}.notDeployed`}>
            <PageHeader
              testID={`${id}.header`}
              title={title}
              alwaysShowTitle
              leading={<PageHeaderMarkIcon name="stack" />}
              meta={meta}
            />
            <SurfaceStateCard
              testID={`${id}.notDeployed.card`}
              kind="empty"
              title={t('projects.deployments.nothingDeployedTitle')}
              reason={reason}
              action={canDeploy ? {
                label: t('projects.deployments.deploy'),
                testID: `${id}.deploy`,
                busy: deployPress.running,
                disabled: deployPress.running || deployPress.reviewPending,
                onPress: () => {
                  void deployPress.press(() => deployAction({
                    environmentId: detail.environment.id,
                    targetLinkId: availability.targetLinkId,
                  }));
                },
              } : backAction}
              {...(canDeploy ? { secondaryAction: backAction } : {})}
            />
            {deployPress.outcome ? (
              <DeployOutcomeBanner
                controller={deployPress.banner}
                machine={target ? machineName(target.machineId) : null}
                copy="deploy"
              />
            ) : null}
          </ItemList>
        </View>
      </NavigationBackChromeProvider>
    );
  }


  const runBackup = backupOperations.run;

  const retainedBackup =
    retained.result.value && activeId
      ? retainedBackupFromSummary(retained.result.value, null)
      : null;
  const restoreOperands = retainedBackup
    ? deploymentRestoreOperands(detail, retainedBackup)
    : null;
  const restoreAction = props.restore;
  const retainedChoice: DeploymentRestoreChoice | null = retainedBackup && restoreOperands ? {
    snapshotId: retainedBackup.restoreBackupId, takenAtMs: retainedBackup.takenAtMs, kind: 'beforeMigration',
    restore: { backup: retainedBackup, operands: restoreOperands },
  } : null;
  // Reuse the Database page's settled inventory on initial open; fall back to a live cancellable read when
  // unavailable, reloading, or retried. A deploy's pre-migration capture restores through its receipt; any
  // other retained run's snapshot names its run (`backupOperationId`, T2-DATA 16:06).
  const retainedInventory = backup.inventory;
  const canLoadChoices = Boolean(actions && factsInput && target && activeId && database.kind === 'selfHosted');
  const uploadDatabase = database.kind === 'selfHosted'
    ? deploymentRestoreDatabaseUploadDestination(database.data.service, database.data.engine, retainedBackup)
    : null;
  const uploadDestinations: NonNullable<DeploymentRestoreSheetInput['uploadTarget']>['destinations'] = database.kind === 'selfHosted'
    ? [...(uploadDatabase ? [uploadDatabase] : []),
      // This database's backed-up named volumes restore here too (owner 2026-11-17: Settings no longer offers restore).
      ...(backupConfiguration?.sources ?? []).flatMap(source => source.kind === 'volume' && source.service === database.data.service
        ? [{ kind: 'volume' as const, service: source.service, volume: source.volume }] : [])]
    : [];
  const uploadTarget: DeploymentRestoreSheetInput['uploadTarget'] = lifetime && target && activeId && uploadDestinations.length
    ? { scope: lifetime.scope, operands: { ...target, deploymentId: activeId }, destinations: uploadDestinations } : undefined;
  const restoreMachineId = restoreOperands?.machineId ?? target?.machineId ?? null;
  const openRestore = restoreAction && canLoadChoices && actions && factsInput && target && activeId && database.kind === 'selfHosted' && restoreMachineId ? () => {
    let canReuseRetained = true;
    const loadChoices = async (signal: AbortSignal): Promise<readonly DeploymentRestoreChoice[]> => {
      const inventory = canReuseRetained && retainedInventory
        ? (canReuseRetained = false, retainedInventory)
        : await actions.backupInventory(factsInput, { signal });
      const dump = backupConfiguration?.sources.find((source) => source.kind === 'dump' && source.service === database.data.service);
      return deploymentBackupCaptureChoices({ inventory, target, deploymentId: activeId,
        sourceId: dump?.sourceId ?? null, backupSources: backupConfiguration?.sources,
        service: database.data.service, database: retainedBackup?.service === database.data.service ? retainedBackup.database : '', retainedChoice });
    };
    showDeploymentRestoreSheet({
      serverId: detail.environment.serverId,
      name: detail.content?.name ?? title,
      machine: machineName(restoreMachineId),
      loadChoices,
      ...(retainedChoice ? { fallbackChoice: retainedChoice } : {}),
      ...(uploadTarget ? { uploadTarget } : {}),
      restore: restoreAction,
      onApproval: props.review.request,
      ...(props.review.openRecovery ? { onOpenRegistryCredentials: () => props.review.openRecovery?.('registryCredentials') } : {}),
    });
  } : null;

  const lastGood = ready?.history?.lastSuccessfulBackup ?? null;
  // The data-service owner resolves identity; a failed or pending read keeps the shared section in place.
  const workbenchTarget = dataRead.status === 'ready' ? dataItem?.workbenchTarget : undefined;
  const workbenchTargetPending = dataRead.status === 'idle'
    || dataRead.status === 'loading'
    || (dataRead.status === 'ready'
      && workbenchTarget === undefined
      && dataItem?.databaseSizes === undefined
      && dataRead.value?.coverage !== 'partial');
  const openWorkbench = () => consoleOpen.press(async () => {
    if (!lifetime) return { ok: false, error: 'plugin_surface_open_unavailable' };
    if (!workbenchTarget) return { ok: false, error: dataRead.failure?.code ?? 'database_target_unavailable' };
    if (!workbenchTarget.ok) {
      const { code, details, failureCause, effectAttempted } = workbenchTarget.failure;
      return { ok: false, error: code, details, failureCause, effectAttempted };
    }
    const { openEnvironmentWorkbenchPage } = await import(
      '@happier-dev/plugins-database-workbench/navigation'
    );
    const opened = await openEnvironmentWorkbenchPage({
      async openSurface(view, input, options) {
        if (!lifetime.isCurrent()) throw new PluginError({ code: 'action_account_scope_changed' });
        const result = await workbenchNavigation.openSurface({
          destination: qualifyPluginContributionReferenceV1(view, DATABASE_PLUGIN_ID_V1),
          ...(input === undefined ? {} : { input }),
          ...(options?.subPath === undefined ? {} : { subPath: options.subPath }),
          ...(options?.instanceKey === undefined ? {} : { instanceKey: options.instanceKey }),
        });
        if (!result.ok) throw new PluginError({ code: result.reason });
      },
    }, workbenchTarget.value, { mode: 'console' });
    return opened.status === 'opened' ? { ok: true } : { ok: false, error: 'plugin_surface_open_unavailable' };
  });
  const automationSubject = dataItem?.databaseSubjects?.[props.database];
  // A settled read failure has the same presentation as an unavailable size measurement in Services.
  const sizeReadUnavailable = dataRead.status === 'unavailable' || dataRead.value?.coverage === 'partial';
  const measured = database.kind === 'selfHosted'
    ? dataItem?.databaseSizes?.find((entry) => entry.service === database.data.service)?.size
      ?? (sizeReadUnavailable ? { status: 'unavailable' as const, reason: dataRead.failure?.code ?? 'deployment_content_unavailable' } : null)
    : null;
  // The facts row under the header (pfc-redesign dDb), led by Last backup; each fact only as its owner reports it.
  // A readback that checked this very backup is said beside it (lab dDb "verified"); an older check is not.
  const verification = ready?.history?.lastVerification;
  const lastVerified = !!lastGood && verification?.backupOperationId === lastGood.operationId && verification.result === 'verified';
  const headerFacts: FactStripFact[] = !redacted && database.kind === 'selfHosted' ? [
    { key: 'lastBackup', label: t('projects.deployments.databaseLastBackup'),
      value: facts?.status === 'loading' ? t('common.loading')
        : lastGood ? formatAsOfTime(lastGood.completedAt) : t('projects.deployments.databaseNoBackupYet'),
      ...(lastVerified ? { detail: t('projects.deployments.databaseBackupVerified') } : {}),
      ...(missed || (!lastGood && facts?.status !== 'loading') ? { tone: 'attention' as const } : {}) },
    ...(ready?.restorePoints ? [{ key: 'restorePoints', label: t('projects.deployments.databaseRestorePoints'),
      value: ready.restorePoints.status === 'ready' ? String(ready.restorePoints.count) : '—' }] : []),
    // A self-hosted database is one service on one server (lab database/selfhosted, J5); said once, here.
    { key: 'availability', label: t('projects.deployments.databaseAvailability'),
      value: t('projects.deployments.databaseAvailabilityOneServer'),
      detail: t('projects.deployments.databaseAvailabilityNotHighlyAvailable') },
    { key: 'size', label: t('projects.deployments.services.sizeLabel'),
      value: describeDatabaseSize(measured, 'labelled') },
  ] : [];
  // The variables that carry this database to its Environment's apps, by the names its template declares.
  const databaseVariableNames = database.kind === 'selfHosted'
    ? Object.values(database.data.variables ?? {}).filter((name): name is string => !!name)
    : [];
  // Connect to an app: another Environment reads this database through one of its shared exports.
  const controller = props.controller;
  const connectExports = database.kind === 'selfHosted'
    ? (detail.content?.ownServer?.serviceExports ?? []).filter((entry) => entry.service === database.data.service
      && (isPrivateServiceExport(entry) || entry.exposure === 'public'))
    : [];
  const setBindings = props.setBindings;
  // Sharing is authored in Settings › Private sharing; its owner decides whether this viewer can do it here.
  const sharing = privateServiceExportAuthoring(detail, detail.environment.capabilities.role === 'manager');
  // A repository-defined Environment shares from its Compose file; Settings › Private sharing holds the agent that edits
  // it, so Share leads there too instead of stopping at the reason (PAGE-ACCEPT-176 R9-D2).
  const openSharing = sharing.kind === 'ready' || (sharing.kind === 'unavailable' && sharing.reason === 'repository')
    ? () => props.onNavigate({ tab: 'settings', section: 'sharing' }) : null;
  const sharingBlocked = sharing.kind === 'unavailable' ? privateServiceExportUnavailableReason(sharing.reason) : null;
  const openConnect = !redacted && database.kind === 'selfHosted' && setBindings && controller ? () => showDeploymentSheet({
    component: DeploymentConnectSheet,
    props: { controller, sourceEnvironmentId: detail.environment.id, exports: connectExports,
      setBindings, review: props.review,
      ...(openSharing ? { onOpenSettings: openSharing } : {}),
      ...(sharingBlocked ? { sharingBlocked } : {}) },
    title: t('projects.deployments.databaseConnectTitle'),
    testID: 'project-deployments.connect.modal',
  }) : null;
  const openMove = !redacted && database.kind === 'selfHosted' && controller && actions && lifetime
    ? deploymentDatabaseMoveReview({
      source: detail, data: database.data, actions,
      review: props.review, lifetime,
    }) : null;
  const openManaged = database.kind === 'managed' && lifetime && actions && detail.environment.capabilities.manage
    ? () => showManagedDataSheet({ detail, lifetime, actions, linked: database.link,
      onApproval: props.review.request }) : null;
  // The rare backup operations sit in the section's ⋯: where they go and how many are kept is configured in Settings.
  const backupMore = [
    ...(backupOperations.prune ? [{ id: 'prune', title: t('projects.deployments.settingsSections.pruneTitle'),
      onPress: () => { void backupOperations.prune?.(); } }] : []),
    ...(restoreDrill ? [{ id: 'drill', title: restoreDrill.title, onPress: restoreDrill.open }] : []),
    { id: 'settings', title: t('projects.deployments.backupDestination'),
      onPress: () => props.onNavigate({ tab: 'settings', section: 'backups' }) },
  ];

  return (
    <NavigationBackChromeProvider control={backControl}>
      <View style={styles.page}>
        <ItemList testID={id}>
          <PageHeader
            testID={`${id}.header`}
            title={title}
            alwaysShowTitle
            leading={<PageHeaderMarkIcon name="stack" />}
            titleAccessory={
              status ? (
                <StatusWord
                  testID={`${id}.status`}
                  variant={status.variant}
                  label={status.label}
                />
              ) : undefined
            }
            meta={meta}
            actionsPlacement="page"
            // Move acts on the whole database, so it sits with the page's rare operations, never in a section's slot.
            {...(openMove ? { menu: <PageHeaderMenu testID={`${id}.menu`} actions={[{ id: 'move', testID: `${id}.move`,
              title: t('projects.deployments.databaseMoveTitle'), onSelect: openMove }]} /> } : {})}
            // Connect leads the page only once another Environment can use it; until it is shared, Private network says how.
            {...(openConnect && connectExports.length > 0 ? { primaryAction: { title: t('projects.deployments.databaseConnectTitle'),
              testID: `${id}.connect`, onPress: openConnect } } : {})}
            {...(openConnect && connectExports.length === 0 ? { actions: <SectionActionButton testID={`${id}.connect`}
              title={t('projects.deployments.databaseConnectTitle')} onPress={openConnect} /> } : {})}
          />
          {headerFacts.length > 0 ? (
            // The headline facts as one ruled sheet of cells (lab dDb), two to a row on a phone.
            <ItemGroup testID={`${id}.facts`}>
              <FactStrip facts={headerFacts} layout="columns" divided narrow={props.phone} testID={`${id}.facts.strip`} />
            </ItemGroup>
          ) : null}
          {missed ? (
            <AttentionBanner
              testID={`${id}.missed`}
              tone="warning"
              title={t('projects.deployments.databaseMissedTitle')}
              description={t('projects.deployments.databaseMissedBody', {
                time: formatAsOfTime(missed.dueAt),
              })}
              action={
                runBackup
                  ? {
                      label: t('projects.deployments.backupRun'),
                      loading: backupOperations.change.running,
                      disabled: backupOperations.change.running,
                      onPress: () => {
                        void runBackup();
                      },
                    }
                  : null
              }
            />
          ) : null}

          {!redacted && database.kind === 'selfHosted' ? (
            <ConnectionSection
              testID={`${id}.connection`}
              detail={detail}
              data={database.data}
              catalog={catalog}
              scope={lifetime?.scope ?? null}
              {...(openSharing ? { onShare: openSharing } : {})}
              {...(sharingBlocked ? { sharingBlocked } : {})}
            />
          ) : null}

          {database.kind === 'selfHosted' || (actions && workbenchNavigation) ? (
            // One console row: it opens where this Home can open one, and otherwise says why it can't (a console
            // opens only over a private route, never publicly; no private Domain provider serves one yet).
            <ItemGroup testID={`${id}.console`} title={t('projects.deployments.overviewStatus.consoleTitle')}>
              {actions && workbenchNavigation ? (
                <Item testID={`${id}.query`} title={t('common.open')}
                  icon={<Icon name="terminal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                  loading={consoleOpen.running || workbenchTargetPending}
                  onPress={() => { void openWorkbench(); }} />
              ) : (
                <Item
                  testID={`${id}.console.access`}
                  title={t('projects.deployments.overviewStatus.consolePrivateAccess')}
                  mode="info"
                  detail={t('projects.deployments.overviewStatus.consolePrivateUnavailable')}
                />
              )}
              {consoleOpen.outcome ? <DeployOutcomeBanner controller={consoleOpen.banner}
                machine={target ? machineName(target.machineId) : null} copy="setting" /> : null}
            </ItemGroup>
          ) : null}

          {!redacted && database.kind === 'selfHosted' && !backupConfiguration ? (
            // Nothing copies this database yet: say what that means and lead to the one place that sets it up.
            <ItemGroup
              testID={`${id}.backups`}
              title={t('projects.deployments.dataBackups')}
              description={t('projects.deployments.databaseBackupsUnprotected')}
            >
              {/* Last backup is said once, in the facts row under the header (lab dDb). */}
              {detail.environment.capabilities.manage ? (
                <Item
                  testID={`${id}.backups.setUp`}
                  title={t('projects.deployments.settingsSections.setupTitle')}
                  icon={<Icon name="gear" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                  onPress={() => props.onNavigate({ tab: 'settings', section: 'backups' })}
                />
              ) : null}
            </ItemGroup>
          ) : null}

          {!redacted && database.kind === 'selfHosted' && backupConfiguration ? (
            <ItemGroup
              testID={`${id}.backups`}
              title={t('projects.deployments.dataBackups')}
              description={t('projects.deployments.databaseBackupsDescription')}
              action={
                <DeploymentBackupSectionActions
                  operations={backupOperations}
                  onRestore={openRestore}
                  more={backupMore}
                  testID={id}
                />
              }
            >
              <DeploymentBackupControls operations={backupOperations} facts={facts}
                machineName={machineName} testID={id} />
            </ItemGroup>
          ) : null}

          {!redacted && automationSubject?.ok ? (
            <SubjectTriggersSection subject={automationSubject.subject} subjectName={title}
              accountLifetime={lifetime} contextSubjects={backupContext} sourceAudience={props.sourceAudience} />
          ) : !redacted && database.kind === 'selfHosted' ? (
            <SubjectTriggersSectionReadState subjectKind="database"
              status={dataItem?.databaseSubjectFailure || dataRead.status === 'unavailable'
                || (dataRead.status === 'ready' && (dataItem?.databaseSubjects !== undefined || dataRead.value?.coverage === 'partial')) ? 'failed' : 'loading'}
              // Its read failed with the database's own facts: say which, so the line is more than "couldn't load".
              reason={dataItem?.databaseSubjectFailure?.code === 'machine_unavailable'
                || dataItem?.databaseSubjectFailure?.code === 'target_unavailable'
                ? t('workflows.triggers.section.automationsSubjectUnreachable')
                : t('workflows.triggers.section.automationsSubjectFailed')}
              onRetry={automationSubject?.ok === false ? undefined : databaseRead.refresh} />
          ) : null}

          {!redacted ? (
            <ItemGroup
              testID={`${id}.usedBy`}
              title={t('projects.deployments.tabVariables')}
              description={t('projects.deployments.databaseUsedByDescription')}
            >
              <Item
                testID={`${id}.variables`}
                title={t('projects.deployments.dataVariables')}
                icon={<Icon name="list" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                {...(databaseVariableNames.length > 0 ? { subtitle: databaseVariableNames.join(', ') } : {})}
                onPress={() =>
                  props.onNavigate({ tab: 'variables', section: null })
                }
              />
            </ItemGroup>
          ) : null}

          {database.kind === 'managed' ? (
            <ItemGroup
              testID={`${id}.provider`}
              title={t('projects.deployments.databaseProviderTitle')}
            >
              {providerConsole ? <Item testID={`${id}.providerConsole`}
                title={providerConsole.label}
                onPress={() => props.controller && requestOpenExternalUrl(providerConsole.url, { serverId: props.controller.scope.serverId, expectedAccountId: props.controller.scope.accountId })} /> : null}
              {openManaged ? <Item testID={`${id}.manage`} title={t('projects.deployments.managedData.manage')}
                onPress={openManaged} /> : null}
              {/* Removal comes last in the provider section: Unlink is the safe choice, deletion is typed. */}
              {removalRow}
            </ItemGroup>
          ) : null}
        </ItemList>
      </View>
    </NavigationBackChromeProvider>
  );
}

/**
 * How apps reach a self-hosted database: its internal address, then whether the Environment exports it on a
 * private network or publicly (the Environment's saved exports), then its saved login as Reveal/Copy rows.
 */
/** P10: Add a service or database to this Environment, in place over it. Never routes to Store. */
export type DeploymentAddSheetInput = Readonly<{
  detail: Detail;
  /** The catalog conditions this entry point opens with: Data → Add passes the database category. */
  catalogFilters: SettingsCollectionFilter;
  /** Opens the editor a refusal's recovery names (Domains for a required address). */
  onOpenRecovery?: (destination: DeploymentFailureRecoveryDestinationV1) => void;
  onNavigate?: (destination: DeploymentEnvironmentDestinationV1) => void;
  lifetime: ServerAccountScopeLifetime;
  review: DeploymentReviewHandle;
  machineName: (machineId: string) => string;
}>;

export function showDeploymentAddSheet(input: DeploymentAddSheetInput): void {
  showDeploymentSheet({
    component: DeploymentAddSheet,
    props: input,
    title: t('projects.deployments.addTitle'),
    testID: 'project-deployments.add.modal',
  });
}

/** Updating reuses Add's pinned registry read and the same template Action, without another instance or deploy. */
export function showDeploymentTemplateUpdateSheet(input: DeploymentAddSheetInput & Readonly<{
  template: Readonly<{ sourceId: string; itemId: string }>;
}>): void {
  showDeploymentSheet({ component: DeploymentAddSheet, props: { ...input, update: input.template },
    title: t('projects.deployments.overviewStatus.catalogUpdateReview'), testID: 'project-deployments.template.update' });
}

/** Choose (Store's own catalog list, its row press routed here) → review with preflight → Add. */
type AddSheetProps = DeploymentAddSheetInput & CustomModalInjectedProps & Readonly<{
  update?: Readonly<{ sourceId: string; itemId: string }>;
  /** The managed-database way in: one more choice on the chooser step, gone once an app is chosen. */
  managedEntry?: React.ReactNode;
}>;
export function showManagedDataSheet(input: DeploymentManagedDataInput): void {
  showDeploymentSheet({ component: DeploymentManagedDataSheet, props: input,
    title: t('projects.deployments.managedData.title'), testID: 'project-deployments.managed.modal' });
}

function DeploymentAddSheet(props: AddSheetProps) {
  const actions = React.useMemo(() => createDeploymentActions(props.lifetime,
    props.detail.environment.projectSourceId), [props.lifetime, props.detail.environment.projectSourceId]);
  const managedEntry = props.update ? undefined : <ItemGroup header="none" surface="none">
    <Item testID="project-deployments.add.managed" icon={<Icon name="cloud" size={20} />}
      title={t('projects.deployments.managedData.add')} subtitle={t('projects.deployments.managedData.addDescription')}
      onPress={() => {
        props.onClose();
        showManagedDataSheet({ detail: props.detail, lifetime: props.lifetime, actions, onApproval: props.review.request });
      }} />
  </ItemGroup>;
  if (!props.detail.content || props.detail.content.definition.kind === 'folder') return managedEntry ?? null;
  return props.detail.content.definition.kind === 'repository'
    ? <DeploymentRepositoryAddSheet {...props} managedEntry={managedEntry} /> : <DeploymentAddSheetContent {...props} managedEntry={managedEntry} />;
}

function DeploymentRepositoryAddSheet(props: AddSheetProps) {
  const [workspaceKey, setWorkspaceKey] = React.useState<ProjectAccountWorkspaceRefKeyV1 | null>(null);
  const [branchName] = React.useState(() => `happier-template-${randomUUID()}`);
  const selection = useProjectSourceWorkspaceChoice({ lifetime: props.lifetime,
    sourceId: props.detail.environment.projectSourceId, value: workspaceKey });
  const definition = props.detail.content?.definition;
  if (!definition || definition.kind !== 'repository') return null;
  if (!selection.source || !selection.repository || !selection.workspace || !workspaceKey || !selection.baseCommit
    || !selection.baseBranch || !definition.compose?.path) return <ListPresentationProvider value="page" pageInsets="contained">
    <View testID="project-deployments.add.repository" style={deploymentSheetStyles.body}>
      {props.managedEntry}
      <Text style={deploymentSheetStyles.lead}>{t('projects.deployments.overviewStatus.catalogRepositoryBody')}</Text>
      <ProjectSourceWorkspaceChoice model={selection} value={workspaceKey} onChange={setWorkspaceKey} testID="project-deployments.add.workspace" />
      {!definition.compose?.path ? <SurfaceStateCard size="line" kind="unavailable"
        title={t('projects.deployments.addRepositoryDefined')} /> : null}
    </View>
  </ListPresentationProvider>;
  return <DeploymentAddSheetContent {...props} repositoryDestination={{ kind: 'repositoryPullRequest', workspace: workspaceKey,
    sourceRevision: selection.source.revision, repository: selection.repository, baseCommit: selection.baseCommit,
    baseBranch: selection.baseBranch, branchName, composePath: definition.compose.path,
    title: props.update ? t('projects.deployments.overviewStatus.catalogUpdateReview') : t('projects.deployments.addTitle') }} />;
}

function DeploymentAddSheetContent(props: AddSheetProps & Readonly<{
  repositoryDestination?: Extract<DeploymentTemplateInstantiateInputV1['destination'], { kind: 'repositoryPullRequest' }>;
}>) {
  const [chosen, setChosen] = React.useState<RegistryCatalogItemSummary | null>(() => props.update && props.detail.content
    ? { kind: 'app', sourceId: props.update.sourceId, itemId: props.update.itemId, title: props.detail.content.name } : null);
  const select = React.useCallback((item: RegistryCatalogItemSummary) => setChosen(item), []);
  const { detail } = props;
  const { controllerMachineId } = detail.environment;
  const machineScope = React.useMemo(() => controllerMachineId
    ? { serverId: props.lifetime.scope.serverId, machineId: controllerMachineId } : null,
  [props.lifetime.scope.serverId, controllerMachineId]);
  const link = detail.runtimeTargetLink;
  const member = link?.targetKind === 'ownServer' ? link.members[0] : undefined;
  const definition = detail.content?.definition;
  const { setChrome, onClose } = props;
  const router = useRouter();
  const back = chosen ? () => setChosen(null) : null;
  if (!machineScope || !link || !member || !definition) {
    // An inline addition needs an own-server runtime. Store remains available for
    // creating a separate app when this Environment has no selected runtime.
    const openStore = () => {
      onClose();
      // The Store app catalog picker: the same list Add embeds, not a text search.
      router.push(buildPluginsHomeRoute('app', { view: 'kind', kind: 'app', filters: props.catalogFilters,
        machine: machineScope }) as never);
    };
    return (
      <ListPresentationProvider value="page" pageInsets="contained">
        <View testID="project-deployments.add" style={deploymentSheetStyles.body}>
          {props.managedEntry}
          <SurfaceStateCard testID="project-deployments.add.blocked" size="line" kind="unavailable" title={t('projects.deployments.addNeedsMachine')}
            action={{ label: t('projects.deployments.addOpenStore'), onPress: openStore, testID: 'project-deployments.add.openStore' }} />
        </View>
      </ListPresentationProvider>
    );
  }
  if (!chosen) {
    return (
      <View testID="project-deployments.add.choose" style={deploymentSheetStyles.body}>
        {props.managedEntry}
        <StoreRegistryItemPicker presented initialFilters={props.catalogFilters} onSelect={select}
          machine={machineScope}
          testID="project-deployments.add.picker" />
      </View>
    );
  }
  return (
    <StoreMachineScopeContext.Provider value={machineScope}>
    <DeploymentAddReview item={chosen} detail={detail} lifetime={props.lifetime} review={props.review}
      machine={props.machineName(member.machineId)} onBack={back!} onClose={onClose} setChrome={setChrome} update={Boolean(props.update)}
      onManageSource={() => showDeploymentAppSourcesSheet(chosen.sourceId)}
      {...(props.onOpenRecovery ? { onOpenRecovery: props.onOpenRecovery } : {})}
      {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
      operands={{ ...(props.update ? {} : { intent: 'add' }), machineId: member.machineId, projectSourceId: detail.environment.projectSourceId,
        environment: { kind: 'existing', environmentId: detail.environment.id, expectedRevision: detail.environment.revision },
        target: { kind: 'existing', targetLinkId: link.id, expectedRevision: link.revision, installationId: member.installationId },
        destination: definition.kind === 'stored' ? { kind: 'stored', contentRevision: definition.contentRevision, composeDigest: definition.composeDigest }
          : props.repositoryDestination! }} />
    </StoreMachineScopeContext.Provider>
  );
}

type DeploymentSetBindings = ReturnType<typeof createDeploymentActions>['setBindings'];
type ConnectExport = NonNullable<NonNullable<NonNullable<Detail['content']>['ownServer']>['serviceExports']>[number];
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/**
 * Connect to an app (P9): pick the app's Environment with the shared chooser, the address to give it and the
 * variable name; one `deployments.bindings.set` on that Environment adds a reference binding. Nothing deploys.
 */
function DeploymentConnectSheet(props: Readonly<{
  controller: DeploymentReadControllerV1;
  sourceEnvironmentId: string;
  exports: readonly ConnectExport[];
  setBindings: DeploymentSetBindings;
  review: DeploymentReviewHandle;
  onOpenSettings?: () => void;
  /** Why this Environment cannot share it from Settings, and what to do instead. */
  sharingBlocked?: string;
}> & CustomModalInjectedProps) {
  const [destination, setDestination] = React.useState<Readonly<{ id: string; revision: number; title: string }> | null>(null);
  const selectDestination = React.useCallback((row: DeploymentEnvironmentCollectionV1['items'][number]) => {
    setDestination({ id: row.environment.id, revision: row.environment.revision, title: row.title });
  }, []);
  const [exportKey, setExportKey] = React.useState(props.exports[0]?.key ?? null);
  const [variable, setVariable] = React.useState('DATABASE_URL');
  const [done, setDone] = React.useState<string | null>(null);
  const { onClose, review } = props;
  const press = useDeploymentChangePress({ request: (artifactId) => { onClose(); review.request(artifactId); } },
    () => { if (destination) setDone(destination.title); });
  const valid = destination !== null && exportKey !== null && VARIABLE_NAME.test(variable);
  const busy = press.running;
  const connect = () => {
    if (!valid || !destination || !exportKey) return;
    void press.press(() => props.setBindings({ environmentId: destination.id, expectedRevision: destination.revision, remove: [],
        set: [{ purpose: 'variable', name: variable, phase: 'runtime',
          source: { kind: 'reference', environmentId: props.sourceEnvironmentId, export: exportKey, via: 'auto' } }] }));
  };
  const onConnect = useEventCallback(connect);
  const hasExports = props.exports.length > 0;
  const footer = React.useMemo(() => done ? (
    <ModalCardFooterActions>
      <RoundButton testID="project-deployments.connect.done" size="normal" title={t('common.done')} onPress={onClose} />
    </ModalCardFooterActions>
  ) : (
    <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'project-deployments.connect.cancel', disabled: busy }}>
      {hasExports ? <RoundButton testID="project-deployments.connect.confirm" size="normal"
        title={t('projects.deployments.databaseConnectConfirm')} disabled={!valid || busy} loading={busy} onPress={onConnect} /> : null}
    </ModalCardFooterActions>
  ), [done, onClose, busy, hasExports, valid, onConnect]);
  const { setChrome } = props;
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View testID="project-deployments.connect" style={deploymentSheetStyles.body}>
        {done ? (
          <SurfaceStateCard testID="project-deployments.connect.connected" size="details" layout="inline" kind="success"
            title={t('projects.deployments.databaseConnectDone', { variable, name: done })} />
        ) : props.exports.length === 0 ? (
          <SurfaceStateCard testID="project-deployments.connect.needsShare" size="line" kind="empty"
            title={t('projects.deployments.databaseConnectNeedsShare')}
            {...(props.sharingBlocked ? { reason: props.sharingBlocked } : {})}
            {...(props.onOpenSettings ? { action: {
              label: t('projects.deployments.databaseShare'), testID: 'project-deployments.connect.openSettings',
              onPress: () => { onClose(); props.onOpenSettings?.(); },
            } } : {})} />
        ) : (
          <>
            <Text style={deploymentSheetStyles.lead}>{t('projects.deployments.databaseConnectLead')}</Text>
            <DeploymentEnvironmentChooser controller={props.controller} testID="project-deployments.connect.destination"
              title={t('projects.deployments.databaseConnectDestination')}
              eligible={(row) => row.environment.id !== props.sourceEnvironmentId && row.environment.capabilities.manage}
              selectedId={destination?.id ?? null} disabled={busy}
              onSelect={selectDestination}
              loadFailedTitle={t('projects.deployments.promotion.loadFailed')}
              emptyTitle={t('projects.deployments.databaseConnectEmptyTitle')}
              emptyBody={t('projects.deployments.databaseConnectEmptyBody')} />
            {props.exports.length > 1 ? (
              <ItemGroup title={t('projects.deployments.databaseConnectExport')}>
                {props.exports.map((entry) => (
                  <Item key={entry.key} testID={`project-deployments.connect.export:${entry.key}`} accessibilityRole="radio"
                    title={entry.exposure === 'public' ? t('projects.deployments.databasePublic') : t('projects.deployments.databasePrivate')}
                    subtitle={`${entry.service}:${entry.containerPort}`} selected={exportKey === entry.key}
                    showChevron={false} disabled={busy} onPress={() => setExportKey(entry.key)} />
                ))}
              </ItemGroup>
            ) : null}
            <FieldItem label={t('projects.deployments.databaseConnectVariable')}>
              <FieldTextInput testID="project-deployments.connect.variable" value={variable} onChangeText={setVariable}
                autoCapitalize="none" accessibilityLabel={t('projects.deployments.databaseConnectVariable')} />
            </FieldItem>
            {press.outcome?.kind === 'refused' ? (
              <SurfaceStateCard testID="project-deployments.connect.refused" size="line" kind="error"
                title={t('projects.deployments.databaseConnectRefused')} diagnosticCode={press.outcome.code}
                reason={(press.outcome.failure ? presentActionFailureOutcome(press.outcome.failure, 'deployment').reason : null)
                  ?? deploymentActionRefusalRemedy(press.outcome.code)} />
            ) : null}
          </>
        )}
        {setChrome ? null : footer}
      </View>
    </ListPresentationProvider>
  );
}

function ConnectionSection(
  props: Readonly<{
    testID: string;
    detail: Detail;
    data: TemplateData;
    catalog: ReturnType<typeof useSavedSecretCatalogEntries>;
    scope: ServerAccountScopeLifetime['scope'] | null;
    /** Opens Private sharing, where this Environment shares a service; absent where this viewer cannot manage it. */
    onShare?: () => void;
    /** Why this Environment cannot share it from Settings, and what to do instead. */
    sharingBlocked?: string | null;
  }>,
) {
  const { data, detail } = props;
  const exports = (detail.content?.ownServer?.serviceExports ?? []).filter(
    (entry) => entry.service === data.service,
  );
  const shared = exports.find(isPrivateServiceExport);
  const published = exports.find((entry) => entry.exposure === 'public');
  const loginNames = new Set(
    [data.variables?.username, data.variables?.password].filter(
      (name): name is string => !!name,
    ),
  );
  const secrets = (detail.content?.bindings ?? []).flatMap((binding) =>
    binding.purpose === 'variable' &&
    loginNames.has(binding.name) &&
    binding.source.kind === 'secret'
      ? [{ name: binding.name, ref: binding.source.ref }]
      : [],
  );
  return (
    <ItemGroup
      testID={props.testID}
      title={t('projects.deployments.databaseConnectionTitle')}
      description={t('projects.deployments.databaseConnectionDescription')}
    >
      <Item
        testID={`${props.testID}.internal`}
        title={t('projects.deployments.databaseInternal')}
        mode="info"
        subtitle={t('projects.deployments.databaseInternalDetail')}
        detail={
          data.port === undefined
            ? data.service
            : `${data.service}:${data.port}`
        }
      />
      <Item
        testID={`${props.testID}.private`}
        title={t('projects.deployments.databasePrivate')}
        mode="info"
        subtitle={
          shared ? undefined : props.sharingBlocked ?? t('projects.deployments.databaseNotSharedDetail')
        }
        {...(!shared && props.onShare ? {
          rightElement: <SectionActionButton testID={`${props.testID}.private.share`}
            title={t('projects.deployments.databaseShare')} onPress={props.onShare} />,
        } : {
          detail: shared
            ? t('projects.deployments.databasePrivateShared', { network: privateServiceExportReachLabel(shared) })
            : t('projects.deployments.databaseNotShared'),
        })}
      />
      <Item
        testID={`${props.testID}.public`}
        title={t('projects.deployments.databasePublic')}
        mode="info"
        subtitle={
          published ? t('projects.deployments.databasePublished') : undefined
        }
        rightElement={
          published ? (
            <StatusWord
              variant="warning"
              label={`${published.service}:${published.containerPort}`}
            />
          ) : undefined
        }
        detail={
          published ? undefined : t('projects.deployments.databaseNotPublished')
        }
      />
      {props.scope
        ? secrets.map((secret) => {
            const entry = props.catalog.find(
              (candidate) => candidate.ref === secret.ref,
            );
            return entry ? (
              <SharedSavedSecretValueItem
                key={secret.name}
                testID={`${props.testID}.secret.${secret.name}`}
                title={secret.name === data.variables?.password ? t('projects.deployments.databasePassword') : t('projects.deployments.databaseUsername')}
                scope={props.scope!}
                entry={entry}
                active
              />
            ) : null;
          })
        : null}
    </ItemGroup>
  );
}

const styles = StyleSheet.create(() => ({
  page: { flex: 1, minHeight: 0 },
}));
