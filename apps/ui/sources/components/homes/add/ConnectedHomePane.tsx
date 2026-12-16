import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { resolveHomeAdmissionFailureCopy } from '@/components/navigation/connectionStatus/homeAdmissionFailureCopy';
import { resolveHomeDisplayLabel, resolveHomeNameOrHost } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ActiveServerSwitchResult } from '@/sync/domains/server/activeServerSwitch';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { readHomeOpenFailure, type HomeAdmissionFailure } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { t } from '@/text';

type ConnectedHomeActionsInput = Readonly<{
    profile: ServerProfile;
    onOpen?: () => Promise<ActiveServerSwitchResult>;
    onOpened: () => void;
    onShowAllHomes?: () => Promise<void>;
}>;

/** Open the connected Home, or show every Home: one press at a time, a failed switch said once, with its cause. */
export function useConnectedHomeActions(props: ConnectedHomeActionsInput) {
    const [opening, setOpening] = React.useState(false);
    const [openFailure, setOpenFailure] = React.useState<HomeAdmissionFailure | null>(null);
    const home = resolveHomeDisplayLabel(props.profile, props.profile.id);
    const open = React.useCallback(async () => {
        if (opening) return;
        setOpening(true);
        setOpenFailure(null);
        try {
            const result = await props.onOpen?.();
            // `blocked`: the saved Home is gone from this device, so nothing was tried.
            if (result === 'blocked') setOpenFailure(readHomeOpenFailure(null));
            else props.onOpened();
        } catch (error) {
            setOpenFailure(readHomeOpenFailure(error));
        } finally {
            setOpening(false);
        }
    }, [opening, props]);
    const showAll = React.useCallback(async () => {
        if (opening || !props.onShowAllHomes) return;
        setOpening(true);
        setOpenFailure(null);
        try {
            await props.onShowAllHomes();
        } catch (error) {
            setOpenFailure(readHomeOpenFailure(error));
        } finally {
            setOpening(false);
        }
    }, [opening, props]);
    return { home, opening, openFailure, open, showAll };
}

/** Why the connected Home did not open, under its address: the Home by name, then the cause in its own words. */
export function ConnectedHomeOpenFailure(props: Readonly<{ profile: ServerProfile; failure: HomeAdmissionFailure | null }>) {
    if (!props.failure) return null;
    const place = resolveHomeNameOrHost(props.profile);
    const title = t('sidebarFooter.homeOpenFailedTitle', { home: place });
    const copy = resolveHomeAdmissionFailureCopy(props.failure, { home: place, place });
    return <SurfaceStateCard testID="add-home.open-failed" kind="unavailable" size="line" lineLayout="cause"
        title={title} reason={copy.reason ?? (copy.title === title ? undefined : copy.title)}
        diagnosticCode={copy.diagnosticCode} diagnosticDetail={copy.diagnosticDetail} action={copy.updateGuide} />;
}

/** Shown when a Home joined an already usable set, so changing the device's focus is explicit. */
export function ConnectedHomePane(props: ConnectedHomeActionsInput) {
    const { home, opening, openFailure, open, showAll } = useConnectedHomeActions(props);
    return <View testID="add-home.connected" style={styles.body}>
        <Text accessibilityRole="header">{t('homeAdd.connectedToHome', { home })}</Text>
        <View style={styles.actions}>
            <RoundButton testID="add-home.open-home" size="small" title={t('homeAdd.openHome', { home })}
                loading={opening} onPress={() => { void open(); }} />
            {props.onShowAllHomes ? <RoundButton testID="add-home.show-all-homes" size="small" display="secondary"
                title={t('homeAdd.showAllHomes')} disabled={opening} onPress={() => { void showAll(); }} /> : null}
        </View>
        <ConnectedHomeOpenFailure profile={props.profile} failure={openFailure} />
    </View>;
}

const styles = StyleSheet.create(() => ({
    body: { gap: 14 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
