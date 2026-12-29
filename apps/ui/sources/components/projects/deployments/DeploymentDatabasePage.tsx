import { DeploymentAddReview, showDeploymentAppSourcesSheet } from './DeploymentAddReview';
import { useOpenNewApp } from '@/components/projects/starters/newAppPresentation';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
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
import type { DeploymentEnvironmentCollectionV1, DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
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
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useMachineDisplayNamesById, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { deploymentBackupTargetOperands } from '@happier-dev/deployments';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { DeploymentBackupControls, DeploymentBackupMissingDataRow, DeploymentBackupSectionActions, deploymentBackupAttention, useDeploymentBackupFacts,
  readCurrentDeploymentBackupInput, useDeploymentBackupOperations } from './DeploymentBackupControls';
import { databaseEngineTitle, describeDatabaseSize } from './databasePresentation';
import {
  DeployOutcomeBanner,
  type DeploymentReviewHandle,
} from './DeploymentEnvironmentDetail';
import { useDeploymentTargetDeclarations } from './DeploymentPlatformTargetSheet';
import { RequesterDisclosureLine } from '@/components/machines/managed/RequesterDisclosure';
import { StoreRegistryItemPicker } from '@/components/store/StoreKindPage';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { appCatalogRefVersionV1, type RegistryContentRefV1 } from '@happier-dev/protocol/registries';
import { StoreMachineScopeContext } from '@/components/settings/plugins/model/useStoreMachineScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { DeploymentDatabaseConnectSheet } from './DeploymentDatabaseConnectSheet';
import { deploymentDatabaseMoveReview } from './DeploymentDatabaseMoveSheet';
import { DeploymentVaultPhraseRow } from './DeploymentVaultPhraseRow';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { deploymentActionRefusalRemedy, deploymentDeployAvailability } from './deploymentPresentation';
import { isPrivateServiceExport, privateServiceExportAuthoring } from './privateServiceExport';
import { privateServiceExportReachLabel, privateServiceExportUnavailableReason } from './DeploymentPrivateServiceExports';
import { type DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { DeploymentManagedDataSheet, type DeploymentManagedDataInput } from './DeploymentManagedData';
import { showManagedDatabaseWriteRebind } from './DeploymentWorkbenchReview';
import { prepareDeploymentSourceCheckout } from './prepareDeploymentSourceCheckout';
import { useDeploymentChangePress, useDeploymentPress } from './deploymentActionOutcome';
import { createDeploymentActions } from './deploymentActions';
import {
  loadDeploymentRestoreChoices,
  deploymentRestoreDatabaseUploadDestination,
  deploymentRestoreOperands,
  retainedBackupFromSummary,
  deploymentCopyLatestBackupServices,
  type DeploymentCopyBackupRequest,
} from './deploymentRestore';
import {
  deploymentDataTargetOperands, deploymentManagedPostgresqlBackupTargetOperands,
  isCurrentManagedDataLinkV1, canOpenRecordedDeploymentBackupV1, isManagedPostgresqlDataLinkV1, selectDeploymentTargetRemovalChoicesV1,
} from '@happier-dev/deployments';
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
import { DeploymentServiceHealthNotice } from './DeploymentServiceHealthNotice';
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
const selectMachineInstallationId = (machine: Machine | null) => machine?.installationId ?? null;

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
    /** Opens Create copy with this Environment's latest backup chosen; absent where the page cannot create. */
    onCopyLatestBackup?: (source: DeploymentEnvironmentDetailV1, backup?: DeploymentCopyBackupRequest) => void;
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
  const selectedManagedLink = database?.kind === 'managed' && isManagedPostgresqlDataLinkV1(database.link)
    ? database.link.targetLink.id : null;
  const activeSelfHosted = !redacted && database?.kind === 'selfHosted' && !database.neverDeployed;
  const healthFeed = activeSelfHosted ? detail?.healthFeed : undefined;
  const databaseOutage = React.useMemo(() => {
    if (!healthFeed) return undefined;
    for (const member of healthFeed.members) {
      const outage = member.services.find(service => service.composeService === props.database && service.cause);
      if (outage?.cause) return { cause: outage.cause, tone: outage.state === 'down' ? 'danger' as const : 'warning' as const };
    }
    return undefined;
  }, [healthFeed, props.database]);
  const canBackup = activeSelfHosted || selectedManagedLink !== null;
  const configuredBackup =
    detail?.content?.backup && 'configRevision' in detail.content.backup
      ? detail.content.backup
      : null;
  const configuredManagedLink = configuredBackup ? readDeploymentBackupManagedTargetLinkIdV1(configuredBackup.sources) : undefined;
  // Backups of a database that was unlinked copy nothing any more: Settings can point them at another one.
  const configuredLinkGone = configuredManagedLink !== undefined && !detail?.targetLinks.some(row =>
    row.targetLink.id === configuredManagedLink && isCurrentManagedDataLinkV1(row.targetLink));
  const backupServiceId = database?.kind === 'selfHosted' ? database.data.service : selectedManagedLink;
  // The saved backups are this database's only where they copy it: the others' copies and operations are not its own.
  const ownBackupSources = (configuration: NonNullable<typeof configuredBackup>) =>
    (readDeploymentBackupManagedTargetLinkIdV1(configuration.sources) ?? null) === selectedManagedLink
      ? configuration.sources.filter(source => source.service === backupServiceId) : [];
  const ownSources = configuredBackup ? ownBackupSources(configuredBackup) : [];
  const backupConfiguration = ownSources.length > 0 ? configuredBackup : null;
  // The Environment's configured backup stream also runs here: its triggers read under Also runs here (Plan 05).
  const backupEnvironmentId = backupConfiguration && activeSelfHosted ? detail?.environment.id ?? null : null;
  const backupServerId = detail?.environment.serverId ?? null;
  const backupContext = React.useMemo(() => backupEnvironmentId && backupServerId
    ? [{ kind: 'backup' as const, serverId: backupServerId, environmentId: backupEnvironmentId }] : undefined,
  [backupEnvironmentId, backupServerId]);
  const lifetime = props.lifetime;
  const rebindLifetime = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    if (!selectedManagedLink || !lifetime || !presented) return;
    const operation = new AbortController();
    rebindLifetime.current = operation;
    return () => { operation.abort(); rebindLifetime.current = null; };
  }, [lifetime, presented, props.environmentId, selectedManagedLink]);
  const projectSourceId = detail?.environment.projectSourceId ?? null;
  const deploySource = useProjectSource(
    presented && database?.kind === 'selfHosted' && database.neverDeployed
      && detail?.content?.definition.kind === 'repository' ? lifetime : null,
    projectSourceId,
  );
  const actions = React.useMemo(
    () =>
      lifetime && projectSourceId
        ? createDeploymentActions(lifetime, projectSourceId)
        : null,
    [lifetime, projectSourceId],
  );
  const machineInstallationId = useServerScopedMachine(
    selectedManagedLink ? lifetime?.scope.serverId : null,
    selectedManagedLink ? detail?.environment.controllerMachineId : null,
    selectMachineInstallationId,
  );
  const controllerInstallationId = detail?.controller?.installationId ?? machineInstallationId;
  const canOperateBackups = !!detail && (selectedManagedLink ? detail.environment.capabilities.manage
    : detail.environment.capabilities.manage || detail.environment.capabilities.deploy);
  const target = detail && database?.kind === 'selfHosted'
    ? deploymentDataTargetOperands(detail)
    : detail && selectedManagedLink && detail.environment.capabilities.read
      ? deploymentManagedPostgresqlBackupTargetOperands(detail, selectedManagedLink, controllerInstallationId)
      : null;
  const factsInput = target && backupConfiguration && (activeId || selectedManagedLink)
    ? { ...target, ...(!selectedManagedLink && activeId ? { deploymentId: activeId } : {}), configRevision: backupConfiguration.configRevision }
    : null;
  // One restore point a run: its dump, or its volume where the database has no dump.
  const ownDumps = ownSources.filter(source => source.kind === 'dump');
  const restorePointSourceIds = canOperateBackups && backupConfiguration
    ? (ownDumps.length > 0 ? ownDumps : ownSources).map(source => source.sourceId) : null;
  const addToBackups = React.useMemo(() => backupServiceId ? [backupServiceId] : [], [backupServiceId]);
  const backup = useDeploymentBackupFacts(actions, factsInput, presented, restorePointSourceIds, { includeMissedSchedules: canOperateBackups, readOnly: !canOperateBackups });
  const backupOperations = useDeploymentBackupOperations({ detail: canBackup ? detail : null,
    configuration: backupConfiguration, ...(selectedManagedLink ? { backupInput: factsInput } : {}),
    readCurrentRunInput: () => readCurrentDeploymentBackupInput(databaseRead, page => {
      const current = page.items[0]?.selected?.detail;
      const configuration = current?.content?.backup;
      if (!current || !configuration || !('configRevision' in configuration) || !ownBackupSources(configuration).length) return null;
      if (selectedManagedLink === null) return deploymentBackupTargetOperands(current, configuration);
      if (current.environment.controllerMachineId !== detail?.environment.controllerMachineId) return null;
      const target = deploymentManagedPostgresqlBackupTargetOperands(current, selectedManagedLink, current.controller?.installationId ?? controllerInstallationId);
      return target ? { ...target, configRevision: configuration.configRevision } : null;
    }),
    actions: canOperateBackups ? actions : null, lifetime, review: props.review, onSettled: backup.reload });
  const rebindManagedDatabase = selectedManagedLink && lifetime && detail?.environment.capabilities.manage ? () => {
    const signal = rebindLifetime.current?.signal;
    if (!signal) return;
    const environment = detail.environment;
    void showManagedDatabaseWriteRebind({
      kind: 'managed_deployment', targetLinkId: selectedManagedLink,
      environment: { serverId: environment.serverId, environmentId: environment.id, projectSourceId: environment.projectSourceId },
    }, { accountLifetime: lifetime, isCurrent: () => !signal.aborted }, signal);
  } : undefined;
  const copyLatestBackup = props.onCopyLatestBackup;
  const openRestoreDrill = canOperateBackups && copyLatestBackup && detail && database?.kind === 'selfHosted'
    && deploymentCopyLatestBackupServices(detail).includes(database.data.service) ? (snapshotId = 'latest') => copyLatestBackup(detail, { service: database.data.service, snapshotId }) : null;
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
  const backControl = usePageBackControl(
    'project-deployments.database.back',
    props.onBack,
  );
  const environment = detail?.environment;
  const workbenchTargetScope = React.useMemo(() => environment?.controllerMachineId && environment.deletedAtMs === undefined ? {
    kind: 'deploymentEnvironment' as const, serverId: environment.serverId, projectSourceId: environment.projectSourceId,
    environmentId: environment.id, controllerMachineId: environment.controllerMachineId,
  } : null, [environment?.serverId, environment?.projectSourceId, environment?.id, environment?.controllerMachineId, environment?.deletedAtMs]);
  const { hasWorkbenchPage, binding: workbenchNavigation } = useDeploymentEnvironmentPluginPages({
    target: presented ? workbenchTargetScope : null,
    lifetime, targetPluginIdsKey: '',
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
            title={t('common.loading')}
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
  // This page is about one database: a run that left it out is not its backup.
  const { historyStatus, missed, failed: failedBackup, incomplete, lastGood } = deploymentBackupAttention(facts, backupServiceId ?? undefined);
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
      : incomplete ? { variant: 'warning' as const, label: t('projects.deployments.notBackedUp') } : null;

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
  // A database on a Machine is titled by its engine, with its service and Machine under it (O-DEPLOY lab
  // servers-deploy/deployments r3-database PG_CARD "Postgres 17.2 · postgres service on vps-2"; it supersedes DBW dbEnv).
  const title =
    database.kind === 'selfHosted'
      ? databaseEngineTitle(database.data)
      : database.link.content.data ? databaseEngineTitle(database.link.content.data)
      : managedPlatform ?? t('projects.deployments.services.columnDatabase');
  // The removal owner decides which choices exist and where the review starts (created: Delete; linked: Unlink).
  const removal = dataLink && managedTarget ? selectDeploymentTargetRemovalChoicesV1(dataLink.targetLink.source, [managedTarget],
    dataLink.content.providerResourceOrigin) : null;
  const openRemoval = dataLink && managedTarget && removal && disposition.canDelete ? () => {
    const link = dataLink;
    showDeploymentDispositionSheet({
      subject: { kind: 'target', targetLinkId: link.targetLink.id },
      name: detail.content?.name ?? title, machine: null, provider: managedTarget.title, running: false,
      hasRetainedAssociations: true, canRemove: removal.choices.includes('delete'),
      providerResource: { name: managedResource ?? title,
        consequence: managedTarget.teardownConsequence ?? null, defaultChoice: removal.defaultChoice, role: 'data' },
      // A project's removal is one teardown of its data link; the Environment stays.
      run: choice => disposition.stopAndRemove(link.targetLink.id, undefined, undefined,
        { providerRemoval: choice === 'remove' ? 'delete' : 'unlink', removeEnvironment: false }),
      onApproval: props.review.request,
      onRemovalReceipt: props.onOpenReceipt,
      closeBrokerGrants: disposition.closeBrokerGrants,
      onDone: () => props.onBack(),
    });
  } : null;
  const removalRow = openRemoval ? <Item testID={`${id}.remove`} title={removal?.choices.includes('delete')
    ? t('projects.deployments.platformLink.removalTitle', { resource: managedResource ?? title })
    : t('projects.deployments.unlinkTitle', { machine: managedResource ?? title })} onPress={openRemoval} /> : null;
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
                  void deployPress.press(async () => {
                    if (lifetime) await prepareDeploymentSourceCheckout(lifetime, detail, deploySource.resolveSource);
                    return deployAction({
                      environmentId: detail.environment.id,
                      targetLinkId: availability.targetLinkId,
                    });
                  });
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

  const retainedCopy =
    retained.result.value && activeId
      ? retainedBackupFromSummary(retained.result.value, null, detail.content?.backup)
      : null;
  const retainedBackup = retainedCopy?.service === backupServiceId ? retainedCopy : null;
  const backupCopyLeftBehind = retained.result.value?.capture.target.service === backupServiceId
    && !canOpenRecordedDeploymentBackupV1(retained.result.value.capture.configuration, detail.content?.backup);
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
  const readInventory = backup.readInventory;
  const uploadDatabase = database.kind === 'selfHosted'
    ? deploymentRestoreDatabaseUploadDestination(database.data.service, database.data.engine, retainedBackup, database.data.logicalBackup)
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
  const restoreController = props.controller;
  const openRestore = canOperateBackups && restoreAction && restoreController && readInventory && target && backupServiceId && restoreMachineId ? () => {
    let canReuseRetained = true;
    const loadChoices = async (signal: AbortSignal): Promise<readonly DeploymentRestoreChoice[]> => {
      const inventory = canReuseRetained && retainedInventory
        ? (canReuseRetained = false, retainedInventory)
        : await readInventory(signal);
      return loadDeploymentRestoreChoices({ inventory, target, deploymentId: activeId,
        detail, controller: restoreController, demand: props.demand, signal,
        sourceIds: ownSources.map(source => source.sourceId), backupSources: ownSources,
        service: backupServiceId, database: retainedBackup?.database ?? '',
        ...(selectedManagedLink ? { managed: true } : {}), retainedChoice });
    };
    showDeploymentRestoreSheet({
      serverId: detail.environment.serverId,
      name: detail.content?.name ?? title,
      targetLinks: detail.targetLinks,
      machine: machineName(restoreMachineId),
      loadChoices,
      ...(retainedChoice ? { fallbackChoice: retainedChoice } : {}),
      backupsElsewhere: backupCopyLeftBehind || backup.facts?.status === 'ready' && backup.facts.backupsElsewhere === true,
      ...(uploadTarget ? { uploadTarget } : {}),
      restore: async (input, operation) => {
        const result = await restoreAction(input, operation);
        if (result.kind === 'restored') backup.reload();
        return result;
      },
      onApproval: props.review.request,
      onRestoreInCopy: (service, snapshotId) => service === backupServiceId && openRestoreDrill ? () => openRestoreDrill(snapshotId) : null,
      ...(props.review.openRecovery ? { onOpenRecovery: props.review.openRecovery } : {}),
    });
  } : null;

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
          ...(options?.backLocation === undefined ? {} : { backLocation: options.backLocation }),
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
  const lastVerified = !!lastGood && ready?.verifiedOperationIds.has(lastGood.operationId) === true;
  const restorePointFailure = backup.restorePoints?.status === 'unavailable' ? backup.restorePoints.failure : null;
  const restorePointReason = restorePointFailure ? presentActionFailureOutcome(restorePointFailure, 'deployment').reason : null;
  const headerFacts: FactStripFact[] = !redacted && canBackup ? [
    ...(canOperateBackups ? [{ key: 'lastBackup', label: t('projects.deployments.databaseLastBackup'),
      value: historyStatus === 'loading' ? t('common.loading')
        : historyStatus === 'unavailable' ? t('common.unavailable')
        : lastGood ? formatAsOfTime(lastGood.completedAt) : t('projects.deployments.databaseNoBackupYet'),
      ...(lastVerified ? { detail: t('projects.deployments.databaseBackupVerified') } : {}),
      ...(missed || (!lastGood && historyStatus !== 'loading') ? { tone: 'attention' as const } : {}) }] : []),
    ...(backup.restorePoints ? [{ key: 'restorePoints', label: t('projects.deployments.databaseRestorePoints'),
      value: backup.restorePoints.status === 'ready' ? String(backup.restorePoints.count)
        : backup.restorePoints.status === 'loading' ? t('common.loading') : t('common.unavailable'),
      ...(restorePointReason ? { detail: restorePointReason } : {}) }] : []),
    // A self-hosted database is one service on one server (lab database/selfhosted, J5); said once, here.
    ...(database.kind === 'selfHosted' ? [{ key: 'availability', label: t('projects.deployments.databaseAvailability'),
      value: t('projects.deployments.databaseAvailabilityOneServer'),
      detail: t('projects.deployments.databaseAvailabilityNotHighlyAvailable') },
    { key: 'size', label: t('projects.deployments.services.sizeLabel'),
      value: describeDatabaseSize(measured, 'labelled') }] : []),
  ] : [];
  // The variables that carry this database to its Environment's apps, by the names its template declares.
  const databaseVariableNames = database.kind === 'selfHosted'
    ? Object.values(database.data.variables ?? {}).filter((name): name is string => !!name)
    : [];
  // Connect to an app: one-review Workflow composition (P45 R26) for both unshared and shared self-hosted databases.
  const controller = props.controller;
  const connectExports = database.kind === 'selfHosted'
    ? (detail.content?.ownServer?.serviceExports ?? []).filter((entry) => entry.service === database.data.service
      && isPrivateServiceExport(entry))
    : [];
  // Sharing is authored in Settings › Private sharing; its owner decides whether this viewer can do it here.
  const sharing = privateServiceExportAuthoring(detail, detail.environment.capabilities.manage);
  // A repository-defined Environment shares from its Compose file; Settings › Private sharing holds the agent that edits
  // it, so Share leads there too instead of stopping at the reason (PAGE-ACCEPT-176 R9-D2).
  const openSharing = sharing.kind === 'ready' || (sharing.kind === 'unavailable' && sharing.reason === 'repository')
    ? () => props.onNavigate({ tab: 'settings', section: 'sharing' }) : null;
  const sharingBlocked = sharing.kind === 'unavailable' ? privateServiceExportUnavailableReason(sharing.reason) : null;
  const openConnect = !redacted && database.kind === 'selfHosted' && lifetime && detail.environment.capabilities.manage
    ? () => showDeploymentSheet({
        component: DeploymentDatabaseConnectSheet,
        props: {
          source: detail,
          data: database.data,
          lifetime,
          onOpenVariables: () => props.onNavigate({ tab: 'variables', section: null }),
          onOpenMachineSettings: () => props.onNavigate({ tab: 'settings', section: 'servers-build' }),
        },
        title: t('projects.deployments.databaseConnectTitle'),
        testID: 'project-deployments.connect.modal',
      })
    : null;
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
    ...(openRestoreDrill ? [{ id: 'drill', title: t('workflows.examples.restoreDrill.title'), onPress: () => openRestoreDrill() }] : []),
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
          {databaseOutage ? <DeploymentServiceHealthNotice testID={`${id}.health`} serverId={detail.environment.serverId}
            cause={databaseOutage.cause} tone={databaseOutage.tone} /> : null}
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
              scope={activeSelfHosted ? lifetime?.scope ?? null : null}
              {...(openSharing ? { onShare: openSharing } : {})}
              {...(sharingBlocked ? { sharingBlocked } : {})}
            />
          ) : null}

          {actions && hasWorkbenchPage ? (
            <ItemGroup testID={`${id}.console`} title={t('projects.deployments.overviewStatus.consoleTitle')}>
              <Item testID={`${id}.query`} title={t('common.open')}
                icon={<Icon name="terminal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                loading={consoleOpen.running || workbenchTargetPending}
                onPress={() => { void openWorkbench(); }} />
              {consoleOpen.outcome ? <DeployOutcomeBanner controller={consoleOpen.banner}
                machine={target ? machineName(target.machineId) : null} copy="setting" /> : null}
            </ItemGroup>
          ) : null}

          {!redacted && database.kind === 'managed' && !selectedManagedLink ? (
            <ItemGroup
              testID={`${id}.backups.providerManaged`}
              title={t('projects.deployments.dataBackups')}
            >
              <Item title={t('projects.deployments.databaseBackupsProviderManaged')} mode="info" />
            </ItemGroup>
          ) : null}

          {!redacted && canBackup && !backupConfiguration ? (
            // Nothing copies this database yet: say what that means and lead to the one place that sets it up.
            <ItemGroup
              testID={`${id}.backups`}
              title={t('projects.deployments.dataBackups')}
              description={database.kind === 'selfHosted' ? t('projects.deployments.databaseBackupsUnprotected') : undefined}
            >
              {/* Last backup is said once, in the facts row under the header (lab dDb). */}
              {/* An Environment has one set of backups. A managed database's holds only itself; any other can take this one in. */}
              {configuredBackup && backupServiceId && !configuredManagedLink && !selectedManagedLink ? (
                <DeploymentBackupMissingDataRow testID={`${id}.backups.missing`} detail={detail} configuration={configuredBackup}
                  title={t('projects.deployments.databaseNotInBackups')} add={addToBackups}
                  setup={actions && lifetime && detail.environment.capabilities.manage ? { detail, serverId: detail.environment.serverId,
                    review: props.review, actions, lifetime, onChanged: databaseRead.refresh, machineName, testID: `${id}.backups` } : null} />
              ) : configuredBackup && !configuredLinkGone ? (
                <Item testID={`${id}.backups.elsewhere`} title={t('projects.deployments.databaseBackupsElsewhere')} mode="info" />
              ) : detail.environment.capabilities.manage ? (
                <Item
                  testID={`${id}.backups.setUp`}
                  title={t('projects.deployments.settingsSections.setupTitle')}
                  icon={<Icon name="gear" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                  onPress={() => props.onNavigate({ tab: 'settings', section: 'backups' })}
                />
              ) : null}
            </ItemGroup>
          ) : null}

          {!redacted && canBackup && backupConfiguration ? (
            <ItemGroup
              testID={`${id}.backups`}
              title={t('projects.deployments.dataBackups')}
              description={t('projects.deployments.databaseBackupsDescription')}
              action={canOperateBackups ? (
                <DeploymentBackupSectionActions
                  operations={backupOperations}
                  onRestore={openRestore}
                  more={backupMore}
                  testID={id}
                />
              ) : undefined}
            >
              <DeploymentBackupControls operations={backupOperations} facts={facts}
                machineName={machineName} testID={id} onRebindManagedDatabase={rebindManagedDatabase} />
              {canOperateBackups && actions && target ? <DeploymentVaultPhraseRow configuration={backupConfiguration} machineId={target.machineId}
                machineName={machineName(target.machineId)} lifetime={lifetime} facts={facts} presented={presented} testID={id} /> : null}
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
  /** `latest`: the exact content the update check found, so the review opens on that version. */
  template: Readonly<{ sourceId: string; itemId: string; latest?: RegistryContentRefV1 }>;
}>): void {
  const { sourceId, itemId, latest } = input.template;
  showDeploymentSheet({ component: DeploymentAddSheet,
    props: { ...input, update: { sourceId, itemId, ...(latest ? { version: appCatalogRefVersionV1(latest) } : {}) } },
    title: t('projects.deployments.overviewStatus.catalogUpdateReview'), testID: 'project-deployments.template.update' });
}

/** Choose (Store's own catalog list, its row press routed here) → review with preflight → Add. */
type AddSheetProps = DeploymentAddSheetInput & CustomModalInjectedProps & Readonly<{
  update?: Readonly<{ sourceId: string; itemId: string; version?: string }>;
  /** The managed-database way in: one more choice on the chooser step, gone once an app is chosen. */
  managedEntry?: React.ReactNode;
}>;
export function showManagedDataSheet(input: DeploymentManagedDataInput): void {
  showDeploymentSheet({ component: DeploymentManagedDataSheet, props: input,
    title: t(input.initialAdoption ? 'projects.deployments.managedData.providerReferenceChoose'
      : input.linked ? 'projects.deployments.managedData.manage' : 'projects.deployments.managedData.title'),
    testID: 'project-deployments.managed.modal' });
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
  if (props.detail.content.definition.kind === 'repository' && !props.detail.content.definition.compose?.path) {
    return <DeploymentBesideAppSheet {...props} managedEntry={managedEntry} />;
  }
  return props.detail.content.definition.kind === 'repository'
    ? <DeploymentRepositoryAddSheet {...props} managedEntry={managedEntry} /> : <DeploymentAddSheetContent {...props} managedEntry={managedEntry} />;
}

/** An app without a Compose file has nowhere to add a service: the same catalog leads into Deploy an app, in its Project. */
function DeploymentBesideAppSheet(props: AddSheetProps) {
  const { onClose, lifetime } = props;
  const { projectSourceId, controllerMachineId } = props.detail.environment;
  const { serverId } = lifetime.scope;
  const openNewApp = useOpenNewApp();
  const machine = React.useMemo(() => controllerMachineId ? { serverId, machineId: controllerMachineId } : null, [serverId, controllerMachineId]);
  const select = React.useCallback((catalogApp: RegistryCatalogItemSummary) => {
    onClose();
    openNewApp(null, machine, { projectSourceId, projectSourceServerId: serverId, catalogApp });
  }, [onClose, openNewApp, machine, projectSourceId, serverId]);
  return <ListPresentationProvider value="page" pageInsets="contained">
    <View testID="project-deployments.add.beside" style={deploymentSheetStyles.body}>
      {props.managedEntry}
      <Text style={deploymentSheetStyles.lead}>
        {t('projects.deployments.addRepositoryDefined', { connect: t('projects.deployments.databaseConnectTitle') })}
      </Text>
      <StoreRegistryItemPicker presented lifetime={lifetime} initialFilters={props.catalogFilters} onSelect={select}
        machine={machine} testID="project-deployments.add.picker" />
    </View>
  </ListPresentationProvider>;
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
    ? { kind: 'app', sourceId: props.update.sourceId, itemId: props.update.itemId, title: props.detail.content.name,
      ...(props.update.version ? { version: props.update.version } : {}) } : null);
  const select = React.useCallback((item: RegistryCatalogItemSummary) => setChosen(item), []);
  const { detail } = props;
  const { controllerMachineId } = detail.environment;
  const machineScope = React.useMemo(() => controllerMachineId
    ? { serverId: props.lifetime.scope.serverId, machineId: controllerMachineId } : null,
  [props.lifetime.scope.serverId, controllerMachineId]);
  const link = detail.runtimeTargetLink;
  const member = link?.targetKind === 'ownServer' ? link.members[0] : undefined;
  const sharedDestination = useServerScopedMachine(
    machineScope?.serverId,
    chosen ? null : member?.machineId,
    machine => machine?.isShared === true,
  );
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
        {sharedDestination ? <RequesterDisclosureLine machine={props.machineName(member.machineId)} /> : null}
        <StoreRegistryItemPicker presented lifetime={props.lifetime} initialFilters={props.catalogFilters} onSelect={select}
          machine={machineScope}
          testID="project-deployments.add.picker" />
      </View>
    );
  }
  return (
    <StoreMachineScopeContext.Provider value={machineScope}>
    <DeploymentAddReview item={chosen} detail={detail} lifetime={props.lifetime} review={props.review}
      machine={props.machineName(member.machineId)} onBack={back!} onClose={onClose} setChrome={setChrome} update={Boolean(props.update)}
      onManageSource={() => showDeploymentAppSourcesSheet(chosen.sourceId, props.lifetime)}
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

function ConnectionSection(
  props: Readonly<{
    testID: string;
    detail: Detail;
    data: TemplateData;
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
  const catalog = useSavedSecretCatalogEntries({
    scope: secrets.length > 0 ? props.scope : null,
    refs: secrets.map((secret) => secret.ref),
  });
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
            const entry = catalog.find(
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
