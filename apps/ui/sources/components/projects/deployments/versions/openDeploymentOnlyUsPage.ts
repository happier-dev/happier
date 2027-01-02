import {
    DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1, DeploymentVersionOnlyUsOpenResultV1AnswerSchema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

export async function openDeploymentOnlyUsPage(
    lifetime: ServerAccountScopeLifetime | null,
    { environmentId, url }: Readonly<{ environmentId: string; url: string }>,
): Promise<boolean> {
    if (!lifetime?.isCurrent()) return false;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    try {
        const opened = await requestHomeDomain<Readonly<{ url: string }>>({
            scope: lifetime.scope, path: DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1.replace(':environmentId', encodeURIComponent(environmentId)),
            input: { url }, schema: DeploymentVersionOnlyUsOpenResultV1AnswerSchema, effect: 'write', signal: controller.signal,
        });
        return opened.ok && lifetime.isCurrent() && await openExternalUrl(opened.value.url);
    } finally {
        retirement.dispose();
    }
}
