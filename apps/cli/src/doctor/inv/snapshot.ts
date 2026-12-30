import { configuration } from '@/configuration';
import { isLoopbackServerHost } from '@/server/serverUrlClassification';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { DoctorRepairReport } from '@/diagnostics/doctorRepair/types';

import { DoctorSnapshotSchema, sanitizeDoctorSnapshotUrls, type DoctorSnapshot as ProtocolDoctorSnapshot } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { normalizePublicReleaseRingLabel, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import type { DoctorRuntimeInventory } from './runtime';

export type DoctorSnapshot = ProtocolDoctorSnapshot;
type HappierInstallations = NonNullable<NonNullable<DoctorSnapshot['installations']>['happier']>;
type HappierServices = NonNullable<NonNullable<DoctorSnapshot['services']>['happier']>;
type HappierWarnings = NonNullable<DoctorSnapshot['warnings']>;
type ProjectReleaseChannel = (raw: string | null | undefined) => PublicReleaseRingLabel | null;

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean))).sort();
}

function buildRepairSummaryFromReport(report: DoctorRepairReport): NonNullable<DoctorSnapshot['repairSummary']> {
  const counts = {
    total: report.findings.length,
    info: report.findings.filter((finding) => finding.severity === 'info').length,
    warning: report.findings.filter((finding) => finding.severity === 'warning').length,
    error: 0,
    actionable: report.findings.filter((finding) => 'actions' in finding && Array.isArray(finding.actions) && finding.actions.length > 0).length,
  };
  return {
    schemaVersion: 2,
    status: counts.error > 0 || counts.warning > 0 ? 'needs_attention' : 'ok',
    findingCounts: counts,
    findingKinds: report.findings.map((finding) => finding.kind),
  };
}

function buildFallbackRepairSummary(warnings: ReadonlyArray<HappierWarnings[number]>): NonNullable<DoctorSnapshot['repairSummary']> {
  const counts = {
    total: warnings.length,
    info: warnings.filter((warning) => warning.severity === 'info').length,
    warning: warnings.filter((warning) => warning.severity === 'warning').length,
    error: warnings.filter((warning) => warning.severity === 'error').length,
    actionable: warnings.filter((warning) => warning.repairCommands.length > 0).length,
  };
  return {
    schemaVersion: 1,
    status: counts.error > 0 || counts.warning > 0 ? 'needs_attention' : 'ok',
    findingCounts: counts,
    findingKinds: warnings.map((warning) => warning.code),
  };
}

function buildAutomaticStartupSummaryFromReport(report: DoctorRepairReport, projectChannel: ProjectReleaseChannel): NonNullable<DoctorSnapshot['automaticStartup']> {
  const entries = report.automaticStartup.map((entry) => ({
    id: entry.name,
    label: entry.name,
    releaseChannel: projectChannel(entry.releaseChannel),
    targetMode: entry.targetMode,
    scope: entry.mode ?? 'user',
    installed: true,
    running: entry.running,
    definitionPath: entry.path,
    relayUrl: entry.relayUrl,
  }));
  return {
    entries,
    defaultFollowingCount: entries.filter((entry) => entry.targetMode === 'default-following').length,
    pinnedCount: entries.filter((entry) => entry.targetMode === 'pinned').length,
  };
}

function buildFallbackAutomaticStartupSummary(services: HappierServices, projectChannel: ProjectReleaseChannel): NonNullable<DoctorSnapshot['automaticStartup']> {
  const entries = services.services
    .filter((service) => service.serviceType === 'daemon')
    .map((service) => ({
      id: service.id,
      label: service.label,
      releaseChannel: projectChannel(service.ring),
      targetMode: service.targetMode,
      scope: service.scope,
      installed: service.installed,
      running: service.running,
      definitionPath: service.definitionPath,
      relayUrl: service.publicServerUrl ?? service.serverUrl ?? null,
    }));
  return {
    entries,
    defaultFollowingCount: entries.filter((entry) => entry.targetMode === 'default-following').length,
    pinnedCount: entries.filter((entry) => entry.targetMode === 'pinned').length,
  };
}

function buildLocalRelayInventoryFromReport(report: DoctorRepairReport, projectChannel: ProjectReleaseChannel): NonNullable<DoctorSnapshot['localRelays']> {
  return {
    relays: report.localRelays.flatMap((relay) => {
      const releaseChannel = projectChannel(relay.releaseChannel);
      if (!releaseChannel) return [];
      return [{
        id: `${releaseChannel}:${relay.mode}`,
        releaseChannel,
        relayUrl: relay.relayUrl,
        version: relay.version ?? null,
        installed: true,
        running: relay.serviceActive,
        healthy: relay.healthy,
        serviceEnabled: relay.serviceEnabled,
        port: relay.port,
        installRoot: relay.installRoot,
      }];
    }),
  };
}

function buildActiveStackSummary(params: Readonly<{
  projectChannel: ProjectReleaseChannel;
  activeServerId: string;
  serverUrl: string;
  localServerUrl: string | null;
  publicServerUrl: string;
  daemonStatus: DoctorSnapshot['daemonStatus'] | undefined;
  installations: HappierInstallations;
  report: DoctorRepairReport | null;
}>): NonNullable<DoctorSnapshot['activeStack']> {
  const daemonServer = params.daemonStatus?.server;
  const resolvedServerUrl = daemonServer?.serverUrl ?? params.serverUrl;
  const localServerUrl = daemonServer ? daemonServer.localServerUrl : params.localServerUrl;
  const resolvedPublicServerUrl = daemonServer?.publicServerUrl ?? params.publicServerUrl;
  const resolvedActiveServerId = daemonServer?.activeServerId ?? params.activeServerId;
  return {
    activeServerId: resolvedActiveServerId,
    releaseChannel: params.projectChannel(params.report?.currentCli.releaseChannel ?? params.installations.activeInvocation?.ring),
    relayUrl: resolvedServerUrl,
    publicRelayUrl: resolvedPublicServerUrl,
    localRelayUrl: localServerUrl ?? (isLoopbackServerHost(resolvedServerUrl) ? resolvedServerUrl : null),
    source: params.report ? 'doctor-repair-report' : daemonServer ? 'daemon-status' : 'configuration',
  };
}

function buildServiceHealth(params: Readonly<{
  projectChannel: ProjectReleaseChannel;
  daemonStatus: DoctorSnapshot['daemonStatus'] | undefined;
  report: DoctorRepairReport | null;
}>): NonNullable<DoctorSnapshot['serviceHealth']> {
  const activeEntry = params.report?.automaticStartup.find((entry) => entry.running === true)
    ?? params.report?.automaticStartup[0]
    ?? null;
  if (activeEntry) {
    return {
      backgroundService: {
        installed: true,
        running: activeEntry.running === true,
        healthy: activeEntry.running === true,
        serviceLabel: activeEntry.name,
        releaseChannel: params.projectChannel(activeEntry.releaseChannel),
        relayUrl: activeEntry.relayUrl ?? null,
      },
    };
  }

  const service = params.daemonStatus?.service;
  const daemon = params.daemonStatus?.daemon;
  const auth = params.daemonStatus?.auth;
  const server = params.daemonStatus?.server;
  if (!service) {
    return {};
  }
  return {
    backgroundService: {
      installed: service.installed,
      running: service.running,
      healthy: service.installed && service.running && auth?.needsAuth !== true,
      serviceLabel: daemon?.serviceLabel ?? null,
      releaseChannel: params.projectChannel(daemon?.startedWithPublicReleaseChannel),
      relayUrl: server?.publicServerUrl ?? server?.serverUrl ?? null,
    },
  };
}

export function buildDoctorSnapshotFromInventory(params: Readonly<{
  inventory: DoctorRuntimeInventory;
  doctorRepairReport?: DoctorRepairReport | null;
  audience?: 'terminal';
}>): DoctorSnapshot {
  const doctorRepairReport = params.doctorRepairReport ?? null;
  const projectChannel: ProjectReleaseChannel = (raw) => {
    const label = normalizePublicReleaseRingLabel(raw);
    // v0.2 readers reject the whole JSON snapshot for unknown channel labels.
    return label && (params.audience === 'terminal' || label !== 'alpha') ? label : null;
  };
  const { credentials, installations, localRelays, services, settings, warnings } = params.inventory;
  const recordedStatus = params.inventory.daemonStatus;
  const daemonStatus: DoctorSnapshot['daemonStatus'] = recordedStatus && {
    ...recordedStatus,
    daemon: {
      ...recordedStatus.daemon,
      startedWithPublicReleaseChannel: projectChannel(recordedStatus.daemon.startedWithPublicReleaseChannel),
    },
  };

  const token = credentials?.token ?? '';
  const accountId = token ? readAccountIdFromToken(token) : null;

  const knownAccountIds: string[] = [];
  const cursorMapByServer = params.inventory.accountChangesCursors ?? {};
  for (const byAccountId of Object.values(cursorMapByServer)) {
    if (!byAccountId || typeof byAccountId !== 'object') continue;
    for (const knownAccountId of Object.keys(byAccountId)) {
      const normalized = String(knownAccountId ?? '').trim();
      if (normalized) knownAccountIds.push(normalized);
    }
  }
  if (accountId) knownAccountIds.push(accountId);

  const servers = Object.values(settings.servers ?? {})
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: String(entry.id ?? '').trim(),
      name: String(entry.name ?? '').trim(),
      serverUrl: String(entry.serverUrl ?? '').trim(),
      webappUrl: String(entry.webappUrl ?? '').trim(),
      createdAt: Number(entry.createdAt ?? 0) || 0,
      updatedAt: Number(entry.updatedAt ?? 0) || 0,
      lastUsedAt: params.inventory.serverProfileObservations?.[entry.id] ?? 0,
    }))
    .filter((entry) => entry.id && entry.name && entry.serverUrl && entry.webappUrl)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));

  const candidate: DoctorSnapshot = {
    capturedAt: new Date().toISOString(),
    server: {
      activeServerId: configuration.activeServerId,
      serverUrl: configuration.serverUrl,
      publicServerUrl: configuration.publicServerUrl,
      webappUrl: configuration.webappUrl,
    },
    accountId,
    settings: {
      activeServerId: settings.activeServerId ? String(settings.activeServerId).trim() : null,
      servers,
      knownAccountIds: uniqueSorted(knownAccountIds),
    },
    installations: {
      happier: {
        ...installations,
        activeInvocation: installations.activeInvocation && {
          ...installations.activeInvocation,
          ring: projectChannel(installations.activeInvocation.ring),
        },
        installations: installations.installations.map((entry) => ({ ...entry, ring: projectChannel(entry.ring) })),
      },
    },
    services: {
      happier: { services: services.services.map((entry) => ({ ...entry, ring: projectChannel(entry.ring) })) },
    },
    repairSummary: doctorRepairReport ? buildRepairSummaryFromReport(doctorRepairReport) : buildFallbackRepairSummary(warnings),
    localRelays: doctorRepairReport ? buildLocalRelayInventoryFromReport(doctorRepairReport, projectChannel) : {
      relays: localRelays.relays.flatMap((relay) => {
        const releaseChannel = projectChannel(relay.releaseChannel);
        return releaseChannel ? [{ ...relay, releaseChannel }] : [];
      }),
    },
    automaticStartup: doctorRepairReport ? buildAutomaticStartupSummaryFromReport(doctorRepairReport, projectChannel) : buildFallbackAutomaticStartupSummary(services, projectChannel),
    activeStack: buildActiveStackSummary({
      projectChannel,
      activeServerId: configuration.activeServerId,
      serverUrl: configuration.serverUrl,
      localServerUrl: configuration.apiServerUrl !== configuration.serverUrl ? configuration.apiServerUrl : null,
      publicServerUrl: configuration.publicServerUrl,
      daemonStatus,
      installations,
      report: doctorRepairReport,
    }),
    serviceHealth: buildServiceHealth({ projectChannel, daemonStatus, report: doctorRepairReport }),
    warnings: [...warnings],
    ...(daemonStatus ? { daemonStatus } : {}),
    ...(params.inventory.resourceVitals ? { resourceVitals: params.inventory.resourceVitals } : {}),
  };

  const parsed = DoctorSnapshotSchema.safeParse(candidate);
  if (!parsed.success) {
    return sanitizeDoctorSnapshotUrls({
      capturedAt: candidate.capturedAt,
      server: candidate.server,
      accountId: candidate.accountId,
      settings: {
        activeServerId: candidate.settings.activeServerId,
        servers: [],
        knownAccountIds: candidate.settings.knownAccountIds,
      },
      installations: candidate.installations,
      services: candidate.services,
      repairSummary: candidate.repairSummary,
      localRelays: candidate.localRelays,
      automaticStartup: candidate.automaticStartup,
      activeStack: candidate.activeStack,
      serviceHealth: candidate.serviceHealth,
      warnings: candidate.warnings,
      ...(candidate.daemonStatus ? { daemonStatus: candidate.daemonStatus } : {}),
      ...(candidate.resourceVitals ? { resourceVitals: candidate.resourceVitals } : {}),
    });
  }

  return sanitizeDoctorSnapshotUrls(parsed.data);
}
