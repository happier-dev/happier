import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';
import {
  buildDeploymentConnectWorkflowDefinition,
  deploymentRevisionLabelV1,
  type DeploymentConnectWorkflowInputV1,
  type DeploymentEnvironmentReadDetailV1,
  type DeploymentReadControllerV1,
} from '@happier-dev/deployments';
import type { DeploymentEnvironmentCollectionV1, EnvironmentVariableBindingInputV1 } from '@happier-dev/deployments/contracts/v1';
import { MachinePrivateNetworkObservationV1Schema, type MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { FieldLayout, FieldValue } from '@/components/ui/lists/FieldRow';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { WorkflowStartRefusal } from '@/components/workflows/run/WorkflowStartRefusal';
import { useSavedSecretCatalogEntries } from '@/components/secrets/useSavedSecretCatalog';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { DeploymentEnvironmentChooser } from './DeploymentEnvironmentCollection';
import { useDeploymentEnvironmentRecord } from './useDeploymentReads';
import { useDeploymentWorkflow } from './useDeploymentWorkflow';
import { deploymentBindingSourceTitle } from './deploymentBindingSource';
import {
  buildPrivateServiceExportPatch,
  isPrivateServiceExport,
  privateServiceExportAuthoring,
  readPrivateServiceSharingScheme,
  type PrivateServiceExportReach,
} from './privateServiceExport';
import {
  privateServiceExportReachLabel,
  privateServiceExportUnavailableReason,
} from './DeploymentPrivateServiceExports';
import { deploymentSheetStyles } from './deploymentSheet';

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HAPPIER_NETWORK = 'happierNetwork';
const DEMAND = Object.freeze({ mounted: true, visible: true, focused: true });
const readPrivateNetworks = (machine: Machine | null): unknown => machine?.daemonState?.reachability?.privateNetworks;
const networkReachId = (network: MachinePrivateNetworkObservationV1): string => `network:${network.networkIdentity}`;

type Detail = DeploymentEnvironmentReadDetailV1;
type TemplateData = NonNullable<NonNullable<NonNullable<Detail['content']>['template']>['data']>[number];
type ServiceExport = NonNullable<NonNullable<NonNullable<Detail['content']>['ownServer']>['serviceExports']>[number];

export type DeploymentDatabaseConnectSheetProps = Readonly<{
  controller: DeploymentReadControllerV1;
  source: Detail;
  data: TemplateData;
  lifetime: ServerAccountScopeLifetime;
}>;

const ENGINE_DEFAULT_PORTS: Readonly<Record<TemplateData['engine'], number>> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mongo: 27017,
  redis: 6379,
  sqlite: 5432,
};

/**
 * One-review Cross-Machine Connect sheet (P45 R26):
 * composes data-side private export update (when unshared), consumer reference + separate credential bindings,
 * settled data deploy (with native private workload firewall settlement) and settled consumer deploy
 * through the canonical Workflow owner — never redirecting unshared databases to Settings.
 */
export function DeploymentDatabaseConnectSheet(props: DeploymentDatabaseConnectSheetProps & CustomModalInjectedProps) {
  const { controller, source, data, lifetime, onClose, setChrome } = props;
  const router = useRouter();
  const phone = useDeviceType() === 'phone';
  const serverId = lifetime.scope.serverId;
  const sourceContent = source.content;
  const sourceMachineId = source.runtimeTargetLink?.machines[0] ?? null;
  const controllerMachineId = source.environment.controllerMachineId ?? sourceMachineId;
  const sourceMachineLabel = useServerScopedMachineLabel(serverId, sourceMachineId);

  const existingExports = React.useMemo<readonly ServiceExport[]>(
    () => (sourceContent?.ownServer?.serviceExports ?? []).filter(
      (entry) => entry.service === data.service && isPrivateServiceExport(entry),
    ),
    [sourceContent, data.service],
  );
  const directExport = React.useMemo<ServiceExport | null>(
    () => (sourceContent?.ownServer?.serviceExports ?? []).find(
      (entry) => entry.service === data.service && entry.key !== existingExports[0]?.key && isPrivateServiceExport(entry),
    ) ?? null,
    [sourceContent, data.service, existingExports],
  );
  const needsShare = existingExports.length === 0;
  const sharing = React.useMemo(
    () => privateServiceExportAuthoring(source, source.environment.capabilities.role === 'manager'),
    [source],
  );
  const sharingBlocked = sharing.kind === 'unavailable' ? privateServiceExportUnavailableReason(sharing.reason) : null;

  const rawNetworks = useServerScopedMachine(serverId, sourceMachineId, readPrivateNetworks);
  const networks = React.useMemo(() => !Array.isArray(rawNetworks) ? [] : rawNetworks.flatMap(value => {
    const parsed = MachinePrivateNetworkObservationV1Schema.safeParse(value);
    return parsed.success && parsed.data.state === 'ready' && parsed.data.networkIdentity && parsed.data.addresses.length > 0
      ? [parsed.data] : [];
  }), [rawNetworks]);

  // Saved Secret catalog for naming credential references without disclosing values (D3).
  const secretCatalog = useSavedSecretCatalogEntries({ scope: lifetime.scope });
  const secretName = React.useCallback(
    (ref: string) => secretCatalog.find((entry) => entry.ref === ref)?.name ?? null,
    [secretCatalog],
  );

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [selectedTitle, setSelectedTitle] = React.useState<string | null>(null);
  const [selectedRevision, setSelectedRevision] = React.useState<number | null>(null);
  const destinationRecord = useDeploymentEnvironmentRecord(controller, selectedId, DEMAND);
  const destinationDetail = destinationRecord.snapshot.value;

  const [exportKey, setExportKey] = React.useState<string>(existingExports[0]?.key ?? data.service);
  const [variable, setVariable] = React.useState('DATABASE_URL');
  const [reachId, setReachId] = React.useState<string>(HAPPIER_NETWORK);
  const [hostAddressOverride, setHostAddressOverride] = React.useState<string | null>(null);
  const [hostPort, setHostPort] = React.useState<string>(String(data.port ?? ENGINE_DEFAULT_PORTS[data.engine]));
  const [reviewing, setReviewing] = React.useState(false);
  const [starting, setStarting] = React.useState(false);

  const workflow = useDeploymentWorkflow(lifetime, source.environment.projectSourceId, `deployment-connect:${source.environment.id}`);

  const selectDestination = React.useCallback((row: DeploymentEnvironmentCollectionV1['items'][number]) => {
    setSelectedId(row.environment.id);
    setSelectedTitle(row.title);
    setSelectedRevision(row.environment.revision);
  }, []);

  const selectedNetwork = networks.find((network) => networkReachId(network) === reachId);
  const happier = reachId === HAPPIER_NETWORK || !selectedNetwork;
  const hostAddress = selectedNetwork ? (hostAddressOverride ?? selectedNetwork.addresses[0] ?? null) : null;
  const containerPort = data.port ?? ENGINE_DEFAULT_PORTS[data.engine];
  const scheme = (sourceContent ? readPrivateServiceSharingScheme(sourceContent, data.service, containerPort, null) : null)
    ?? (data.engine === 'mariadb' ? 'mysql' : data.engine === 'mongo' ? 'mongodb' : data.engine);

  const reachOptions = React.useMemo(() => {
    const happierNetwork = {
      id: HAPPIER_NETWORK,
      title: t('projects.deployments.settingsSections.privateSharingHappierNetwork'),
      subtitle: t('projects.deployments.settingsSections.privateSharingHappierNetworkBody'),
    };
    const joined = networks.map(network => ({
      id: networkReachId(network),
      title: network.displayName ?? network.networkIdentity!,
      subtitle: t('projects.deployments.settingsSections.privateSharingJoinedNetworkBody'),
    }));
    return [happierNetwork, ...joined];
  }, [networks]);

  // Copy declared username/database (value or secret ref) and password (secret ref only).
  // A plain-value password is never copied or shown on review; Connect refuses until it is saved as a Saved Secret.
  const { credentialBindings, plainPasswordVariable } = React.useMemo<{
    credentialBindings: readonly EnvironmentVariableBindingInputV1[];
    plainPasswordVariable: string | null;
  }>(() => {
    if (!sourceContent) return { credentialBindings: [], plainPasswordVariable: null };
    const passwordName = data.variables?.password ?? null;
    const publicNames = new Set(
      [data.variables?.username, data.variables?.database].filter(
        (name): name is string => Boolean(name) && name !== passwordName,
      ),
    );
    const copied: EnvironmentVariableBindingInputV1[] = [];
    let plainPassword: string | null = null;
    for (const binding of sourceContent.bindings) {
      if (binding.purpose !== 'variable') continue;
      if (passwordName !== null && binding.name === passwordName) {
        if (binding.source.kind === 'secret') {
          copied.push({ purpose: 'variable', name: binding.name, phase: 'runtime', source: binding.source });
        } else if (binding.source.kind === 'value') {
          plainPassword = binding.name;
        }
      } else if (publicNames.has(binding.name) && (binding.source.kind === 'secret' || binding.source.kind === 'value')) {
        copied.push({ purpose: 'variable', name: binding.name, phase: 'runtime', source: binding.source });
      }
    }
    return { credentialBindings: copied, plainPasswordVariable: plainPassword };
  }, [sourceContent, data.variables]);

  const effectiveExportKey = needsShare ? data.service : exportKey;
  const destinationRevision = destinationDetail?.environment.revision ?? selectedRevision;
  const destinationName = destinationDetail?.content?.name ?? selectedTitle ?? selectedId ?? '';
  const destinationMachineId = destinationDetail?.runtimeTargetLink?.machines[0] ?? null;
  const destinationMachineLabel = useServerScopedMachineLabel(serverId, destinationMachineId);

  const consumerBindings = React.useMemo<readonly EnvironmentVariableBindingInputV1[]>(() => {
    const rows: EnvironmentVariableBindingInputV1[] = [{
      purpose: 'variable',
      name: variable,
      phase: 'runtime',
      source: { kind: 'reference', environmentId: source.environment.id, export: effectiveExportKey, via: 'auto' },
    }];
    if (directExport && variable === 'DATABASE_URL') {
      rows.push({
        purpose: 'variable',
        name: 'DIRECT_URL',
        phase: 'runtime',
        source: { kind: 'reference', environmentId: source.environment.id, export: directExport.key, via: 'auto' },
      });
    }
    return [...rows, ...credentialBindings];
  }, [variable, source.environment.id, effectiveExportKey, directExport, credentialBindings]);

  const parsedHostPort = Number(hostPort.trim());
  const privateSharePatch = React.useMemo(() => {
    if (!needsShare || sharing.kind !== 'ready' || !sourceContent) return null;
    const reach: PrivateServiceExportReach | null = happier
      ? { kind: 'happierNetwork' }
      : selectedNetwork?.networkIdentity && hostAddress
        ? { kind: 'privateNetwork', privateNetwork: selectedNetwork.networkIdentity, hostAddress }
        : null;
    if (!reach) return null;
    if (reach.kind === 'privateNetwork' && (!Number.isInteger(parsedHostPort) || parsedHostPort < 1 || parsedHostPort > 65535)) {
      return null;
    }
    try {
      return buildPrivateServiceExportPatch(sourceContent, {
        key: data.service,
        service: data.service,
        containerPort,
        scheme,
        reach,
        ...(reach.kind === 'privateNetwork' ? { hostPort: parsedHostPort } : {}),
      });
    } catch {
      return null;
    }
  }, [needsShare, sharing.kind, sourceContent, happier, selectedNetwork, hostAddress, parsedHostPort, data.service, containerPort, scheme]);

  const canShareOrShared = !needsShare || privateSharePatch !== null;
  const canReview = selectedId !== null
    && destinationRevision !== null
    && VARIABLE_NAME.test(variable)
    && canShareOrShared
    && plainPasswordVariable === null
    && controllerMachineId !== null;
  const busy = starting || workflow.pending;

  const buildInput = React.useCallback((): Omit<DeploymentConnectWorkflowInputV1, 'requestId'> | null => {
    if (!selectedId || destinationRevision === null || plainPasswordVariable !== null) return null;
    const dataTargetLinkId = source.runtimeTargetLink?.id;
    const consumerTargetLinkId = destinationDetail?.runtimeTargetLink?.id;
    return {
      serverId,
      ...(privateSharePatch ? {
        dataUpdate: {
          serverId,
          environmentId: source.environment.id,
          expectedRevision: source.environment.revision,
          contentArtifactId: source.environment.contentArtifactId,
          contentHeaderVersion: source.environment.contentHeaderVersion,
          contentBodyVersion: source.environment.contentBodyVersion,
          patch: privateSharePatch,
        },
      } : {}),
      bindings: {
        serverId,
        environmentId: selectedId,
        expectedRevision: destinationRevision,
        set: [...consumerBindings],
        remove: [],
      },
      ...(privateSharePatch && dataTargetLinkId ? {
        dataDeploy: {
          serverId,
          environmentId: source.environment.id,
          targetLinkId: dataTargetLinkId,
        },
      } : {}),
      ...(consumerTargetLinkId ? {
        consumerDeploy: {
          serverId,
          environmentId: selectedId,
          targetLinkId: consumerTargetLinkId,
        },
      } : {}),
    };
  }, [selectedId, destinationRevision, plainPasswordVariable, source, destinationDetail, serverId, privateSharePatch, consumerBindings]);

  const confirm = async () => {
    if (busy || !controllerMachineId) return;
    const input = buildInput();
    if (!input) return;
    setStarting(true);
    try {
      const title = `${sourceContent?.name ?? source.environment.id} · ${t('projects.deployments.databaseConnectTitle')}`;
      const accepted = await workflow.run(
        (requestId) => buildDeploymentConnectWorkflowDefinition({ ...input, requestId }),
        title,
        controllerMachineId,
      );
      if (accepted) {
        onClose();
        router.push(createWorkflowRunRoute(accepted.run.id, serverId) as never);
      }
    } finally {
      setStarting(false);
    }
  };

  const onReview = useEventCallback(() => { if (canReview) setReviewing(true); });
  const onBack = useEventCallback(() => setReviewing(false));
  const onConfirm = useEventCallback(() => { void confirm(); });

  // D1: publish Back through the card chrome's `back` slot; footer holds only the primary button.
  const footer = React.useMemo(() => (
    <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'project-deployments.connect.cancel', disabled: busy }}>
      {reviewing ? (
        <RoundButton testID="project-deployments.connect.confirm" size="normal"
          title={t('projects.deployments.databaseConnectConfirm')} disabled={busy} loading={busy} onPress={onConfirm} />
      ) : (
        <RoundButton testID="project-deployments.connect.review" size="normal"
          title={t('projects.deployments.settingsSections.privateSharingReview')} disabled={!canReview || busy} onPress={onReview} />
      )}
    </ModalCardFooterActions>
  ), [onClose, busy, reviewing, onConfirm, canReview, onReview]);

  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    footer,
    ...(reviewing ? { back: { onPress: onBack, disabled: busy, testID: 'project-deployments.connect.back' } } : {}),
  }), [footer, reviewing, onBack, busy]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);

  const sourceName = sourceContent?.name ?? source.environment.id;
  const environmentName = React.useCallback(
    (id: string) => (id === source.environment.id ? sourceName : id === selectedId ? destinationName : null),
    [source.environment.id, sourceName, selectedId, destinationName],
  );
  const chosenExistingExport = existingExports.find((entry) => entry.key === exportKey) ?? existingExports[0] ?? null;

  // D4: describe exposure after-state through `privateServiceExportReachLabel` + port (never 127.0.0.1, no raw export key).
  const targetExport: ServiceExport = chosenExistingExport ?? (happier
    ? { key: data.service, service: data.service, containerPort, scheme, exposure: 'loopback', transport: { kind: 'iroh' } }
    : { key: data.service, service: data.service, containerPort, scheme, exposure: 'privateNetwork',
        privateNetwork: selectedNetwork?.networkIdentity ?? '' });
  const reachLabel = privateServiceExportReachLabel(targetExport);
  const exposureAfterLabel = targetExport.transport?.kind === 'iroh'
    ? `${reachLabel} · port ${targetExport.containerPort}`
    : needsShare && hostAddress
      ? `${reachLabel} · ${hostAddress}:${parsedHostPort}`
      : `${reachLabel} · port ${targetExport.containerPort}`;

  const deploysData = Boolean(privateSharePatch && source.runtimeTargetLink?.id);
  const deploysConsumer = Boolean(destinationDetail?.runtimeTargetLink?.id);
  const sourceRevLabel = sourceContent?.definition.kind === 'stored'
    ? deploymentRevisionLabelV1({ kind: 'stored', contentRevision: source.environment.revision, composeDigest: sourceContent.definition.composeDigest })
    : `#${source.environment.revision}`;
  const destinationRevLabel = destinationDetail?.content?.definition.kind === 'stored'
    ? deploymentRevisionLabelV1({ kind: 'stored', contentRevision: destinationRevision ?? 0, composeDigest: destinationDetail.content.definition.composeDigest })
    : destinationRevision !== null ? `#${destinationRevision}` : null;

  const sourceMachine = sourceMachineLabel ?? sourceMachineId;
  const destinationMachine = destinationMachineLabel ?? destinationMachineId;
  const sourceNote = [sourceMachine ? `on ${sourceMachine}` : null, sourceRevLabel].filter(Boolean).join(' · ');
  const destinationNote = [destinationMachine ? `on ${destinationMachine}` : null, destinationRevLabel].filter(Boolean).join(' · ');

  // D3: resolve every binding through `deploymentBindingSourceTitle` with the Saved Secret catalog.
  const bindingLines = React.useMemo<readonly TechnicalDetailsLine[]>(() => [
    { key: 'service', label: t('projects.deployments.settingsSections.privateSharingService'), value: `${data.service}:${containerPort}` },
    { key: 'exportKey', label: t('projects.deployments.settingsSections.privateSharingKey'), value: effectiveExportKey },
    ...consumerBindings.map((binding) => ({
      key: `binding:${binding.name}`,
      label: binding.name,
      value: deploymentBindingSourceTitle(binding, environmentName, secretName),
    })),
  ], [data.service, containerPort, effectiveExportKey, consumerBindings, environmentName, secretName]);

  const credentialSummary = React.useMemo(
    () => consumerBindings
      .map((binding) => `${binding.name}: ${deploymentBindingSourceTitle(binding, environmentName, secretName)}`)
      .join(' · '),
    [consumerBindings, environmentName, secretName],
  );

  // D2: approval-review shape without doubled `ListPresentationProvider pageInsets="contained"`.
  if (reviewing) {
    return (
      <View testID="project-deployments.connect" style={styles.reviewBody}>
        <View testID="project-deployments.connect.reviewCard" style={styles.reviewBody}>
          <Text style={deploymentSheetStyles.lead}>
            {deploysData
              ? t('projects.deployments.databaseConnectReviewLeadBoth', { app: destinationName })
              : t('projects.deployments.databaseConnectReviewLeadAppOnly', { app: destinationName })}
          </Text>
          <WorkflowStartRefusal refusal={workflow.refusal} testID="project-deployments.connect.refused" />
          <Text variant="meta" emphasis="semiBold" style={styles.sectionHeading}>
            {t('projects.deployments.review.updateWhatTitle')}
          </Text>
          <View style={styles.factsSheet}>
            <View testID="project-deployments.connect.review.source" style={styles.factRow}>
              <FieldLayout label={t('projects.deployments.databaseConnectDatabase')} columns={!phone}>
                <FieldValue value={sourceName} note={sourceNote || null} />
              </FieldLayout>
            </View>
            <View testID="project-deployments.connect.review.destination" style={styles.factRow}>
              <FieldLayout label={t('projects.deployments.databaseConnectDestination')} columns={!phone}>
                <FieldValue value={destinationName} note={destinationNote || null} />
              </FieldLayout>
            </View>
            <View testID="project-deployments.connect.review.exposure" style={styles.factRow}>
              <FieldLayout label={t('projects.deployments.databaseConnectExport')} columns={!phone}>
                <FieldValue value={exposureAfterLabel} note={needsShare ? t('projects.deployments.databaseNotShared') : null} />
              </FieldLayout>
            </View>
            <View testID="project-deployments.connect.review.credentials" style={styles.factRow}>
              <FieldLayout label={t('projects.deployments.databaseConnectCredentials')} columns={!phone}>
                <FieldValue
                  value={credentialSummary}
                  names={consumerBindings.map((binding) => binding.name)}
                />
              </FieldLayout>
            </View>
            <View testID="project-deployments.connect.review.availability" style={styles.factRow}>
              <FieldLayout label={t('projects.deployments.databaseAvailability')} columns={!phone}>
                <FieldValue
                  value={t('projects.deployments.databaseAvailabilityOneServer')}
                  note={t('projects.deployments.databaseAvailabilityNotHighlyAvailable')}
                />
              </FieldLayout>
            </View>
            {deploysData ? (
              <View testID="project-deployments.connect.review.deployData" style={styles.factRow}>
                <FieldLayout label={`1. ${sourceName}`} columns={!phone}>
                  <FieldValue value={t('projects.deployments.databaseConnectDeployDataConsequence')} />
                </FieldLayout>
              </View>
            ) : null}
            {deploysConsumer ? (
              <View testID="project-deployments.connect.review.deployConsumer" style={styles.factRow}>
                <FieldLayout label={`${deploysData ? '2' : '1'}. ${destinationName}`} columns={!phone}>
                  <FieldValue value={t('projects.deployments.databaseConnectDeployAppConsequence', { variable })} />
                </FieldLayout>
              </View>
            ) : null}
          </View>
          <TechnicalDetailsDisclosure
            testID="project-deployments.connect.review.technical"
            title={t('approvals.technicalDetails')}
            lines={bindingLines}
          />
        </View>
        {setChrome ? null : footer}
      </View>
    );
  }

  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View testID="project-deployments.connect" style={deploymentSheetStyles.body}>
        <Text style={deploymentSheetStyles.lead}>{t('projects.deployments.databaseConnectLead')}</Text>
        {needsShare && sharingBlocked ? (
          <SurfaceStateCard
            testID="project-deployments.connect.sharingUnavailable"
            size="line"
            kind="unavailable"
            title={t('projects.deployments.databaseNotShared')}
            reason={sharingBlocked}
          />
        ) : null}
        {plainPasswordVariable ? (
          <SurfaceStateCard
            testID="project-deployments.connect.passwordMustBeSecret"
            size="line"
            kind="unavailable"
            title={t('projects.deployments.databaseConnectRefused')}
            reason={t('projects.deployments.databaseConnectPasswordMustBeSecret', { variable: plainPasswordVariable })}
          />
        ) : null}
        <DeploymentEnvironmentChooser
          controller={controller}
          testID="project-deployments.connect.destination"
          title={t('projects.deployments.databaseConnectDestination')}
          eligible={(row) => row.environment.id !== source.environment.id && row.environment.capabilities.manage}
          selectedId={selectedId}
          disabled={busy}
          onSelect={selectDestination}
          loadFailedTitle={t('projects.deployments.promotion.loadFailed')}
          emptyTitle={t('projects.deployments.databaseConnectEmptyTitle')}
          emptyBody={t('projects.deployments.databaseConnectEmptyBody')}
        />
        {needsShare && sharing.kind === 'ready' ? (
          <>
            <FieldItem label={t('projects.deployments.settingsSections.privateSharingWho')}>
              <SelectionTiles<string>
                testIdPrefix="project-deployments.connect.reach"
                density="compact"
                subtitleLines={0}
                minimumTileWidth={220}
                accessibilityLabel={t('projects.deployments.settingsSections.privateSharingWho')}
                options={reachOptions}
                value={happier ? HAPPIER_NETWORK : selectedNetwork ? networkReachId(selectedNetwork) : HAPPIER_NETWORK}
                onChange={(next) => { if (next) { setReachId(next); setHostAddressOverride(null); } }}
              />
            </FieldItem>
            {!happier && selectedNetwork ? (
              <>
                <FieldItem label={t('projects.deployments.settingsSections.privateSharingAddress')}>
                  <ValueFieldSelect
                    testID="project-deployments.connect.address"
                    label={t('projects.deployments.settingsSections.privateSharingAddress')}
                    items={selectedNetwork.addresses.map((addr) => ({ id: addr, title: addr }))}
                    selectedId={hostAddress}
                    onSelect={setHostAddressOverride}
                    fill
                  />
                </FieldItem>
                <FieldItem label={t('projects.deployments.settingsSections.privateSharingHostPort')}>
                  <FieldTextInput
                    testID="project-deployments.connect.hostPort"
                    accessibilityLabel={t('projects.deployments.settingsSections.privateSharingHostPort')}
                    value={hostPort}
                    onChangeText={setHostPort}
                    keyboardType="number-pad"
                    autoCapitalize="none"
                  />
                </FieldItem>
              </>
            ) : null}
          </>
        ) : existingExports.length > 1 ? (
          <ItemGroup title={t('projects.deployments.databaseConnectExport')}>
            {existingExports.map((entry) => (
              <Item
                key={entry.key}
                testID={`project-deployments.connect.export:${entry.key}`}
                accessibilityRole="radio"
                title={privateServiceExportReachLabel(entry)}
                subtitle={`${entry.service}:${entry.containerPort}`}
                selected={exportKey === entry.key}
                showChevron={false}
                disabled={busy}
                onPress={() => setExportKey(entry.key)}
              />
            ))}
          </ItemGroup>
        ) : null}
        <FieldItem label={t('projects.deployments.databaseConnectVariable')}>
          <FieldTextInput
            testID="project-deployments.connect.variable"
            value={variable}
            onChangeText={setVariable}
            autoCapitalize="none"
            accessibilityLabel={t('projects.deployments.databaseConnectVariable')}
          />
        </FieldItem>
        {setChrome ? null : footer}
      </View>
    </ListPresentationProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  reviewBody: {
    gap: theme.space.s12,
  },
  sectionHeading: {
    color: theme.colors.text.secondary,
  },
  factsSheet: {
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    borderRadius: theme.space.s10,
    backgroundColor: theme.colors.surface.base,
    overflow: 'hidden',
  },
  factRow: {
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border.default,
  },
}));
