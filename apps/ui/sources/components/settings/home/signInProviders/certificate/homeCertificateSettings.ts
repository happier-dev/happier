import type {
  HomeAdmissionModeV1,
  HomeGovernanceProjectionV1,
  HomeSettingEntryV1,
  HomeSettingsProjectionV1,
} from '@happier-dev/protocol/home/governance';
import {
  HOME_AUTOMATIC_SIGN_IN_KEYS,
  HOME_CERTIFICATE_SETTING_KEYS,
  HOME_TRUSTED_PROXIES_KEY,
} from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import {
  isDedicatedCertificateGatewayList,
  joinHomeCertificateIssuers,
  joinHomeTrustedProxies,
  readHomeTrustedProxies,
  splitHomeCertificateIssuers,
  type HomeTrustedProxies,
} from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { readUnchosenAccountModes } from '../../governance/homeAccountModes';
import { isHomeSettingWritable } from '../../governance/homeSettingDeclaration';
import { isHomeCertificateChoiceUnrecorded, type HomeSettingDraft, type HomeSettingDraftValue } from '../../governance/homeSettingDraft';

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

export const CERTIFICATE_METHOD_ID = 'mtls';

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
  /** How the gateway forwards the certificate (identity headers, or the whole certificate in one header). */
  forwardedFormat: HomeSettingEntryV1 | undefined;
  identitySource: HomeSettingEntryV1 | undefined;
  allowedEmailDomains: HomeSettingEntryV1 | undefined;
  allowedIssuers: HomeSettingEntryV1 | undefined;
  trustedProxies: HomeSettingEntryV1 | undefined;
  autoRedirectEnabled: HomeSettingEntryV1 | undefined;
  autoRedirectProvider: HomeSettingEntryV1 | undefined;
  headers: readonly HomeSettingEntryV1[];
}>;

/** The certificate settings this Home reports, or `null` when it reports none (a Home without certificate sign-in). */
export function selectHomeCertificateEntries(settings: Pick<HomeSettingsProjectionV1, 'entries'>): HomeCertificateEntries | null {
  const byKey = new Map(settings.entries.map((entry) => [entry.key, entry]));
  const identitySource = byKey.get(HOME_CERTIFICATE_SETTING_KEYS.identitySource);
  const trustForwardedHeaders = byKey.get(HOME_CERTIFICATE_SETTING_KEYS.trustForwardedHeaders);
  if (!identitySource && !trustForwardedHeaders) return null;
  return Object.freeze({
    autoProvision: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.autoProvision),
    trustForwardedHeaders,
    forwardedFormat: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.forwardedFormat),
    identitySource,
    allowedEmailDomains: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.allowedEmailDomains),
    allowedIssuers: byKey.get(HOME_CERTIFICATE_SETTING_KEYS.allowedIssuers),
    trustedProxies: byKey.get(HOME_TRUSTED_PROXIES_KEY),
    autoRedirectEnabled: byKey.get(HOME_AUTOMATIC_SIGN_IN_KEYS.enabled),
    autoRedirectProvider: byKey.get(HOME_AUTOMATIC_SIGN_IN_KEYS.providerId),
    headers: [...HOME_CERTIFICATE_HEADER_FIELDS.keys()].flatMap((key) => byKey.get(key) ?? []),
  });
}

/**
 * The saved setup a Test checks, as one comparable value: an answer belongs to the setup it tested and stops showing
 * when this changes (a save, a restart applying, another person's change).
 */
export function homeCertificateSetupKey(entries: HomeCertificateEntries, projection: HomeGovernanceProjectionV1): string {
  const options = projection.authenticationOptions;
  return JSON.stringify([
    Object.values(entries).flat().map((entry) => entry ? [
      entry.key,
      entry.value,
      entry.applied?.value,
      entry.applied?.pending ?? false,
      entry === entries.identitySource || entry === entries.forwardedFormat
        ? isHomeCertificateChoiceUnrecorded(entry) : null,
      entry.recordedMappingValue,
    ] : null),
    projection.policy.authentication,
    options.methods.find((method) => method.id === CERTIFICATE_METHOD_ID)?.actions,
    options.permittedAccountModes,
    options.storagePolicy,
  ]);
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

/**
 * Whether new people may wait for the owner to confirm how certificates are read: the identity field is unrecorded, or
 * the deployment sets a format other than the default that is. An unrecorded default format holds nobody back.
 */
export function needsHomeCertificateConfirmation(entries: HomeCertificateEntries): boolean {
  return isHomeCertificateChoiceUnrecorded(entries.identitySource)
    || (isHomeCertificateChoiceUnrecorded(entries.forwardedFormat) && entries.forwardedFormat.value !== 'legacy_headers');
}

/** The draft with every certificate choice this Home has not recorded staged as it is, so Save records it. */
export function stageUnrecordedCertificateChoices(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeSettingDraft {
  const next: Record<string, HomeSettingDraftValue> = { ...draft };
  for (const entry of [entries.identitySource, entries.forwardedFormat]) {
    if (isHomeCertificateChoiceUnrecorded(entry)) next[entry.key] ??= { kind: 'value', value: entry.value };
  }
  return next;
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
  if (entries.trustForwardedHeaders?.value === true || entries.trustForwardedHeaders?.source === 'home') return true;
  const own = [
    entries.identitySource,
    entries.forwardedFormat,
    entries.allowedIssuers,
    entries.allowedEmailDomains,
    entries.autoProvision,
    ...entries.headers,
  ];
  return own.some((entry) => entry !== undefined && (entry.source === 'home' || entry.fixed));
}

export function resolveHomeCertificateStatus(entries: HomeCertificateEntries, method: HomeCertificateMethod): Readonly<{
  state: HomeCertificateState;
  restartPending: boolean;
}> {
  const restartPending = entries.trustedProxies?.applied?.pending === true;
  return { state: resolveHomeCertificateState(entries, method, restartPending), restartPending };
}

function resolveHomeCertificateState(
  entries: HomeCertificateEntries,
  method: HomeCertificateMethod,
  restartPending: boolean,
): HomeCertificateState {
  if (method.fixed) return { kind: 'locked', on: method.on };
  const proxies = readHomeTrustedProxies(text(entries.trustedProxies?.value));
  const configured = isHomeCertificateConfigured(entries) || method.on;
  if (!configured) return { kind: 'not_set_up' };
  if (proxies.kind === 'all') return { kind: 'trusts_every_address' };
  if (!isDedicatedCertificateGatewayList(proxies)) return { kind: 'needs_address' };
  if (restartPending) return { kind: 'restart_needed' };
  return method.on ? { kind: 'on' } : { kind: 'off' };
}

/** Which section each staged key belongs to, for the "Not saved" subtitle on its row. */
export function homeCertificateSectionOfKey(entries: HomeCertificateEntries, key: string): HomeCertificateSectionId | null {
  if (key === entries.trustedProxies?.key || key === entries.allowedIssuers?.key || key === entries.trustForwardedHeaders?.key) return 'gateway';
  if (key === entries.forwardedFormat?.key || entries.headers.some((entry) => entry.key === key)) return 'gateway';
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
  automaticWhenOnlyChoice: boolean;
}>;

export function readHomeCertificateAutomatic(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeCertificateAutomatic {
  const enabled = draftedValue(entries.autoRedirectEnabled, draft) === true;
  const provider = text(draftedValue(entries.autoRedirectProvider, draft)).trim();
  if (!enabled || provider === '') {
    return { certificate: false, otherProviderId: null, automaticWhenOnlyChoice: enabled };
  }
  return provider === CERTIFICATE_METHOD_ID
    ? { certificate: true, otherProviderId: null, automaticWhenOnlyChoice: false }
    : { certificate: false, otherProviderId: provider, automaticWhenOnlyChoice: false };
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
  if (!isHomeSettingWritable(enabledEntry) || !providerEntry) return draft;
  const replaceProvider = on && text(providerEntry.value).trim() !== CERTIFICATE_METHOD_ID;
  if (replaceProvider && !isHomeSettingWritable(providerEntry)) return draft;

  const next: Record<string, HomeSettingDraftValue> = { ...draft };
  delete next[enabledEntry.key];
  delete next[providerEntry.key];
  // Back to what is saved: nothing staged, the saved provider kept as it was.
  if (on === readSavedHomeAutomatic(entries).certificate) return next;
  next[enabledEntry.key] = { kind: 'value', value: on };
  if (replaceProvider) next[providerEntry.key] = { kind: 'value', value: CERTIFICATE_METHOD_ID };
  return next;
}

/** Who can join, as the governance document says it (`null`: left to the deployment). */
export function readHomeAdmission(projection: HomeGovernanceProjectionV1): HomeAdmissionModeV1 | null {
  const authentication = projection.policy.authentication;
  return authentication.status === 'narrowed' ? authentication.admission : null;
}

export type HomeAccountTypes = Readonly<{ permitted: readonly ('e2ee' | 'plain')[]; recommended: 'e2ee' | 'plain' | null }>;

/** The kinds of account people can create: the owner's choice in Policies within what the installation allows, else what applies without one. */
export function readHomeAccountTypes(projection: HomeGovernanceProjectionV1): HomeAccountTypes {
  const options = projection.authenticationOptions;
  const authentication = projection.policy.authentication;
  const chosen = authentication.status === 'narrowed' ? authentication : null;
  return {
    permitted: chosen?.permittedAccountModes
      ? options.permittedAccountModes.filter((mode) => chosen.permittedAccountModes?.includes(mode))
      : readUnchosenAccountModes(options),
    recommended: chosen?.recommendedProvisioningMode ?? null,
  };
}
