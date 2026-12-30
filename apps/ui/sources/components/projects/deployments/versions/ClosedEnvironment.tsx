import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { DeploymentClosedEnvironmentView } from './deploymentVersionViews';

/** Who can change it there, and where this person can. */
export function closedWords({ askNames, environmentName }: DeploymentClosedEnvironmentView, openName: string | undefined): string {
    return [askNames.length > 0 ? t(askNames.length === 1 ? 'visitorVersions.closedAsk' : 'visitorVersions.closedAskSeveral', { names: joinList(askNames), environment: environmentName }) : t('visitorVersions.closedAskAnybody'),
        openName ? t('visitorVersions.closedOthers', { environment: openName }) : null].filter(Boolean).join(' ');
}

/** The change exists there, but who gets it is only for people who may deploy to that Environment. */
export const ClosedEnvironment = React.memo(function ClosedEnvironment({ environment, openName, action }: Readonly<{
    environment: DeploymentClosedEnvironmentView;
    /** The Environment where this person decides, when there is one. */
    openName?: string;
    action?: Readonly<{ label: string; onPress: () => void }>;
}>) {
    return (
        <SurfaceStateCard testID="visitor-versions.closed" kind="denied" title={t('visitorVersions.closedTitle', { environment: environment.environmentName })}
            reason={closedWords(environment, openName)} action={action} />
    );
});
