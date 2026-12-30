import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { pathPresentation } from '@/components/homes/add/HomeAddForm';
import { HomeAddFlowSheet, useAddHomeSheetSlots } from '@/components/homes/add/HomeAddFlowSheet';
import { createAddHomeSheetChrome } from '@/components/homes/add/presentAddHomeSheet';
import { ServerHomePane } from '@/components/homes/add/ServerHomePane';
import { useAddHomeFlow } from '@/components/homes/add/useAddHomeFlow';
import { useJourneyAccountService } from '@/components/homes/journeys/useJourneyAccountService';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

type SpecimenState = 'result' | 'savedHost' | 'thisComputer';

// The lab's Home (coherence-map-r2 `home-done`): a server Home set up over SSH, connected but not switched to.
const READY_HOME: ServerProfile = {
    id: 'specimen-vps-ams',
    name: 'vps-ams',
    serverUrl: 'https://vps-ams.fathom.dev:53443',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: 0,
};
const PLACES = Object.freeze(['thisComputer', 'ssh'] as const);
const noop = () => {};

/**
 * The Add a Home sheet in states a browser cannot reach on its own: the result for a Home this device did not switch
 * to, and the desktop app's "On this computer" row. The real sheet, flow, panes and chrome with fixture data.
 * `savedHost` is that result after an SSH set-up whose saved host could not be updated. `?state=result|savedHost|thisComputer`.
 */
export default function AddHomeSheetSpecimen() {
    const { state } = useLocalSearchParams<{ state?: string }>();
    const shown: SpecimenState = state === 'thisComputer' || state === 'savedHost' ? state : 'result';
    const open = React.useCallback(() => {
        Modal.show({ component: SpecimenSheet, props: { state: shown }, chrome: createAddHomeSheetChrome(), webPlacement: 'top' });
    }, [shown]);
    React.useEffect(() => { open(); }, [open]);
    return <View style={{ padding: 24, alignItems: 'flex-start' }}><RoundButton title="Add a Home" onPress={open} /></View>;
}

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ state: SpecimenState }>) {
    const { theme } = useUnistyles();
    const service = useJourneyAccountService();
    const flow = useAddHomeFlow({ serviceStatus: service.entry.status, serviceHostsHome: false, canSetUpServerHome: true, initialPath: 'server_home' });
    const slots = useAddHomeSheetSlots();
    const shownFlow = props.state !== 'thisComputer' ? { ...flow, completion: { kind: 'connected' as const, profile: READY_HOME } } : flow;
    if (!props.setChrome) return null;
    return (
        <HomeAddFlowSheet
            testID="add-home-sheet"
            flow={shownFlow}
            slots={props.state === 'savedHost' ? { ...slots,
                savedHostNotice: t('setupOnboarding.remoteSshChecklist.savedHostNotUpdated', { host: 'vps-ams' }) } : slots}
            places={PLACES}
            presentPath={(path, size) => pathPresentation(service, path, theme.colors.text.primary, size)}
            pane={<ServerHomePane testID="add-home-sheet.serverHome" onHomeReady={noop} where={slots.place}
                onPrimaryChange={slots.setPrimary} onSetupHeadingChange={slots.setSetupHeading} onSetupBackChange={slots.setSetupBack} />}
            notice={null}
            setChrome={props.setChrome}
            onClose={props.onClose}
        />
    );
}
