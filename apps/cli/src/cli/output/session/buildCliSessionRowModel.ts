import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { evaluateVendorResumeEligibility, isLinkedVendorResumeIdentityCurrent, resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import type { VendorResumeEligibility } from '@happier-dev/agents';
import { isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readSystemSessionMetadataFromMetadata } from '@happier-dev/protocol/sessions/control/contract';
import type { AccountSettings, AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { compareMachineHosts } from '@happier-dev/protocol/machines/host/normalizeMachineHost';

import { isOwnServedSession } from '@/api/session/refreshOwnSessionDataKey';
import type { StoredCredentials } from '@/persistence';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { currentCustodyOpensSessionKey, tryDecryptSessionPresentationMetadataView, type openSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';
import type { RawSessionListRow, RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { resolveEngineRuntimeContribution } from '@/agent/runtime/registry/engineRegistry/contributions';
import { resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveBackend';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { supportsConfiguredAcpSessionResume } from '@/session/runtime/resumeSupport';

/**
 * What the CLI shows for a Session whose metadata declares no Agent. An
 * unreadable identity is displayed as unknown rather than as the default Agent,
 * which would be indistinguishable from a Session that really runs it.
 */
export const UNKNOWN_CLI_SESSION_AGENT_LABEL = 'unknown';

type CliSessionResumeEligibility = VendorResumeEligibility | Readonly<{ eligible: false; reasonCode: 'encryption_material_unavailable' }>;

export type CliSessionRowModel = Readonly<{
  id: string;
  agentId: ReturnType<typeof resolveAgentIdFromSessionMetadata>;
  createdAt: number;
  updatedAt: number;
  active: boolean;
  activeAt: number;
  archivedAt: number | null;
  tag: string | null;
  title: string | null;
  path: string | null;
  machineId: string | null;
  host: string | null;
  isSystem: boolean;
  systemPurpose: string | null;
  vendorResume: CliSessionResumeEligibility;
  configuredAcpBackendId?: string;
  encryptionMode: 'plain' | 'e2ee';
}>;

type ResumeContributionRegistry = Pick<ResolvedContributionRegistry, 'agentDefinitionsById'>;

function resolveLinkedSessionCurrentAgent(
  agentId: string | null,
  contributionRegistry: ResumeContributionRegistry | null,
) {
  const contribution = agentId ? contributionRegistry?.agentDefinitionsById.get(agentId) : null;
  const identity = contribution?.identity;
  const sources = contribution?.richDefinition?.definition.surfaces?.externalSession?.sources;
  if (!identity || !sources || sources.length === 0) return null;
  return {
    identity,
    sourceKinds: sources.map((source) => source.sourceKind),
  };
}

function readOptionalNonEmptyString(record: Record<string, unknown>, key: string): string | null {
  const raw = record[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function resolveConfiguredAcpBackendId(metadata: Record<string, unknown>): string | null {
  return readAcpConfiguredBackendV1FromMetadata(metadata)?.backendId
    ?? readLegacyConfiguredAcpBackendId(metadata.flavor);
}

function normalizeVendorResumeSupportLevel(value: unknown): 'supported' | 'experimental' | 'unsupported' {
  return value === 'supported' || value === 'experimental' || value === 'unsupported'
    ? value
    : 'unsupported';
}

function isConfiguredBackendDisabledByAccountSettings(params: Readonly<{
  configuredBackendId: string | null;
  accountSettings: Record<string, unknown> | null;
}>): boolean {
  if (!params.configuredBackendId) return false;
  // The Account Settings catalog owns this map's key vocabulary: the parsed
  // projection this row model receives stores the canonical V2 target key, so
  // indexing it with a locally built legacy key would silently list a backend
  // the user disabled as resumable.
  return isBackendTargetDisabledByAccountSettings(
    params.accountSettings,
    { kind: 'configuredAcpBackend', backendId: params.configuredBackendId },
  );
}

function evaluatePluginVendorResumeEligibility(params: Readonly<{
  metadata: Record<string, unknown> | null;
  accountSettings: Record<string, unknown> | null;
  contributionRegistry: ResumeContributionRegistry | null;
}>): VendorResumeEligibility | null {
  const metadata = params.metadata;
  const contributionRegistry = params.contributionRegistry;
  if (!metadata || !contributionRegistry) return null;

  const configuredBackendId = resolveConfiguredAcpBackendId(metadata);
  const providerIdFromConfiguredBackend = configuredBackendId
    ? resolveEngineRuntimeContribution(contributionRegistry, configuredBackendId)?.agentId ?? null
    : null;
  const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata(metadata);
  const providerIdFromRuntimeDescriptor = typeof runtimeDescriptor?.agentId === 'string'
    ? runtimeDescriptor.agentId.trim() || null
    : null;
  const providerId = providerIdFromConfiguredBackend ?? providerIdFromRuntimeDescriptor;
  if (!providerId) return null;

  const providerContribution = contributionRegistry.agentDefinitionsById.get(providerId);
  if (!providerContribution || providerContribution.provenance !== 'external') return null;

  if (isConfiguredBackendDisabledByAccountSettings({ configuredBackendId, accountSettings: params.accountSettings })) {
    return { eligible: false, reasonCode: 'backend_disabled_by_account_settings' };
  }

  // A contributed Agent declares its native-resume support through the one
  // catalog-entry projection (`catalog.vendorResume`, else inferred from
  // `capabilities.sessions.open`). It has no second, definition-local resume
  // block: `PluginAgentContributionV2` is strict and declares no `session` key.
  const supportLevel = normalizeVendorResumeSupportLevel(
    providerContribution.catalogEntry?.vendorResumeSupport,
  );
  if (supportLevel === 'unsupported') {
    return { eligible: false, reasonCode: 'agent_unsupported' };
  }
  if (supportLevel === 'experimental') {
    return { eligible: false, reasonCode: 'experimental_disabled' };
  }

  // ONE owner decides what a Session's native resume id is, for a contributed
  // Agent exactly as for a bundled one. This row model used to re-derive it
  // from the runtime descriptor itself, which is how the CLI listing and the
  // daemon's spawn path came to disagree about whether a Session was resumable.
  const vendorResumeId = resolveVendorResumeIdFromSessionMetadata(providerId, metadata);
  if (!vendorResumeId) {
    return { eligible: false, reasonCode: 'vendor_resume_id_missing' };
  }
  if (!isLinkedVendorResumeIdentityCurrent({
    agentId: providerId,
    metadata,
    // No catalog-declared flat slot exists for a contributed Agent; the shared
    // owner reads the generic native-resume identity carrier instead.
    vendorResumeIdField: null,
    linkedSessionCurrentAgent: resolveLinkedSessionCurrentAgent(providerId, contributionRegistry),
  })) {
    return { eligible: false, reasonCode: 'linked_session_identity_unverified' };
  }
  return { eligible: true, vendorResumeId };
}

function readTitleFromMetadata(metadata: Record<string, unknown>): string | null {
  const summary = metadata.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return null;
  const summaryRecord = summary as Record<string, unknown>;
  const text = summaryRecord.text;
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveArchivedAtValue(raw: RawSessionListRow | RawSessionRecord): number | null {
  const archivedAt = raw.archivedAt;
  if (archivedAt === null) return null;
  if (typeof archivedAt !== 'number' || !Number.isFinite(archivedAt) || archivedAt < 0) return null;
  return archivedAt;
}

/** Its Agent's own conversation lies on that computer, which a sealed record can't even name, so only that computer can reopen it. */
export function runsOnAnotherComputer(row: Pick<CliSessionRowModel, 'machineId' | 'host'>,
  current: Readonly<{ currentMachineId: string | null; currentMachineHost: string | null }>): boolean {
  return row.machineId !== null && row.machineId !== current.currentMachineId
    && (current.currentMachineId !== null || row.host !== null)
    && !compareMachineHosts(row.host, current.currentMachineHost);
}

type CliSessionRowParams = Readonly<{
  rawSession: RawSessionListRow | RawSessionRecord;
  accountSettings?: AccountSettings | null;
  contributionRegistry?: ResumeContributionRegistry | null;
}> & (Readonly<{
  opened: Pick<Awaited<ReturnType<typeof openSessionForRead>>, 'presentation' | 'keyCustody'>;
}> | Readonly<{
  opened?: never;
  credentials: StoredCredentials;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  /** The recovery history this read already holds, for a Session written before a recovery-key replacement. */
  predecessorHistory?: RecoverySelectedResealHistory;
  /** The presentation metadata the caller already opened for this row (null when it could not be opened). */
  presentationMetadata?: Record<string, unknown> | null;
}>);

function openRowPresentation(params: CliSessionRowParams): Record<string, unknown> | null {
  const metadata = params.opened
    ? params.opened.presentation.metadata
    : params.presentationMetadata !== undefined
      ? params.presentationMetadata
      : tryDecryptSessionPresentationMetadataView({
          credentials: params.credentials,
          accountEncryptionMode: params.accountEncryptionMode,
          rawSession: params.rawSession,
          ...(params.predecessorHistory ? { predecessorHistory: params.predecessorHistory } : {}),
        });
  return asRecord(metadata);
}

/** One requester catalog read for the configured Sessions this invocation actually presents or reopens. */
export function createCliSessionResumeRowReader({ credentials, signal }: Readonly<{
  credentials: StoredCredentials;
  signal?: AbortSignal;
}>) {
  const { readAcpCatalog } = createRequesterAgentReads({
    credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(), signal, isCurrent: async () => !signal?.aborted,
  });
  let catalogRead: ReturnType<typeof readAcpCatalog> | undefined;
  return async (params: CliSessionRowParams): Promise<CliSessionRowModel> => {
    const metadata = openRowPresentation(params);
    const target = resolveAgentExecutionTargetFromSessionMetadata(metadata);
    const definitionId = target?.definitionId;
    if (!metadata || !target || !definitionId || !isCustomAcpAgentContributionIdentityV1(target.identity) || !isOwnServedSession(params.rawSession)) {
      return projectCliSessionRow(params, metadata);
    }

    const settings = params.accountSettings ?? null;
    const vendorResume = await (async (): Promise<VendorResumeEligibility> => {
      if (isConfiguredBackendDisabledByAccountSettings({ configuredBackendId: definitionId, accountSettings: settings })) {
        return { eligible: false, reasonCode: 'backend_disabled_by_account_settings' };
      }

      const catalog = await (catalogRead ??= readAcpCatalog());
      signal?.throwIfAborted();
      const backend = catalog.status === 'ready'
        ? resolveConfiguredAcpBackendFromAccountSettings(settings ?? {}, definitionId, catalog)
        : null;
      if (!supportsConfiguredAcpSessionResume(backend)) return { eligible: false, reasonCode: 'agent_unsupported' };

      const agentId = resolveAgentIdFromSessionMetadata(metadata);
      const vendorResumeId = agentId && resolveVendorResumeIdFromSessionMetadata(agentId, metadata);
      if (!agentId || !vendorResumeId) return { eligible: false, reasonCode: 'vendor_resume_id_missing' };
      if (!isLinkedVendorResumeIdentityCurrent({ agentId, metadata, vendorResumeIdField: null })) {
        return { eligible: false, reasonCode: 'linked_session_identity_unverified' };
      }
      return { eligible: true, vendorResumeId };
    })();
    return projectCliSessionRow(params, metadata, { definitionId, vendorResume });
  };
}

export function buildCliSessionRowModel(params: CliSessionRowParams): CliSessionRowModel {
  return projectCliSessionRow(params, openRowPresentation(params));
}

function projectCliSessionRow(
  params: CliSessionRowParams,
  metaRecord: Record<string, unknown> | null,
  configured?: Readonly<{ definitionId: string; vendorResume: VendorResumeEligibility }>,
): CliSessionRowModel {
  const raw = params.rawSession;
  const id = raw.id.trim();
  const createdAt = raw.createdAt;
  const updatedAt = raw.updatedAt;
  const active = raw.active;
  const activeAt = raw.activeAt;
  const archivedAt = resolveArchivedAtValue(raw);

  const agentPresentation = asRecord(metaRecord?.agentPresentation);
  const agentId = (agentPresentation
    ? readOptionalNonEmptyString(agentPresentation, 'agentId')
    : null) ?? resolveAgentIdFromSessionMetadata(metaRecord);

  const tag = metaRecord ? readOptionalNonEmptyString(metaRecord, 'tag') : null;
  const title = metaRecord ? readTitleFromMetadata(metaRecord) : null;
  const path = metaRecord ? readOptionalNonEmptyString(metaRecord, 'path') : null;
  const machineId = metaRecord ? readOptionalNonEmptyString(metaRecord, 'machineId') : null;
  const host = metaRecord ? readOptionalNonEmptyString(metaRecord, 'host') : null;

  const system = metaRecord ? readSystemSessionMetadataFromMetadata({ metadata: metaRecord }) : null;
  const isSystem = system !== null;
  const systemPurpose = system?.key ?? null;

  const accountSettingsRecord = asRecord(params.accountSettings) ?? null;
  const nativeResume: VendorResumeEligibility = configured?.vendorResume
    ?? evaluatePluginVendorResumeEligibility({
      metadata: metaRecord,
      accountSettings: accountSettingsRecord,
      contributionRegistry: params.contributionRegistry ?? null,
    })
    ?? (agentId
      ? evaluateVendorResumeEligibility({
        agentId,
        metadata: metaRecord,
        accountSettings: accountSettingsRecord,
        linkedSessionCurrentAgent: resolveLinkedSessionCurrentAgent(agentId, params.contributionRegistry ?? null),
      })
      : { eligible: false, reasonCode: 'agent_unsupported' });
  const encryptionMode: 'plain' | 'e2ee' = raw.encryptionMode === 'plain' ? 'plain' : 'e2ee';
  // A legacy null-DEK has no separate key to refresh. Only the owner can refresh a wrapped Session key.
  const needsPredecessorKey = nativeResume.eligible && (params.opened
    ? params.opened.keyCustody === 'predecessor'
    : !!params.predecessorHistory && encryptionMode === 'e2ee' && !currentCustodyOpensSessionKey(params.credentials, raw));
  const vendorResume: CliSessionResumeEligibility = needsPredecessorKey
    && (typeof raw.dataEncryptionKey !== 'string' || !isOwnServedSession(raw))
    ? { eligible: false, reasonCode: 'encryption_material_unavailable' } : nativeResume;

  return {
    id,
    agentId,
    createdAt,
    updatedAt,
    active,
    activeAt,
    archivedAt,
    tag,
    title,
    path,
    machineId,
    host,
    isSystem,
    systemPurpose,
    vendorResume,
    ...(configured ? { configuredAcpBackendId: configured.definitionId } : {}),
    encryptionMode,
  };
}
