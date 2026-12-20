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
    identitySource: 'HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE',
    allowedEmailDomains: 'HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS',
    allowedIssuers: 'HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS',
    forwardedEmailHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER',
    forwardedUpnHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER',
    forwardedSubjectHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_SUBJECT_HEADER',
    forwardedFingerprintHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER',
    forwardedIssuerHeader: 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER',
});
export const HOME_TRUSTED_PROXIES_KEY = 'HAPPIER_SERVER_TRUST_PROXY';

const certificateKeys: ReadonlySet<string> = new Set(Object.values(HOME_CERTIFICATE_SETTING_KEYS));

/** AM-12: these registry groups (and the certificate keys) are rehosted on Sign-in providers, with the same settings writer. */
export function isHomeSignInPlatformSetting(entry: Readonly<{ group?: string; key?: string }>): boolean {
    if (entry.key !== undefined && certificateKeys.has(entry.key)) return true;
    return entry.group === 'workos' || entry.group === 'github' || entry.group === 'oauth';
}
