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
    buildHomeCertificateWrite,
    homeCertificateDirtySections,
    readHomeCertificateMethod,
    resolveHomeCertificateState,
    selectHomeCertificateEntries,
    stageHomeCertificateAutomatic,
    stageTrustedProxies,
} = await import('./homeCertificateSettings');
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
        expect(resolveHomeCertificateState(entries, readHomeCertificateMethod(projectionWithMethod()))).toEqual({ kind: 'not_set_up' });
    });

    it('never calls a configured certificate ready while the server trusts every address or none is listed', () => {
        const method = readHomeCertificateMethod(projectionWithMethod({ on: false }));
        const trustsAll = certificateSettings({
            [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: 'true', source: 'home' },
        });
        expect(homeCertificateStateLine(resolveHomeCertificateState(trustsAll.entries, method))).toBe('homeGovernance.certificate.stateTrustsEveryAddress');
        const none = certificateSettings({ [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' } });
        expect(homeCertificateStateLine(resolveHomeCertificateState(none.entries, method))).toBe('homeGovernance.certificate.stateNeedsAddress');
    });

    it('says a saved proxy list waits for a restart before it says on or off', () => {
        const pending = certificateSettings({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.0.0.4', source: 'home', applied: { value: null, pending: true } },
        });
        expect(resolveHomeCertificateState(pending.entries, readHomeCertificateMethod(projectionWithMethod({ on: true })))).toEqual({ kind: 'restart_needed' });
        const running = certificateSettings({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
            HAPPIER_SERVER_TRUST_PROXY: { value: '10.0.0.4', source: 'home', applied: { value: '10.0.0.4', pending: false } },
        });
        expect(homeCertificateStateLine(resolveHomeCertificateState(running.entries, readHomeCertificateMethod(projectionWithMethod({ on: true }))))).toBe('homeGovernance.certificate.stateOn');
        expect(homeCertificateStateLine(resolveHomeCertificateState(running.entries, readHomeCertificateMethod(projectionWithMethod({ on: false }))))).toBe('homeGovernance.certificate.stateOff');
    });

    it('says the deployment decides when it fixes the method, before any readiness fact', () => {
        const { entries } = certificateSettings();
        const state = resolveHomeCertificateState(entries, readHomeCertificateMethod(projectionWithMethod({ on: true, fixedBy: 'HAPPIER_FEATURE_AUTH_MTLS__ENABLED' })));
        expect(homeCertificateStateLine(state)).toBe('homeGovernance.certificate.stateLockedOn');
    });
});

describe('Certificate Save', () => {
    it('grants forwarded trust only with a saved gateway, in the same one write', () => {
        const { settings, entries } = certificateSettings();
        const draft = { HAPPIER_SERVER_TRUST_PROXY: stageTrustedProxies(entries.trustedProxies!, ['10.20.0.4', '10.20.0.5'])! };
        expect(buildHomeCertificateWrite(settings, entries, draft, { grantForwardedTrust: true })).toEqual({
            ok: true,
            changed: true,
            values: { HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4, 10.20.0.5', [`${MTLS}TRUST_FORWARDED_HEADERS`]: true },
        });
        expect(buildHomeCertificateWrite(settings, entries, draft, { grantForwardedTrust: false })).toEqual({
            ok: true,
            changed: true,
            values: { HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4, 10.20.0.5' },
        });
    });

    it('never grants trust the deployment turned off', () => {
        const { settings, entries } = certificateSettings({ [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, fixed: true, source: 'deployment' } });
        const draft = { HAPPIER_SERVER_TRUST_PROXY: stageTrustedProxies(entries.trustedProxies!, ['10.20.0.4'])! };
        const write = buildHomeCertificateWrite(settings, entries, draft, { grantForwardedTrust: true });
        expect(write.ok && write.values).toEqual({ HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4' });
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
        expect(homeCertificateHeaderTemplate(entries)).toBe('x-client-email: <email>\nx-client-fingerprint: <fingerprint>');
    });

    it('offers only the fields this Home declares, in the card order', () => {
        const { entries } = certificateSettings({
            [`${MTLS}IDENTITY_SOURCE`]: { declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['fingerprint', 'ad_sid', 'san_email', 'unknown_field'] } } },
        });
        expect(homeCertificateIdentityOptions(entries.identitySource).map((option) => option.id)).toEqual(['san_email', 'ad_sid', 'fingerprint']);
    });

    it('says an edited row as what Save would write, marked not saved', () => {
        const { entries } = certificateSettings({ [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', source: 'home' } });
        const projection = projectionWithMethod({ on: true });
        const draft = { [`${MTLS}IDENTITY_SOURCE`]: { kind: 'value', value: 'fingerprint' } } as const;
        expect(homeCertificateSectionValue('recognise', { entries, draft: {}, projection, dirty: false })).toBe('homeGovernance.certificate.identityEmail');
        expect(homeCertificateSectionValue('recognise', { entries, draft, projection, dirty: true }))
            .toBe('homeGovernance.certificate.notSaved:{"value":"homeGovernance.certificate.identityFingerprint"}');
    });
});
