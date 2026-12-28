import * as React from 'react';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { presentProviderRecoveryAction } from '@/providers/connection/errorPresentation';
import { dispatchProviderRecoveryAction } from '@/providers/connection/recovery';
import { t } from '@/text';

/** A Run supplies its recovery placement to its transcript. Undefined means a Session transcript. */
export const RunProviderKeyRecoveryContext = React.createContext<Readonly<{
    messageId: string;
    action: React.ReactNode;
}> | null | undefined>(undefined);

export function ProviderKeyRecovery({ error, connectionId, machine, serverId, navigate }: Readonly<{
    error: ProviderErrorV1;
    connectionId: ProviderErrorV1['connectionId'] | null;
    machine?: MachineAdministrationTargetV1;
    serverId: string | null;
    navigate: (href: string) => void;
}>) {
    if (!connectionId) return null;
    const recoveryError = { ...error, connectionId };
    const action = presentProviderRecoveryAction(recoveryError, {});
    if (!action) return null;
    return <RoundButton
        testID="provider-key-recovery"
        size="small"
        display="secondary"
        style={{ alignSelf: 'flex-start' }}
        title={t(action.titleKey)}
        onPress={() => void dispatchProviderRecoveryAction({ error: recoveryError, machine, serverId, router: { push: href => {
            if (typeof href === 'string') navigate(href);
        } } })}
    />;
}
