import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { resolveHomeAdmissionFailureCopy } from '@/components/navigation/connectionStatus/homeAdmissionFailureCopy';
import { SavedSshHostNotice } from '@/components/onboarding/checklists/remoteSsh/SavedSshHostNotice';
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

type ConnectedHomeActionFailureVerdict = Readonly<{
    command: 'open' | 'showAll';
    failure: HomeAdmissionFailure;
}>;

/** The failed command heads the result, with its cause, details and recovery beneath. */
export type ConnectedHomeActionFailureCopy = Readonly<{
    title: string;
    cause: string;
    diagnosticCode: string;
    diagnosticDetail?: string;
    updateGuide?: Readonly<{ testID: string; label: string; onPress: () => void }>;
}>;

function resolveConnectedHomeActionFailure(profile: ServerProfile, verdict: ConnectedHomeActionFailureVerdict): ConnectedHomeActionFailureCopy {
    const place = resolveHomeNameOrHost(profile);
    const title = verdict.command === 'open'
        ? t('homeAdd.homeOpenFailedTitle', { home: place })
        : t('homeAdd.showAllHomesFailedTitle');
    const copy = resolveHomeAdmissionFailureCopy(verdict.failure, { home: place, place, failedTitle: title });
    // A verdict without words of its own (a failed attempt) keeps the title as its line.
    const cause = copy.reason ?? copy.title;
    return { title, cause, diagnosticCode: copy.diagnosticCode,
        ...(copy.diagnosticDetail ? { diagnosticDetail: copy.diagnosticDetail } : {}),
        ...(copy.updateGuide ? { updateGuide: copy.updateGuide } : {}) };
}

/** Open the connected Home, or show every Home: one press at a time, a failed switch said once, with its cause. */
export function useConnectedHomeActions(props: ConnectedHomeActionsInput) {
    const [opening, setOpening] = React.useState(false);
    const [verdict, setFailure] = React.useState<ConnectedHomeActionFailureVerdict | null>(null);
    const failure = React.useMemo(() => verdict ? resolveConnectedHomeActionFailure(props.profile, verdict) : null,
        [props.profile, verdict]);
    const home = resolveHomeDisplayLabel(props.profile, props.profile.id);
    const open = React.useCallback(async () => {
        if (opening) return;
        setOpening(true);
        setFailure(null);
        try {
            const result = await props.onOpen?.();
            // `blocked`: the saved Home is gone from this device, so nothing was tried.
            if (result === 'blocked') setFailure({ command: 'open', failure: readHomeOpenFailure(null) });
            else props.onOpened();
        } catch (error) {
            setFailure({ command: 'open', failure: readHomeOpenFailure(error) });
        } finally {
            setOpening(false);
        }
    }, [opening, props]);
    const showAll = React.useCallback(async () => {
        if (opening || !props.onShowAllHomes) return;
        setOpening(true);
        setFailure(null);
        try {
            await props.onShowAllHomes();
        } catch (error) {
            setFailure({ command: 'showAll', failure: readHomeOpenFailure(error) });
        } finally {
            setOpening(false);
        }
    }, [opening, props]);
    return { home, opening, failure, open, showAll };
}

/** The cause of the failed command, with its Details and recovery. */
export function ConnectedHomeActionFailure(props: Readonly<{ failure: ConnectedHomeActionFailureCopy | null }>) {
    const failure = props.failure;
    if (!failure) return null;
    return <SurfaceStateCard testID="add-home.open-failed" kind="unavailable" size="line" lineLayout="cause"
        title={failure.cause} diagnosticCode={failure.diagnosticCode} diagnosticDetail={failure.diagnosticDetail}
        action={failure.updateGuide} />;
}

/** Shown when a Home joined an already usable set, so changing the device's focus is explicit. */
export function ConnectedHomePane(props: ConnectedHomeActionsInput & Readonly<{ savedHostNotice?: string | null }>) {
    const { home, opening, failure, open, showAll } = useConnectedHomeActions(props);
    return <View testID="add-home.connected" style={styles.body}>
        <Text accessibilityRole="header">{failure?.title ?? t('homeAdd.connectedToHome', { home })}</Text>
        <View style={styles.actions}>
            <RoundButton testID="add-home.open-home" size="small" title={t('homeAdd.openHome', { home })}
                loading={opening} onPress={() => { void open(); }} />
            {props.onShowAllHomes ? <RoundButton testID="add-home.show-all-homes" size="small" display="secondary"
                title={t('homeAdd.showAllHomes')} disabled={opening} onPress={() => { void showAll(); }} /> : null}
        </View>
        <SavedSshHostNotice testID="add-home.saved-host-notice" notice={props.savedHostNotice} />
        <ConnectedHomeActionFailure failure={failure} />
    </View>;
}

const styles = StyleSheet.create(() => ({
    body: { gap: 14 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
