import * as React from 'react';

import { t } from '@/text';
import { SessionSelectionList } from './SessionSelectionList';
import type { SessionSelectionPageReader } from './readSessionSelectionPage';
import type { SessionSelectionRow } from './projectSessionSelectionRows';
import { usePagedSessionSelectionRows } from './usePagedSessionSelectionRows';

type ListProps = Pick<React.ComponentProps<typeof SessionSelectionList>,
    'title' | 'testID' | 'searchPlaceholder' | 'emptyStateLabel' | 'maxHeight' | 'layout' | 'rowPresentation' | 'liveRowDetails'
    | 'leadingOptions' | 'onSelectOption' | 'onSelectSession' | 'onRequestClose' | 'selectionMode' | 'pinnedRow'> & Readonly<{
    onRowsChange?: (rows: readonly SessionSelectionRow[]) => void;
}>;

/** The picker keeps only the pages the person asked to see. SelectionList owns text narrowing and scroll demand. */
export function PagedSessionSelectionList({ readPage, onRowsChange, ...list }: ListProps & Readonly<{ readPage: SessionSelectionPageReader }>) {
    const { rows, status, nextCursor, readMore } = usePagedSessionSelectionRows(readPage);
    React.useEffect(() => { onRowsChange?.(rows); }, [onRowsChange, rows]);
    return <SessionSelectionList
        {...list}
        rows={rows}
        pagination={status === 'ready' && nextCursor === null ? undefined : {
            hasMore: nextCursor !== null,
            loadingMore: status === 'loading',
            requestKey: nextCursor,
            onEndReached: readMore,
            onRetry: readMore,
            loadingLabel: t('common.loading'),
            moreLabel: t('common.more'),
            retryLabel: t('common.retry'),
            endReachedLabel: '',
            ...(status === 'failed' ? { error: t('common.error') } : {}),
        }}
    />;
}
