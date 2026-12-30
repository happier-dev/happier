import * as React from 'react';
import { Platform, View } from 'react-native';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';

const nativePolicy = vi.hoisted(() => ({
    read: vi.fn<() => Promise<string | null>>(),
    onChange: undefined as (() => void) | undefined,
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        readManagedOrganizationPolicy: nativePolicy.read,
        addListener: (_event: string, listener: () => void) => { nativePolicy.onChange = listener; },
    },
}));
installUiListsCommonModuleMocks({ text: () => vi.importActual('@/text') });
afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });
await import('./OrganizationPolicyFieldNotice');

describe('organization policy diagnostic', () => {
    it('renders only the selected Machine’s published policy, including offline last-reported facts', async () => {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Local Policy' }),
        } });
        const { OrganizationPolicyMachineNotice } = await import('./OrganizationPolicyMachineNotice');
        const screen = await renderScreen(<OrganizationPolicyMachineNotice />);
        expect(screen.findByTestId('machine-organization-policy-unknown')).not.toBeNull();
        await screen.update(<OrganizationPolicyMachineNotice summary={{ status: 'managed', organization: 'Remote Policy', lockedFields: [],
            limits: { permissionCeiling: 'default' } }} lastReported />);
        expect(screen.findByTestId('machine-organization-policy-last-reported')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Remote Policy');
        expect(screen.getTextContent()).not.toContain('Local Policy');
        await screen.update(<OrganizationPolicyMachineNotice summary={{ status: 'invalid' }} />);
        expect(screen.findByTestId('machine-organization-policy-invalid')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Remote Policy');
        await screen.update(<OrganizationPolicyMachineNotice summary={{ status: 'unmanaged' }} />);
        expect(screen.findByTestId('machine-organization-policy-unmanaged')).not.toBeNull();
    });

    it('stays quiet above the New Session composer unless an organization manages the Machine or its policy needs attention', async () => {
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {} });
        const { OrganizationPolicyMachineNotice } = await import('./OrganizationPolicyMachineNotice');
        const screen = await renderScreen(<OrganizationPolicyMachineNotice placement="composer" />);
        expect(screen.getTextContent()).toBe('');
        await screen.update(<OrganizationPolicyMachineNotice placement="composer" summary={{ status: 'unmanaged' }} />);
        expect(screen.getTextContent()).toBe('');
        await screen.update(<OrganizationPolicyMachineNotice placement="composer" summary={{ status: 'managed', organization: 'Remote Policy',
            lockedFields: ['home'], limits: { permissionCeiling: 'default' } }} />);
        expect(screen.findByTestId('machine-organization-policy-composer-managed')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Remote Policy');
        await screen.update(<OrganizationPolicyMachineNotice placement="composer" summary={{ status: 'invalid' }} />);
        expect(screen.findByTestId('machine-organization-policy-composer-invalid')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Remote Policy');
    });

    it('shows the typed failure beside usable app content without leaking policy values', async () => {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example Co',
                home: { url: 'invalid-private-value', locked: true } }),
        } });
        const { OrganizationPolicyDiagnostic } = await import('./OrganizationPolicyFieldNotice');
        const screen = await renderScreen(<>
            <OrganizationPolicyDiagnostic />
            <View testID="ordinary-app-content" />
        </>);
        expect(screen.findByTestId('organization-policy-invalid')).not.toBeNull();
        expect(screen.findByTestId('ordinary-app-content')).not.toBeNull();
        expect(screen.getTextContent()).toContain('home.url');
        expect(screen.getTextContent()).not.toContain('invalid-private-value');
    });

    it('does not display native policy diagnostics in a browser', async () => {
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyError: { path: '$', code: 'read_failed' },
        } });
        const { OrganizationPolicyDiagnostic } = await import('./OrganizationPolicyFieldNotice');
        const screen = await renderScreen(<OrganizationPolicyDiagnostic />);
        expect(screen.findByTestId('organization-policy-invalid')).toBeNull();
    });

    it('updates the mounted app diagnostic after managed policy is delivered and corrected', async () => {
        const previousOs = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...previousOs, value: 'android' });
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        try {
            const { OrganizationPolicyDiagnostic } = await import('./OrganizationPolicyFieldNotice');
            nativePolicy.read.mockResolvedValue(null);
            const screen = await renderScreen(<OrganizationPolicyDiagnostic />);
            await act(async () => { await initializeMobileOrganizationPolicy(); });
            expect(screen.findByTestId('organization-policy-invalid')).toBeNull();

            nativePolicy.read.mockResolvedValue(JSON.stringify({ schemaVersion: 1 }));
            await act(async () => {
                nativePolicy.onChange?.();
                await initializeMobileOrganizationPolicy();
            });
            expect(screen.findByTestId('organization-policy-invalid')).not.toBeNull();

            nativePolicy.read.mockResolvedValue(JSON.stringify({ schemaVersion: 1, organization: 'Example Co' }));
            await act(async () => {
                nativePolicy.onChange?.();
                await initializeMobileOrganizationPolicy();
            });
            expect(screen.findByTestId('organization-policy-invalid')).toBeNull();
        } finally {
            nativePolicy.read.mockResolvedValue(null);
            await act(async () => {
                nativePolicy.onChange?.();
                await initializeMobileOrganizationPolicy();
            });
            Object.defineProperty(Platform, 'OS', previousOs);
        }
    });
});
