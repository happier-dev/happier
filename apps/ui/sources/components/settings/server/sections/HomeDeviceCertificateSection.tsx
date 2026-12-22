import * as React from 'react';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import Reanimated, { FadeIn, FadeOut, ReduceMotion } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';

import { HomeAddressCertificatePanel } from '@/components/homes/add/HomeAddressCertificate';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useHomeClientCertificate, type HomeClientCertificateControl } from '@/hooks/home/useHomeClientCertificate';
import { Modal } from '@/modal';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * This device's certificate for a saved Home (Plan 1, lab "Coming back"): the card the address step uses, for the
 * Home's exact address, with Replace (`homes.clientCertificate.replace`) and Remove after asking
 * (`homes.clientCertificate.remove`), both through the saved certificate control. Signed in or out alike.
 * Nothing shows on a device that cannot hold one, or for a Home it keeps none for.
 */
export function HomeDeviceCertificateSection(props: Readonly<{
    home: ServerProfile;
    testID: string;
}>) {
    const address = resolveHomeConnectionAddress(props.home);
    const certificate = useHomeClientCertificate({ address, mode: 'saved', enabled: true });
    const { choose, remove, origin } = certificate;
    const onChoose = React.useCallback(() => {
        fireAndForget(choose(), { tag: 'HomeDeviceCertificateSection.replace' });
    }, [choose]);
    const onRemove = React.useCallback(() => {
        fireAndForget((async () => {
            const host = origin ? new URL(origin).host : address;
            const confirmed = await Modal.confirm(
                t('homesJourneys.certificate.removeTitle'),
                t('homesJourneys.certificate.removeBody', { host }),
                { confirmText: t('homesJourneys.certificate.remove'), destructive: true },
            );
            if (confirmed) await remove();
        })(), { tag: 'HomeDeviceCertificateSection.remove' });
    }, [address, origin, remove]);

    const inPlay = certificate.binding !== null || certificate.candidate !== null
        || certificate.phase !== 'idle' || certificate.failure !== null;
    const shown = (certificate.availability === 'native' || certificate.availability === 'managed') && inPlay;
    // A section already there when the page opens just shows; one that arrives later (a binding read, a first
    // Replace) fades in, and Remove fades it out instead of cutting the page.
    const shownAtMount = React.useRef(shown);
    if (!shown) return null;
    return (
        <Reanimated.View entering={shownAtMount.current ? undefined : SECTION_ENTER} exiting={SECTION_EXIT}>
            <ItemGroup title={t('homesJourneys.certificate.thisDevice')}>
                <SectionContentRow showDivider={false}>
                    <HomeAddressCertificatePanel certificate={certificate} onChoose={onChoose} onRemove={onRemove} testID={props.testID} />
                </SectionContentRow>
                {certificate.binding && origin ? (
                    <CertificateDetails key={`${props.home.id}:${origin}`} certificate={certificate}
                        homeId={props.home.id} origin={origin} testID={`${props.testID}.details`} />
                ) : null}
            </ItemGroup>
        </Reanimated.View>
    );
}

function CertificateDetails({ certificate, homeId, origin, testID }: Readonly<{
    certificate: HomeClientCertificateControl;
    homeId: string;
    origin: string;
    testID: string;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    return (
        <ExpandableItem expanded={expanded} onExpandedChange={setExpanded} testID={testID}
            header={state => <Item {...state.headerProps} title={t('common.details')} testID={`${testID}.header`} />}
        >
            {expanded ? <CertificateDetailsContent certificate={certificate} homeId={homeId} origin={origin} /> : null}
        </ExpandableItem>
    );
}

function CertificateDetailsContent({ certificate, homeId, origin }: Readonly<{
    certificate: HomeClientCertificateControl;
    homeId: string;
    origin: string;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const [otherUses] = React.useState(() => certificate.readOtherUses(homeId));
    const issuer = certificate.binding?.issuer;
    return (
        <SectionContentRow showDivider={false}>
            <HappierMetadata theme={pluginTheme} entries={[
                { label: t('capabilities.mcp.config.address'), value: toServerUrlDisplay(origin) },
                ...(issuer ? [{ label: t('homeGovernance.certificate.issuer'), value: issuer }] : []),
                ...otherUses.map(({ label, address }) => ({ label, value: toServerUrlDisplay(address) })),
            ]} />
        </SectionContentRow>
    );
}

const SECTION_ENTER = FadeIn.duration(motionTokens.durationMs.base).reduceMotion(ReduceMotion.System);
const SECTION_EXIT = FadeOut.duration(motionTokens.durationMs.fast).reduceMotion(ReduceMotion.System);
