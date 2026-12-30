import { openAnalyticsViewArtifact, type SavedAnalyticsViewV1 } from '@happier-dev/database-protocol/v1';
import { projectArtifactDocumentV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { HappyError } from '@/utils/errors/errors';

export async function readDeploymentEventProductViews(
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
): Promise<readonly SavedAnalyticsViewV1[]> {
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const views: SavedAnalyticsViewV1[] = [];
        let cursor: string | undefined;
        do {
            const page = await account.workflowArtifacts.list({
                kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, includeBody: true, cursor, signal,
            });
            if (page.coverage === 'partial') throw new HappyError('artifact_content_unavailable', true, { code: 'artifact_content_unavailable' });
            for (const { body, bodyVersion, headerVersion, ...header } of page.items) {
                if (body === undefined || bodyVersion === undefined) {
                    throw new HappyError('artifact_content_unavailable', true, { code: 'artifact_content_unavailable' });
                }
                const view = openAnalyticsViewArtifact(projectArtifactDocumentV1({
                    ...header, body, revision: { headerVersion, bodyVersion },
                }));
                if (view.source.kind === 'product-analytics') views.push(view);
            }
            cursor = page.nextCursor;
        } while (cursor !== undefined);
        return views;
    } finally {
        account.dispose();
    }
}
