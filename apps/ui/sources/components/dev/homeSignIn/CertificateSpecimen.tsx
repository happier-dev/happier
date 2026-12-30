import * as React from 'react';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { HomeSignInPlatformsSection } from '@/components/settings/home/signInProviders/HomeSignInPlatformsSection';
import { HomeCertificateReachContext, type HomeCertificateReach } from '@/components/settings/home/signInProviders/certificate/homeCertificateReach';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import {
    homeGovernanceProjectionFixture,
    homeReachabilityFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';

import { DeviceCertificateSpecimen } from './DeviceCertificateSpecimen';

export type CertificateSpecimenScene = 'new' | 'on' | 'restart' | 'locked';

const MTLS = 'HAPPIER_FEATURE_AUTH_MTLS__';
const mtls = { section: 'features', group: 'mtls' } as const;
const stored = (value: unknown): Partial<HomeSettingEntryV1> => ({ value, source: 'home' });
const deployment = (value: unknown): Partial<HomeSettingEntryV1> => ({ value, source: 'deployment', fixed: true });

function certificateEntries(scene: CertificateSpecimenScene): HomeSettingEntryV1[] {
    const configured = scene !== 'new';
    const base: Record<string, Partial<HomeSettingEntryV1>> = {
        [`${MTLS}IDENTITY_SOURCE`]: {
            value: 'san_email',
            declaration: { type: 'enum', ...mtls, bounds: { values: ['san_email', 'san_upn', 'subject_cn', 'fingerprint'] }, default: 'san_email' },
        },
        [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, declaration: { type: 'boolean', ...mtls, default: false } },
        [`${MTLS}AUTO_PROVISION`]: { value: false, declaration: { type: 'boolean', ...mtls, default: false } },
        [`${MTLS}ALLOWED_ISSUERS`]: { declaration: { type: 'string', ...mtls } },
        [`${MTLS}ALLOWED_EMAIL_DOMAINS`]: { declaration: { type: 'list', ...mtls } },
        [`${MTLS}FORWARDED_EMAIL_HEADER`]: { value: 'x-happier-client-email', declaration: { type: 'string', ...mtls } },
        [`${MTLS}FORWARDED_FINGERPRINT_HEADER`]: { value: 'x-happier-client-fingerprint', declaration: { type: 'string', ...mtls } },
        HAPPIER_SERVER_TRUST_PROXY: { apply: 'restart', applied: { value: null, pending: false }, declaration: { type: 'string', section: 'server' } },
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: { value: false, declaration: { type: 'boolean', section: 'features' } },
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: { declaration: { type: 'string', section: 'features' } },
    };
    const scenes: Record<CertificateSpecimenScene, Record<string, Partial<HomeSettingEntryV1>>> = {
        new: {},
        on: {
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: stored(true),
            [`${MTLS}AUTO_PROVISION`]: stored(true),
            [`${MTLS}ALLOWED_ISSUERS`]: stored('CN=Studio Issuing CA, O=Studio, C=DE'),
            [`${MTLS}ALLOWED_EMAIL_DOMAINS`]: stored(['studio.example.dev']),
            HAPPIER_SERVER_TRUST_PROXY: { ...stored('10.20.0.4, 10.20.0.5'), applied: { value: '10.20.0.4, 10.20.0.5', pending: false } },
        },
        restart: {
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: stored(true),
            HAPPIER_SERVER_TRUST_PROXY: { ...stored('10.20.0.4'), applied: { value: null, pending: true } },
        },
        locked: {
            [`${MTLS}IDENTITY_SOURCE`]: deployment('san_email'),
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: deployment(true),
            [`${MTLS}AUTO_PROVISION`]: deployment(true),
            HAPPIER_SERVER_TRUST_PROXY: { ...deployment('10.20.0.4'), applied: { value: '10.20.0.4', pending: false } },
        },
    };
    return Object.entries(base).map(([key, entry]) => homeSettingEntryFixture(key, {
        ...entry,
        ...(configured ? scenes[scene][key] : undefined),
        declaration: entry.declaration,
    }));
}

/**
 * Dev-only: the Certificate platform of Home › Sign-in providers (Plan 2 U1, lab `certificate-final-1220`), as an
 * owner (`edit`) or an administrator (`view`). Scenes: not set up (`new`, Set up opens first setup), configured and on
 * (`on`), saved and waiting on a restart (`restart`), and set by the deployment (`locked`). The Home answers at
 * studio.example.dev; writes go nowhere.
 */
export function CertificateSpecimen(props: Readonly<{ viewer: 'edit' | 'view'; scene: CertificateSpecimenScene }>) {
    const { scene, viewer } = props;
    const projection = React.useMemo(() => {
        const base = homeGovernanceProjectionFixture();
        const method = { id: 'mtls', actions: [{ id: 'login' as const, enabled: scene === 'on' || scene === 'locked', mode: 'either' as const }], ...(scene === 'locked' ? { fixedBy: 'HAPPIER_FEATURE_AUTH_MTLS__ENABLED' } : {}) };
        const withMethod = { ...base, authenticationOptions: { ...base.authenticationOptions, methods: [...base.authenticationOptions.methods, method] } };
        return viewer === 'view'
            ? { ...withMethod, capabilities: { ...withMethod.capabilities, manageAuthentication: false, manageHomeSettings: false } }
            : withMethod;
    }, [scene, viewer]);
    const settings = React.useMemo(() => homeSettingsProjectionFixture({ entries: certificateEntries(scene) }), [scene]);
    const context = React.useMemo<HomeAdministrationContext>(() => ({
        scope: { serverId: `specimen-certificate-${scene}`, accountId: 'specimen-owner' },
        homeName: 'Studio',
        projection,
        mutationsAvailable: true,
        approvalPending: false,
        refresh: () => {},
    }), [projection, scene]);
    const home = React.useMemo<HomeSettingsRead>(() => ({
        settings,
        loading: false,
        failure: null,
        reload: async () => {},
        adoptSettings: () => {},
    }), [settings]);
    const reach = React.useMemo<HomeCertificateReach>(() => ({
        reach: homeReachabilityFixture({ iroh: { availability: 'available', mode: 'disabled', modeFixed: false, state: 'retired', endpointId: null, failureReason: null } }),
        failure: null,
        adoptReach: () => {},
        reload: () => {},
    }), []);
    return (
        <ItemList>
            <PageHeader title="Sign-in providers" description="How people sign in to Studio." />
            <HomeCertificateReachContext.Provider value={reach}>
                <HomeSignInPlatformsSection context={context} home={home} />
            </HomeCertificateReachContext.Provider>
            <DeviceCertificateSpecimen />
        </ItemList>
    );
}
