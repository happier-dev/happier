import * as React from 'react';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';

import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';

import type { HomeAdministrationContext } from '../governance/homeAdministrationContext';
import { homePendingRestartSummary } from '../governance/HomeSettingRowState';
import { useHomeSettingsWrite } from '../governance/useHomeSettingsWrite';
import { HomeRestartNowBanner, useHomeServerRelease } from '../runtime/HomeRuntimeSections';
import { useHomeRuntimeExecutor } from '../runtime/homeRuntimeExecutor';

/**
 * One "n changes apply after restart" for the whole Home (lab `hcSignin-RS`): it counts every
 * page's pending values, so a WorkOS key and a port are restarted for once.
 */
export const SignInProvidersRestartBanner = React.memo(function SignInProvidersRestartBanner(props: Readonly<{
    context: HomeAdministrationContext;
    home: HomeSettingsRead;
}>) {
    const pending = React.useMemo(() => props.home.settings?.entries.filter((entry) => entry.applied?.pending === true) ?? [], [props.home.settings]);
    return pending.length > 0 ? <SignInProvidersPendingRestartBanner {...props} pending={pending} /> : null;
});

/** Executor/catalog observation belongs only to the pending-restart surface, as on Overview. */
const SignInProvidersPendingRestartBanner = React.memo(function SignInProvidersPendingRestartBanner(props: Readonly<{
    context: HomeAdministrationContext;
    home: HomeSettingsRead;
    pending: readonly HomeSettingEntryV1[];
}>) {
    const { context, home, pending } = props;
    const release = useHomeServerRelease(context.scope.serverId, context.projection.capabilities.viewAdministration);
    const executor = useHomeRuntimeExecutor(context.scope.serverId, release.flavor);
    const [discarding, setDiscarding] = React.useState(false);
    const { write } = useHomeSettingsWrite({ context, home, onFieldError: IGNORE_FIELD_ERROR });
    const discard = React.useCallback(async () => {
        setDiscarding(true);
        try {
            await write({ key: null, values: {}, discardPendingRestart: true });
        } finally {
            setDiscarding(false);
        }
    }, [write]);
    return (
        <HomeRestartNowBanner
            context={context}
            executor={executor}
            pendingCount={pending.length}
            pendingSummary={homePendingRestartSummary(pending)}
            discard={{ onPress: () => { void discard(); }, loading: discarding }}
            onRestarted={home.reload}
        />
    );
});

const IGNORE_FIELD_ERROR = () => undefined;
