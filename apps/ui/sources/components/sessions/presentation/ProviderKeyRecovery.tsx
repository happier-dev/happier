import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { readConnectedAccountTargetName } from '@/components/settings/connectedServices/model/readConnectedAccountTargetName';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { presentProviderRecoveryAction } from '@/providers/connection/errorPresentation';
import { dispatchProviderRecoveryAction } from '@/providers/connection/recovery';
import { t } from '@/text';

/** A Run supplies its recovery placement to its transcript. Undefined means a Session transcript. */
export const RunProviderKeyRecoveryContext = React.createContext<Readonly<{
    messageId: string;
    action: React.ReactNode;
}> | null | undefined>(undefined);

export function ProviderKeyRecovery({ error, connectionId, connectedService, machine, serverId, navigate }: Readonly<{
    error?: ProviderErrorV1;
    connectionId: ProviderErrorV1['connectionId'] | null;
    connectedService?: NonNullable<SessionRuntimeIssueV1['usageLimit']>['connectedService'];
    machine?: MachineAdministrationTargetV1;
    serverId: string | null;
    navigate: (href: string) => void;
}>) {
    const profileId = connectedService?.profileId;
    const accountScope = useActiveServerAccountScope(serverId, Boolean(profileId));
    let title: string;
    let onPress: () => void;
    if (connectedService && profileId) {
        const service = parseQualifiedPluginContributionKey(connectedService.serviceId);
        const route = service && buildConnectedAccountSettingsRoute(service, { kind: 'account', accountId: profileId }, { configure: true });
        if (!route || !serverId) return null;
        const label = readConnectedAccountTargetName(accountScope, { service: connectedService.serviceId, id: profileId });
        const replaceLabel = t('settingsProviders.errors.actions.replaceSecret');
        title = label ? `${replaceLabel} · ${label.accessibilityLabel}` : replaceLabel;
        onPress = () => openAccountSettingsRoute(serverId, () => {
            navigate(`${route.pathname}?${new URLSearchParams(Object.entries(route.params))}`);
        });
    } else {
        if (!connectionId || !error) return null;
        const recoveryError = { ...error, connectionId };
        const action = presentProviderRecoveryAction(recoveryError, {});
        if (!action) return null;
        title = t(action.titleKey);
        onPress = () => dispatchProviderRecoveryAction({ error: recoveryError, machine, serverId, router: { push: href => {
            if (typeof href === 'string') navigate(href);
        } } });
    }
    return <RoundButton
        testID="provider-key-recovery"
        size="small"
        display="secondary"
        style={{ alignSelf: 'flex-start' }}
        title={title}
        onPress={() => void onPress()}
    />;
}
