import * as React from 'react';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import Reanimated, { FadeIn, FadeOut, ReduceMotion } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HomeAddressCertificatePanel, HomeCertificateNotice } from '@/components/homes/add/HomeAddressCertificate';
import { useScopedHomeCertificateProblem } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useHomeClientCertificate, type HomeClientCertificateControl } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * This device's certificate for a saved Home (Plan 1, lab "Coming back"): the card the address step uses, for the
 * Home's exact address, with Replace (`homes.clientCertificate.replace`) and Remove
 * (`homes.clientCertificate.remove`) through the saved certificate control.
 * While the Home's gateway turns this device away, it says why and offers to choose one.
 * Nothing shows on a device that cannot hold one, or for a Home that needs none.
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
        fireAndForget(remove(), { tag: 'HomeDeviceCertificateSection.remove' });
    }, [remove]);

    const refusal = useScopedHomeCertificateProblem(props.home);
    const settled = certificate.candidate === null && certificate.phase === 'idle' && certificate.failure === null;
    // A change's own progress and outcome speak for themselves.
    const problem = settled ? refusal : null;
    const chooseForProblem = problem?.action?.onPress;
    const inPlay = certificate.binding !== null || !settled || problem !== null;
    const shown = (certificate.availability === 'native' || certificate.availability === 'managed') && inPlay;
    // A section already there when the page opens just shows; one that arrives later (a binding read, a first
    // Replace) fades in, and Remove fades it out instead of cutting the page.
    const shownAtMount = React.useRef(shown);
    if (!shown) return null;
    return (
        <Reanimated.View entering={shownAtMount.current ? undefined : SECTION_ENTER} exiting={SECTION_EXIT}>
            <ItemGroup title={t('settingsAccount.certificateOnThisDevice')}>
                <SectionContentRow showDivider={false}>
                    <View style={styles.stack}>
                        <HomeAddressCertificatePanel certificate={certificate} onChoose={onChoose} onRemove={onRemove} testID={props.testID} />
                        {problem ? (
                            <HomeCertificateNotice title={problem.title} body={problem.body} testID={`${props.testID}.problem`}
                                action={problem.action && chooseForProblem ? {
                                    testID: `${props.testID}.problem.choose`, label: problem.action.label,
                                    onPress: () => { fireAndForget(chooseForProblem(), { tag: 'HomeDeviceCertificateSection.choose' }); },
                                } : undefined} />
                        ) : null}
                    </View>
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

const styles = StyleSheet.create((theme) => ({
    stack: { gap: theme.space.s12 },
}));
