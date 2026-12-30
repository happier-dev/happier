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
    editor: string;
    onTryAgain: () => void;
    onDownload: () => void;
    /** Takes the saved line away; it needs nothing from the person. */
    onSeen: () => void;
}>) {
    const { news, editor } = props;
    const download: SurfaceFreshnessAction = { label: t('files.repositoryTree.actions.download'), onPress: props.onDownload, testID: 'connected-editor-download' };
    const tryAgain: SurfaceFreshnessAction = { label: t('common.retry'), onPress: props.onTryAgain, testID: 'connected-editor-try-again' };
    const unchanged = t('files.pane.page.connectedEditorUnchanged');
    if (news.kind === 'notOpened') {
        const what = news.why === 'https' ? t(NOT_OPENED.https) : t(NOT_OPENED[news.why], { editor });
        const why = news.why === 'unreachable' ? ` ${t('files.pane.page.connectedEditorUnreachableWhy')}` : '';
        return <SurfaceFreshnessLine testID={`connected-editor-${news.why}`} tone="warning" emphasis={what} reason={`${what}${why} ${unchanged}`}
            actions={news.why === 'format' || news.why === 'macro' ? [download] : [tryAgain, download]} />;
    }
    if (news.kind === 'notSaved') {
        const what = t('files.pane.page.connectedEditorRefused');
        return <SurfaceFreshnessLine testID="connected-editor-refused" tone="warning" emphasis={what} reason={what} />;
    }
    if (news.kind === 'stopped') {
        const what = t('files.pane.page.connectedEditorStopped', { editor });
        return <SurfaceFreshnessLine testID={`connected-editor-stopped-${news.lastSave}`} tone="warning" emphasis={what}
            reason={`${what} ${t(STOPPED[news.lastSave])}`} />;
    }
    const elsewhere = news.kind === 'elsewhere';
    const what = elsewhere ? t('files.pane.page.connectedEditorElsewhere', { editor }) : t('files.pane.page.connectedEditorSaved');
    return <SurfaceFreshnessLine testID={`connected-editor-${news.kind}`} glyph={elsewhere ? 'globe' : 'check-circle'} emphasis={what}
        reason={`${what} ${elsewhere ? t('files.pane.page.connectedEditorElsewhereMore') : t('files.pane.page.connectedEditorSavedMore', { editor })}`}
        action={elsewhere ? undefined : { label: t('common.close'), onPress: props.onSeen, testID: 'connected-editor-seen' }} />;
}
