import * as React from 'react';

import { WebDesktopCommandHandoff } from '@/components/onboarding/steps/webDesktop/WebDesktopRelayHostHandoffContent';
import { useMachineJoinCommands } from '@/components/onboarding/detection/MachineArrivalCard';
import { t } from '@/text';

/** "Connect this computer" from a browser: the join command for this Home, or the desktop app (lab direction A). */
export function OnboardingWizardBackgroundServiceHandoff(props: Readonly<{ testIDPrefix: string; serverUrl: string }>) {
    const commands = useMachineJoinCommands(props.serverUrl);
    return (
        <WebDesktopCommandHandoff
            testID={`${props.testIDPrefix}-background-service-handoff`}
            commandTestID={`${props.testIDPrefix}-background-service-arrival`}
            commands={commands}
            desktopLabel={t('setupOnboarding.connectComputerStep.desktop')}
            help={t('setupOnboarding.connectComputerStep.detectedAfterSignIn')}
        />
    );
}
