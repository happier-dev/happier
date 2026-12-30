import * as React from 'react';

import { SurfaceFreshnessLine, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';

import type { ConnectedEditorNews, ConnectedEditorNotOpened } from './connectedEditorView';

const NOT_OPENED = {
    unreachable: 'files.pane.page.connectedEditorUnreachable',
    cannotLoad: 'files.pane.page.connectedEditorCannotLoad',
    format: 'files.pane.page.connectedEditorFormat',
    macro: 'files.pane.page.connectedEditorMacro',
    connection: 'files.pane.page.connectedEditorConnection',
    https: 'homeGovernance.reach.httpsRequired',
} as const satisfies Record<ConnectedEditorNotOpened, string>;

const STOPPED = {
    none: 'files.pane.page.connectedEditorStoppedNone',
    saved: 'files.pane.page.connectedEditorStoppedSaved',
    refused: 'files.pane.page.connectedEditorStoppedRefused',
} as const;

/** What happened to the document in the person's editor, in the notice slot of the file's ordinary head. */
export function ConnectedEditorNewsLine(props: Readonly<{
    news: ConnectedEditorNews;
    onTryAgain: () => void;
    onDownload: () => void;
}>) {
    const { news } = props;
    /** The person says nothing opened there. What they save there later still comes back. */
    const [doesNotOpen, setDoesNotOpen] = React.useState(false);
    const download: SurfaceFreshnessAction = { label: t('files.repositoryTree.actions.download'), onPress: props.onDownload, testID: 'connected-editor-download' };
    const tryAgain: SurfaceFreshnessAction = { label: t('common.retry'), onPress: props.onTryAgain, testID: 'connected-editor-try-again' };
    const unchanged = t('files.pane.page.connectedEditorUnchanged');
    if (news.kind === 'notOpened') {
        const what = t(NOT_OPENED[news.why]);
        const why = news.why === 'unreachable' ? ` ${t('files.pane.page.connectedEditorUnreachableWhy')}` : '';
        return <SurfaceFreshnessLine testID={`connected-editor-${news.why}`} tone="warning" emphasis={what} reason={`${what}${why} ${unchanged}`}
            actions={news.why === 'format' || news.why === 'macro' ? [download] : [tryAgain, download]} />;
    }
    if (news.kind === 'notSaved') {
        const what = t('files.pane.page.connectedEditorRefused');
        return <SurfaceFreshnessLine testID="connected-editor-refused" tone="warning" emphasis={what} reason={what} />;
    }
    if (news.kind === 'stopped') {
        const what = t('files.pane.page.connectedEditorStopped');
        return <SurfaceFreshnessLine testID={`connected-editor-stopped-${news.lastSave}`} tone="warning" emphasis={what}
            reason={`${what} ${t(STOPPED[news.lastSave])}`} />;
    }
    if (news.kind === 'saved') {
        const what = t('files.pane.page.connectedEditorSaved');
        return <SurfaceFreshnessLine testID="connected-editor-saved" glyph="check-circle" emphasis={what}
            reason={`${what} ${t('files.pane.page.connectedEditorSavedMore')}`} />;
    }
    if (doesNotOpen) return <SurfaceFreshnessLine testID="connected-editor-go-on" glyph="folder-open" reason={t('files.pane.page.connectedEditorGoOn')} action={download} />;
    const what = t('files.pane.page.connectedEditorElsewhere');
    return <SurfaceFreshnessLine testID="connected-editor-elsewhere" glyph="folder-open" emphasis={what}
        reason={`${what} ${t('files.pane.page.connectedEditorElsewhereMore')}`}
        action={{ label: t('files.pane.page.connectedEditorDoesNotOpen'), onPress: () => setDoesNotOpen(true), testID: 'connected-editor-does-not-open' }} />;
}
