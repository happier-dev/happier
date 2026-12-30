import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePersonalHomeAdmission, resolveSetupSurfacePolicy } from '../server/setup/setupSurfacePolicy';
import { getFeatureBuildPolicyDecision } from '../features/featureBuildPolicy';
import { readConfiguredServerUrlEnv } from '../server/readConfiguredServerUrlEnv';
import type { HappierWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';

function desktopPolicy(value: Record<string, unknown> | string, managed?: HappierWebRuntimeConfig['organizationPolicyManaged']) {
    setDesktopRuntimeConfig({
        organizationPolicyJson: typeof value === 'string' ? value : JSON.stringify({ schemaVersion: 1, organization: 'Example', ...value }),
        organizationPolicyManaged: managed,
    });
}

function setDesktopRuntimeConfig(config: HappierWebRuntimeConfig) {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('document', {});
    vi.stubGlobal('window', { location: { hostname: 'tauri.localhost' }, __HAPPIER_WEB_RUNTIME_CONFIG__: config });
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('organization policy setup and feature consumers', () => {
    it('names the organization behind a denied feature so Settings shows it as managed, not missing', async () => {
        desktopPolicy({ supportUrl: 'https://help.example.test', features: { deny: ['bots'] } });
        const { getOrganizationPolicyFeatureDenial } = await import('./organizationPolicy');
        expect(getFeatureBuildPolicyDecision('bots')).toBe('deny');
        expect(getOrganizationPolicyFeatureDenial('bots')).toEqual({ organization: 'Example', supportUrl: 'https://help.example.test' });
        expect(getOrganizationPolicyFeatureDenial('workflows')).toBeNull();
        const { resolveFeatureToggleSetting } = await import('@/components/settings/features/featuresSettings');
        expect(resolveFeatureToggleSetting('bots')).toBeDefined();
    });

    it.each(['automations', 'workflows'])('explains a managed Workflows denial written as %s', async (spelling) => {
        desktopPolicy({ supportUrl: 'https://help.example.test', features: { deny: [spelling] } });
        const { getOrganizationPolicyFeatureDenial } = await import('./organizationPolicy');
        expect(getFeatureBuildPolicyDecision('workflows')).toBe('deny');
        for (const feature of ['workflows', 'automations'] as const) {
            expect(getOrganizationPolicyFeatureDenial(feature)).toEqual({
                organization: 'Example', supportUrl: 'https://help.example.test',
            });
        }
    });

    it('allows an explicit Personal Home choice above a policy default and below a policy lock', () => {
        desktopPolicy({ personalHome: { value: 'offer', locked: false } });
        expect(resolvePersonalHomeAdmission(undefined, { host: true, personalHome: 'auto' })).toBe('auto');
        expect(resolvePersonalHomeAdmission(undefined, { host: true })).toBe('offer');
        desktopPolicy({ personalHome: { value: 'off', locked: true } });
        expect(resolvePersonalHomeAdmission(undefined, { host: true, personalHome: 'auto' })).toBe('off');
    });

    it('fails new-install admission closed for invalid policy even with explicit choice', () => {
        desktopPolicy('{invalid');
        expect(resolvePersonalHomeAdmission(undefined, { host: true, personalHome: 'auto' })).toBe('off');
        expect(resolveSetupSurfacePolicy().relay.allowRelaySelection).toBe(false);
    });

    it('projects the locked Home over an explicit environment Home through existing enforcement', () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', 'https://user.example.test');
        desktopPolicy({ home: { url: 'https://company.example.test', locked: true } });
        expect(readConfiguredServerUrlEnv()).toBe('https://company.example.test');
        expect(resolveSetupSurfacePolicy().relay).toMatchObject({ allowRelaySelection: false, enforcedServerUrl: 'https://company.example.test' });
    });

    it('uses the same managed-over-file precedence during desktop setup', () => {
        const file = { home: { url: 'https://file.example.test', locked: true } };
        desktopPolicy(file, { status: 'present', raw: JSON.stringify({
            schemaVersion: 3, organization: 'Managed', home: { url: 'https://managed.example.test', locked: true },
        }) });
        expect(readConfiguredServerUrlEnv()).toBe('https://managed.example.test');
        desktopPolicy(file, { status: 'invalid', error: { path: '$', code: 'managed_payload_type_invalid' } });
        expect(resolvePersonalHomeAdmission(undefined, { host: true, personalHome: 'auto' })).toBe('off');
    });

    it('decodes raw file observations with the CLI causes, subordinate to managed policy', async () => {
        const { readOrganizationPolicy } = await import('./organizationPolicy');
        const path = '/etc/happier/policy.json';
        const malformed = { status: 'present', raw: [0xff], path } as const;
        setDesktopRuntimeConfig({ organizationPolicyFile: { status: 'unreadable', path } });
        expect(readOrganizationPolicy()).toMatchObject({ status: 'invalid', error: { code: 'file_unreadable', path } });
        setDesktopRuntimeConfig({ organizationPolicyFile: malformed });
        expect(readOrganizationPolicy()).toMatchObject({ status: 'invalid', error: { code: 'invalid_utf8', path } });
        setDesktopRuntimeConfig({
            organizationPolicyFile: malformed,
            organizationPolicyManaged: { status: 'present', raw: JSON.stringify({ schemaVersion: 3, organization: 'Managed' }) },
        });
        expect(readOrganizationPolicy()).toMatchObject({ status: 'loaded', source: { kind: 'macos_managed', shadowedFile: true } });
    });

    it('reports the same typed file causes from an earlier desktop initializer', async () => {
        const { readOrganizationPolicy } = await import('./organizationPolicy');
        const path = '/etc/happier/policy.json';
        setDesktopRuntimeConfig({ organizationPolicyError: { path, code: 'organization_policy_unreadable' } });
        expect(readOrganizationPolicy()).toMatchObject({ status: 'invalid', error: { code: 'file_unreadable', path } });
        setDesktopRuntimeConfig({ organizationPolicyError: { path, code: 'organization_policy_invalid_utf8' } });
        expect(readOrganizationPolicy()).toMatchObject({ status: 'invalid', error: { code: 'invalid_utf8', path } });
    });

    it('feeds policy denials into the build policy while retaining build restrictions', () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'voice');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW', 'deployments');
        desktopPolicy({ features: { deny: ['deployments'] } });
        expect(getFeatureBuildPolicyDecision('deployments')).toBe('deny');
        expect(getFeatureBuildPolicyDecision('voice')).toBe('deny');
        desktopPolicy({});
        expect(getFeatureBuildPolicyDecision('deployments')).toBe('allow');
    });

    it('refuses a locked certificate in a host without a managed grant provider', async () => {
        desktopPolicy({
            schemaVersion: 4,
            home: {
                url: 'https://company.example.test:8443/home', locked: true,
                clientCertificate: { reference: 'desktop-grant', locked: true },
            },
        });
        const { prepareHomeClientCertificateEndpoint } = await import('@/sync/runtime/homeClientCertificates/runtime');
        await expect(prepareHomeClientCertificateEndpoint('https://company.example.test:8443/home', null))
            .rejects.toMatchObject({ code: 'client_certificate_unsupported' });
        await expect(prepareHomeClientCertificateEndpoint('https://company.example.test:9443/home', null)).resolves.toBeNull();
    });

    it('does not apply native policy fields to an ordinary web client', () => {
        desktopPolicy({ home: { url: 'https://company.example.test', locked: true } });
        vi.stubGlobal('isTauri', false);
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', 'https://web.example.test');
        expect(readConfiguredServerUrlEnv()).toBe('https://web.example.test');
        expect(resolveSetupSurfacePolicy().relay.allowRelaySelection).toBe(true);
    });
});
