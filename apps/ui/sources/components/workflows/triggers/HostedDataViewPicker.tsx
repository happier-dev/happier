import * as React from 'react';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { FieldSelect } from './TriggerPopover';
import { useSavedDataViews, type HostedDataViewSelection } from './useSavedDataViews';

export type { HostedDataViewSelection } from './useSavedDataViews';

export function HostedDataViewPicker(props: Readonly<{
    testID: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    selected: HostedDataViewSelection | null;
    access?: 'readable' | 'owner';
    onChange: (selection: HostedDataViewSelection) => void;
}>) {
    const { views: read, nextCursor, failed, loading, loadPage } = useSavedDataViews(props);

    const onOpenChange = React.useCallback((open: boolean) => {
        if (open && read === null && !failed) loadPage();
    }, [failed, loadPage, read]);
    const choices = read ?? [];
    const selected = props.selected;
    const views = selected && !choices.some(view => view.artifactId === selected.artifactId) ? [selected, ...choices] : choices;
    const items = views.map(view => ({ id: `view:${view.artifactId}`, title: view.title }));
    return <FieldSelect testID={props.testID} title={t('workflows.triggers.hosted.view')}
        search selectedId={props.selected === null ? null : `view:${props.selected.artifactId}`}
        onOpenChange={onOpenChange}
        emptyLabel={t(loading ? 'common.loading' : 'workflows.triggers.hosted.noViews')}
        items={items}
        footer={failed || nextCursor ? <ToolbarButton testID={`${props.testID}-continue`}
            label={t(failed ? 'common.retry' : 'workflows.triggers.section.showMore')}
            disabled={loading} busy={loading} onPress={() => loadPage(nextCursor)} /> : undefined}
        onSelect={id => {
            const view = views.find(view => `view:${view.artifactId}` === id);
            if (view) props.onChange(view);
        }}
    />;
}
