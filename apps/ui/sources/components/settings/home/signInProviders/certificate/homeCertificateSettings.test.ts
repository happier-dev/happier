import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { describe, expect, it, vi } from 'vitest';

import {
    homeGovernanceProjectionFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';

// `t` is the testkit-owned text boundary: these assertions are about which words a fact maps to, not one locale.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});

const {
    homeCertificateDirtySections,
    homeCertificateSetupKey,
    readHomeCertificateMethod,
    resolveHomeCertificateStatus,
    selectHomeCertificateEntries,
    stageHomeCertificateAutomatic,
    stageTrustedProxies,
} = await import('./homeCertificateSettings');
const { buildHomeSettingWrite } = await import('../../governance/homeSettingDraft');
const { homeCertificateHeaderTemplate, homeCertificateIdentityOptions, homeCertificateSectionValue, homeCertificateStateLine } = await import('./homeCertificatePresentation');

const MTLS = 'HAPPIER_FEATURE_AUTH_MTLS__';
const entry = (key: string, overrides?: Partial<HomeSettingEntryV1>) => homeSettingEntryFixture(key, {
    declaration: { type: 'string', section: 'features', group: 'mtls' },
    ...overrides,
});

function certificateSettings(overrides: Readonly<Record<string, Partial<HomeSettingEntryV1>>> = {}) {
    const keys = {
        [`${MTLS}IDENTITY_SOURCE`]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'san_upn', 'subject_cn', 'fingerprint'] } } },
        [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
        [`${MTLS}AUTO_PROVISION`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
        [`${MTLS}ALLOWED_ISSUERS`]: {},
        [`${MTLS}ALLOWED_EMAIL_DOMAINS`]: { declaration: { type: 'list', section: 'features', group: 'mtls' } },
        HAPPIER_SERVER_TRUST_PROXY: { apply: 'restart', applied: { value: null, pending: false }, declaration: { type: 'string', section: 'server' } },
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { value: false, declaration: { type: 'boolean', section: 'features' } },
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: { declaration: { type: 'string', section: 'features' } },
    } satisfies Record<string, Partial<HomeSettingEntryV1>>;
    const settings = homeSettingsProjectionFixture({
        revision: 3,
        entries: Object.entries({ ...overrides, ...keys }).map(([key, base]) => entry(key, { ...base, ...overrides[key] } as Partial<HomeSettingEntryV1>)),
    });
    return { settings, entries: selectHomeCertificateEntries(settings)! };
}

function projectionWithMethod(method?: Readonly<{ on: boolean; fixedBy?: string }>) {
    const projection = homeGovernanceProjectionFixture();
    if (!method) return projection;
    projection.authenticationOptions = {
        ...projection.authenticationOptions,
        methods: [
            ...projection.authenticationOptions.methods,
            { id: 'mtls', actions: [{ id: 'login', enabled: method.on, mode: 'either' }], ...(method.fixedBy ? { fixedBy: method.fixedBy } : {}) },
        ],
    };
    return projection;
}

describe('Certificate state line', () => {
    it('is not set up until the Home holds a certificate choice of its own, whatever the proxy list says', () => {
        const { entries } = certificateSettings({ HAPPIER_SERVER_TRUST_PROXY: { value: '10.0.0.4', source: 'home' } });
        expect(resolveHomeCertificateStatus(entries, readHomeCertificateMethod(projectionWithMethod())).state).toEqual({ kind: 'not_set_up' });
    });

    it('never calls a configured certificate ready while the server trusts every address or none is listed', () => {
        const method = readHomeCertificateMethod(projectionWithMethod({ on: false }));
        const trustsAll = certificateSettings({
            [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: 'true', source: 'home' },
        });
        expect(homeCertificateStateLine(resolveHomeCertificateStatus(trustsAll.entries, method).state)).toBe('homeGovernance.certificate.stateTrustsEveryAddress');
        const none = certificateSettings({ [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' } });
        expect(homeCertificateStateLine(resolveHomeCertificateStatus(none.entries, method).state)).toBe('homeGovernance.certificate.stateNeedsAddress');
        // A network range is a proxy list the server refuses for certificates: "off, turn it on" would never work.
        const range = certificateSettings({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.0/16', source: 'home', applied: { value: '10.20.0.0/16', pending: false } },
        });
        expect(homeCertificateStateLine(resolveHomeCertificateStatus(range.entries, method).state)).toBe('homeGovernance.certificate.stateNeedsAddress');
        expect(homeCertificateSectionValue('gateway', { entries: range.entries, draft: {}, projection: projectionWithMethod(), dirty: false }))
            .toBe('homeGovernance.certificate.needsSetup');
    });

    it('says a saved proxy list waits for a restart before it says on or off', () => {
        const pending = certificateSettings({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.0.0.4', source: 'home', applied: { value: null, pending: true } },
        });
        expect(resolveHomeCertificateStatus(pending.entries, readHomeCertificateMethod(projectionWithMethod({ on: true }))).state).toEqual({ kind: 'restart_needed' });
        const running = certificateSettings({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.0.0.4', source: 'home', applied: { value: '10.0.0.4', pending: false } },
        });
        expect(homeCertificateStateLine(resolveHomeCertificateStatus(running.entries, readHomeCertificateMethod(projectionWithMethod({ on: true }))).state)).toBe('homeGovernance.certificate.stateOn');
        expect(homeCertificateStateLine(resolveHomeCertificateStatus(running.entries, readHomeCertificateMethod(projectionWithMethod({ on: false }))).state)).toBe('homeGovernance.certificate.stateOff');
    });

    it('says the deployment decides when it fixes the method, before any readiness fact', () => {
        const { entries } = certificateSettings();
        const state = resolveHomeCertificateStatus(entries, readHomeCertificateMethod(projectionWithMethod({ on: true, fixedBy: 'HAPPIER_FEATURE_AUTH_MTLS__ENABLED' }))).state;
        expect(homeCertificateStateLine(state)).toBe('homeGovernance.certificate.stateLockedOn');
    });
});

describe('Certificate Save', () => {
    const CHOICES = [
        { key: `${MTLS}IDENTITY_SOURCE`, byDefault: 'san_email', other: 'san_upn' },
        { key: `${MTLS}FORWARDED_FORMAT`, byDefault: 'legacy_headers', other: 'nginx_escaped_pem' },
    ] as const;
    const choice = (key: string, byDefault: string, overrides: Partial<HomeSettingEntryV1>) => entry(key, {
        declaration: { type: 'enum', section: 'features', group: 'mtls', default: byDefault }, ...overrides,
    });

    it.each(CHOICES)('keeps $key recorded when it goes back to the default', ({ key, byDefault, other }) => {
        const saved = choice(key, byDefault, { value: other, source: 'home' });
        expect(buildHomeSettingWrite([saved], { [key]: { kind: 'value', value: byDefault } })).toEqual({ ok: true, values: { [key]: byDefault }, changed: true });
    });

    it.each(CHOICES)('records $key as it is, once, also under a deployment lock', ({ key, byDefault, other }) => {
        const write = (overrides: Partial<HomeSettingEntryV1>, value: string) =>
            buildHomeSettingWrite([choice(key, byDefault, overrides)], { [key]: { kind: 'value', value } });
        const nothing = { ok: true, values: {}, changed: false };
        const locked = { value: other, source: 'deployment', fixed: true } as const;
        expect(write({ value: byDefault }, byDefault)).toEqual({ ok: true, values: { [key]: byDefault }, changed: true });
        expect(write(locked, other)).toEqual({ ok: true, values: { [key]: other }, changed: true });
        // The lock still refuses another value, and a recorded choice has nothing left to write.
        expect(write(locked, byDefault)).toEqual(nothing);
        expect(write({ ...locked, recordedMappingValue: other }, other)).toEqual(nothing);
        expect(write({ value: byDefault, source: 'home' }, byDefault)).toEqual(nothing);
    });

    it('counts the forwarded format as a gateway edit and as part of the setup a Test checked', () => {
        const key = `${MTLS}FORWARDED_FORMAT`;
        const { entries: headers } = certificateSettings({ [key]: { value: 'legacy_headers' } });
        const { entries: whole } = certificateSettings({ [key]: { value: 'rfc9440_client_cert' } });
        const projection = projectionWithMethod();
        expect(homeCertificateSetupKey(whole, projection)).not.toBe(homeCertificateSetupKey(headers, projection));
        expect(homeCertificateDirtySections(headers, { [key]: { kind: 'value', value: 'rfc9440_client_cert' } })).toEqual(new Set(['gateway']));
    });

    it('records an unrecorded gateway format with a new identity field, and leaves a recorded one alone', () => {
        const [source, format] = CHOICES;
        const write = (overrides: Partial<HomeSettingEntryV1>) => buildHomeSettingWrite([
            choice(source.key, source.byDefault, { value: source.byDefault }),
            choice(format.key, format.byDefault, { value: format.other, source: 'deployment', fixed: true, ...overrides }),
        ], { [source.key]: { kind: 'value', value: source.other } });
        expect(write({})).toMatchObject({ values: { [source.key]: source.other, [format.key]: format.other } });
        expect(write({ recordedMappingValue: format.other })).toEqual({ ok: true, values: { [source.key]: source.other }, changed: true });
    });

    it('stages nothing when the edited proxy list equals the saved one', () => {
        const { entries } = certificateSettings({ HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4, 10.20.0.5', source: 'home' } });
        expect(stageTrustedProxies(entries.trustedProxies!, ['10.20.0.4', '10.20.0.5'])).toBeNull();
    });
});

describe('Sign in automatically', () => {
    it('names Certificate when turned on and leaves another provider alone until then', () => {
        const { entries } = certificateSettings({
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { value: true, source: 'home' },
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: { value: 'github', source: 'home' },
        });
        const on = stageHomeCertificateAutomatic(entries, {}, true);
        expect(on).toEqual({
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { kind: 'value', value: true },
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: { kind: 'value', value: 'mtls' },
        });
        // Back off: the saved provider stays, nothing is staged.
        expect(stageHomeCertificateAutomatic(entries, on, false)).toEqual({});
        expect(homeCertificateDirtySections(entries, on)).toEqual(new Set(['opening']));
    });

    it('returns to manual entry only when Certificate was the automatic one', () => {
        const { entries } = certificateSettings({
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { value: true, source: 'home' },
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: { value: 'mtls', source: 'home' },
        });
        expect(stageHomeCertificateAutomatic(entries, {}, false)).toEqual({
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { kind: 'value', value: false },
        });
    });
});

describe('Certificate card words', () => {
    it('names each identity header by its own field, even when the Home omits one', () => {
        const { entries } = certificateSettings({
            [`${MTLS}FORWARDED_EMAIL_HEADER`]: { value: 'x-client-email' },
            [`${MTLS}FORWARDED_FINGERPRINT_HEADER`]: { value: 'x-client-fingerprint' },
        });
        expect(homeCertificateHeaderTemplate(entries, 'nginx_escaped_pem')).toBe([
            'ssl_verify_client on;',
            'ssl_client_certificate /etc/nginx/client-ca.pem;',
            'proxy_set_header X-Happier-Client-Cert $ssl_client_escaped_cert;',
        ].join('\n'));
        expect(homeCertificateHeaderTemplate(entries, 'legacy_headers')).toBe('x-client-email: <email>\nx-client-fingerprint: <fingerprint>');
    });

    it('offers only the fields this Home declares, in the card order', () => {
        const { entries } = certificateSettings({
            [`${MTLS}IDENTITY_SOURCE`]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['fingerprint', 'ad_sid', 'san_email', 'unknown_field'] } } },
        });
        expect(homeCertificateIdentityOptions(entries.identitySource, 'rfc9440_client_cert').map((option) => option.id)).toEqual(['san_email', 'ad_sid', 'fingerprint']);
    });

    it('says an edited row as what Save would write, marked not saved', () => {
        const { entries } = certificateSettings({ [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' } });
        const projection = projectionWithMethod({ on: true });
        const draft = { [`${MTLS}IDENTITY_SOURCE`]: { kind: 'value', value: 'fingerprint' } } as const;
        expect(homeCertificateSectionValue('recognise', { entries, draft: {}, projection, dirty: false })).toBe('homeGovernance.certificate.identityEmail');
        expect(homeCertificateSectionValue('recognise', { entries, draft, projection, dirty: true }))
            .toBe('homeGovernance.certificate.notSaved:{"value":"homeGovernance.certificate.identityFingerprint"}');
    });

    it.each([
        ['both apply, nothing chosen', ['plain', 'e2ee'], null, null, 'homeGovernance.signInPolicy.accountTypesBoth'],
        ['both could be chosen, but one applies until then', ['plain', 'e2ee'], 'e2ee', null, 'homeGovernance.certificate.accountE2ee'],
        ['Policies allows both', ['plain', 'e2ee'], null, ['plain', 'e2ee'], 'homeGovernance.signInPolicy.accountTypesBoth'],
        ['Policies allows encrypted only', ['plain', 'e2ee'], null, ['e2ee'], 'homeGovernance.certificate.accountE2ee'],
        ['Policies allows readable only', ['plain', 'e2ee'], null, ['plain'], 'homeGovernance.certificate.accountPlain'],
        ['the installation allows encrypted only', ['e2ee'], 'e2ee', ['plain', 'e2ee'], 'homeGovernance.certificate.accountE2ee'],
    ] as const)('names the account types people can create: %s', (_name, installation, applies, chosen, label) => {
        const projection = projectionWithMethod({ on: true });
        projection.authenticationOptions = {
            ...projection.authenticationOptions,
            permittedAccountModes: [...installation],
            recommendedProvisioningMode: applies,
        };
        projection.policy.authentication = {
            status: 'narrowed', enabledMethodIds: null, signInServiceDisabled: false, permittedAccountModes: chosen && [...chosen],
            recommendedProvisioningMode: null, admission: null, anonymousSignup: null, storagePolicy: null,
        };
        expect(homeCertificateSectionValue('accountType', { entries: certificateSettings().entries, draft: {}, projection, dirty: false })).toBe(label);
    });
});
