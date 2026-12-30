import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { DeploymentClosedEnvironmentView } from './deploymentVersionViews';

/** The change exists there, but who gets it is only for people who may deploy to that Environment. */
export const ClosedEnvironment = React.memo(function ClosedEnvironment({ environment, action }: Readonly<{
    environment: DeploymentClosedEnvironmentView;
    action?: Readonly<{ label: string; onPress: () => void }>;
}>) {
    return (
        <SurfaceStateCard testID="visitor-versions.closed" kind="denied" title={t('visitorVersions.closedTitle', { environment: environment.environmentName })}
            reason={environment.askNames.length > 0 ? t('visitorVersions.closedAsk', { names: joinList(environment.askNames) }) : t('visitorVersions.closedAskAnybody')} action={action} />
    );
});
