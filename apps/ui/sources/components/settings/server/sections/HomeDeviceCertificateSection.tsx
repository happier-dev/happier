import * as React from 'react';
import Reanimated, { FadeIn, FadeOut, ReduceMotion } from 'react-native-reanimated';

import { HomeAddressCertificatePanel } from '@/components/homes/add/HomeAddressCertificate';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { Modal } from '@/modal';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * This device's certificate for a saved Home (Plan 1, lab "Coming back"): the card the address step uses, for the
 * Home's exact address, with Replace (`homes.clientCertificate.replace`) and Remove after asking
 * (`homes.clientCertificate.remove`), both through the saved certificate control. Signed in or out alike.
 * Nothing shows on a device that cannot hold one, or for a Home it keeps none for.
 */
export function HomeDeviceCertificateSection(props: Readonly<{
    home: Parameters<typeof resolveHomeConnectionAddress>[0];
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
    const shown = certificate.availability === 'native' && inPlay;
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
            </ItemGroup>
        </Reanimated.View>
    );
}

const SECTION_ENTER = FadeIn.duration(motionTokens.durationMs.base).reduceMotion(ReduceMotion.System);
const SECTION_EXIT = FadeOut.duration(motionTokens.durationMs.fast).reduceMotion(ReduceMotion.System);
