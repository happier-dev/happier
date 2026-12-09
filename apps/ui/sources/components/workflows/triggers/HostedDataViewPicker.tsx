import * as React from 'react';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { normalizeNonEmptyString } from '@/utils/strings/normalizeNonEmptyString';

import { FieldSelect } from './TriggerPopover';

export type HostedDataViewSelection = Readonly<{ artifactId: string; title: string }>;

export function HostedDataViewPicker(props: Readonly<{
    testID: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    selected: HostedDataViewSelection | null;
    onChange: (selection: HostedDataViewSelection) => void;
}>) {
    const [page, setPage] = React.useState<Readonly<{
        items: readonly HostedDataViewSelection[];
        nextCursor?: string;
    }> | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const activeRead = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => activeRead.current?.abort(), [props.accountLifetime]);

    const loadPage = React.useCallback((nextCursor?: string) => {
        if (activeRead.current) return;
        const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (!lifetime?.isCurrent()) { setFailed(true); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        activeRead.current = controller;
        setFailed(false);
        setLoading(true);
        void callWorkflowAction({
            actionId: 'artifact.list',
            input: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, ...(nextCursor ? { cursor: nextCursor } : {}) },
            parseResult: ArtifactActionOutputSchemasV1['artifact.list'].parse,
            accountLifetime: lifetime,
            signal: controller.signal,
        }).then(result => {
            if (controller.signal.aborted) return;
            const items = result.items.flatMap(({ access, artifactId, header }) => {
                const title = normalizeNonEmptyString(header.title);
                return access === 'owner' && title ? [{ artifactId, title }] : [];
            });
            setPage(previous => ({ items: nextCursor && previous ? [...previous.items, ...items] : items, nextCursor: result.nextCursor }));
        }, () => {
            if (!controller.signal.aborted) setFailed(true);
        }).finally(() => {
            retirement.dispose();
            activeRead.current = null;
            if (!controller.signal.aborted) setLoading(false);
        });
    }, [props.accountLifetime]);

    const onOpenChange = React.useCallback((open: boolean) => {
        if (open && page === null && !failed) loadPage();
    }, [failed, loadPage, page]);
    const choices = page?.items ?? [];
    const selected = props.selected;
    const views = selected && !choices.some(view => view.artifactId === selected.artifactId) ? [selected, ...choices] : choices;
    const items = views.map(view => ({ id: `view:${view.artifactId}`, title: view.title }));
    return <FieldSelect testID={props.testID} title={t('workflows.triggers.hosted.view')}
        search selectedId={props.selected === null ? null : `view:${props.selected.artifactId}`}
        onOpenChange={onOpenChange}
        emptyLabel={t(loading ? 'common.loading' : 'workflows.triggers.hosted.noViews')}
        keepsOpen={id => id === 'more'}
        items={[...items, ...(failed || page?.nextCursor ? [{ id: 'more', disabled: loading,
            title: t(failed ? 'common.retry' : 'workflows.triggers.section.showMore') }] : [])]}
        onSelect={id => {
            if (id === 'more') { loadPage(page?.nextCursor); return; }
            const view = views.find(view => `view:${view.artifactId}` === id);
            if (view) props.onChange(view);
        }}
    />;
}
