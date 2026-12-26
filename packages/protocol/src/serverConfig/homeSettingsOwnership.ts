/** Registry keys whose Home-side values belong to the governance policy document. */
export const HOME_AUTH_METHOD_ENABLE_KEYS: Readonly<Record<string, string>> = Object.freeze({
    key_challenge: 'HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED',
    email_password: 'HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED',
    mtls: 'HAPPIER_FEATURE_AUTH_MTLS__ENABLED',
});
export const HOME_ANONYMOUS_SIGNUP_KEY = 'AUTH_ANONYMOUS_SIGNUP_ENABLED';
export const HOME_STORAGE_POLICY_KEY = 'HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY';
export const HOME_KEYLESS_ACCOUNTS_KEY = 'HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED';

const governanceKeys: ReadonlySet<string> = new Set([
    ...Object.values(HOME_AUTH_METHOD_ENABLE_KEYS),
    HOME_ANONYMOUS_SIGNUP_KEY, HOME_STORAGE_POLICY_KEY, HOME_KEYLESS_ACCOUNTS_KEY,
]);

export function isHomeGovernanceSettingKey(key: string): boolean {
    return governanceKeys.has(key);
}

/**
 * The certificate sign-in settings the Sign-in providers Certificate editor owns (Plan 2 U1 "Settings ownership"):
 * how people are recognised, which issuers and domains count, what the gateway forwards and whether a first
 * sign-in creates an account. The method switch stays with governance (`HOME_AUTH_METHOD_ENABLE_KEYS.mtls`); the
 * trusted proxy list stays the shared Home key its own Server settings row also edits.
 */
export const HOME_CERTIFICATE_SETTING_KEYS = Object.freeze({
    autoProvision: 'HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION',
    trustForwardedHeaders: 'HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS',
    forwardedFormat: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT',
    identitySource: 'HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE',
    allowedEmailDomains: 'HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS',
    allowedIssuers: 'HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS',
    forwardedEmailHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER',
    forwardedUpnHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER',
    forwardedSubjectHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_SUBJECT_HEADER',
    forwardedFingerprintHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER',
    forwardedIssuerHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER',
});
/**
 * The Home's one automatic sign-in and the method it opens. Any method can be that one, so Server settings edits both;
 * the certificate setup's "When people open Happier" only offers the certificate.
 */
export const HOME_AUTOMATIC_SIGN_IN_KEYS = Object.freeze({
    enabled: 'HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED',
    providerId: 'HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID',
});
const LEGACY_CERTIFICATE_IDENTITY_SOURCES = Object.freeze(['san_email', 'san_upn', 'subject_cn', 'fingerprint'] as const);
export const HOME_CERTIFICATE_DIRECTORY_ID_SOURCE = 'ad_sid';
export const HOME_CERTIFICATE_IDENTITY_SOURCES = Object.freeze([...LEGACY_CERTIFICATE_IDENTITY_SOURCES, HOME_CERTIFICATE_DIRECTORY_ID_SOURCE] as const);

/** Identity sources that can be obtained from each forwarded input format. */
export const HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT = Object.freeze({
    legacy_headers: LEGACY_CERTIFICATE_IDENTITY_SOURCES,
    nginx_escaped_pem: HOME_CERTIFICATE_IDENTITY_SOURCES,
    rfc9440_client_cert: HOME_CERTIFICATE_IDENTITY_SOURCES,
});

export type HomeCertificateForwardedFormat = keyof typeof HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT;
export const HOME_CERTIFICATE_FORWARDED_FORMATS = Object.freeze(
    Object.keys(HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT) as HomeCertificateForwardedFormat[],
);

/** The one header that carries the whole forwarded certificate, for each format that sends it whole. */
export const HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT = Object.freeze({
    nginx_escaped_pem: 'x-happier-client-cert',
    rfc9440_client_cert: 'client-cert',
} as const satisfies Record<Exclude<HomeCertificateForwardedFormat, 'legacy_headers'>, string>);

export const HOME_TRUSTED_PROXIES_KEY = 'HAPPIER_SERVER_TRUST_PROXY';

const certificateKeys: ReadonlySet<string> = new Set(Object.values(HOME_CERTIFICATE_SETTING_KEYS));

/** Whether the certificate setup on Sign-in providers is the one place that edits `key`. */
export function isHomeCertificateSetupSetting(key: string): boolean {
    // Only gateway mode works. Deployments can still set the mode.
    return key === 'HAPPIER_FEATURE_AUTH_MTLS__MODE' || certificateKeys.has(key);
}

/** AM-12: these registry groups (and the certificate setup's keys) are rehosted on Sign-in providers, with the same settings writer. */
export function isHomeSignInPlatformSetting(entry: Readonly<{ group?: string; key?: string }>): boolean {
    if (entry.key !== undefined && isHomeCertificateSetupSetting(entry.key)) return true;
    return entry.group === 'workos' || entry.group === 'github' || entry.group === 'oauth';
}
