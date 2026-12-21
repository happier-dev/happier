import type {
  HomeAdmissionModeV1,
  HomeGovernanceProjectionV1,
  HomeSettingEntryV1,
  HomeSettingsProjectionV1,
} from '@happier-dev/protocol/home/governance';
import {
  HOME_CERTIFICATE_SETTING_KEYS,
  HOME_TRUSTED_PROXIES_KEY,
} from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import {
  joinHomeCertificateIssuers,
  joinHomeTrustedProxies,
  readHomeTrustedProxies,
  splitHomeCertificateIssuers,
  type HomeTrustedProxies,
} from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import {
  buildHomeSettingWrite,
  type HomeSettingDraft,
  type HomeSettingDraftValue,
  type HomeSettingWrite,
} from '../../governance/homeSettingDraft';

/**
 * Certificate sign-in on Sign-in providers (Plan 2 U1, lab `certificate-sign-in-1217` final mode): which Home
 * settings the Certificate card edits, the one state line its row says, the value each card row shows closed,
 * and the one write its Save sends. Values, locks and pending restarts are the `home.settings.get` answer; the
 * method switch and Who can join are governance and only read here.
 */

/** The card's rows, in order (lab `hc1`–`hc5`). */
export const HOME_CERTIFICATE_SECTIONS = ['gateway', 'recognise', 'opening', 'newAccounts', 'accountType'] as const;
export type HomeCertificateSectionId = (typeof HOME_CERTIFICATE_SECTIONS)[number];

export function isHomeCertificateSectionId(value: unknown): value is HomeCertificateSectionId {
  return typeof value === 'string' && (HOME_CERTIFICATE_SECTIONS as readonly string[]).includes(value);
}

/** The sections a first setup walks through before its one Save (`su` s1–s4); the last two read Policies. */
export const HOME_CERTIFICATE_SETUP_SECTIONS = ['gateway', 'trust', 'recognise', 'opening'] as const;

const AUTO_REDIRECT_ENABLED_KEY = 'HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED';
const AUTO_REDIRECT_PROVIDER_KEY = 'HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID';
const CERTIFICATE_METHOD_ID = 'mtls';

/** The gateway's identity headers (the legacy input) and the certificate field each carries, in template order. */
export const HOME_CERTIFICATE_HEADER_FIELDS: ReadonlyMap<string, 'email' | 'upn' | 'subject' | 'fingerprint' | 'issuer'> = new Map([
  [HOME_CERTIFICATE_SETTING_KEYS.forwardedEmailHeader, 'email'],
  [HOME_CERTIFICATE_SETTING_KEYS.forwardedUpnHeader, 'upn'],
  [HOME_CERTIFICATE_SETTING_KEYS.forwardedSubjectHeader, 'subject'],
  [HOME_CERTIFICATE_SETTING_KEYS.forwardedFingerprintHeader, 'fingerprint'],
  [HOME_CERTIFICATE_SETTING_KEYS.forwardedIssuerHeader, 'issuer'],
]);

export type HomeCertificateEntries = Readonly<{
  autoProvision: HomeSettingEntryV1 | undefined;
  trustForwardedHeaders: HomeSettingEntryV1 | undefined;
  identitySource: HomeSettingEntryV1 | undefined;
  allowedEmailDomains: HomeSettingEntryV1 | undefined;
  allowedIssuers: HomeSettingEntryV1 | undefined;
  trustedProxies: HomeSettingEntryV1 | undefined;
  autoRedirectEnabled: HomeSettingEntryV1 | undefined;
  autoRedirectProvider: HomeSettingEntryV1 | undefined;
  headers: readonly HomeSettingEntryV1[];
}>;

/** The certificate settings this Home reports, or `null` when it reports none (a Home without certificate sign-in). */
export function selectHomeCertificateEntries(settings: HomeSettingsProjectionV1): HomeCertificateEntries | null {
  const byKey = new Map(settings.entries.map((entry) => [entry.key, entry]));
  const identitySource = byKey.get(HOME_CERTIFICATE_SETTING_KEYS.identitySource);
  const trustForwardedHeaders = byKey.get(HOME_CERTIFICATE_SETTING_KEYS.trustForwardedHeaders);
  if (!identitySource && !trustForwardedHeaders) return null;
  return Object.freeze({
    autoProvision: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.autoProvision),
    trustForwardedHeaders,
    identitySource,
    allowedEmailDomains: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.allowedEmailDomains),
    allowedIssuers: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.allowedIssuers),
    trustedProxies: byKey.get(HOME_TRUSTED_PROXIES_KEY),
    autoRedirectEnabled: byKey.get(AUTO_REDIRECT_ENABLED_KEY),
    autoRedirectProvider: byKey.get(AUTO_REDIRECT_PROVIDER_KEY),
    headers: [...HOME_CERTIFICATE_HEADER_FIELDS.keys()].flatMap((key) => byKey.get(key) ?? []),
  });
}

/**
 * The saved setup a Test checks, as one comparable value: an answer belongs to the setup it tested and stops showing
 * when this changes (a save, a restart applying, another person's change).
 */
export function homeCertificateSetupKey(entries: HomeCertificateEntries): string {
  return JSON.stringify(Object.values(entries).flat().map((entry) => entry ? [entry.key, entry.value, entry.applied?.pending ?? false] : null));
}

/** A key's value as the draft has it, else as saved. */
export function draftedValue(entry: HomeSettingEntryV1 | undefined, draft: HomeSettingDraft): unknown {
  if (!entry) return undefined;
  const staged = draft[entry.key];
  if (!staged) return entry.value;
  return staged.kind === 'value' ? staged.value : staged.text;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function draftedIssuers(entries: HomeCertificateEntries, draft: HomeSettingDraft): readonly string[] {
  return splitHomeCertificateIssuers(text(draftedValue(entries.allowedIssuers, draft)));
}

export function draftedTrustedProxies(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeTrustedProxies {
  return readHomeTrustedProxies(text(draftedValue(entries.trustedProxies, draft)));
}

export function draftedEmailDomains(entries: HomeCertificateEntries, draft: HomeSettingDraft): readonly string[] {
  const value = draftedValue(entries.allowedEmailDomains, draft);
  if (Array.isArray(value)) return value.map(String);
  return text(value).split(/[\s,]+/g).map((domain) => domain.trim()).filter(Boolean);
}

/** The staged value for a list shown one entry per row (issuers, proxies), or `null` when it matches the saved value. */
export function stageIssuers(entry: HomeSettingEntryV1, issuers: readonly string[]): HomeSettingDraftValue | null {
  const next = joinHomeCertificateIssuers(issuers);
  return sameList(splitHomeCertificateIssuers(text(entry.value)), splitHomeCertificateIssuers(next))
    ? null
    : { kind: 'value', value: next === '' ? null : next };
}

export function stageTrustedProxies(entry: HomeSettingEntryV1, addresses: readonly string[]): HomeSettingDraftValue | null {
  const next = joinHomeTrustedProxies(addresses);
  const saved = readHomeTrustedProxies(text(entry.value));
  const savedList = saved.kind === 'list' ? saved.addresses : [];
  const nextList = next === '' ? [] : next.split(', ');
  if ((saved.kind === 'list' || saved.kind === 'unset') && sameList(savedList, nextList)) return null;
  return { kind: 'value', value: next === '' ? null : next };
}

export function stageEmailDomains(entry: HomeSettingEntryV1, domains: readonly string[]): HomeSettingDraftValue | null {
  const next = domains.map((domain) => domain.trim()).filter(Boolean);
  const saved = Array.isArray(entry.value) ? entry.value.map(String) : [];
  return sameList(saved, next) ? null : { kind: 'value', value: next.length > 0 ? next : null };
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Whether the method is on for sign-in right now, and whether the deployment fixes it. */
export type HomeCertificateMethod = Readonly<{ on: boolean; fixed: boolean; known: boolean }>;

export function readHomeCertificateMethod(projection: HomeGovernanceProjectionV1): HomeCertificateMethod {
  const method = projection.authenticationOptions.methods.find((candidate) => candidate.id === CERTIFICATE_METHOD_ID);
  if (!method) return { on: false, fixed: false, known: false };
  return {
    on: method.actions.some((action) => action.enabled),
    fixed: method.fixedBy !== undefined,
    known: true,
  };
}

/**
 * The Certificate row's state line (lab `hc1`): configuration, the deployment lock and readiness are separate facts,
 * and nothing is called "Ready" from addresses alone. The last test is said by the card, never promoted here.
 */
export type HomeCertificateState =
  | Readonly<{ kind: 'not_set_up' }>
  | Readonly<{ kind: 'needs_address' }>
  | Readonly<{ kind: 'trusts_every_address' }>
  | Readonly<{ kind: 'restart_needed' }>
  | Readonly<{ kind: 'locked'; on: boolean }>
  | Readonly<{ kind: 'on' }>
  | Readonly<{ kind: 'off' }>;

/**
 * Set up means the Home holds a certificate choice of its own (or the deployment fixes one), or trusts forwarded
 * certificate details. A proxy list alone does not: it serves every forwarded header, not only certificates.
 */
export function isHomeCertificateConfigured(entries: HomeCertificateEntries): boolean {
  if (entries.trustForwardedHeaders?.value === true) return true;
  const own = [
    entries.identitySource,
    entries.allowedIssuers,
    entries.allowedEmailDomains,
    entries.autoProvision,
    ...entries.headers,
  ];
  return own.some((entry) => entry !== undefined && (entry.source === 'home' || entry.fixed));
}

export function resolveHomeCertificateState(
  entries: HomeCertificateEntries,
  method: HomeCertificateMethod,
): HomeCertificateState {
  if (method.fixed) return { kind: 'locked', on: method.on };
  const proxies = readHomeTrustedProxies(text(entries.trustedProxies?.value));
  const configured = isHomeCertificateConfigured(entries) || method.on;
  if (!configured) return { kind: 'not_set_up' };
  if (proxies.kind === 'all') return { kind: 'trusts_every_address' };
  if (proxies.kind !== 'list') return { kind: 'needs_address' };
  if (entries.trustedProxies?.applied?.pending === true) return { kind: 'restart_needed' };
  return method.on ? { kind: 'on' } : { kind: 'off' };
}

/** Whether every input the gateway section needs is saved and running (Test hides otherwise). */
export function isHomeCertificateGatewayReady(entries: HomeCertificateEntries): boolean {
  const proxies = readHomeTrustedProxies(text(entries.trustedProxies?.value));
  return proxies.kind === 'list' && entries.trustedProxies?.applied?.pending !== true && entries.trustForwardedHeaders?.value === true;
}

/**
 * The one write Save sends: every staged certificate field, plus the explicit forwarded-details trust that saving
 * a gateway grants (U1 HC2: "Include the explicit trust choice in the existing step 4 platform save"). Opening a
 * row, testing or staging alone never grants it.
 */
export function buildHomeCertificateWrite(
  settings: HomeSettingsProjectionV1,
  entries: HomeCertificateEntries,
  draft: HomeSettingDraft,
  options: Readonly<{ grantForwardedTrust: boolean }>,
): HomeSettingWrite {
  const trust = entries.trustForwardedHeaders;
  const withTrust: HomeSettingDraft =
    options.grantForwardedTrust && trust && !trust.fixed && trust.value !== true
      ? { ...draft, [trust.key]: { kind: 'value', value: true } }
      : draft;
  return buildHomeSettingWrite(settings.entries, withTrust);
}

/** Whether staging touched the gateway inputs (what it sends, issuers, proxies): those are what forwarded trust covers. */
export function draftTouchesGateway(entries: HomeCertificateEntries, draft: HomeSettingDraft): boolean {
  const keys = [entries.trustedProxies?.key, entries.allowedIssuers?.key, ...entries.headers.map((entry) => entry.key)];
  return keys.some((key) => key !== undefined && draft[key] !== undefined);
}

/** Which section each staged key belongs to, for the "Not saved" subtitle on its row. */
export function homeCertificateSectionOfKey(entries: HomeCertificateEntries, key: string): HomeCertificateSectionId | null {
  if (key === entries.trustedProxies?.key || key === entries.allowedIssuers?.key || key === entries.trustForwardedHeaders?.key) return 'gateway';
  if (entries.headers.some((entry) => entry.key === key)) return 'gateway';
  if (key === entries.identitySource?.key || key === entries.allowedEmailDomains?.key) return 'recognise';
  if (key === entries.autoRedirectEnabled?.key || key === entries.autoRedirectProvider?.key) return 'opening';
  if (key === entries.autoProvision?.key) return 'newAccounts';
  return null;
}

export function homeCertificateDirtySections(
  entries: HomeCertificateEntries,
  draft: HomeSettingDraft,
): ReadonlySet<HomeCertificateSectionId> {
  const sections = new Set<HomeCertificateSectionId>();
  for (const key of Object.keys(draft)) {
    const section = homeCertificateSectionOfKey(entries, key);
    if (section) sections.add(section);
  }
  return sections;
}

/**
 * Sign in automatically is a view of the Home's one automatic provider (U1 "Sign in automatically"): on when it is
 * on and names Certificate. Turning it on names Certificate; turning it off returns to manual entry only when
 * Certificate was the one; another provider is never chosen or cleared silently.
 */
export type HomeCertificateAutomatic = Readonly<{
  certificate: boolean;
  /** The provider that signs people in automatically now when it is not Certificate. */
  otherProviderId: string | null;
}>;

export function readHomeCertificateAutomatic(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeCertificateAutomatic {
  const enabled = draftedValue(entries.autoRedirectEnabled, draft) === true;
  const provider = text(draftedValue(entries.autoRedirectProvider, draft)).trim();
  if (!enabled || provider === '') return { certificate: false, otherProviderId: null };
  return provider === CERTIFICATE_METHOD_ID
    ? { certificate: true, otherProviderId: null }
    : { certificate: false, otherProviderId: provider };
}

/** The saved automatic provider, untouched by the draft (what Save would replace). */
export function readSavedHomeAutomatic(entries: HomeCertificateEntries): HomeCertificateAutomatic {
  return readHomeCertificateAutomatic(entries, {});
}

export function stageHomeCertificateAutomatic(
  entries: HomeCertificateEntries,
  draft: HomeSettingDraft,
  on: boolean,
): HomeSettingDraft {
  const enabledEntry = entries.autoRedirectEnabled;
  const providerEntry = entries.autoRedirectProvider;
  if (!enabledEntry || !providerEntry) return draft;
  const next: Record<string, HomeSettingDraftValue> = { ...draft };
  delete next[enabledEntry.key];
  delete next[providerEntry.key];
  const saved = readSavedHomeAutomatic(entries);
  // Back to what is saved: nothing staged, the saved provider kept as it was.
  if (on === saved.certificate) return next;
  if (on) {
    next[enabledEntry.key] = { kind: 'value', value: true };
    next[providerEntry.key] = { kind: 'value', value: CERTIFICATE_METHOD_ID };
    return next;
  }
  // Certificate was the automatic one: manual entry again.
  next[enabledEntry.key] = { kind: 'value', value: false };
  return next;
}

/** Who can join, as the governance document says it (`null`: left to the deployment). */
export function readHomeAdmission(projection: HomeGovernanceProjectionV1): HomeAdmissionModeV1 | null {
  const authentication = projection.policy.authentication;
  return authentication.status === 'narrowed' ? authentication.admission : null;
}

export type HomeAccountTypes = Readonly<{ permitted: readonly ('e2ee' | 'plain')[]; recommended: 'e2ee' | 'plain' | null }>;

export function readHomeAccountTypes(projection: HomeGovernanceProjectionV1): HomeAccountTypes {
  const options = projection.authenticationOptions;
  return { permitted: options.permittedAccountModes, recommended: options.recommendedProvisioningMode };
}
