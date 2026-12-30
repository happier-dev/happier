import * as React from 'react';
import { ArtifactActionOutputSchemasV1, projectAnalyticsViewOptionsV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type HostedDataViewSelection = Readonly<{ artifactId: string; title: string }>;

/** The Account's saved Data Views, a page at a time; nothing is read before `loadPage`. */
export function useSavedDataViews(input: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    access?: 'readable' | 'owner';
}>) {
    const { access, accountLifetime } = input;
    const [page, setPage] = React.useState<Readonly<{
        items: readonly HostedDataViewSelection[];
        nextCursor?: string;
    }> | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const activeRead = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => activeRead.current?.abort(), [accountLifetime]);

    const loadPage = React.useCallback((nextCursor?: string) => {
        if (activeRead.current) return;
        const lifetime = accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime;
        if (!lifetime?.isCurrent()) { setFailed(true); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        activeRead.current = controller;
        setFailed(false);
        setLoading(true);
        void callWorkflowAction({
            actionId: 'artifact.list',
            input: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ...(nextCursor ? { cursor: nextCursor } : {}) },
            parseResult: ArtifactActionOutputSchemasV1['artifact.list'].parse,
            accountLifetime: lifetime,
            signal: controller.signal,
        }).then(result => {
            if (controller.signal.aborted) return;
            const items = projectAnalyticsViewOptionsV1(result, access ?? 'owner').map(({ value, label }) => ({ artifactId: value, title: label }));
            setPage(previous => ({ items: nextCursor && previous ? [...previous.items, ...items] : items, nextCursor: result.nextCursor }));
        }, () => {
            if (!controller.signal.aborted) setFailed(true);
        }).finally(() => {
            retirement.dispose();
            activeRead.current = null;
            if (!controller.signal.aborted) setLoading(false);
        });
    }, [access, accountLifetime]);

    return { views: page?.items ?? null, nextCursor: page?.nextCursor, failed, loading, loadPage };
}
