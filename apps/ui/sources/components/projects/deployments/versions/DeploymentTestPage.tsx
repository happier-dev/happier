import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { buildDeploymentInsightsHref, deploymentInsightsPath } from '../deploymentInsightsNavigation';
import { DeploymentTestView } from './DeploymentTestView';
import { useDeploymentTestLinks } from './useDeploymentTestLinks';

/** One test, with where it was made and the link that shows it to somebody else. What comes next before it starts stands on the draft's and the flag's page. */
export function DeploymentTestPage({ lifetime, projectSourceId, demand, round, ...view }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    demand: DeploymentReadDemandV1;
    /** An earlier round of this test is open. */
    round?: number;
}> & Omit<React.ComponentProps<typeof DeploymentTestView>, 'links' | 'onShare'>) {
    const { scope } = lifetime;
    const { environmentId } = view.version;
    const { key } = view.change;
    const copy = useClipboardWrite(scope);
    const share = React.useCallback(async () => {
        const at = { id: environmentId, projectSourceId };
        const path = round === undefined ? deploymentInsightsPath(at, 'tests', key) : deploymentInsightsPath(at, 'tests', key, round);
        const link = resolvePublicShareApplicationUrl(buildDeploymentInsightsHref({ serverId: scope.serverId, projectSourceId, environmentId }, path), scope.serverId);
        const copied = link !== null && await copy(link);
        publishPresentationNotice({ key: 'visitorVersions.share', severity: copied ? 'info' : 'error', message: t(copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLinkFailed') });
    }, [copy, environmentId, key, projectSourceId, round, scope]);
    const links = useDeploymentTestLinks(lifetime, { projectSourceId, environmentId }, view.version, demand);
    return <DeploymentTestView {...view} links={links} onShare={() => void share()} />;
}
