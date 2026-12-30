import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { discussionFailureLabel } from './discussionFailureLabel';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/** The bar consumes selection; lifecycle effects remain with the existing Action-backed repository. */
export function DiscussionListSelection(props: Readonly<{
    store: ListMultiSelectionStore;
    rows: ReadonlyMap<string, DiscussionOpenedSummaryV1>;
    repository: DiscussionRepository;
    serverId: string;
    active: boolean;
}>) {
    const selection = useListMultiSelectionStoreSnapshot(props.store);
    const [running, setRunning] = React.useState(false);
    const [failures, setFailures] = React.useState<readonly Readonly<{ id: string; label: string }>[]>([]);
    const selected = React.useMemo(() => [...selection.selectedKeys].flatMap(id => {
        const row = props.rows.get(id); return row ? [row] : [];
    }), [props.rows, selection.selectedKeys]);
    const enrichment = React.useMemo(() => props.active && selected.length ? {
        selectedActionTargets: selected.map(row => ({ kind: 'discussion' as const, id: row.id, serverId: props.serverId,
            label: row.title ?? t('session.collaboration.discussion.encryptedTitle') })),
    } : null, [props.active, props.serverId, selected]);
    usePublishCurrentUiContext(enrichment);
    React.useEffect(() => { setFailures([]); }, [selection.scopeKey]);
    const execute = async (verb: 'archive' | 'restore') => {
        if (running) return;
        setRunning(true);
        setFailures([]);
        try {
            const targets = selected.filter(row => row.capabilities[verb]);
            const results = await Promise.all(targets.map(async row => ({ row, outcome: await props.repository[verb](row.id) })));
            // An admitted mutation may finish after this list changes Account or Space.
            const currentSelection = props.store.getSnapshot();
            if (currentSelection.scopeKey !== selection.scopeKey) return;
            const succeeded = new Set(results.filter(result => result.outcome.kind === 'succeeded').map(result => result.row.id));
            const selectedKeys = [...currentSelection.selectedKeys].filter(id => !succeeded.has(id));
            if (selectedKeys.length !== currentSelection.selectedKeys.size) props.store.setSelectedKeys(selectedKeys);
            const remaining = results.filter(result => result.outcome.kind !== 'succeeded');
            setFailures(remaining.map(({ row, outcome }) => ({ id: row.id,
                label: `${row.title ?? t('session.collaboration.discussion.encryptedTitle')}: ${outcome.kind === 'approval_request_created'
                    ? t('approvals.status.open')
                        : outcome.kind === 'failed' ? resolveActionExecutionErrorMessage(outcome, discussionFailureLabel(outcome.errorCode), { safeToRetry: true }) : ''}`,
            })));
        } finally { setRunning(false); }
    };
    // Failures flow under the list; the bar floats over the list's frame, the parent of both.
    return <>
        {failures.map(failure => <SurfaceStateCard key={failure.id} testID={`discussion-list-selection-failure-${failure.id}`}
            size="line" kind="error" title={failure.label} />)}
        <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.discussions} testID="discussion-list-selection-bar" visible={selection.count > 0}
            label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
            actions={(['archive', 'restore'] as const).filter(verb => selected.some(row => row.capabilities[verb])).map(verb => ({
                id: verb, label: t(verb === 'archive' ? 'session.collaboration.discussion.archive' : 'session.collaboration.discussion.restore'),
                testID: `discussion-list-selection-${verb}`, disabled: running, busy: running,
                renderIcon: (color: string, size: number) => <Icon name={verb === 'archive' ? 'archive' : 'arrow-counter-clockwise'} size={size} color={color} />,
                onPress: () => execute(verb),
            }))}
            dismiss={{ label: t('common.cancel'), disabled: running, onPress: () => { props.store.exit(); setFailures([]); } }} />
    </>;
}
