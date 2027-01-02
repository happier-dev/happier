import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** Why a pane can't read from the computer any more, in the words of the Session's own notice. */
export function describeSessionAccessWithdrawn(machineName: string | null): string {
    return t('session.accessWithdrawnBody', { machine: machineName ?? t('machine.thisMachineInSentence') });
}

/** What a pane that reads from the Session's computer shows once `useSessionMachineAccessRemoved` says that it is lost. */
export function SessionAccessWithdrawnState(props: Readonly<{ machineName: string | null; testID: string }>): React.ReactElement {
    return (
        <SurfaceStateCard
            testID={props.testID}
            kind="unavailable"
            title={t('session.accessWithdrawn')}
            reason={describeSessionAccessWithdrawn(props.machineName)}
        />
    );
}
