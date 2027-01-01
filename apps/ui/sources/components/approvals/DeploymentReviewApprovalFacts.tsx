import * as React from 'react';
import { DeploymentRailpackReviewFacts } from '@/components/projects/deployments/DeploymentRailpackReviewFacts';
import { readDeploymentRailpackRecovery } from '@/components/projects/deployments/deploymentRailpackRecovery';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useIsInsideModalBoundary } from '@/modal/context/ModalBoundaryContext';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentPreviewProvenanceV1Schema } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { DeploymentEnvironmentUpdatePatchV1Schema, type DeploymentEnvironmentUpdateInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { deploymentRevisionLabelV1 as deploymentRevisionLabel } from '@happier-dev/deployments';
import { joinHappierFacts, type HappierDecisionBlockItem } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { joinList } from '@/utils/text/joinList';
import { Icon } from '@/components/ui/icons/Icon';
import { areDeploymentSourceLabelsEqualV1, DeploymentApprovalReviewV1Schema, DeploymentRemovalApprovalReviewV1Schema, type DeploymentRemovalReviewV1, type DeploymentApprovalReviewV1, type DeploymentFolderReviewRevisionV1, type DeploymentPlatformCreateReviewV1, type DeploymentMachineReviewV1, type DeploymentReviewRevisionV1, type DeploymentReviewRiskKindV1, type DeploymentReviewServiceV1, type DeploymentReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { readDeploymentDomainHostnameV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { isLiteralLoopbackHostname} from '@happier-dev/protocol/server/urls/loopbackHostname';
import { type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { DeploymentVolumeRemovalFact, describeDeploymentVolumeRemoval } from '@/components/projects/deployments/DeploymentVolumeRemovalFact';
import { deploymentBindingSourceTitle } from '@/components/projects/deployments/deploymentBindingSource';
import { useEnvironmentName, useEnvironmentRecord } from '@/components/projects/deployments/useEnvironmentName';
import { useEnvironmentPlace } from '@/components/projects/deployments/useEnvironmentPlace';
import { useProjectSourceName, useProjectSourceNameReading } from '@/components/projects/sources/useProjectSources';
import { deploymentEnvironmentSubject, deploymentVolumeLabel } from '@/components/projects/deployments/deploymentPresentation';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServer, useServerScopedMachine } from '@/sync/store/hooks';
import { DeploymentReleaseGap } from './DeploymentReleaseGap';
import { ActionApprovalFieldsCard, type ApprovalFieldExtras, type ApprovalFieldsPresentation } from './ActionApprovalFieldsCard';
import { t } from '@/text';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

/** In the Session's own card the facts take the card's anatomy, and its folding, failure and output lines. */
export type DeploymentFactsCard = Pick<React.ComponentProps<typeof ActionApprovalFieldsCard>,
  'collapsed' | 'settled' | 'summary' | 'failureTechnicalDetails' | 'outputText'>;

type PlatformReview =
  | Extract<DeploymentApprovalReviewV1, { platformRollback: unknown }>['platformRollback']
  | Extract<DeploymentApprovalReviewV1, { platformPromotion: unknown }>['platformPromotion'];

export type DeploymentReviewApproval = Readonly<{
  review: DeploymentReviewV1 | PlatformReview | DeploymentPlatformCreateReviewV1 | DeploymentRemovalReviewV1;
  promotion: Readonly<{ artifact?: 'image' | 'rebuild'; composeChanges?: boolean; sourceRevision?: DeploymentReviewRevisionV1 }> | null;
}>;

/**
 * The reviewed effect the installed host attached to a deploy, rollback, promotion or provider create approval. It
 * reads through the Deployment Protocol schema, from the deploy preparation's `deploymentReview` or, for an Action
 * whose host-reviewed children carry it (a provider create), from that host content; anything else (another Action's
 * preview, an older host) is simply not a deploy review and the page keeps its generic reading.
 */
export function readDeploymentReviewApproval(
  approval: Pick<ApprovalRequest, 'preview'>,
): DeploymentReviewApproval | null {
  const preview = readRecord(approval.preview);
  const carried = preview.deploymentReview ?? readRecord(preview.hostReviewedContent).deploymentReview;
  if (carried === undefined) return null;
  // A teardown carries what it removes (the Deployments program's typed removal facts, 8e4e19f0122).
  const removal = DeploymentRemovalApprovalReviewV1Schema.safeParse(carried);
  if (removal.success) return { review: removal.data.removal, promotion: null };
  const parsed = DeploymentApprovalReviewV1Schema.safeParse(carried);
  if (!parsed.success) return null;
  if ('platformCreate' in parsed.data) return { review: parsed.data.platformCreate, promotion: null };
  if ('platformRollback' in parsed.data) return { review: parsed.data.platformRollback, promotion: null };
  if ('platformPromotion' in parsed.data) return { review: parsed.data.platformPromotion, promotion: {} };
  return 'deployment' in parsed.data
    ? {
        review: parsed.data.deployment,
        promotion: {
          artifact: parsed.data.promotion.artifact,
          sourceRevision: parsed.data.promotion.sourceRevision,
          composeChanges: 'previousDocument' in parsed.data.promotion &&
            parsed.data.promotion.previousDocument !==
            parsed.data.promotion.candidateDocument,
        },
      }
    : { review: parsed.data, promotion: null };
}

const REFERENCE_ROUTE_LABEL = {
  direct: 'projects.deployments.editors.referenceRouteDirect',
  relay: 'projects.deployments.editors.referenceRouteRelay',
  unknown: 'projects.deployments.editors.referenceRouteUnknown',
} as const;

/** Root-granting settings read first; a missing restart policy is only worth a mention. */
const RISK_KINDS: readonly DeploymentReviewRiskKindV1[] = [
  'privileged',
  'docker_socket',
  'host_network',
  'host_pid',
  'host_ipc',
  'additional_capabilities',
  'devices',
  'host_bind',
  'in_release_bind',
  'non_loopback_publish',
  'missing_reboot_restart_policy',
  'inspection_unknown',
];

function describeEngine(
  engine: DeploymentMachineReviewV1['target']['engine'],
): string | null {
  return engine === 'native'
    ? t('projects.deployments.review.engineNative')
    : engine === 'dockerDesktop'
      ? t('projects.deployments.review.engineDockerDesktop')
      : null;
}

function describeService(service: DeploymentReviewServiceV1): string {
  const copies = Number(service.replicas);
  return joinHappierFacts(
    service.replicasFromEnvironment
      ? t('projects.deployments.review.copiesFromEnvironment', { count: copies })
      : copies > 1 ? t('projects.deployments.review.copies', { count: copies }) : null,
    ...service.ports.filter(port => port.published !== null).map(port => (
      port.bindAddress !== null && isLiteralLoopbackHostname(port.bindAddress)
        ? t('projects.deployments.review.portLocal', { port: String(port.published) })
        : t('projects.deployments.review.port', { port: String(port.published) }))),
    service.healthcheck === 'absent' ? t('projects.deployments.review.noHealthCheck') : null,
  );
}

type ReviewMachine = Readonly<{
  id: string | null;
  review: DeploymentMachineReviewV1;
}>;

/** Every Machine the reviewed deploy runs on, by id (a controller's runtime Machines, else the review's own). */
export function readDeploymentReviewMachineIds(review: DeploymentReviewApproval['review']): readonly string[] {
  if (isRemoval(review)) return review.placements?.map(placement => placement.machineId) ?? [];
  return readMachines(review).flatMap((machine) => (machine.id ? [machine.id] : []));
}

function readMachines(review: DeploymentReviewApproval['review']): readonly ReviewMachine[] {
  if ('platformName' in review || isRemoval(review)) return [];
  return review.runtimeMachines?.length
    ? review.runtimeMachines.map((machine) => ({
        id: machine.machineId,
        review: machine.review,
      }))
    : [{ id: review.machineId ?? null, review }];
}

function readRollbackData(review: DeploymentReviewApproval['review']): 'keep' | 'restoreBackup' | undefined {
  if (isRemoval(review)) return undefined;
  return 'platformName' in review ? ('data' in review ? review.data : undefined) : review.rollbackData;
}

/** A provider create has no version or Environment of its own yet: it reads as the resource it makes. */
function isPlatformCreate(review: DeploymentReviewApproval['review']): review is DeploymentPlatformCreateReviewV1 {
  return 'resourceName' in review;
}

/** A teardown: what it removes, never a version or a Machine of its own. */
export function isDeploymentRemovalReview(approval: DeploymentReviewApproval | null): boolean {
  return approval !== null && isRemoval(approval.review);
}

function isRemoval(review: DeploymentReviewApproval['review']): review is DeploymentRemovalReviewV1 {
  return 'subject' in review;
}

function describeRemovalProviderScope(scope: DeploymentRemovalReviewV1['providerScope']): string | null {
  return scope ? joinHappierFacts(scope.projectName, scope.environmentName) : null;
}

/** The rows a teardown's "What stays" section draws: the data it keeps, never listed as deleted (R19-D6). */
const REMOVAL_KEPT_PATH = 'removal.kept';

/** What a teardown deletes, where, and what goes with it, as the delete sheet said it before the request. */
function describeRemovalFields(removal: DeploymentRemovalReviewV1, names: MachineNames, projectName: string | null): ApprovalFieldsPresentation {
  const { subject } = removal;
  const providerScope = describeRemovalProviderScope(removal.providerScope);
  const domains = subject.kind === 'domain' ? [subject.hostname] : removal.domains ?? [];
  const describeVolume = (volume: NonNullable<DeploymentRemovalReviewV1['volumes']>[number]) => {
    // The host already names a named volume for people; unnamed image data reads by its kind and short id.
    const label = volume.anonymous ? deploymentVolumeLabel(volume) : volume.name;
    return volume.machineId && names[volume.machineId] && (removal.placements?.length ?? 0) > 1
      ? joinHappierFacts(label, names[volume.machineId]) : label;
  };
  const volumes = removal.volumes ?? [];
  const deleted = volumes.filter(volume => volume.removed).map(describeVolume);
  const kept = volumes.filter(volume => !volume.removed).map(describeVolume);
  // A volume name can still be the engine's handle: it keeps one line, its exact value under Technical details.
  const dataLine = { ...LEAD, singleLine: true } as const;
  return { rows: [
    ...field('removal.project', t('capabilities.store.appPage.projectTitle'), projectName, LEAD),
    ...field('removal.environment', t('projects.deployments.review.environment'), removal.environment, { ...LEAD,
      note: removal.removeEnvironment ? t('projects.deployments.review.removalEnvironmentToo') : undefined,
    }),
    ...field('removal.where', t('projects.deployments.review.whereTitle'),
      subject.kind === 'platformResource' ? providerScope ?? subject.platform : null, LEAD),
    ...removal.placements?.flatMap(({ machineId, services }, index) =>
      field(`removal.placement.${index}`, t('projects.deployments.machine'),
        names[machineId] ?? t('approvals.machineNotKnown'), { ...LEAD, note: services?.join(', ') })) ?? [],
    ...field('removal.name', t('projects.deployments.review.createName'), subject.kind === 'platformResource' && !providerScope ? subject.name : null),
    ...domains.flatMap((hostname, index) => field(`removal.domains.${index}`, t('projects.deployments.domainFieldHost'), hostname, { ...LEAD,
      note: t('projects.deployments.review.removalDomainStops'),
    })),
    ...field('removal.data', t('projects.deployments.factData'), deleted.length ? deleted.join(', ')
      // The Keep/Delete reminder is for volumes the host did not list; an empty list has nothing to keep (R22-D7).
      : removal.volumes === undefined && removal.placements?.length ? t('projects.deployments.factDataValue') : null, dataLine),
    ...field(REMOVAL_KEPT_PATH, t('projects.deployments.factData'), kept.join(', '), dataLine),
    ...volumes.map(({ name }, index) => ({ kind: 'value' as const, path: `removal.volumes.${index}`,
      title: t('projects.deployments.factData'), value: name, technical: true as const })),
  ], unrepresentable: null };
}

/** Display only: null hides a status read, undefined keeps the shared action title. */
export function describeDeploymentRemovalStepTitle(
  approval: DeploymentReviewApproval | null,
  step: Readonly<{ role: string; input?: unknown }>,
): string | null | undefined {
  if (!approval || !isRemoval(approval.review)) return undefined;
  const { subject, domains } = approval.review;
  switch (step.role) {
    case 'observe':
    case 'projects.observe':
      return null;
    case 'teardown':
    case 'projects.delete':
    case 'branches.delete':
      if (subject.kind !== 'platformResource') return undefined;
      return step.role === 'teardown' && subject.platform === 'Railway'
        ? t('projects.deployments.review.removalStepService', { name: subject.name })
        : t('projects.deployments.review.removalStepResource', {
          name: describeRemovalProviderScope(approval.review.providerScope) ?? subject.name,
        });
    case 'domains.remove':
    case 'disable': {
      const hostname = subject.kind === 'domain' ? subject.hostname
        : (domains?.length ?? 0) > 1 ? readDeploymentDomainHostnameV1(readRecord(readRecord(step.input).domain).hostname) : null;
      return hostname
        ? t('projects.deployments.review.decisionRemoveDomain', { hostname })
        : t('projects.deployments.review.removalStepItsDomain');
    }
    default:
      return undefined;
  }
}

/** What a provider create makes, where, and what it builds from. */
function describeCreateFields(create: DeploymentPlatformCreateReviewV1, place: EnvironmentPlace): ApprovalFieldsPresentation {
  const source = joinHappierFacts(create.repository ?? null, create.productionBranch ?? null) || null;
  return { rows: [
    // Where in Happier it links leads, as the deploy review leads with its Environment.
    ...field('create.project', t('capabilities.store.appPage.projectTitle'), place.projectName, LEAD),
    ...field('create.environment', t('projects.deployments.review.environment'), create.environment?.name, LEAD),
    ...field('create.where', t('projects.deployments.review.whereTitle'), create.platformName, LEAD),
    ...(create.parentResource ? field('create.parent', create.parentResource.label, create.parentResource.name) : []),
    ...field('create.name', t('projects.deployments.review.createName'), create.resourceName),
    ...field('create.source', t('projects.deployments.review.createSource'), source, {
      note: create.followsBranch && create.productionBranch
        ? t('projects.deployments.review.createFollowsBranch', { platform: create.platformName, branch: create.productionBranch })
        : undefined,
    }),
  ], unrepresentable: null };
}

// One name for a deployed version on every surface (PAGE-ACCEPT-176 R12-D4): its short id, as the Receipt, History and
// Roll back say it, through the one revision formatter.
const revisionText = deploymentRevisionLabel;

/**
 * The Machine as the person knows it, read as a string so the page redraws on a rename and not on
 * every presence heartbeat of the Machine object. Null while this Home has no record of it: a raw id is never a name.
 */
function useReviewMachineName(serverId: string | null, machineId: string | null): string | null {
  const names = useMachineListForServer(serverId ?? '', Boolean(serverId && machineId), true, 'name');
  return useServerScopedMachine(serverId, serverId ? machineId : null,
    machine => machine ? getMachineSentenceName(machine, undefined, names ?? []) : null);
}

type MachineNames = Readonly<Record<string, string>>;

/**
 * Names every Machine the review mentions, each as the person knows it, through the one server-scoped reader
 * (a rename redraws, a presence heartbeat does not). One link per Machine, so the hook count stays fixed.
 */
export function NamedMachines(props: Readonly<{
  serverId: string | null;
  ids: readonly string[];
  names?: MachineNames;
  children: (names: MachineNames) => React.ReactNode;
}>): React.ReactNode {
  const [id, ...rest] = props.ids;
  if (id === undefined) return props.children(props.names ?? {});
  return <NamedMachine {...props} id={id} rest={rest} />;
}

function NamedMachine(props: Readonly<{
  serverId: string | null;
  id: string;
  rest: readonly string[];
  names?: MachineNames;
  children: (names: MachineNames) => React.ReactNode;
}>) {
  const name = useReviewMachineName(props.serverId, props.id);
  // Only Machines this Home knows get a name; a value row says "a Machine this Home doesn't know yet", a sentence drops the name.
  const names = React.useMemo(() => (name ? { ...props.names, [props.id]: name } : props.names), [props.names, props.id, name]);
  return <NamedMachines serverId={props.serverId} ids={props.rest} names={names}>{props.children}</NamedMachines>;
}

export function describeDeploymentFolderReviewFiles(folder: DeploymentFolderReviewRevisionV1) {
  const unsupported = new Set(folder.unsupportedFilePaths);
  const reasons = new Map(folder.exclusionReasons?.map(({ path, reason }) => [path, reason]));
  const labels = {
    gitIgnore: t('workspaceSync.review.reasonGitIgnore'),
    repositoryMetadata: t('workspaceSync.review.reasonRepositoryMetadata'),
    env: t('projects.deployments.review.folderEnvExcluded'),
    nodeModules: t('projects.deployments.review.folderDependenciesExcluded'),
    providerCredentials: t('projects.deployments.review.folderProviderCredentialsExcluded'),
    symlink: t('projects.deployments.review.folderSymlinkExcluded'),
  };
  const excluded = folder.excludedPaths.map(path => {
    const reason = reasons.get(path);
    const label = unsupported.has(path) ? t('projects.deployments.review.folderUnsupportedFile')
      : reason === undefined ? null : labels[reason];
    return label ? `${path} (${label})` : path;
  });
  return [
    { key: 'folderFiles', label: t('projects.deployments.review.folderFiles'),
      value: t('projects.deployments.review.folderContents', { count: folder.fileCount,
        size: formatAppDataBytes(folder.totalBytes, { kind: 'storage' }) }),
      names: folder.includedPaths, namesDisclosure: true },
    // Each path left out with its reason, as names: the shared value collapses a long list past a handful.
    { key: 'folderExcluded', label: t('projects.deployments.review.folderExcluded'),
      value: excluded.length ? excluded.join('\n') : t('projects.deployments.review.folderNoneExcluded'),
      ...(excluded.length ? { names: excluded } : {}) },
  ] satisfies ReadonlyArray<Readonly<{ key: string; label: string; value: string; names?: readonly string[]; namesDisclosure?: boolean }>>;
}

const field = (path: string, title: string, value: string | null | undefined, extras: ApprovalFieldExtras = {}): ApprovalFieldsPresentation['rows'] =>
  value ? [{ kind: 'value', path, title, value, ...(extras.names?.length ? { names: extras.names } : {}),
    ...(extras.namesDisclosure ? { namesDisclosure: true } : {}),
    ...(extras.note ? { note: extras.note } : {}), ...(extras.singleLine ? { singleLine: true } : {}),
    ...(extras.lead ? { lead: true } : {}) }] : [];

/** What a request changes, and where: these facts also stand in the Session's own card, beside Approve. */
const LEAD = { lead: true } as const;
type EnvironmentPlace = ReturnType<typeof useEnvironmentPlace>;

const sentences = (...parts: readonly (string | null | false | undefined)[]) => parts.filter(Boolean).join(' ') || undefined;

/** Where one Machine runs it: its name and engine, then (beneath) what the engine cannot do, in words. */
function describeReceivingImageStagingDisk(fact: DeploymentMachineReviewV1['receivingImageStagingDisk']) {
  if (!fact) return null;
  const bytes = (value: number | null) => value === null
    ? t('common.unknown') : formatAppDataBytes(value, { kind: 'storage' });
  const { diskNeeds } = fact;
  return { title: t('projects.deployments.settingsSections.receivingImageStagingDisk'),
    value: bytes(fact.stagingFreeBytes),
    detail: sentences(
      t('projects.deployments.settingsSections.receivingImageArchiveSize', { size: bytes(fact.archiveBytes) }),
      diskNeeds && t('projects.deployments.settingsSections.receivingImageDiskNeeds', {
        importing: bytes(diskNeeds.importArchivePayloadBytes), loading: bytes(diskNeeds.loadArchivePayloadBytes),
        total: bytes(diskNeeds.simultaneousDiskBytes),
      }),
    ) };
}

function describeMachine(name: string | null, review: DeploymentMachineReviewV1): Readonly<{ value: string | null; note?: string }> {
  const { target } = review;
  const value = joinHappierFacts(name, describeEngine(target.engine)) || null;
  const note = sentences(
    target.requiresAwakeComputerAndDockerDesktop && t('projects.deployments.review.awakeNote'),
    target.domains === 'unavailableDockerDesktop' && t('projects.deployments.review.domainsUnavailable'),
  );
  // Notes alone still say where it can run.
  return value ? { value, note } : { value: note ?? null };
}

/** The Machine a reader is told about by name: the only one, or none when several share the deploy. */
function soleMachineName(machines: readonly ReviewMachine[], names: MachineNames): string | null {
  const id = machines.length === 1 ? machines[0]!.id : null;
  return id ? names[id] ?? null : null;
}

/** A Docker build platform by the Machine CPU name its daemon reports (Node's `os.arch()`). */
const DOCKER_PLATFORM_CPU: Readonly<Record<string, string>> = {
  'linux/amd64': 'x64', 'linux/arm64': 'arm64', 'linux/arm64/v8': 'arm64', 'linux/arm/v7': 'arm', 'linux/386': 'ia32',
};

const selectMachineArch = (machine: Machine | null): string | null =>
  typeof machine?.metadata?.arch === 'string' ? machine.metadata.arch : null;

/** Discloses P45 pre-migration backup owner/availability and migration-failure consequences (P41 §3.2b). */
function describePreMigrationBackupNote(
  ownServer: NonNullable<DeploymentMachineReviewV1['ownServer']>,
  preMigrationBackup: DeploymentMachineReviewV1['preMigrationBackup'],
): string | undefined {
  const backupNote = preMigrationBackup?.status === 'available'
    ? t('projects.deployments.settingsSections.migrationReviewBackupOwner', { service: preMigrationBackup.service })
    : preMigrationBackup?.status === 'disabled'
      ? preMigrationBackup.service
        ? t('projects.deployments.settingsSections.migrationReviewBackupDisabledOwner', { service: preMigrationBackup.service })
        : t('projects.deployments.settingsSections.migrationReviewBackupDisabled')
      : preMigrationBackup?.status === 'unavailable'
        ? t('projects.deployments.settingsSections.migrationReviewBackupUnavailable')
        : ownServer.backupBeforeMigration === false
          ? t('projects.deployments.settingsSections.migrationReviewBackupDisabled')
          : t('projects.deployments.settingsSections.migrationReviewBackupUnavailable');
  const policy = ownServer.migrationFailurePolicy;
  const failureNote = !policy ? undefined
    : policy === 'ask' ? t('projects.deployments.review.migrationFails.ask')
      : policy === 'rollbackCodeOnly' ? t('projects.deployments.settingsSections.migrationReviewCodeOnlyCompatibility')
        : preMigrationBackup?.status === 'available'
          ? t('projects.deployments.settingsSections.migrationReviewRestoreWarning')
          : t('projects.deployments.settingsSections.migrationReviewRestoreUnavailable');
  return sentences(backupNote, failureNote);
}

/**
 * The review as approval fields (lab d3 review card): one row per fact, its name then its value, through the
 * shared approval-fields owner every Action approval reads with. Facts come from the host's review only.
 */
function describeReviewFields(
  approval: DeploymentReviewApproval,
  machines: readonly ReviewMachine[],
  names: MachineNames,
  collectorMachineId: string | null,
  projectName: string | null,
  place: EnvironmentPlace,
  /** The sole Machine's own CPU (its Machine record), when known: a build for that CPU is not emulated. */
  soleMachineArch: string | null = null,
): ApprovalFieldsPresentation {
  const { review, promotion } = approval;
  if (isPlatformCreate(review)) return describeCreateFields(review, place);
  if (isRemoval(review)) return describeRemovalFields(review, names, projectName);
  const { environment, revision } = review;
  const reviewedVersion = promotion?.sourceRevision ?? revision;
  const replaces = 'replaces' in review ? review.replaces : undefined;
  const native = 'platformName' in review ? undefined : review;
  const platform = 'platformName' in review ? review : undefined;
  const { secretBindingNames, ownServer, onFailure } = native ?? {};
  const rollbackData = readRollbackData(review);
  const ingress = environment?.ingress;
  const nameOf = (id: string | null) => (id ? names[id] ?? null : null);
  const valueNameOf = (id: string | null) => (id ? names[id] ?? t('approvals.machineNotKnown') : null);
  const multiple = machines.length > 1;
  const soleMachine = soleMachineName(machines, names);
  const buildPlatforms = [...new Set(machines.flatMap(machine => machine.review.buildSupport?.requestedPlatforms ?? []))];
  const replacesNote = replaces === undefined ? undefined
    // Deploying the version that already serves is a redeploy; it does not "replace" itself.
    : replaces && areDeploymentSourceLabelsEqualV1(replaces.revision, revision) === true ? t('projects.deployments.review.replacesSame')
      : replaces ? t('projects.deployments.review.replacesNote', { revision: revisionText(replaces.revision) })
        : t('projects.deployments.review.replacesNothing');
  const rows = [
    // Several Projects have a "Production": the Project says which one this is.
    ...field('project', t('capabilities.store.appPage.projectTitle'), place.projectName, LEAD),
    // A promotion replaces what the destination serves: that note belongs to the Destination, not to the version (R12-D4).
    ...field('destination', t('projects.deployments.promotion.destination'), promotion ? environment?.name : null,
      { ...LEAD, note: promotion ? replacesNote : undefined }),
    ...field('environment', t('projects.deployments.review.environment'), !promotion ? environment?.name : null, LEAD),
    // What it replaces finishes the version's line (lab d3: "Replaces #38 · b81e0d4"); alone it keeps its own row.
    ...(reviewedVersion ? field('version', t('projects.deployments.review.version'), revisionText(reviewedVersion), { ...LEAD,
      note: promotion ? undefined : replacesNote,
    }) : field('replaces', t('projects.deployments.review.replaces'), replaces === undefined ? null
      : replaces ? revisionText(replaces.revision) : t('projects.deployments.review.replacesNothing'), LEAD)),
    ...(revision?.kind === 'folder' ? describeDeploymentFolderReviewFiles(revision)
      .flatMap((row) => field(row.key, row.label, row.value, row)) : []),
    ...field('secrets', t('projects.deployments.review.secrets'), secretBindingNames?.length ? secretBindingNames.join(', ') : null, {
      names: secretBindingNames,
      note: soleMachine ? t('projects.deployments.review.secretsNoteOn', { machine: soleMachine }) : t('projects.deployments.review.secretsNote'),
    }),
    // The emulation cost is said unless every platform is the Machine's own CPU (R20-D8: not for linux/amd64 on amd64).
    ...field('buildPlatforms', t('projects.deployments.review.buildPlatforms'), buildPlatforms.join(', '), {
      note: soleMachineArch && buildPlatforms.every(platform => DOCKER_PLATFORM_CPU[platform] === soleMachineArch)
        ? undefined : t('projects.deployments.review.emulationCost'),
    }),
    ...(platform ? field('where.platform', t('projects.deployments.review.whereTitle'),
      joinHappierFacts(platform.platformName, place.where ?? platform.providerResourceId, platform.providerEnvironment), LEAD) : []),
    ...machines.flatMap((machine, index) => [
      ...(() => {
        const where = describeMachine(valueNameOf(machine.id), machine.review);
        const staging = describeReceivingImageStagingDisk(machine.review.receivingImageStagingDisk);
        return [
          ...field(`where.${index}`, t('projects.deployments.review.whereTitle'), where.value, { ...LEAD, note: where.note }),
          ...(staging ? field(`receivingImageStagingDisk.${index}`, staging.title, staging.value, { note: staging.detail }) : []),
        ];
      })(),
      ...field(`services.${index}`,
        multiple && nameOf(machine.id)
          ? t('projects.deployments.review.servicesOn', { machine: nameOf(machine.id)! })
          : t('projects.deployments.review.servicesTitle'),
        machine.review.services.map((service) => joinHappierFacts(service.name, describeService(service) || null)).join('\n')),
      // Replacing a version with one that has fewer services stops the rest: said beside what starts.
      ...field(`stops.${index}`, t('projects.deployments.overviewStatus.stopsTitle'), machine.review.stoppedServices?.join(', '),
        { ...LEAD, note: t('projects.deployments.overviewStatus.stopsDataNote') }),
    ]),
    ...field('telemetryCollector', t('projects.deployments.review.telemetryCollector'), valueNameOf(collectorMachineId),
      { note: t('projects.deployments.review.telemetryCollectorAtLaunch') }),
    ...(rollbackData ? field('rollbackData', t('projects.deployments.review.rollbackData'),
      rollbackData === 'restoreBackup' ? t('projects.deployments.review.rollbackDataRestored')
        : t('projects.deployments.review.rollbackDataKept'), LEAD) : []),
    ...field('address', t('projects.sources.address'), place.address, LEAD),
    // How it is reached follows where it runs, as the lab places Domain; the version leads the facts.
    ...field('ingress', t('projects.deployments.review.reachedThrough'), ingress
      ? ingress.kind === 'cloudflareTunnel' ? t('projects.deployments.review.ingressTunnel') : valueNameOf(ingress.edgeMachineId)
      : null),
    ...(promotion && !platform ? field('promotion', t('projects.deployments.review.promotion'), [
      promotion.artifact === 'rebuild'
        ? t('projects.deployments.review.promotionRebuild')
        : t('projects.deployments.review.promotionImages'),
      promotion.composeChanges ? t('projects.deployments.review.promotionCompose') : null,
    ].filter(Boolean).join(' ')) : []),
    ...(ownServer ? [
      // How the new version replaces the old one says nothing on a first deploy, where nothing serves yet (R21-D7).
      ...field('rollout', t('projects.deployments.review.rollout'), replaces === null ? null
        : t(`projects.deployments.review.rollouts.${ownServer.rollout}`)),
      // The migration leads; its P45 backup owner/availability and failure handling finish it beneath (P41 §3.2b).
      // A rollback never runs it again.
      ...field('beforeStart', t('projects.deployments.review.beforeStart'), ownServer.migration && !rollbackData
        ? t('projects.deployments.review.migrationRuns', { service: ownServer.migration.service, command: ownServer.migration.argv.join(' ') })
        : null, { note: ownServer.migration
        ? describePreMigrationBackupNote(ownServer, 'preMigrationBackup' in review ? review.preMigrationBackup : undefined)
        : undefined }),
      // A rollback's "previous release" would read as the version it goes back to: name the one that comes back (R14-D9).
      // A first deploy has nothing to bring back, so it promises nothing (R20-D8).
      ...field('ifItFails', t('projects.deployments.review.ifItFails'), replaces === null && ownServer.autoRestorePreviousRelease ? null
        : !ownServer.autoRestorePreviousRelease
        ? t('projects.deployments.review.staysDown')
        : replaces && areDeploymentSourceLabelsEqualV1(replaces.revision, revision) !== true
          ? t('projects.deployments.review.restoresVersion', { revision: revisionText(replaces.revision) })
          : t('projects.deployments.review.restoresPrevious')),
    ] : []),
    // The rollout choice the person made before requesting; reviewed as captured, changed only by asking again.
    // What happens when one Machine of several fails: a fleet choice, said only where there is a fleet (R12-D4).
    ...field('onFailure', t('projects.deployments.receipt.policy'), onFailure && multiple
      ? t(`projects.deployments.receipt.${onFailure}`) : null),
  ];
  return { rows, unrepresentable: null };
}

export type DeploymentReviewDecision = Readonly<{
  /** The decision as one sentence ("Deploy 7f3e2b1 to Production API"); the page's title. */
  title: string;
  /** What confirming does, in one line. */
  description: string;
  /** The approve button names the effect ("Deploy 7f3e2b1"). */
  approve: string | null;
}>;

export function readSoleDeploymentReviewMachineId(approval: DeploymentReviewApproval | null): string | null {
  const machines = approval ? readMachines(approval.review) : [];
  return machines.length === 1 ? machines[0]!.id : null;
}

/** The decision leads both an immediate confirmation and a saved approval, using the host's captured facts. */
export function describeDeploymentReviewDecision(
  approval: DeploymentReviewApproval | null,
  actionId: string | null,
  machine: string | null,
  /** A teardown's Project, once read (`useDeploymentRemovalProjectName`): "Stop and remove field-guide-site Staging". */
  projectName: string | null = null,
  /** The Action's own input: a rollback names the release it runs. */
  actionArgs: unknown = null,
): DeploymentReviewDecision | null {
  if (!approval) return null;
  const { review } = approval;
  if (isPlatformCreate(review)) return {
    title: t('projects.deployments.review.decisionCreate', { name: review.resourceName, platform: review.platformName }),
    description: t('projects.deployments.review.consequence'),
    approve: t('projects.deployments.review.approveCreate', { name: review.resourceName }),
  };
  if (isRemoval(review)) {
    const { subject } = review;
    if (subject.kind === 'platformResource') {
      const providerScope = describeRemovalProviderScope(review.providerScope);
      return {
        title: providerScope ? t('projects.deployments.review.removalDeletesProviderScope', { scope: providerScope })
          : t('projects.deployments.review.decisionDeletePlatform', { name: subject.name, platform: subject.platform }),
        // The decision bar supplies the irreversible Action's footnote.
        description: t('projects.deployments.review.consequence'),
        approve: t('projects.deployments.platformLink.confirmDelete', { resource: providerScope ?? subject.name }),
      };
    }
    if (subject.kind === 'domain') return {
      title: t('projects.deployments.review.decisionRemoveDomain', { hostname: subject.hostname }),
      description: t('projects.deployments.review.consequence'),
      approve: t('projects.deployments.review.decisionRemoveDomain', { hostname: subject.hostname }),
    };
    if (!review.environment) return null;
    const removeOwn = t('projects.deployments.deleteConfirmRemove', {
      name: deploymentEnvironmentSubject(projectName, review.environment) ?? review.environment });
    return { title: removeOwn, description: t('projects.deployments.review.consequence'), approve: removeOwn };
  }
  const { revision, environment } = review;
  if (!revision || !environment) return null;
  const vars = { version: revisionText(approval.promotion?.sourceRevision ?? revision), environment: environment.name };
  const data = readRollbackData(approval.review);
  // Running the serving release again is no way back: it says it deploys that version, with the same data promise.
  const servesAlready = data !== 'restoreBackup' && 'replaces' in review && review.replaces != null
    && review.replaces.deploymentId === readRecord(actionArgs).deploymentId;
  const rollback = actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1;
  const title = approval.promotion ? t('projects.deployments.review.decisionPromote', vars)
    : rollback && !servesAlready ? t('projects.deployments.review.decisionRollback', vars)
      : t('projects.deployments.review.decisionDeploy', vars);
  const description = rollback && data
    ? t(data === 'restoreBackup' ? 'projects.deployments.review.rollbackRestoresBackup' : 'projects.deployments.review.rollbackKeepsData', { machine })
    : machine ? t('projects.deployments.review.consequenceOn', { machine }) : t('projects.deployments.review.consequence');
  return {
    title,
    description,
    approve: approval.promotion ? t('projects.deployments.review.approvePromote', vars)
      : rollback && !servesAlready ? t('projects.deployments.review.approveRollback', vars)
        : t('projects.deployments.review.approveDeploy', vars),
  };
}

/**
 * A platform deploy's confirmation leads with what it deploys and where (R10 D11: the Environment page's Deploy opened a
 * sheet with an empty headline): "Deploy 4ce40d5 to field-guide-site", from the carried review's own facts.
 */
export function describePlatformDeployDecision(
  subject: Readonly<{ revision: DeploymentReviewRevisionV1; resource: string | null }> | null,
): DeploymentReviewDecision | null {
  if (!subject) return null;
  const version = revisionText(subject.revision);
  return {
    title: subject.resource ? t('projects.deployments.review.decisionDeploy', { version, environment: subject.resource })
      : t('projects.deployments.review.approveDeploy', { version }),
    description: t('projects.deployments.review.consequence'),
    approve: t('projects.deployments.review.approveDeploy', { version }),
  };
}

/**
 * A backup setup review is titled by what that press does (R15-D3): a Test saves nothing, so it never reads as
 * "Configure deployment backups". The consequence sentence stays the Action's own summary.
 */
export function describeDeploymentBackupConfigureDecision(
  actionId: string | null,
  input: unknown,
): Readonly<{ title: string; approve: string }> | null {
  if (actionId !== DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) return null;
  switch (readRecord(input).intent) {
    case 'test': return { title: t('projects.deployments.review.decisionBackupTest'), approve: t('projects.deployments.review.approveBackupTest') };
    case 'initializeAndSave': return { title: t('projects.deployments.review.decisionBackupInitialize'),
      approve: t('projects.deployments.review.approveBackupInitialize') };
    case 'save': return { title: t('projects.deployments.review.decisionBackupSave'), approve: t('projects.deployments.review.approveBackupSave') };
    default: return null;
  }
}

export function useDeploymentReviewDecision(
  approval: DeploymentReviewApproval | null,
  actionId: string | null,
  serverId: string | null,
  actionArgs: unknown,
): DeploymentReviewDecision | null {
  const machine = useReviewMachineName(serverId, readSoleDeploymentReviewMachineId(approval));
  const projectName = useRemovalProjectName(approval, serverId);
  return describeDeploymentReviewDecision(approval, actionId, machine, projectName, actionArgs);
}

function useRemovalProjectName(approval: DeploymentReviewApproval | null, serverId: string | null): string | null {
  const projectSourceId = approval && isRemoval(approval.review) ? approval.review.projectSourceId ?? null : null;
  const { binding } = useServerCredentialAccountScopeBinding(projectSourceId ? serverId : null);
  return useProjectSourceName(binding, projectSourceId);
}

/** The Project a teardown request removes from, read once its name lands; the Inbox row and page title share it. */
export function useDeploymentRemovalProjectName(preview: unknown, serverId: string | null): string | null {
  const approval = React.useMemo(() => readDeploymentReviewApproval({ preview }), [preview]);
  return useRemovalProjectName(approval, serverId);
}

type ReviewGlyph = 'shield' | 'globe' | 'hard-drives' | 'cube' | 'key' | 'link';
const reviewGlyph = (name: ReviewGlyph): HappierDecisionBlockItem['glyph'] =>
  (ink) => <Icon name={name} size={ink.size} color={ink.color} />;

type MachineReviewWarning = Readonly<{
  id: string;
  glyph: ReviewGlyph;
  /** The service or variable the fact is about; a sentence that already names its service has none. */
  subject: string | null;
  fact: string;
  /** The variables a counted fact covers. */
  names: string | null;
  /** What it means or how to change it, where the fact does not already say so. */
  detail: string | null;
}>;

const VARIABLE_USE_FACT = {
  unboundVariable: { fact: 'projects.deployments.editors.composeVariableUnbound', detail: 'newApp.deploy.askRemedy.unbound_variable' },
  unusedBinding: { fact: 'projects.deployments.editors.composeBindingUnused', detail: 'newApp.deploy.askRemedy.unused_binding' },
} as const;

/** The names a Machine review's Compose file reads and nothing sets. */
export function readDeploymentReviewUnsetVariables(approval: DeploymentReviewApproval): readonly string[] {
  return readMachines(approval.review).flatMap(({ review }) => (review.variableUseWarnings ?? [])
    .filter(warning => warning.kind === 'unboundVariable').map(warning => warning.name));
}

const needsRailpackSetup = (review: DeploymentMachineReviewV1) =>
  readDeploymentRailpackRecovery(review.buildStrategy?.unavailable)?.kind === 'setup';

/** The builder a review waits on for its Railpack setup, for the ask's own way to it. */
export function readDeploymentReviewRailpackSetupMachineId(approval: DeploymentReviewApproval): string | null {
  return readMachines(approval.review).find(({ review }) => needsRailpackSetup(review))?.id ?? null;
}

/**
 * What one Machine's review flags before the person decides, the most serious first: access to the Machine, then data,
 * then variables and addresses. The review's callout and the in-place ask both draw this list, so neither can leave out
 * a point the other makes (SEC-BATCH-AK K4).
 */
function describeMachineReviewWarnings(review: DeploymentMachineReviewV1): readonly MachineReviewWarning[] {
  const railpackSetup = readDeploymentRailpackRecovery(review.buildStrategy?.unavailable);
  return [
    // Nothing starts without a build, so what keeps the builder from building comes before everything else.
    ...(railpackSetup ? [{ id: 'railpack', glyph: 'cube' as const, subject: null, fact: railpackSetup.text, names: null, detail: null }] : []),
    // The service leads, as the lab reads it: "worker · Can control Docker on the host". An incomplete read can arrive
    // without naming a service; it still has to be said.
    ...RISK_KINDS.flatMap((kind): MachineReviewWarning[] => {
      const services = [...new Set(review.risks.filter(risk => risk.kind === kind).map(risk => risk.service))];
      if (services.length === 0 && !(kind === 'inspection_unknown' && review.inspection === 'unknown')) return [];
      return [{ id: `risk.${kind}`, glyph: kind === 'non_loopback_publish' ? 'globe' : 'shield',
        subject: services.join(', ') || null, fact: t(`projects.deployments.review.risk.${kind}`), names: null,
        detail: t(`newApp.deploy.askRemedy.${kind}`) }];
    }),
    ...(review.storage?.warnings ?? []).map((warning, index): MachineReviewWarning => ({
      id: `storage.${index}`, glyph: 'hard-drives', subject: null, names: null,
      fact: warning.kind === 'writable_source'
        ? t('projects.deployments.review.writableSource', { service: warning.service, target: warning.target })
        : t('projects.deployments.review.concurrentWriters', { service: warning.service, target: warning.target, count: warning.replicas ?? 2 }),
      detail: t(`newApp.deploy.askRemedy.${warning.kind}`),
    })),
    ...(review.automaticRecoveryUnavailable ? [{ id: 'automaticRecoveryUnavailable', glyph: 'key' as const,
      subject: null, names: null, detail: null, fact: t('projects.deployments.review.automaticRecoveryUnavailable') }] : []),
    // One line per kind however many variables it covers, so a long file never pushes the points above it away.
    ...(['unboundVariable', 'unusedBinding'] as const).flatMap((kind): MachineReviewWarning[] => {
      const names = (review.variableUseWarnings ?? []).filter(warning => warning.kind === kind).map(warning => warning.name);
      return names.length === 0 ? [] : [{ id: `variable.${kind}`, glyph: 'key', subject: null, names: names.join(', '),
        fact: t(VARIABLE_USE_FACT[kind].fact, { count: names.length }), detail: t(VARIABLE_USE_FACT[kind].detail) }];
    }),
    ...(review.referenceChanges ?? []).map((change): MachineReviewWarning => ({
      id: `reference.${change.phase}.${change.name}`, glyph: 'link', subject: change.name, names: null,
      fact: joinHappierFacts(
        t(change.phase === 'build' ? 'projects.deployments.phaseBuild' : 'projects.deployments.phaseRuntime'),
        // The path the resolver observed for a Happier network address; a native-network address has none.
        change.route?.kind === 'iroh' ? t(REFERENCE_ROUTE_LABEL[change.route.observedPath]) : null,
        t('projects.deployments.editors.reviewAddressChanged')),
      detail: null,
    })),
  ];
}

/** Changed references and settings worth checking share one amber callout after the facts. */
function MachineRisks(props: Readonly<{ machine: ReviewMachine; name: string | null; multiple: boolean; decided: boolean;
  serverId: string | null; testID: string }>) {
  const router = useRouter();
  // A page can't open under a dialog; a deploy's own ask there carries the way to the setup itself.
  const insideModal = useIsInsideModalBoundary();
  const setupMachineId = !props.decided && !insideModal && needsRailpackSetup(props.machine.review) ? props.machine.id : null;
  const { binding } = useServerCredentialAccountScopeBinding(setupMachineId ? props.serverId : null);
  const serverIdentityId = binding ? getServerProfileById(binding.scope.serverId)?.serverIdentityId : undefined;
  const warnings = describeMachineReviewWarnings(props.machine.review);
  if (warnings.length === 0) return null;
  const on = props.multiple && props.name ? { machine: props.name } : null;
  return (
    <AttentionBanner
      testID={props.testID}
      // Once decided there is nothing left to check: the same points stay, as what this review flagged.
      tone={props.decided ? 'neutral' : 'warning'}
      title={props.decided ? t('projects.deployments.review.risksNotedTitle')
        : on ? t('projects.deployments.review.risksOn', on) : t('projects.deployments.review.risksTitle')}
      points={warnings.map(({ subject, fact, names }) => [
        ...(subject ? [{ code: subject }, ' · '] : []), fact, ...(names ? [' · ', { code: names }] : []),
      ])}
      {...(binding && setupMachineId && serverIdentityId ? { action: { label: t('projects.deployments.preparation.railpack.reviewSetup'),
        onPress: () => router.push(buildStoreListingRoute({ type: 'software', value: RAILPACK_RECIPE_REF_V1,
          target: { scope: binding.scope, machine: { machineId: setupMachineId, serverIdentityId } } }) as never) } } : {})}
    />
  );
}

/**
 * A Machine's inspected review as the items of an in-place ask (lab f-d12 "Deploy with these?"): what needs the person's
 * OK first, in the warning ink, then each service that starts with its copies, ports and missing health check. Every item
 * has one anatomy (f-d11, UI-FIDELITY-R5 D2): what it is about and the fact lead, then what that means or how to change
 * it. The full record stays one press away under Technical details.
 */
export function describeDeploymentMachineReviewItems(approval: DeploymentReviewApproval): readonly HappierDecisionBlockItem[] {
  return readMachines(approval.review).flatMap(({ id, review }, index) => {
    const key = id ?? String(index);
    const staging = describeReceivingImageStagingDisk(review.receivingImageStagingDisk);
    return [
      ...describeMachineReviewWarnings(review).map((warning): HappierDecisionBlockItem => ({
        id: `${key}.${warning.id}`, tone: 'warning', glyph: reviewGlyph(warning.glyph),
        title: joinHappierFacts(warning.subject, warning.fact),
        ...(warning.names || warning.detail ? { detail: joinHappierFacts(warning.names, warning.detail) } : {}),
      })),
      ...(staging ? [{ id: `${key}.receivingImageStagingDisk`, glyph: reviewGlyph('cube'),
        title: joinHappierFacts(staging.title, staging.value), ...(staging.detail ? { detail: staging.detail } : {}) }] : []),
      ...review.services.map((service): HappierDecisionBlockItem => ({
        id: `${key}.service.${service.name}`, glyph: reviewGlyph('cube'),
        title: joinHappierFacts(service.name, describeService(service) || null),
        // Happier writes a built app's Compose file; there is none for the person to add a check to.
        ...(service.healthcheck === 'absent' && !review.buildStrategy ? { detail: t('projects.deployments.overviewStatus.noHealthCheckDetail') } : {}),
      })),
    ];
  });
}

/**
 * What an installed host says a deploy will do, before the person decides (lab d3 review): the facts as
 * approval fields — what deploys, where, what starts and how it rolls out — then the one callout for the
 * settings worth a second look. Nothing here is planned or inferred, and secret values never travel in it.
 */
export const DeploymentReviewApprovalFacts = React.memo(
  function DeploymentReviewApprovalFacts(
    props: Readonly<{
      approval: DeploymentReviewApproval;
      serverId: string | null;
      testID: string;
      actionId?: string | null;
      /** The request is decided: the facts stay as a record and stop asking for a check. */
      decided?: boolean;
      /** The request's exact ids, kept one press away under Technical details. */
      technicalRows?: ApprovalFieldsPresentation['rows'];
      card?: DeploymentFactsCard;
    }>,
  ) {
    const { review } = props.approval;
    const machines = React.useMemo(() => readMachines(review), [review]);
    const removalProjectId = isRemoval(review) ? review.projectSourceId ?? null : null;
    const { binding } = useServerCredentialAccountScopeBinding(removalProjectId ? props.serverId : null);
    const project = useProjectSourceNameReading(binding, removalProjectId);
    // A Project still being read holds its row with the loading word, so the card does not move when it lands (R21-D7).
    const projectName = project.name ?? (project.resolving ? t('common.loading') : null);
    const collectorMachineId = machines.find(({ review }) => review.deferredTelemetryCollectorMachineId)
      ?.review.deferredTelemetryCollectorMachineId ?? null;
    const environment = !isRemoval(props.approval.review) && 'environment' in props.approval.review
      ? props.approval.review.environment : undefined;
    const place = useEnvironmentPlace(props.serverId, environment?.id ?? null);
    const ids = React.useMemo(() => {
      const ingress = environment?.ingress;
      return [...new Set([
        ...readDeploymentReviewMachineIds(review),
        ...(ingress?.kind === 'edgeCaddy' ? [ingress.edgeMachineId] : []),
        ...(collectorMachineId ? [collectorMachineId] : []),
      ])];
    }, [review, environment?.ingress, collectorMachineId]);
    const soleMachineId = machines.length === 1 ? machines[0]!.id : null;
    const soleArch = useServerScopedMachine(props.serverId, soleMachineId ?? '', selectMachineArch);
    const soleMachineArch = soleMachineId ? soleArch : null;
    return (
      <NamedMachines serverId={props.serverId} ids={ids}>
        {(names) => (
          <ReviewFields approval={props.approval} machines={machines} names={names} collectorMachineId={collectorMachineId} projectName={projectName}
            soleMachineArch={soleMachineArch} place={place} card={props.card}
            actionId={props.actionId ?? null} serverId={props.serverId} testID={props.testID} decided={props.decided === true} technicalRows={props.technicalRows} />
        )}
      </NamedMachines>
    );
  },
);

const ReviewFields = React.memo(function ReviewFields(props: Readonly<{
  approval: DeploymentReviewApproval;
  machines: readonly ReviewMachine[];
  names: MachineNames;
  collectorMachineId: string | null;
  projectName: string | null;
  place: EnvironmentPlace;
  soleMachineArch: string | null;
  card?: DeploymentFactsCard;
  actionId: string | null;
  serverId: string | null;
  testID: string;
  decided: boolean;
  technicalRows?: ApprovalFieldsPresentation['rows'];
}>) {
  const { presentation, kept } = React.useMemo(() => {
    const facts = describeReviewFields(props.approval, props.machines, props.names, props.collectorMachineId, props.projectName,
      props.place, props.soleMachineArch);
    const isKept = (row: ApprovalFieldsPresentation['rows'][number]) => row.kind === 'value' && row.path === REMOVAL_KEPT_PATH;
    const isTechnical = (row: ApprovalFieldsPresentation['rows'][number]) => row.kind === 'value' && row.technical === true;
    const keptRows = facts.rows.filter(isKept);
    // Technical details close the last section the review draws, so the exact ids sit after every fact they name.
    const technical = [...facts.rows.filter(isTechnical), ...props.technicalRows ?? []];
    const factRows = facts.rows.filter(row => !isKept(row) && !isTechnical(row));
    // The Session card has one list of facts, so what stays says so in its own label.
    if (props.card) {
      const removal = isRemoval(props.approval.review) ? describeDeploymentVolumeRemoval({ phase: 'review',
        volumeRemoval: props.approval.review.volumeRemoval }) : null;
      return { presentation: { ...facts, rows: [...factRows,
        ...field('removal.volumeRemoval', t('projects.deployments.factData'), removal?.title, LEAD),
        ...keptRows.map(row => ({ ...row, title: t('projects.deployments.review.removalKeptTitle') })), ...technical] }, kept: null };
    }
    return keptRows.length
      ? { presentation: { ...facts, rows: factRows }, kept: { rows: [...keptRows, ...technical], unrepresentable: null } }
      : { presentation: { ...facts, rows: [...factRows, ...technical] }, kept: null };
  }, [props.approval, props.machines, props.names, props.collectorMachineId, props.projectName, props.place, props.soleMachineArch,
    props.card, props.technicalRows]);
  const multiple = props.machines.length > 1;
  return (
    <>
      <ActionApprovalFieldsCard {...props.card} presentation={presentation} anatomy={props.card ? 'card' : 'page'} serverId={props.serverId}
        title={t(isPlatformCreate(props.approval.review) ? 'projects.deployments.review.createWhatTitle'
          : isRemoval(props.approval.review) ? 'projects.deployments.review.removalWhatTitle'
          : readRollbackData(props.approval.review) ? 'projects.deployments.review.rollbackWhatChanges'
            : 'projects.deployments.review.whatTitle')} testID={`${props.testID}.fields`} />
      {!props.card && 'buildStrategy' in props.approval.review && props.approval.review.buildStrategy
        ? <DeploymentRailpackReviewFacts strategy={props.approval.review.buildStrategy} testID={`${props.testID}.railpack`} /> : null}
      {/* Kept data is its own section: listed under "What gets deleted" it read as deleted (R19-D6). */}
      {kept ? <ActionApprovalFieldsCard presentation={kept} anatomy="page" serverId={props.serverId}
        title={t('projects.deployments.review.removalKeptTitle')} testID={`${props.testID}.kept`} /> : null}
      {!props.card && isRemoval(props.approval.review) ? <DeploymentVolumeRemovalFact phase="review" volumeRemoval={props.approval.review.volumeRemoval}
        serverId={props.serverId} testID={`${props.testID}.volumeRemoval`} /> : null}
      {props.actionId && !props.decided && 'environment' in props.approval.review ? <DeploymentReleaseGap actionId={props.actionId}
        review={props.approval.review} serverId={props.serverId} testID={`${props.testID}.releaseGap`} /> : null}
      {props.machines.map((machine, index) => (
        <MachineRisks key={machine.id ?? 'host'} machine={machine} multiple={multiple} decided={props.decided} serverId={props.serverId}
          name={machine.id ? props.names[machine.id] ?? null : null}
          testID={multiple ? `${props.testID}.${index}.risks` : `${props.testID}.risks`} />
      ))}
    </>
  );
});

type EnvironmentUpdatePatch = NonNullable<DeploymentEnvironmentUpdateInputV1['patch']>;

/** An Environment update that changes what runs or what it connects to: its own admitted input is the exact effect. */
export type DeploymentEnvironmentUpdateApproval = Readonly<{
  environmentId: string;
  definition: EnvironmentUpdatePatch['definition'];
  bindings: EnvironmentUpdatePatch['bindings'];
  /** The previews switch or its settings; undefined when the update leaves previews alone. */
  previewTemplate: EnvironmentUpdatePatch['previewTemplate'];
  migrationFailurePolicy?: NonNullable<EnvironmentUpdatePatch['ownServer']>['migrationFailurePolicy'];
  singlePurpose: 'previews' | 'recovery' | null;
}>;

/**
 * An Environment update approval reads as what it changes, from the request's own arguments (the exact effect it
 * runs with): no host review exists for it. Changes to content, previews and migration recovery read this way.
 */
export function readDeploymentEnvironmentUpdateApproval(
  request: Readonly<{ actionId?: string | null; actionArgs?: unknown }>,
): DeploymentEnvironmentUpdateApproval | null {
  if (request.actionId !== DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1) return null;
  const args = readRecord(request.actionArgs);
  if (args.mode !== undefined || typeof args.environmentId !== 'string') return null;
  const patch = DeploymentEnvironmentUpdatePatchV1Schema.safeParse(args.patch);
  if (!patch.success) return null;
  const migrationFailurePolicy = patch.data.ownServer?.migrationFailurePolicy;
  if (!patch.data.definition && !patch.data.bindings && patch.data.previewTemplate === undefined && migrationFailurePolicy === undefined) return null;
  let singlePurpose: DeploymentEnvironmentUpdateApproval['singlePurpose'] = null;
  if (Object.keys(patch.data).length === 1) {
    if (patch.data.previewTemplate !== undefined) singlePurpose = 'previews';
    if (migrationFailurePolicy !== undefined && Object.keys(patch.data.ownServer ?? {}).length === 1) singlePurpose = 'recovery';
  }
  return { environmentId: args.environmentId, definition: patch.data.definition, bindings: patch.data.bindings,
    previewTemplate: patch.data.previewTemplate, migrationFailurePolicy, singlePurpose };
}

/** A pull request's preview Create (the previews Workflow's `preview-create`): which Environment it copies, for which PR. */
export type DeploymentPreviewCreateApproval = Readonly<{
  templateEnvironmentId: string;
  runtimeTargetLinkId: string;
  pullRequestNumber: number | null;
  headSha?: string;
}>;

/** Reads the preview reference and the commit captured by its host review. */
export function readDeploymentPreviewCreateApproval(
  request: Readonly<{ actionId?: string | null; actionArgs?: unknown; preview?: unknown }>,
): DeploymentPreviewCreateApproval | null {
  if (request.actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) return null;
  const args = readRecord(request.actionArgs);
  if (args.purpose !== 'preview') return null;
  const preview = readRecord(args.preview);
  if (typeof preview.templateEnvironmentId !== 'string' || typeof preview.runtimeTargetLinkId !== 'string') return null;
  const provenance = DeploymentPreviewProvenanceV1Schema.safeParse(preview.provenance);
  const hostReviewed = readRecord(readRecord(request.preview).hostReviewedContent);
  const headSha = readRecord(hostReviewed.preview).headSha;
  return { templateEnvironmentId: preview.templateEnvironmentId, runtimeTargetLinkId: preview.runtimeTargetLinkId,
    pullRequestNumber: provenance.success ? provenance.data.pullRequestNumber : null,
    ...(typeof headSha === 'string' && headSha.length > 0 ? { headSha } : {}) };
}

/**
 * The names a host reviewed with a previews switch (`hostReviewedContent.previewsUpdate`) or a pull request's preview
 * Create (`deploymentReview.previewCreate`, with the pull request's number and optional title): what the request
 * names without another read (R21-D3). Null on an older request, which reads the Environment's own record instead.
 * Read field by field until the Protocol review arm is in this build; every field is display data.
 */
export type DeploymentReviewedNames = Readonly<{
  projectName: string | null;
  environmentName: string | null;
  pullRequestNumber: number | null;
  pullRequestTitle: string | null;
}>;
export function readDeploymentReviewedNames(preview: unknown): DeploymentReviewedNames | null {
  const record = readRecord(preview);
  const create = readRecord(readRecord(record.deploymentReview).previewCreate);
  const carried = Object.keys(create).length > 0 ? create : readRecord(readRecord(record.hostReviewedContent).previewsUpdate);
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
  const environmentName = text(carried.environmentName);
  if (!environmentName) return null;
  const number = carried.pullRequestNumber;
  return { projectName: text(carried.projectName), environmentName,
    pullRequestNumber: typeof number === 'number' && Number.isInteger(number) && number > 0 ? number : null,
    pullRequestTitle: text(carried.pullRequestTitle) };
}

/** What a preview Create makes, in words: the copy of its Environment for one pull request, and where it runs. */
export function describeDeploymentPreviewCreateFields(
  approval: DeploymentPreviewCreateApproval,
  template: Readonly<{ name: string | null; machine: string | null }>,
  reviewed: DeploymentReviewedNames | null = null,
): ApprovalFieldsPresentation {
  const environment = template.name ?? t('projects.deployments.review.previewsThisEnvironment');
  // The pull request reads by number and, once its host reviewed it, by title (R22-D7).
  const number = approval.pullRequestNumber ?? reviewed?.pullRequestNumber ?? null;
  return { rows: [
    ...field('previewCreate.what', t('projects.deployments.review.previewCreate'), number === null
      ? t('projects.deployments.review.previewCreateValueUnnumbered', { environment })
      : joinHappierFacts(t('projects.deployments.review.previewCreateValue', { environment, number }), reviewed?.pullRequestTitle)),
    ...(approval.headSha ? [{ kind: 'value', path: 'previewCreate.commit', title: t('common.commit'),
      value: approval.headSha.slice(0, 7), valueFormat: 'code' } as const] : []),
    ...field('previewCreate.machine', t('projects.deployments.review.previewCreateMachine'), template.machine),
  ], unrepresentable: null };
}

/**
 * The decision a preview Create leads with ("Create a preview of field-guide-site for #4 Add ranger station hours"),
 * once its template's Project (or, without one, its Environment) has a name. The pull request's number comes from its
 * own provenance or the host's review; its title only from the review.
 */
export function describeDeploymentPreviewCreateDecision(
  approval: DeploymentPreviewCreateApproval | null,
  subject: string | null,
  reviewed: DeploymentReviewedNames | null = null,
): string | null {
  if (!approval || !subject) return null;
  const number = approval.pullRequestNumber ?? reviewed?.pullRequestNumber ?? null;
  if (number === null) return t('projects.deployments.review.decisionPreviewCreate', { environment: subject });
  return reviewed?.pullRequestTitle
    ? t('projects.deployments.review.decisionPreviewCreatePullRequest', { project: subject, number, title: reviewed.pullRequestTitle })
    : t('projects.deployments.review.previewCreateValue', { environment: subject, number });
}

/**
 * The decision an Environment update or a preview Create leads with, by the Project and Environment it names once
 * both are read: the one reading the in-step confirmation card, the approval page, its Inbox row and its tab share.
 * Null for any other request, and while the Environment's name is still being read.
 */
export function useDeploymentEnvironmentDecision(
  request: Readonly<{ actionId?: string | null; actionArgs?: unknown; preview?: unknown }>,
  serverId: string | null,
): Readonly<{ title: string; approve: string }> | null {
  const { actionId, actionArgs, preview } = request;
  const update = React.useMemo(() => readDeploymentEnvironmentUpdateApproval({ actionId, actionArgs }), [actionId, actionArgs]);
  const previewCreate = React.useMemo(() => update ? null : readDeploymentPreviewCreateApproval({ actionId, actionArgs }),
    [update, actionId, actionArgs]);
  const reviewed = React.useMemo(() => update || previewCreate ? readDeploymentReviewedNames(preview) : null,
    [update, previewCreate, preview]);
  const environmentId = update?.environmentId ?? previewCreate?.templateEnvironmentId ?? null;
  const record = useEnvironmentRecord(serverId, environmentId);
  const { binding } = useServerCredentialAccountScopeBinding(record.value && !reviewed?.projectName ? serverId : null);
  const recordProjectName = useProjectSourceName(binding, reviewed?.projectName ? null : record.value?.environment.projectSourceId ?? null);
  // The names the host reviewed lead; an older request reads them from the Environment's own record.
  const projectName = reviewed?.projectName ?? recordProjectName;
  const environmentName = reviewed?.environmentName ?? record.value?.content?.name ?? null;
  const previewsOn = record.value?.content ? record.value.content.previewTemplate?.enabled === true : null;
  const title = update
    ? describeDeploymentEnvironmentUpdateDecision(update, deploymentEnvironmentSubject(projectName, environmentName), previewsOn)
    // A preview copies the Project's app, so it is named by the Project the person knows ("a preview of field-guide-site").
    : describeDeploymentPreviewCreateDecision(previewCreate, projectName ?? environmentName, reviewed);
  if (!title) return null;
  return { title, approve: (update && describeDeploymentEnvironmentUpdateApprove(update, previewsOn)) || title };
}

/** A single-purpose update confirms with its short verb. The title already names the Environment. */
export function describeDeploymentEnvironmentUpdateApprove(
  approval: DeploymentEnvironmentUpdateApproval,
  previewsOn: boolean | null,
): string | null {
  if (approval.singlePurpose === 'recovery') return t('projects.deployments.review.approveChangeRecovery');
  if (approval.singlePurpose !== 'previews') return null;
  if (!approval.previewTemplate?.enabled) return t('projects.deployments.review.approvePreviewsOff');
  return previewsOn === true ? null : t('projects.deployments.review.approvePreviewsOn');
}

function PreviewRuntimeMachineNames(props: Readonly<{
  serverId: string | null;
  ids: readonly string[];
  children: (machineNames: string | null) => React.ReactNode;
}>) {
  return <NamedMachines serverId={props.serverId} ids={props.ids}>
    {names => props.children(joinList(props.ids.flatMap(id => names[id] ? [names[id]] : [])) || null)}
  </NamedMachines>;
}

/**
 * A preview Create's approval: the template by name, the pull request by number and the Machines its copy runs on.
 * The request's ids, request key and placement stay under Technical details.
 */
export const DeploymentPreviewCreateApprovalFacts = React.memo(function DeploymentPreviewCreateApprovalFacts(props: Readonly<{
  approval: DeploymentPreviewCreateApproval;
  serverId: string | null;
  /** The request's carried review: the Project and Environment names its host reviewed, when it has them. */
  preview?: unknown;
  testID: string;
  technicalRows?: ApprovalFieldsPresentation['rows'];
  card?: DeploymentFactsCard;
}>) {
  const { approval } = props;
  const record = useEnvironmentRecord(props.serverId, approval.templateEnvironmentId);
  const reviewed = React.useMemo(() => readDeploymentReviewedNames(props.preview), [props.preview]);
  const name = deploymentEnvironmentSubject(reviewed?.projectName, reviewed?.environmentName) ?? record.value?.content?.name ?? null;
  const machineIds = record.value?.targetLinks.find(row => row.targetLink.id === approval.runtimeTargetLinkId)
    ?.targetLink.machines ?? [];
  return <PreviewRuntimeMachineNames serverId={props.serverId} ids={machineIds}>
    {machine => {
      const facts = describeDeploymentPreviewCreateFields(approval, { name, machine }, reviewed);
      const presentation = { ...facts, rows: [...facts.rows, ...props.technicalRows ?? []] };
      return <ActionApprovalFieldsCard {...props.card} presentation={presentation} anatomy={props.card ? 'card' : 'page'} serverId={props.serverId}
        title={t('projects.deployments.review.updateWhatTitle')} testID={`${props.testID}.fields`} />;
    }}
  </PreviewRuntimeMachineNames>;
});

type EnvironmentNames = Readonly<Record<string, string>>;

/** On, off, or a change while previews stay on, against the Environment's saved previews (R20-D2). */
function describePreviewsChange(
  next: DeploymentEnvironmentUpdateApproval['previewTemplate'],
  current: Readonly<{ name: string | null; previewsOn?: boolean | null; previewMachine?: string | null }>,
): ApprovalFieldsPresentation['rows'] | null {
  if (next === undefined) return null;
  const environment = current.name ?? t('projects.deployments.review.previewsThisEnvironment');
  const title = t('projects.deployments.review.updatePreviews');
  // The decision already names the switch and its Environment, so the row says only where it lands (R22-D7).
  if (!next?.enabled) return field('environmentUpdate.previews', title, t('common.off'));
  if (current.previewsOn === true) return field('environmentUpdate.previews', title,
    t('projects.deployments.review.updatePreviewsChanged', { environment }));
  return field('environmentUpdate.previews', title, t('common.on'), {
    note: t('projects.deployments.review.updatePreviewsOnNote', { repository: next.repository.repository,
      machine: current.previewMachine ?? t('projects.deployments.aMachine') }) });
}

/** Names every Environment the update's variables read from, one read each, so the hook count stays fixed. */
function NamedEnvironments(props: Readonly<{
  serverId: string | null;
  ids: readonly string[];
  names?: EnvironmentNames;
  children: (names: EnvironmentNames) => React.ReactNode;
}>): React.ReactNode {
  const [id, ...rest] = props.ids;
  if (id === undefined) return props.children(props.names ?? {});
  return <NamedEnvironment {...props} id={id} rest={rest} />;
}

function NamedEnvironment(props: Readonly<{
  serverId: string | null;
  id: string;
  rest: readonly string[];
  names?: EnvironmentNames;
  children: (names: EnvironmentNames) => React.ReactNode;
}>) {
  const { name } = useEnvironmentName(props.serverId, props.id);
  const names = React.useMemo(() => (name ? { ...props.names, [props.id]: name } : props.names), [props.names, props.id, name]);
  return <NamedEnvironments serverId={props.serverId} ids={props.rest} names={names}>{props.children}</NamedEnvironments>;
}

/** The facts an Environment update changes, consequences first: what stops, then what each variable reads. */
export function describeDeploymentEnvironmentUpdateFields(
  approval: DeploymentEnvironmentUpdateApproval,
  current: Readonly<{ name: string | null; services: readonly string[] | null; previewsOn?: boolean | null; previewMachine?: string | null }>,
  environmentNames: EnvironmentNames,
): ApprovalFieldsPresentation {
  const previews = describePreviewsChange(approval.previewTemplate, current);
  const { definition } = approval;
  const nextServices = definition?.from === 'compose' ? definition.services : undefined;
  const nextServiceSet = nextServices && current.services ? new Set(nextServices) : null;
  const currentServiceSet = nextServices && current.services ? new Set(current.services) : null;
  const removed = nextServiceSet && current.services ? current.services.filter(service => !nextServiceSet.has(service)) : [];
  const added = currentServiceSet && nextServices ? nextServices.filter(service => !currentServiceSet.has(service)) : [];
  const set = (approval.bindings?.set ?? []).flatMap(binding => binding.purpose === 'variable' ? [binding] : []);
  const removedVariables = (approval.bindings?.remove ?? []).flatMap(binding => binding.purpose === 'variable' ? [binding] : []);
  const recovery = approval.migrationFailurePolicy;
  return { rows: [
    ...(approval.singlePurpose ? [] : field('environmentUpdate.environment', t('projects.deployments.review.environment'), current.name)),
    ...previews ?? [],
    ...(recovery === undefined ? [] : field('environmentUpdate.migrationRecovery', t('projects.deployments.settingsSections.migrationRecovery'),
      t(recovery === 'restoreBackupAndRollbackCode' ? 'projects.deployments.settingsSections.migrationRestore'
        : recovery === 'rollbackCodeOnly' ? 'projects.deployments.settingsSections.migrationCode'
          : 'projects.deployments.settingsSections.migrationAsk'),
      { note: recovery === 'ask' ? undefined : t(`projects.deployments.settingsSections.migrationRecoveryWarning.${recovery}`) })),
    ...field('environmentUpdate.removedServices', t('projects.deployments.review.updateRemovesServices'), removed.join(', '), {
      note: removed.length ? t('projects.deployments.review.updateRemovesServicesNote') : undefined }),
    ...field('environmentUpdate.addedServices', t('projects.deployments.review.updateAddsServices'), added.join(', ')),
    ...set.map((binding, index) => ({ kind: 'value' as const, path: `environmentUpdate.variables.${index}`, title: binding.name,
      value: deploymentBindingSourceTitle(binding, id => environmentNames[id] ?? null) })),
    ...removedVariables.map((binding, index) => ({ kind: 'value' as const, path: `environmentUpdate.removedVariables.${index}`,
      title: binding.name, value: t('projects.deployments.review.updateVariableRemoved') })),
    // The definition reads as one fact; its exact Compose text stays under Technical details.
    ...(definition?.from === 'compose' ? field('environmentUpdate.definition', t('projects.deployments.review.updateDefinition'),
      t('projects.deployments.review.updateDefinitionChanged')) : []),
    ...(definition?.from === 'image' ? field('environmentUpdate.image', t('managedMachines.config.image'), definition.image) : []),
    ...(definition?.from === 'repository' ? field('environmentUpdate.branch', t('projects.deployments.branch'), definition.ref) : []),
    ...(definition?.from === 'repository' || definition?.from === 'folder'
      ? field('environmentUpdate.composeFile', t('projects.deployments.composeFile'), definition.compose?.path) : []),
    ...(definition?.from === 'repository' && definition.railpack ? field('environmentUpdate.buildStrategy',
      t('projects.deployments.preparation.railpack.buildStrategy'), t('projects.deployments.preparation.railpack.automatic')) : []),
  ], unrepresentable: null };
}

/**
 * An Environment update's approval (a Move's cutover, a Connect change): what changes, in words, through the same
 * fields card a deploy review uses. The request's exact ids, Compose text and secret references stay one press away
 * under Technical details.
 */
export const DeploymentEnvironmentUpdateApprovalFacts = React.memo(function DeploymentEnvironmentUpdateApprovalFacts(props: Readonly<{
  approval: DeploymentEnvironmentUpdateApproval;
  serverId: string | null;
  /** The request's carried review: the Project and Environment names its host reviewed, when it has them. */
  preview?: unknown;
  testID: string;
  technicalRows?: ApprovalFieldsPresentation['rows'];
  card?: DeploymentFactsCard;
}>) {
  const { approval } = props;
  const record = useEnvironmentRecord(props.serverId, approval.environmentId);
  const content = record.value?.content;
  const reviewed = React.useMemo(() => readDeploymentReviewedNames(props.preview), [props.preview]);
  const name = deploymentEnvironmentSubject(reviewed?.projectName, reviewed?.environmentName) ?? content?.name ?? null;
  const services = content ? content.definition.kind === 'stored' ? content.definition.services : null : null;
  const previewsOn = content ? content.previewTemplate?.enabled === true : null;
  const previewLinkId = approval.previewTemplate?.runtimeTargetLinkId ?? null;
  const machineIds = previewLinkId === null ? []
    : record.value?.targetLinks.find(row => row.targetLink.id === previewLinkId)?.targetLink.machines ?? [];
  const referenced = React.useMemo(() => [...new Set((approval.bindings?.set ?? []).flatMap(binding =>
    binding.purpose === 'variable' && binding.source.kind === 'reference' ? [binding.source.environmentId] : []))], [approval.bindings]);
  return <NamedEnvironments serverId={props.serverId} ids={referenced}>
    {names => <PreviewRuntimeMachineNames serverId={props.serverId} ids={machineIds}>
      {previewMachine => <EnvironmentUpdateFields approval={approval} name={name} services={services} names={names}
        previewsOn={previewsOn} previewMachine={previewMachine}
        serverId={props.serverId} testID={props.testID} technicalRows={props.technicalRows} card={props.card} />}
    </PreviewRuntimeMachineNames>}
  </NamedEnvironments>;
});

const EnvironmentUpdateFields = React.memo(function EnvironmentUpdateFields(props: Readonly<{
  approval: DeploymentEnvironmentUpdateApproval;
  name: string | null;
  services: readonly string[] | null;
  previewsOn: boolean | null;
  previewMachine: string | null;
  names: EnvironmentNames;
  serverId: string | null;
  testID: string;
  technicalRows?: ApprovalFieldsPresentation['rows'];
  card?: DeploymentFactsCard;
}>) {
  const presentation = React.useMemo(() => {
    const facts = describeDeploymentEnvironmentUpdateFields(props.approval, { name: props.name, services: props.services,
      previewsOn: props.previewsOn, previewMachine: props.previewMachine }, props.names);
    return { ...facts, rows: [...facts.rows, ...props.technicalRows ?? []] };
  }, [props.approval, props.name, props.services, props.previewsOn, props.previewMachine, props.names, props.technicalRows]);
  return <ActionApprovalFieldsCard {...props.card} presentation={presentation} anatomy={props.card ? 'card' : 'page'} serverId={props.serverId}
    title={t('projects.deployments.review.updateWhatTitle')} testID={`${props.testID}.fields`} />;
});

/**
 * The decision an Environment update leads with, once its Environment has a name: a previews switch says what it does
 * to previews ("Turn on previews for field-guide-site Production"), anything else "Update Harbor QA". `subject` is
 * `deploymentEnvironmentSubject`'s reading; `previewsOn` is the Environment's saved switch, null until read.
 */
export function describeDeploymentEnvironmentUpdateDecision(
  approval: DeploymentEnvironmentUpdateApproval | null,
  subject: string | null,
  previewsOn: boolean | null = null,
): string | null {
  if (!approval || !subject) return null;
  if (approval.singlePurpose === 'recovery') return t('projects.deployments.review.decisionChangeRecovery', { environment: subject });
  if (approval.singlePurpose === 'previews') {
    if (!approval.previewTemplate?.enabled) return t('projects.deployments.review.updatePreviewsOff', { environment: subject });
    return previewsOn === true ? t('projects.deployments.review.decisionUpdatePreviews', { environment: subject })
      : t('projects.deployments.review.updatePreviewsOn', { environment: subject });
  }
  return t('projects.deployments.review.decisionUpdateEnvironment', { environment: subject });
}
