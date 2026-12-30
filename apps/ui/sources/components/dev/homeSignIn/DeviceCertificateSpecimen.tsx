import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { canChooseHomeAddressCertificate, HomeAddressCertificateLink, HomeAddressCertificatePanel } from '@/components/homes/add/HomeAddressCertificate';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import type { HomeClientCertificateControl, HomeClientCertificateDisplay, HomeClientCertificateFailure } from '@/hooks/home/useHomeClientCertificate';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { EMPTY_HOME_CERTIFICATE_SELECTION } from '@/sync/runtime/homeClientCertificates/selection';
import { t } from '@/text';

const saved: HomeClientCertificateDisplay = {
    label: 'Studio work phone', issuer: 'Studio Issuing CA', expiresAt: Date.UTC(2050, 0, 1),
    status: 'available', managed: false, locked: false,
};

const exampleUses = [{ label: 'Research Home', address: 'https://studio.example.dev' }];
type DeviceExampleState = Partial<Omit<HomeClientCertificateControl, 'failure' | 'remedy'>> & {
    failure?: HomeClientCertificateFailure;
};

const scenes = [
    { id: 'none', state: {} },
    { id: 'checking', state: { phase: 'checking', candidate: saved } },
    { id: 'saved', state: { binding: saved } },
    { id: 'expired', state: { binding: { ...saved, status: 'expired', expiresAt: Date.UTC(2020, 0, 1) } } },
    { id: 'refused', state: { failure: { code: 'client_certificate_rejected' } } },
    { id: 'invalid-file', state: { failure: { code: 'client_certificate_import_invalid' } } },
    { id: 'wrong-password', state: { phase: 'password_required', failure: { code: 'client_certificate_import_authentication' } } },
    { id: 'shared', state: { binding: saved, readOtherUses: () => exampleUses } },
    { id: 'managed', state: { binding: { ...saved, label: 'Studio managed phone', managed: true, locked: true }, locked: true, policyLocked: true } },
] as const satisfies readonly { id: string; state: DeviceExampleState }[];

const ignore = () => {};
const settle = async () => {};

function deviceExample(state: DeviceExampleState): HomeClientCertificateControl {
    return {
        ...EMPTY_HOME_CERTIFICATE_SELECTION,
        origin: 'https://studio.example.dev',
        availability: 'native',
        locked: false,
        remedy: resolveHomeCertificateRemedy(state.failure, 'native', state.locked),
        readOtherUses: () => [],
        choose: async () => 'failed',
        cancel: ignore,
        remove: settle,
        readCertificateAttempt: () => null,
        takeCertificateAttempt: () => null,
        registerImportPasswordInput: ignore,
        submitImportPassword: settle,
        ...state,
    };
}

/** App controls with example state so the dev page can show native results on any platform. */
export function DeviceCertificateSpecimen() {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return (
        <ItemGroup title={t('settingsAccount.certificateOnThisDevice')}>
            {scenes.map(({ id, state }) => {
                const certificate = deviceExample(state);
                const testID = `device-certificate.${id}`;
                const otherUses = certificate.readOtherUses('studio');
                return (
                    <SectionContentRow key={id}>
                        {canChooseHomeAddressCertificate(certificate) && !certificate.binding ? (
                            <HomeAddressCertificateLink onPress={ignore} testID={`${testID}.choose`} />
                        ) : null}
                        <HomeAddressCertificatePanel certificate={certificate} onChoose={ignore} onRemove={ignore} testID={testID} />
                        {otherUses.length > 0 ? (
                            <HappierMetadata theme={pluginTheme} entries={otherUses.map(({ label, address }) => ({
                                label, value: toServerUrlDisplay(address),
                            }))} />
                        ) : null}
                    </SectionContentRow>
                );
            })}
        </ItemGroup>
    );
}
