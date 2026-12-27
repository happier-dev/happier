import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { FEATURE_ID_ENUM } from '../features/featureIds.js';
import { IrohEndpointDescriptorV1Schema } from '../connectivity/iroh/endpointDescriptorV1.js';
import {
  BuildDefaultProfileAccountServiceFieldSchema,
  BuildDefaultProfileHomeFieldSchema,
  BuildDefaultProfilePersonalHomeFieldSchema,
} from './buildDefaultProfile.js';
import { createServerAddressComparableKey, readExplicitServerTlsOrigin } from '../server/urls/serverUrlComparableKey.js';
import { ManagedSessionDefaultsV1Schema } from '../teams/managedSessionDefaultsV1.js';
import { AgentIdV1Schema } from '../agents/agentIdV1.js';
import { assertNonEscalatingPermissionMode } from '../actions/permissionPrivilege.js';
import type { AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import { SESSION_PERMISSION_MODES } from '../sessions/metadata/sessionPermissionModes.js';
import { AuthProviderIdSchema, normalizeAuthMethodId } from '../auth/providers.js';
import { normalizeAccountServiceEndpoint } from '../auth/accountServiceEndpoint.js';
import { normalizeMarketplaceSourceUrlV1 } from '../marketplace/catalogWebUrlV1.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

const OrganizationPolicyAccountServiceSchema = lazyZodSchema(() => z.strictObject({
  ...BuildDefaultProfileAccountServiceFieldSchema.shape,
  locked: z.boolean(),
}));
const OrganizationPolicyHomeSchema = lazyZodSchema(() => z.strictObject({
  url: BuildDefaultProfileHomeFieldSchema.shape.url,
  locked: z.boolean(),
}));

export const OrganizationPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  schemaVersion: z.literal(1),
  organization: z.string().check(z.trim(), z.minLength(1)),
  supportUrl: z.optional(z.url().check(z.refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
    } catch { return false; }
  }))),
  features: z.optional(z.strictObject({ deny: z.array(z.enum(FEATURE_ID_ENUM)) })),
  accountService: z.optional(OrganizationPolicyAccountServiceSchema),
  home: z.optional(OrganizationPolicyHomeSchema),
  personalHome: z.optional(z.strictObject({
    ...BuildDefaultProfilePersonalHomeFieldSchema.shape,
    locked: z.boolean(),
  })),
  relays: z.optional(z.strictObject({
    policy: z.enum(['automatic', 'disabled']),
    urls: IrohEndpointDescriptorV1Schema.shape.relayUrls,
  }).check(z.refine((value) => value.policy !== 'disabled' || !value.urls?.length, { path: ['urls'] }))),
}));

export type OrganizationPolicyV1 = Readonly<z.infer<typeof OrganizationPolicyV1Schema>>;
const OrganizationPolicySessionDefaultsSchema = lazyZodSchema(() => z.strictObject({
  values: ManagedSessionDefaultsV1Schema,
  locked: z.boolean(),
}));
export const OrganizationPolicyV2Schema = lazyZodSchema(() => z.strictObject({
  ...OrganizationPolicyV1Schema.shape,
  schemaVersion: z.literal(2),
  sessionDefaults: OrganizationPolicySessionDefaultsSchema,
}));
export type OrganizationPolicyV2 = Readonly<z.infer<typeof OrganizationPolicyV2Schema>>;
export const OrganizationPolicyLimitsV3Schema = lazyZodSchema(() => z.strictObject({
  allowedAgents: z.optional(z.array(AgentIdV1Schema)),
  permissionCeiling: z.optional(z.enum(SESSION_PERMISSION_MODES)),
}));
export type OrganizationPolicyLimitsV3 = Readonly<z.infer<typeof OrganizationPolicyLimitsV3Schema>>;

function enforcePolicyPermissionCeiling() {
  return z.superRefine<{
    sessionDefaults?: z.infer<typeof OrganizationPolicySessionDefaultsSchema>;
    limits?: OrganizationPolicyLimitsV3;
  }>(({ sessionDefaults, limits }, ctx) => {
    const ceiling = limits?.permissionCeiling;
    if (!sessionDefaults?.locked || ceiling === undefined) return;
    const defaults = Object.values(sessionDefaults.values.permissionModeByAgentTargetKey ?? {});
    if (defaults.some(requestedMode => !assertNonEscalatingPermissionMode({ requestedMode, callerMode: ceiling }).ok)) {
      ctx.addIssue({ code: 'custom', path: ['sessionDefaults', 'values', 'permissionModeByAgentTargetKey'], message: 'A locked permission default exceeds the ceiling' });
    }
  });
}

export const OrganizationPolicyV3Schema = lazyZodSchema(() => z.strictObject({
  ...OrganizationPolicyV1Schema.shape,
  schemaVersion: z.literal(3),
  sessionDefaults: z.optional(OrganizationPolicySessionDefaultsSchema),
  limits: z.optional(OrganizationPolicyLimitsV3Schema),
}).check(enforcePolicyPermissionCeiling()));
export type OrganizationPolicyV3 = Readonly<z.infer<typeof OrganizationPolicyV3Schema>>;

export const OrganizationPolicySignInMethodSchema = lazyZodSchema(() => AuthProviderIdSchema.check(
  z.refine(value => normalizeAuthMethodId(value).length > 0),
));
export const OrganizationPolicyClientCertificateSelectorSchema = lazyZodSchema(() => z.strictObject({
  reference: z.string().check(z.refine(value => value.trim().length > 0 && !/[\r\n]/u.test(value))),
  locked: z.boolean(),
}));
type ManagedClientCertificateSelector = z.infer<typeof OrganizationPolicyClientCertificateSelectorSchema>;

function managedEndpointFields() {
  return {
    signInMethod: z.optional(OrganizationPolicySignInMethodSchema),
    clientCertificate: z.optional(OrganizationPolicyClientCertificateSelectorSchema),
  };
}

function requireManagedCertificateHttps() {
  return z.refine<{ url: string; clientCertificate?: ManagedClientCertificateSelector }>(
    ({ url, clientCertificate }) => !clientCertificate || readExplicitServerTlsOrigin(url) !== null,
    { path: ['clientCertificate'] },
  );
}

const OrganizationPolicyPluginIdsSchema = lazyZodSchema(() => z.array(asProtocolZod(PluginIdSchema)));
export const OrganizationPolicyPluginsSchema = lazyZodSchema(() => z.strictObject({
  /** A plugin catalogue the Store lists by itself. Every listing neither required nor blocked is optional. */
  catalog: z.optional(z.strictObject({
    url: z.string().check(z.refine(value => {
      try { normalizeMarketplaceSourceUrlV1(value); return true; }
      catch { return false; }
    })),
    title: z.optional(z.string().check(z.trim(), z.minLength(1))),
  })),
  required: z.optional(OrganizationPolicyPluginIdsSchema),
  blocked: z.optional(OrganizationPolicyPluginIdsSchema),
}).check(z.refine(({ required, blocked }) => !blocked?.some(id => required?.includes(id)), { path: ['blocked'] })));

export const OrganizationPolicyV4Schema = lazyZodSchema(() => z.strictObject({
  ...OrganizationPolicyV3Schema.shape,
  schemaVersion: z.literal(4),
  home: z.optional(z.strictObject({
    ...OrganizationPolicyHomeSchema.shape,
    ...managedEndpointFields(),
    /** Where a person who signs in here is led. The Home alone admits them to the Team. */
    team: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }).check(requireManagedCertificateHttps())),
  accountService: z.optional(z.strictObject({
    ...OrganizationPolicyAccountServiceSchema.shape,
    ...managedEndpointFields(),
  }).check(requireManagedCertificateHttps())),
  plugins: z.optional(OrganizationPolicyPluginsSchema),
}).check(enforcePolicyPermissionCeiling()));

const organizationPolicySchemaVersions = [
  OrganizationPolicyV1Schema, OrganizationPolicyV2Schema, OrganizationPolicyV3Schema, OrganizationPolicyV4Schema,
] as const;
const OrganizationPolicySchema = lazyZodSchema(() => z.discriminatedUnion('schemaVersion', organizationPolicySchemaVersions));
export const OrganizationPolicyVersionSchema = lazyZodSchema(() => z.union(
  organizationPolicySchemaVersions.map(policy => policy.shape.schemaVersion),
));
export type OrganizationPolicy = Readonly<z.infer<typeof OrganizationPolicySchema>>;
const mobileManagedPolicySources = ['android_managed', 'ios_managed'] as const;
export const OrganizationPolicySourceSchema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['file', 'macos_managed', ...mobileManagedPolicySources]),
  shadowedFile: z.boolean(),
}));
export type OrganizationPolicySource = Readonly<z.infer<typeof OrganizationPolicySourceSchema>>;
export type OrganizationPolicyReadError = Readonly<{ path: string; code: string }>;
/** Disclosure uses schema paths only. Local operator diagnostics can keep native paths. */
export function projectOrganizationPolicyDiagnostic({ path, code }: OrganizationPolicyReadError): Readonly<{ path: string; issueCode: string }> {
  return { path: /[\\/]/u.test(path) ? '$' : path, issueCode: code };
}
export type OrganizationPolicyLoadResult =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'loaded'; policy: OrganizationPolicy; source?: OrganizationPolicySource }>
  | Readonly<{ status: 'invalid'; error: OrganizationPolicyReadError; source?: OrganizationPolicySource }>;
export type OrganizationPolicySourceContent<Raw extends string | Uint8Array | readonly number[] = string | Uint8Array | readonly number[]> =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'present'; raw: Raw; path?: string }>
  | Readonly<{ status: 'unreadable'; path: string }>
  | Readonly<{ status: 'path_unavailable' }>
  | Readonly<{ status: 'invalid'; error: OrganizationPolicyReadError }>;
export const ORGANIZATION_POLICY_FIELDS = ['accountService', 'home', 'personalHome'] as const;
export const ORGANIZATION_POLICY_LOCKED_FIELDS = [...ORGANIZATION_POLICY_FIELDS, 'sessionDefaults'] as const;
export type OrganizationPolicyField = typeof ORGANIZATION_POLICY_FIELDS[number];
export type OrganizationPolicyLockedField = typeof ORGANIZATION_POLICY_LOCKED_FIELDS[number];
export type OrganizationPolicyLock = Readonly<{ organization: string; supportUrl?: string }>;

export const MACOS_ORGANIZATION_POLICY_DOMAIN = 'dev.happier.app';
export const MACOS_ORGANIZATION_POLICY_KEY = 'OrganizationPolicy';

export function decodeOrganizationPolicySource(content: OrganizationPolicySourceContent): OrganizationPolicyLoadResult {
  if (content.status === 'unreadable') return { status: 'invalid', error: { path: content.path, code: 'file_unreadable' } };
  if (content.status === 'path_unavailable') return { status: 'invalid', error: { path: '$', code: 'path_unavailable' } };
  if (content.status !== 'present') return content;
  if (typeof content.raw === 'string') return parseOrganizationPolicyV1(content.raw);
  let raw: string;
  try {
    const bytes = content.raw instanceof Uint8Array ? content.raw : Uint8Array.from(content.raw);
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  catch { return { status: 'invalid', error: { path: content.path ?? '$', code: 'invalid_utf8' } }; }
  return parseOrganizationPolicyV1(raw);
}

/** Native adapters supply observations. This policy owner selects and decodes the effective source. */
export function resolveInstalledOrganizationPolicy(params: Readonly<{
  file: OrganizationPolicySourceContent;
  macosManaged?: OrganizationPolicySourceContent;
  mobileManaged?: Readonly<{
    kind: typeof mobileManagedPolicySources[number];
    content: OrganizationPolicySourceContent;
  }>;
}>): OrganizationPolicyLoadResult {
  if (params.mobileManaged) {
    const { kind, content } = params.mobileManaged;
    const result = decodeOrganizationPolicySource(content);
    return result.status === 'absent' ? result : { ...result, source: { kind, shadowedFile: false } };
  }
  if (params.macosManaged && params.macosManaged.status !== 'absent') {
    const result = decodeOrganizationPolicySource(params.macosManaged);
    if (result.status === 'absent') return result;
    return { ...result, source: { kind: 'macos_managed', shadowedFile: params.file.status !== 'absent' } };
  }
  const result = decodeOrganizationPolicySource(params.file);
  return result.status === 'absent' || params.file.status === 'path_unavailable'
    ? result : { ...result, source: { kind: 'file', shadowedFile: false } };
}

/** Diagnostics contain schema locations and codes, never input values or Zod messages. */
export function parseOrganizationPolicyV1(raw: string): OrganizationPolicyLoadResult {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { return { status: 'invalid', error: { path: '$', code: 'invalid_json' } }; }
  const parsed = OrganizationPolicySchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Session defaults include arbitrary record keys supplied by the draft.
    const path = issue.path[0] === 'sessionDefaults' && issue.path[1] === 'values'
      ? issue.path.slice(0, 3) : issue.path;
    return { status: 'invalid', error: { path: path.join('.') || '$', code: issue.code } };
  }
  return { status: 'loaded', policy: parsed.data };
}

/** Policy selects for the requested purpose and exact TLS origin, independent of the request path. */
export function getOrganizationPolicyClientCertificateSelector(
  result: OrganizationPolicyLoadResult,
  scope: 'home' | 'accountService',
  address: string,
): Readonly<ManagedClientCertificateSelector> | undefined {
  if (result.status !== 'loaded' || result.policy.schemaVersion !== 4) return undefined;
  const entry = result.policy[scope];
  if (!entry?.clientCertificate) return undefined;
  const origin = readExplicitServerTlsOrigin(address, true);
  return origin && readExplicitServerTlsOrigin(entry.url) === origin ? entry.clientCertificate : undefined;
}

function organizationPolicyLock({ organization, supportUrl }: OrganizationPolicy): OrganizationPolicyLock {
  return { organization, ...(supportUrl ? { supportUrl } : {}) };
}

export function getOrganizationPolicyLock(result: OrganizationPolicyLoadResult, field: OrganizationPolicyField): OrganizationPolicyLock | null {
  if (result.status !== 'loaded' || result.policy[field]?.locked !== true) return null;
  return organizationPolicyLock(result.policy);
}

export type OrganizationPolicyPlugins = Readonly<z.infer<typeof OrganizationPolicyPluginsSchema>>;
export function getOrganizationPolicyPlugins(result: OrganizationPolicyLoadResult): OrganizationPolicyPlugins | undefined {
  return result.status === 'loaded' && result.policy.schemaVersion === 4 ? result.policy.plugins : undefined;
}

export function getOrganizationPolicyPluginCatalog(result: OrganizationPolicyLoadResult):
  (NonNullable<OrganizationPolicyPlugins['catalog']> & Readonly<{ organization: string }>) | null {
  const catalog = getOrganizationPolicyPlugins(result)?.catalog;
  return catalog && result.status === 'loaded'
    ? { ...catalog, url: normalizeMarketplaceSourceUrlV1(catalog.url), organization: result.policy.organization }
    : null;
}

export const ORGANIZATION_POLICY_PLUGIN_RULES = ['required', 'blocked'] as const;
export const OrganizationPolicyPluginRuleSchema = lazyZodSchema(() => z.strictObject({
  rule: z.enum(ORGANIZATION_POLICY_PLUGIN_RULES),
  organization: z.string(),
  supportUrl: z.optional(z.string()),
}));
export type OrganizationPolicyPluginRule = Readonly<z.infer<typeof OrganizationPolicyPluginRuleSchema>>;
/** Null means optional: the person decides. The support link is the shareable one: other devices show this fact. */
export function getOrganizationPolicyPluginRule(result: OrganizationPolicyLoadResult, pluginId: string): OrganizationPolicyPluginRule | null {
  const plugins = getOrganizationPolicyPlugins(result);
  const rule = ORGANIZATION_POLICY_PLUGIN_RULES.find(candidate => plugins?.[candidate]?.includes(pluginId));
  if (!rule || result.status !== 'loaded') return null;
  const supportUrl = getOrganizationPolicyDisplaySupportUrl(result);
  return { rule, organization: result.policy.organization, ...(supportUrl ? { supportUrl } : {}) };
}

export type OrganizationPolicyPluginDecision =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; code: 'organization_policy_invalid' }>
  | (Readonly<{ ok: false; code: 'organization_policy_plugin_required' | 'organization_policy_plugin_blocked' }> & OrganizationPolicyLock);

/**
 * `add` brings in a plugin this computer doesn't have, `use` keeps one going, `remove` switches it off or takes it away.
 * An unreadable policy may block the very plugin that is added, so only `add` waits for it.
 */
export function evaluateOrganizationPolicyPluginChange(
  result: OrganizationPolicyLoadResult,
  pluginId: string,
  change: 'add' | 'use' | 'remove',
): OrganizationPolicyPluginDecision {
  if (result.status === 'invalid' && change === 'add') return { ok: false, code: 'organization_policy_invalid' };
  const managed = getOrganizationPolicyPluginRule(result, pluginId);
  if (!managed || (managed.rule === 'required') === (change !== 'remove')) return { ok: true };
  const { rule, ...lock } = managed;
  return { ok: false, code: `organization_policy_plugin_${rule}`, ...lock };
}

export function getOrganizationPolicySessionDefaults(result: OrganizationPolicyLoadResult):
  (OrganizationPolicyV2['sessionDefaults'] & OrganizationPolicyLock) | null {
  if (result.status !== 'loaded' || result.policy.schemaVersion === 1 || !result.policy.sessionDefaults) return null;
  return { ...result.policy.sessionDefaults, ...organizationPolicyLock(result.policy) };
}

export function getOrganizationPolicyLimits(result: OrganizationPolicyLoadResult): OrganizationPolicyLimitsV3 | undefined {
  return result.status === 'loaded' && 'limits' in result.policy ? result.policy.limits : undefined;
}

export function getOrganizationPolicyLockedFields(result: OrganizationPolicyLoadResult): OrganizationPolicyLockedField[] {
  if (result.status !== 'loaded') return [];
  return ORGANIZATION_POLICY_LOCKED_FIELDS.filter(field => field === 'sessionDefaults'
    ? getOrganizationPolicySessionDefaults(result)?.locked === true
    : result.policy[field]?.locked === true);
}

/** A method preference belongs to the exact sign-in endpoint, including its mount path. */
export function getOrganizationPolicySignInMethodPreference(
  result: OrganizationPolicyLoadResult,
  scope: 'home' | 'accountService',
  endpoint: string,
): string | undefined {
  if (result.status !== 'loaded' || result.policy.schemaVersion !== 4) return undefined;
  const entry = result.policy[scope];
  return entry?.signInMethod && isSameSignInEndpoint(entry.url, endpoint) ? normalizeAuthMethodId(entry.signInMethod) : undefined;
}

function isSameSignInEndpoint(configuredUrl: string, endpoint: string): boolean {
  const normalizedEndpoint = normalizeAccountServiceEndpoint(endpoint);
  return Boolean(normalizedEndpoint) && normalizedEndpoint === normalizeAccountServiceEndpoint(configuredUrl);
}

/** The Team a person signing in to this exact Home is led to. */
export function getOrganizationPolicyHomeTeamId(result: OrganizationPolicyLoadResult, homeUrl: string): string | undefined {
  if (result.status !== 'loaded' || result.policy.schemaVersion !== 4) return undefined;
  const { home } = result.policy;
  return home?.team && isSameSignInEndpoint(home.url, homeUrl) ? home.team : undefined;
}

export function getOrganizationPolicyDisplaySupportUrl(result: OrganizationPolicyLoadResult): string | undefined {
  if (result.status !== 'loaded' || !result.policy.supportUrl) return undefined;
  const url = new URL(result.policy.supportUrl);
  url.search = '';
  url.hash = '';
  return url.href;
}

export type OrganizationPolicyLaunchDecision =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; code: 'permission_exceeds_ceiling' | 'policy_denied_field'; path: string; issueCode?: string }>;

/** The daemon supplies its resolved identity matcher from the Agent routing catalog. */
export function evaluateOrganizationPolicyLaunchCeiling(
  policyResult: OrganizationPolicyLoadResult,
  agentIdentity: Readonly<{ matchesRoutingId: (configuredId: string) => boolean }> | null,
  resolvedPermission: AgentPermissionIntentV1 | null,
): OrganizationPolicyLaunchDecision {
  const limits = getOrganizationPolicyLimits(policyResult);
  if (limits?.allowedAgents && (!agentIdentity || !limits.allowedAgents.some(agentIdentity.matchesRoutingId))) {
    return { ok: false, code: 'policy_denied_field', path: 'limits.allowedAgents' };
  }
  return evaluateOrganizationPolicyPermissionCeiling(policyResult, resolvedPermission);
}

/** Launch and the Session host use the same Machine policy decision. */
export function evaluateOrganizationPolicyPermissionCeiling(
  policyResult: OrganizationPolicyLoadResult,
  resolvedPermission: unknown,
): OrganizationPolicyLaunchDecision {
  if (policyResult.status === 'invalid') {
    return { ok: false, code: 'policy_denied_field', ...projectOrganizationPolicyDiagnostic(policyResult.error) };
  }
  const ceiling = getOrganizationPolicyLimits(policyResult)?.permissionCeiling;
  if (ceiling !== undefined) {
    const comparison = assertNonEscalatingPermissionMode({ requestedMode: resolvedPermission, callerMode: ceiling });
    if (!comparison.ok) {
      return {
        ok: false,
        code: comparison.reason === 'permission_escalation_denied' ? 'permission_exceeds_ceiling' : 'policy_denied_field',
        path: 'limits.permissionCeiling',
      };
    }
  }
  return { ok: true };
}

const ORGANIZATION_POLICY_ACTION_ERROR_TEXT = {
  organization_policy_locked: "Your organization has set this for this device, so it can't be changed here.",
  organization_policy_off: 'Your organization has turned this off for this device.',
  organization_policy_invalid: "This device's organization policy can't be read, so this can't be changed.",
} as const;

export class OrganizationPolicyActionError extends Error {
  readonly name = 'OrganizationPolicyActionError';
  constructor(
    readonly code: 'organization_policy_invalid' | 'organization_policy_locked' | 'organization_policy_off',
    readonly path: string,
    readonly issueCode?: string,
  ) {
    super(`${ORGANIZATION_POLICY_ACTION_ERROR_TEXT[code]} (${code} at ${path}${issueCode ? `: ${issueCode}` : ''})`);
  }
}

/** Selection writes fail closed; reads continue so existing work remains recoverable. */
export function assertOrganizationPolicyActionAllowed(result: OrganizationPolicyLoadResult, field: OrganizationPolicyField): void {
  if (result.status === 'invalid') throw new OrganizationPolicyActionError('organization_policy_invalid', result.error.path, result.error.code);
  if (getOrganizationPolicyLock(result, field)) throw new OrganizationPolicyActionError('organization_policy_locked', field);
}

/** Admission may keep using a locked endpoint; it cannot redirect its authority. */
export function assertOrganizationPolicyEndpointAllowed(result: OrganizationPolicyLoadResult, field: 'accountService' | 'home', endpoint: string): void {
  if (result.status === 'invalid') throw new OrganizationPolicyActionError('organization_policy_invalid', result.error.path, result.error.code);
  if (result.status !== 'loaded' || !result.policy[field]?.locked) return;
  try {
    if (createServerAddressComparableKey(endpoint) === createServerAddressComparableKey(result.policy[field].url)) return;
  } catch {
    // A malformed candidate cannot satisfy a locked endpoint.
  }
  throw new OrganizationPolicyActionError('organization_policy_locked', field);
}
