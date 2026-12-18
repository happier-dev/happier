import { QualifiedConnectedAccountIdSchema, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import type { QualifiedConnectedAccountProfileV4 } from '../connect/qualifiedConnectedAccountsV4.js';
import { buildQualifiedPluginContributionKey } from './contributionKey.js';
import type { PluginContributionIdentityV1 } from './contributionIdentity.js';
import { readPluginSettingBoundValueV1 } from './contributions/settings.js';
import { ConnectedServiceProfileIdSchema } from '../connect/connectedServiceBindings.js';
import { isConnectedServiceCredentialHealthStatusUsable } from '../connect/connectedServiceSchemas.js';
import {
  readManagedServiceEndpointUrl,
  type ManagedServiceEndpointUrlRejection,
  type ManagedServiceEndpointUrlResult,
} from './managedServiceEndpointUrl.js';

/**
 * The single owner that turns declaration-owned external-session source
 * instances into concrete sources. Every host (daemon admission and the browse
 * surface) materializes through this function so a source a user can pick is
 * exactly a source the daemon admits.
 */

/**
 * Declaration shape this owner reads. It is intentionally structural so both a
 * parsed declaration and a manifest-authored one materialize identically; each
 * instance member is validated before use because projections carry data an
 * older or newer producer wrote.
 */
export type ExternalSessionSourceInstanceInput = Readonly<{
  kind: string;
  constants?: Readonly<Record<string, string | number | boolean | null>>;
  settingId?: string;
  byServerIdSettingId?: string;
  field?: string;
  normalization?: string;
  serviceId?: string;
  service?: QualifiedConnectedAccountRef['service'];
  authenticationModeId?: string;
  fields?: Readonly<{ serviceId: string; profileId: string }>;
}>;

export type ExternalSessionSourceDeclarationInput = Readonly<{
  sourceKind: string;
  instances?: readonly ExternalSessionSourceInstanceInput[];
  nativeImportFrom?: readonly Readonly<{ agent: PluginContributionIdentityV1; sourceKind: string }>[];
  nativeImportExcludedLinkData?: Readonly<{ key: string; value: string }>;
}>;

export type ExternalSessionNativeImportSourceSelection = Readonly<{
  agent: PluginContributionIdentityV1;
  sourceKind: string;
  declaration: ExternalSessionSourceDeclarationInput;
  linkData: Readonly<Record<string, unknown>>;
}>;

/** Target discovery and Machine admission consume the same declared pair and source format. */
export function findExternalSessionNativeImportDestination<Declaration extends ExternalSessionSourceDeclarationInput>(
  declarations: readonly Declaration[],
  source: ExternalSessionNativeImportSourceSelection,
): Declaration | undefined {
  const exclusion = source.declaration.nativeImportExcludedLinkData;
  if (exclusion && source.linkData[exclusion.key] === exclusion.value) return undefined;
  const agentKey = buildQualifiedPluginContributionKey(source.agent);
  return declarations.find(declaration => declaration.nativeImportFrom?.some(pair =>
    pair.sourceKind === source.sourceKind && buildQualifiedPluginContributionKey(pair.agent) === agentKey));
}

/** Account preference roots consumed by declaration-owned source instances. */
export function configuredExternalSessionSourceSettingsKeys(
  sources: readonly ExternalSessionSourceDeclarationInput[],
): readonly string[] {
  return [...new Set(sources.flatMap(source => (source.instances ?? []).flatMap(instance =>
    instance.kind === 'agentSetting' || instance.kind === 'agentSettingOverride'
      ? [instance.settingId, instance.byServerIdSettingId].filter((key): key is string => typeof key === 'string')
      : [])))];
}

export type ExternalSessionSourceConnectedServiceProfileView = Readonly<{
  profileId: string;
  status: string;
}>;

export type ExternalSessionSourceConnectedServiceView = Readonly<{
  serviceId: string;
  profiles: readonly ExternalSessionSourceConnectedServiceProfileView[];
}>;

type ExternalSessionSourceQualifiedAccount = Pick<QualifiedConnectedAccountProfileV4,
  'ref' | 'status' | 'authenticationModeId' | 'displayName' | 'providerIdentity'>;

export type ExternalSessionSourceInstanceOrigin =
  | Readonly<{ kind: 'default' }>
  | Readonly<{ kind: 'qualifiedConnectedAccount'; account: ExternalSessionSourceQualifiedAccount }>
  | Readonly<{ kind: 'connectedServiceProfile'; serviceId: string; profileId: string }>
  | Readonly<{ kind: 'agentSetting'; settingId: string; value: string }>;

export type MaterializedExternalSessionSourceInstance = Readonly<{
  sourceKind: string;
  source: Readonly<Record<string, unknown>>;
  origin: ExternalSessionSourceInstanceOrigin;
}>;

export type ExternalSessionSourceInstanceIssue =
  | Readonly<{
    code: 'malformed_connected_service_profile_id';
    serviceId: string;
  }>
  | Readonly<{
    /** A stored endpoint remains intact but cannot become an attach source. */
    code: 'invalid_agent_setting_endpoint';
    settingId: string;
    rejection: ManagedServiceEndpointUrlRejection;
  }>;

export type ExternalSessionSourceInstanceMaterialization = Readonly<{
  instances: readonly MaterializedExternalSessionSourceInstance[];
  issues: readonly ExternalSessionSourceInstanceIssue[];
}>;

const DEFAULT_INSTANCE_ORIGIN: ExternalSessionSourceInstanceOrigin = Object.freeze({ kind: 'default' });

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Readonly<Record<string, unknown>>;
}

/**
 * `httpOrigin` normalization admits a credential-free `http:`/`https:` URL the
 * user declared, on whichever host they run their server. Source routing keeps
 * its base path; query and fragment are discarded. Anything else yields `null`
 * so the caller materializes no source.
 *
 * The rule itself lives in `readManagedServiceEndpointUrl` so the value a user
 * can save here is exactly the value the daemon will attach to.
 */
function readExternalSessionSourceHttpOrigin(raw: unknown): ManagedServiceEndpointUrlResult {
  return readManagedServiceEndpointUrl(raw, {
    hostPolicy: 'userDeclaredAttach',
    // A saved setting may carry a path, query or fragment. Source routing keeps
    // the path and discards the rest, so they are not a reason to refuse it.
    allowSearch: true,
    allowHash: true,
  });
}

function originFromManagedEndpointUrl(
  read: Extract<ManagedServiceEndpointUrlResult, Readonly<{ ok: true }>>,
): string | null {
  try {
    const parsed = new URL(read.endpoint.baseUrl);
    return parsed.origin.endsWith('/') ? parsed.origin : `${parsed.origin}/`;
  } catch {
    return null;
  }
}

function baseUrlFromManagedEndpointUrl(
  read: Extract<ManagedServiceEndpointUrlResult, Readonly<{ ok: true }>>,
): string | null {
  try {
    const parsed = new URL(read.endpoint.baseUrl);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeExternalSessionSourceHttpOrigin(raw: unknown): string | null {
  const read = readExternalSessionSourceHttpOrigin(raw);
  if (!read.ok) return null;
  return originFromManagedEndpointUrl(read);
}

function readAgentSettingRawValue(params: Readonly<{
  instance: ExternalSessionSourceInstanceInput;
  settingId: string;
  agentSettings: unknown;
  activeServerId?: string | null;
  serverIdentityId?: string | null;
}>): unknown {
  const settings = readRecord(params.agentSettings);
  if (!settings) return undefined;
  const byServerIdSettingId = params.instance.byServerIdSettingId;
  if (!byServerIdSettingId) return settings[params.settingId];
  return readPluginSettingBoundValueV1({
    values: settings,
    field: {
      key: params.settingId,
      binding: { kind: 'perActiveServer', fallbackSettingId: params.settingId, byServerIdSettingId },
    },
    serverIdentityId: params.serverIdentityId?.trim() || null,
    legacyServerId: params.activeServerId?.trim() || null,
  });
}

export function materializeExternalSessionSourceInstances(params: Readonly<{
  declaration: ExternalSessionSourceDeclarationInput;
  connectedServices?: readonly ExternalSessionSourceConnectedServiceView[];
  qualifiedConnectedAccounts?: readonly ExternalSessionSourceQualifiedAccount[];
  agentSettings?: unknown;
  activeServerId?: string | null;
  serverIdentityId?: string | null;
}>): ExternalSessionSourceInstanceMaterialization {
  const sourceKind = params.declaration.sourceKind;
  const instances: MaterializedExternalSessionSourceInstance[] = [];
  const issues: ExternalSessionSourceInstanceIssue[] = [];
  let materializedDefaultOverride = false;

  for (const instance of params.declaration.instances ?? []) {
    if (instance.kind === 'default') {
      instances.push(Object.freeze({
        sourceKind,
        source: Object.freeze({ ...instance.constants, kind: sourceKind }),
        origin: DEFAULT_INSTANCE_ORIGIN,
      }));
      continue;
    }

    if (instance.kind === 'agentSetting' || instance.kind === 'agentSettingOverride') {
      const settingId = instance.settingId;
      const field = instance.field;
      if (
        typeof settingId !== 'string'
        || typeof field !== 'string'
        || (
          instance.normalization !== 'httpOrigin'
          && instance.normalization !== 'configuredPath'
        )
      ) continue;
      const rawValue = readAgentSettingRawValue({
        instance,
        settingId,
        agentSettings: params.agentSettings,
        activeServerId: params.activeServerId,
        serverIdentityId: params.serverIdentityId,
      });
      // An omitted/blank setting means the ordinary managed default is the
      // only configured source. It is not a rejected override.
      if (
        rawValue === undefined
        || rawValue === null
        || (typeof rawValue === 'string' && rawValue.trim() === '')
      ) continue;
      const configuredPath = instance.normalization === 'configuredPath'
        && typeof rawValue === 'string'
        ? rawValue.trim()
        : null;
      const normalized = instance.normalization === 'httpOrigin'
        ? readExternalSessionSourceHttpOrigin(rawValue)
        : null;
      if (instance.normalization === 'configuredPath' && !configuredPath) continue;
      if (normalized && !normalized.ok) {
        issues.push(Object.freeze({
          code: 'invalid_agent_setting_endpoint' as const,
          settingId,
          rejection: normalized.rejection,
        }));
        continue;
      }
      const value = configuredPath ?? (
        normalized?.ok === true ? baseUrlFromManagedEndpointUrl(normalized) : null
      );
      if (value === null) {
        // `readManagedServiceEndpointUrl` has already admitted the URL; this
        // defensive branch keeps a malformed projection inert without
        // replacing the valid default source.
        issues.push(Object.freeze({
          code: 'invalid_agent_setting_endpoint' as const,
          settingId,
          rejection: 'malformed' as const,
        }));
        continue;
      }
      instances.push(Object.freeze({
        sourceKind,
        source: Object.freeze({
          ...instance.constants,
          kind: sourceKind,
          [field]: value,
        }),
        origin: Object.freeze({
          kind: 'agentSetting' as const,
          settingId,
          value,
        }),
      }));
      if (instance.kind === 'agentSettingOverride') {
        materializedDefaultOverride = true;
      }
      continue;
    }

    if (instance.kind === 'qualifiedConnectedAccounts') {
      const { field, service, authenticationModeId } = instance;
      if (typeof field !== 'string' || !service || typeof authenticationModeId !== 'string') continue;
      const serviceKey = buildQualifiedPluginContributionKey(service);
      for (const account of params.qualifiedConnectedAccounts ?? []) {
        if (!isConnectedServiceCredentialHealthStatusUsable(account.status) || account.authenticationModeId !== authenticationModeId
          || buildQualifiedPluginContributionKey(account.ref.service) !== serviceKey) continue;
        const id = QualifiedConnectedAccountIdSchema.safeParse(account.ref.accountId);
        if (!id.success) continue;
        instances.push(Object.freeze({
          sourceKind,
          source: Object.freeze({ ...instance.constants, kind: sourceKind, [field]: id.data }),
          origin: Object.freeze({ kind: 'qualifiedConnectedAccount' as const, account }),
        }));
      }
      continue;
    }

    const identityFields = instance.fields;
    if (
      instance.kind !== 'connectedServiceProfiles'
      || typeof instance.serviceId !== 'string'
      || !identityFields
    ) continue;
    const serviceId = instance.serviceId;
    const service = params.connectedServices?.find(
      (candidate) => candidate.serviceId === serviceId,
    );
    if (!service) continue;
    for (const profile of service.profiles) {
      const profileId = ConnectedServiceProfileIdSchema.safeParse(profile.profileId);
      if (!profileId.success) {
        issues.push(Object.freeze({
          code: 'malformed_connected_service_profile_id' as const,
          serviceId,
        }));
        continue;
      }
      if (profile.status !== 'connected') continue;
      instances.push(Object.freeze({
        sourceKind,
        source: Object.freeze({
          ...instance.constants,
          kind: sourceKind,
          [identityFields.serviceId]: serviceId,
          [identityFields.profileId]: profileId.data,
        }),
        origin: Object.freeze({
          kind: 'connectedServiceProfile' as const,
          serviceId,
          profileId: profileId.data,
        }),
      }));
    }
  }

  const effectiveInstances = materializedDefaultOverride
    ? instances.filter((instance) => instance.origin.kind !== 'default')
    : instances;

  return Object.freeze({
    instances: Object.freeze(effectiveInstances),
    issues: Object.freeze(issues),
  });
}
