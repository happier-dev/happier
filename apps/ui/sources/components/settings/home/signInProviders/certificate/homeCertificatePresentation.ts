import type { HomeGovernanceProjectionV1, HomeMtlsTestResultV1, HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';

import {
    HOME_CERTIFICATE_FORWARDED_FORMATS,
    HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT,
    HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT,
    type HomeCertificateForwardedFormat,
} from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { isDedicatedCertificateGatewayList } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { resolveSavedHomeCertificateTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { readWebBrowserPageOrigin } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import type { HomeSettingDraft } from '../../governance/homeSettingDraft';
import {
    draftedTrustedProxies,
    draftedValue,
    HOME_CERTIFICATE_HEADER_FIELDS,
    readHomeAccountTypes,
    readHomeAdmission,
    readHomeCertificateAutomatic,
    type HomeCertificateEntries,
    type HomeCertificateSectionId,
    type HomeCertificateState,
} from './homeCertificateSettings';

/**
 * What the Certificate card says (Plan 2 U1, lab `certificate-final-1220` hc1–hc5): the row's one state line, each
 * inner row's closed value and the choices a Home offers. Words only; which facts they describe is
 * `homeCertificateSettings`.
 */
export function homeCertificateStateLine(state: HomeCertificateState): string {
    switch (state.kind) {
        case 'not_set_up':
            return t('homeGovernance.certificate.stateNotSetUp');
        case 'needs_address':
            return t('homeGovernance.certificate.stateNeedsAddress');
        case 'trusts_every_address':
            return t('homeGovernance.certificate.stateTrustsEveryAddress');
        case 'restart_needed':
            return t('homeGovernance.certificate.stateRestartNeeded');
        case 'locked':
            return state.on ? t('homeGovernance.certificate.stateLockedOn') : t('homeGovernance.certificate.stateLockedOff');
        case 'on':
            return t('homeGovernance.certificate.stateOn');
        case 'off':
            return t('homeGovernance.certificate.stateOff');
    }
}

/** The fields a Home can recognise people by, in the order the card lists them. */
const IDENTITY_SOURCES = ['san_email', 'san_upn', 'ad_sid', 'subject_cn', 'fingerprint'] as const;
export type HomeCertificateIdentitySource = (typeof IDENTITY_SOURCES)[number];

export type HomeCertificateIdentityOption = Readonly<{
    id: HomeCertificateIdentitySource;
    title: string;
    /** The closed row's value: the title without its abbreviation. */
    short: string;
    description: string;
}>;

function identityOption(id: HomeCertificateIdentitySource): HomeCertificateIdentityOption {
    switch (id) {
        case 'san_email':
            return { id, title: t('homeGovernance.certificate.identityEmail'), short: t('homeGovernance.certificate.identityEmail'), description: t('homeGovernance.certificate.identityEmailDescription') };
        case 'san_upn':
            return { id, title: t('homeGovernance.certificate.identityUpn'), short: t('homeGovernance.certificate.identityUpnShort'), description: t('homeGovernance.certificate.identityUpnDescription') };
        case 'ad_sid':
            return { id, title: t('homeGovernance.certificate.identityAdSid'), short: t('homeGovernance.certificate.identityAdSidShort'), description: t('homeGovernance.certificate.identityAdSidDescription') };
        case 'subject_cn':
            return { id, title: t('homeGovernance.certificate.identityCn'), short: t('homeGovernance.certificate.identityCnShort'), description: t('homeGovernance.certificate.identityCnDescription') };
        case 'fingerprint':
            return { id, title: t('homeGovernance.certificate.identityFingerprint'), short: t('homeGovernance.certificate.identityFingerprint'), description: t('homeGovernance.certificate.identityFingerprintDescription') };
    }
}

function isIdentitySource(value: unknown): value is HomeCertificateIdentitySource {
    return typeof value === 'string' && (IDENTITY_SOURCES as readonly string[]).includes(value);
}

/**
 * The fields this Home accepts, from its own declaration: a field the server does not offer is never shown, and one
 * this client has no words for is left out rather than shown as a key.
 */
export function homeCertificateIdentityOptions(
    entry: HomeSettingEntryV1 | undefined,
    format: HomeCertificateForwardedFormat,
): readonly HomeCertificateIdentityOption[] {
    const offered = entry?.declaration?.bounds?.values ?? [];
    // A field the gateway's format cannot carry (the directory ID in identity headers) is not a choice.
    const carried: readonly string[] = HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT[format];
    return IDENTITY_SOURCES.filter((id) => offered.includes(id) && carried.includes(id)).map(identityOption);
}

function isForwardedFormat(value: unknown): value is HomeCertificateForwardedFormat {
    return typeof value === 'string' && (HOME_CERTIFICATE_FORWARDED_FORMATS as readonly string[]).includes(value);
}

/** How the gateway forwards the certificate, as the draft has it; identity headers when the Home has no choice. */
export function readHomeCertificateForwardedFormat(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeCertificateForwardedFormat {
    const value = draftedValue(entries.forwardedFormat, draft);
    return isForwardedFormat(value) ? value : 'legacy_headers';
}

export type HomeCertificateForwardedFormatOption = Readonly<{ id: HomeCertificateForwardedFormat; title: string; description: string }>;

export function homeCertificateForwardedFormatTitle(format: HomeCertificateForwardedFormat): string {
    switch (format) {
        case 'legacy_headers': return t('homeGovernance.certificate.inputHeaders');
        case 'nginx_escaped_pem': return t('homeGovernance.certificate.inputNginxPem');
        case 'rfc9440_client_cert': return t('homeGovernance.certificate.inputRfc9440');
    }
}

export function homeCertificateForwardedFormatDescription(format: HomeCertificateForwardedFormat): string {
    switch (format) {
        case 'legacy_headers': return t('homeGovernance.certificate.inputHeadersDescription');
        case 'nginx_escaped_pem': return t('homeGovernance.certificate.inputNginxPemDescription');
        case 'rfc9440_client_cert': return t('homeGovernance.certificate.inputRfc9440Description');
    }
}

/** The formats this Home's declaration offers, in the order the card lists them; none when it offers no choice. */
export function homeCertificateForwardedFormatOptions(entry: HomeSettingEntryV1 | undefined): readonly HomeCertificateForwardedFormatOption[] {
    const offered = entry?.declaration?.bounds?.values ?? [];
    return HOME_CERTIFICATE_FORWARDED_FORMATS
        .filter((id) => offered.includes(id))
        .map((id) => ({ id, title: homeCertificateForwardedFormatTitle(id), description: homeCertificateForwardedFormatDescription(id) }));
}

export function readHomeCertificateIdentitySource(entries: HomeCertificateEntries, draft: HomeSettingDraft): HomeCertificateIdentitySource | null {
    const value = draftedValue(entries.identitySource, draft);
    return isIdentitySource(value) ? value : null;
}

export function homeCertificateIdentityFormatWarning(entries: HomeCertificateEntries, draft: HomeSettingDraft): string | null {
    const source = readHomeCertificateIdentitySource(entries, draft);
    const format = readHomeCertificateForwardedFormat(entries, draft);
    const carried: readonly string[] = HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT[format];
    return source && !carried.includes(source) ? t('homeGovernance.certificate.incompatibleIdentityFormat') : null;
}

/** Whether a certificate creates an account at first sign-in, as the Home's admission allows it. */
export type HomeCertificateNewAccounts = 'create' | 'only_connected' | 'nobody';

export function readHomeCertificateNewAccounts(
    entries: HomeCertificateEntries,
    draft: HomeSettingDraft,
    projection: HomeGovernanceProjectionV1,
): HomeCertificateNewAccounts {
    if (readHomeAdmission(projection) === 'closed') return 'nobody';
    return draftedValue(entries.autoProvision, draft) === true ? 'create' : 'only_connected';
}

export function homeAccountTypeName(type: 'e2ee' | 'plain'): string {
    return type === 'e2ee' ? t('homeGovernance.certificate.accountE2ee') : t('homeGovernance.certificate.accountPlain');
}

/** A sign-in method as Policies names it. */
export function homeSignInMethodName(projection: HomeGovernanceProjectionV1, id: string): string {
    const method = projection.authenticationOptions.methods.find((candidate) => candidate.id === id);
    return method?.displayName ?? id;
}

export type HomeCertificateSectionFacts = Readonly<{
    entries: HomeCertificateEntries;
    draft: HomeSettingDraft;
    projection: HomeGovernanceProjectionV1;
    /** The section has staged edits: its value is what Save would write. */
    dirty: boolean;
}>;

/** Each inner row's closed value (lab hc1–hc5), prefixed "Not saved" while its draft differs from what is saved. */
export function homeCertificateSectionValue(section: HomeCertificateSectionId, facts: HomeCertificateSectionFacts): string {
    const value = sectionValue(section, facts);
    return facts.dirty ? t('homeGovernance.certificate.notSaved', { value }) : value;
}

function sectionValue(section: HomeCertificateSectionId, facts: HomeCertificateSectionFacts): string {
    const { entries, draft, projection } = facts;
    switch (section) {
        case 'gateway':
            return isDedicatedCertificateGatewayList(draftedTrustedProxies(entries, draft)) && draftedValue(entries.trustForwardedHeaders, draft) === true
                ? homeCertificateForwardedFormatTitle(readHomeCertificateForwardedFormat(entries, draft))
                : t('homeGovernance.certificate.needsSetup');
        case 'recognise': {
            const source = readHomeCertificateIdentitySource(entries, draft);
            return source ? identityOption(source).short : t('homeGovernance.certificate.needsSetup');
        }
        case 'opening': {
            const automatic = readHomeCertificateAutomatic(entries, draft);
            if (automatic.certificate) return t('homeGovernance.certificate.signInAutomatically');
            if (automatic.otherProviderId) {
                return t('homeGovernance.certificate.otherSignsInAutomatically', { provider: homeSignInMethodName(projection, automatic.otherProviderId) });
            }
            if (automatic.automaticWhenOnlyChoice) return t('homeGovernance.certificate.automaticWhenOnlyChoice');
            return t('homeGovernance.certificate.showAllWays');
        }
        case 'newAccounts':
            return newAccountsLabel(readHomeCertificateNewAccounts(entries, draft, projection));
        case 'accountType': {
            const { permitted } = readHomeAccountTypes(projection);
            return permitted.length > 1 ? t('homeGovernance.signInPolicy.accountTypesBoth') : homeAccountTypeName(permitted[0] ?? 'e2ee');
        }
    }
}

function newAccountsLabel(kind: HomeCertificateNewAccounts): string {
    switch (kind) {
        case 'create':
            return t('homeGovernance.certificate.newAccountsCreated');
        case 'only_connected':
            return t('homeGovernance.certificate.newAccountsOnlyConnected');
        case 'nobody':
            return t('homeGovernance.certificate.newAccountsNobody');
    }
}

export function homeCertificateSectionTitle(section: HomeCertificateSectionId): string {
    switch (section) {
        case 'gateway':
            return t('homeGovernance.certificate.gatewayTitle');
        case 'recognise':
            return t('homeGovernance.certificate.recogniseTitle');
        case 'opening':
            return t('homeGovernance.certificate.openingTitle');
        case 'newAccounts':
            return t('homeGovernance.certificate.newAccountsTitle');
        case 'accountType':
            return t('homeGovernance.certificate.accountTypeTitle');
    }
}

export function homeCertificateSectionDescription(section: HomeCertificateSectionId): string {
    switch (section) {
        case 'gateway':
            return t('homeGovernance.certificate.gatewayDescription');
        case 'recognise':
            return t('homeGovernance.certificate.recogniseDescription');
        case 'opening':
            return t('homeGovernance.certificate.openingDescription');
        case 'newAccounts':
            return t('homeGovernance.certificate.newAccountsDescription');
        case 'accountType':
            return t('homeGovernance.certificate.accountTypeDescription');
    }
}

/**
 * What to copy into the gateway: for nginx the directives that ask for a certificate, check it and forward it (its
 * `server` block; without the first two it never asks), else the headers it sends, one `name: <field>` line each.
 */
export function homeCertificateHeaderTemplate(entries: HomeCertificateEntries, format: HomeCertificateForwardedFormat): string {
    if (format === 'nginx_escaped_pem') return [
        'ssl_verify_client on;',
        'ssl_client_certificate /etc/nginx/client-ca.pem;',
        `proxy_set_header ${HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT[format].replace(/\b[a-z]/g, (letter) => letter.toUpperCase())} $ssl_client_escaped_cert;`,
    ].join('\n');
    if (format === 'rfc9440_client_cert') return `${HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT[format]}: :<base64 DER>:`;
    return entries.headers
        .map((entry) => `${String(entry.value ?? entry.declaration?.default ?? '')}: <${HOME_CERTIFICATE_HEADER_FIELDS.get(entry.key) ?? 'value'}>`)
        .join('\n');
}

export type HomeCertificateTestAnswer = Readonly<{
    tone: 'success' | 'warning';
    title: string;
    body: string;
    /** The setting the answer points to, opened from a link under it. */
    section: HomeCertificateSectionId | null;
}>;

/**
 * What a Test found (Plan 2 HC6, lab hc6): one answer per result the Home can give. The Home names only a safe reason,
 * and the browser page origin explains when the Test could not send a certificate.
 */
export function homeCertificateTestAnswer(result: HomeMtlsTestResultV1, home: string, serverId: string): HomeCertificateTestAnswer {
    if (result.status === 'recognized') {
        const name = result.identity.displayName?.trim() || null;
        switch (result.eligibility) {
            case 'existing':
                return {
                    tone: 'success',
                    title: t('homeGovernance.certificate.testRecognisedTitle', { home }),
                    body: name ? t('homeGovernance.certificate.testExistingAccount', { name }) : t('homeGovernance.certificate.testExistingAccountUnnamed'),
                    section: null,
                };
            case 'restore_required':
                return {
                    tone: 'success',
                    title: t('homeGovernance.certificate.testRecognisedTitle', { home }),
                    body: t('homeGovernance.certificate.testEncryptedAccount'),
                    section: null,
                };
            case 'would_provision':
                return {
                    tone: 'success',
                    title: t('homeGovernance.certificate.testRecognisedTitle', { home }),
                    body: name ? t('homeGovernance.certificate.testNewAccount', { name }) : t('homeGovernance.certificate.testNewAccountUnnamed'),
                    section: 'newAccounts',
                };
            case 'invitation_required':
                return {
                    tone: 'warning',
                    title: t('homeGovernance.certificate.testInvitationTitle'),
                    body: t('homeGovernance.certificate.testInvitationBody'),
                    section: 'newAccounts',
                };
            case 'not_connected':
                return {
                    tone: 'warning',
                    title: t('homeGovernance.certificate.testNotConnectedTitle'),
                    body: t('homeGovernance.certificate.testNotConnectedBody'),
                    section: 'newAccounts',
                };
        }
    }
    switch (result.reason) {
        case 'setup_required':
            return { tone: 'warning', title: t('homeGovernance.certificate.testSetupTitle'), body: t('homeGovernance.certificate.testSetupBody'), section: 'gateway' };
        case 'restart_required':
            return { tone: 'warning', title: t('homeGovernance.certificate.testRestartTitle'), body: t('homeGovernance.certificate.testRestartBody'), section: null };
        case 'connection_required':
            return { tone: 'warning', title: t('homeGovernance.certificate.testConnectionTitle'), body: t('homeGovernance.certificate.testConnectionBody', { home }), section: 'gateway' };
        case 'certificate_required': {
            const title = t('homeGovernance.certificate.testNoCertificateTitle');
            const page = readWebBrowserPageOrigin();
            const target = page ? resolveSavedHomeCertificateTarget({ serverId }) : null;
            const homeOrigin = target ? new URL(target.certificateTarget.applicationUrl).origin : null;
            if (page && homeOrigin && page.origin !== homeOrigin) {
                return { tone: 'warning', title, body: t('homeGovernance.certificate.testOtherOriginBody', { home: homeOrigin }), section: null };
            }
            return { tone: 'warning', title, body: t('homeGovernance.certificate.testNoCertificateBody'), section: 'gateway' };
        }
        case 'not_eligible':
            return { tone: 'warning', title: t('homeGovernance.certificate.testNotEligibleTitle'), body: t('homeGovernance.certificate.testNotEligibleBody'), section: 'recognise' };
    }
}
