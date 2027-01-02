import { useRouter } from 'expo-router';
import * as React from 'react';

import { SurfaceFreshnessLine, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { describeUploadFailureReason } from '@/components/transfers/describeUploadFailure';
import { CONNECTED_ACCOUNTS_SETTINGS_ROUTE } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { resolveRequesterAccountMaterialCauseCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { classifyTransferFailure } from '@/sync/domains/transfers/runtime/transferRuntime';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { ConnectedEditorNews, ConnectedEditorNotOpened } from './connectedEditorView';

const PROOF_KEY_GUIDE_URL = 'https://docs.happier.dev/code/files-and-editor#add-a-proof-key';

const NOT_OPENED = {
    unreachable: 'files.pane.page.connectedEditorUnreachable',
    cannotLoad: 'files.pane.page.connectedEditorCannotLoad',
    format: 'files.pane.page.connectedEditorFormat',
    macro: 'files.pane.page.connectedEditorMacro',
    connection: 'files.pane.page.connectedEditorConnection',
    https: 'homeGovernance.reach.httpsRequired',
    noKey: 'files.pane.page.connectedEditorNoKey',
    noAnswer: 'files.pane.page.connectedEditorNoAnswer',
    signedOut: 'files.pane.page.connectedEditorSignedOut',
    twice: 'files.pane.page.connectedEditorTwice',
    notEditor: 'files.pane.page.connectedEditorNotEditor',
    otherAddress: 'files.pane.page.connectedEditorOtherAddress',
    needsManage: 'toolView.actionOutcome.cause.machineManageRequired',
} as const satisfies Record<ConnectedEditorNotOpened, string>;

/** What the person can do about it, where there is something. */
const NOT_OPENED_FIX = {
    unreachable: 'files.pane.page.connectedEditorUnreachableWhy',
    noKey: 'files.pane.page.connectedEditorNoKeyFix',
    noAnswer: 'files.pane.page.connectedEditorNoAnswerFix',
    signedOut: 'files.pane.page.connectedEditorSignedOutFix',
    twice: 'files.pane.page.connectedEditorTwiceFix',
    notEditor: 'files.pane.page.connectedEditorNotEditorFix',
    otherAddress: 'files.pane.page.connectedEditorOtherAddressFix',
    needsManage: 'files.pane.page.connectedEditorNeedsManageFix',
} as const satisfies Partial<Record<ConnectedEditorNotOpened, string>>;

const STOPPED = {
    none: 'files.pane.page.connectedEditorStoppedNone',
    saved: 'files.pane.page.connectedEditorStoppedSaved',
    refused: 'files.pane.page.connectedEditorStoppedRefused',
} as const;

/** The words an ordinary file save has for this refusal, or a transfer for a computer's own code; null without any. */
function describeSaveRefusal(code: string): string | null {
    const known = resolveActionExecutionFailureMessage({ ok: false, errorCode: code }, '', { closedCodesOnly: true });
    if (known) return known;
    const reason = classifyTransferFailure({ errorCode: code });
    return reason === 'permission' || reason === 'tooLarge' || reason === 'accessRefused' ? describeUploadFailureReason(reason, '') : null;
}

/** What happened to the document in the person's editor, in the notice slot of the file's ordinary head. */
export function ConnectedEditorNewsLine(props: Readonly<{
    news: ConnectedEditorNews;
    onTryAgain: () => void;
    onDownload: () => void;
}>) {
    const { news } = props;
    const router = useRouter();
    /** The person says nothing opened there. What they save there later still comes back. */
    const [doesNotOpen, setDoesNotOpen] = React.useState(false);
    const download: SurfaceFreshnessAction = { label: t('files.repositoryTree.actions.download'), onPress: props.onDownload, testID: 'connected-editor-download' };
    const tryAgain: SurfaceFreshnessAction = { label: t('common.retry'), onPress: props.onTryAgain, testID: 'connected-editor-try-again' };
    const settings: SurfaceFreshnessAction = { label: t('settingsKeyboard.commands.settingsOpen'), onPress: () => router.push(CONNECTED_ACCOUNTS_SETTINGS_ROUTE), testID: 'connected-editor-settings' };
    const guide: SurfaceFreshnessAction = { label: t('capabilities.status.fix.howToFix'), onPress: () => { void requestOpenExternalUrl(PROOF_KEY_GUIDE_URL); }, testID: 'connected-editor-how-to-fix' };
    const notOpenedActions = (why: ConnectedEditorNotOpened): readonly SurfaceFreshnessAction[] => {
        switch (why) {
            case 'format':
            case 'macro': return [download];
            case 'noKey': return [guide, tryAgain];
            case 'signedOut':
            case 'twice':
            case 'notEditor': return [settings, tryAgain];
            default: return [tryAgain, download];
        }
    };
    const unchanged = t('files.pane.page.connectedEditorUnchanged');
    if (news.kind === 'notOpened') {
        const refused = news.refusal && resolveRequesterAccountMaterialCauseCopy(news.refusal.code, news.refusal.cause);
        const what = refused ?? t(NOT_OPENED[news.why]);
        const fix = news.why in NOT_OPENED_FIX ? ` ${t(NOT_OPENED_FIX[news.why as keyof typeof NOT_OPENED_FIX])}` : '';
        return <SurfaceFreshnessLine testID={`connected-editor-${news.why}`} tone="warning" {...(refused ? {} : { emphasis: what })} reason={refused ?? `${what}${fix} ${unchanged}`}
            actions={refused ? [download] : notOpenedActions(news.why)} />;
    }
    if (news.kind === 'notSaved') {
        const what = t('files.pane.page.connectedEditorRefused');
        return <SurfaceFreshnessLine testID="connected-editor-refused" tone="warning" emphasis={what} reason={what} />;
    }
    if (news.kind === 'choiceFailed') {
        if (news.refusal === 'approval_required') {
            return <SurfaceFreshnessLine testID="connected-editor-awaiting-approval" glyph="hourglass" reason={t('files.editing.awaitingApproval')} />;
        }
        const copyNotWritten = news.reason === 'copyNotWritten';
        const why = news.refusal && describeSaveRefusal(news.refusal);
        if (why) {
            // The line beneath already says that the person's version wasn't saved; of a copy nothing does.
            const what = copyNotWritten ? t('files.pane.page.connectedEditorCopyFailed') : why;
            return <SurfaceFreshnessLine testID="connected-editor-save-refused" tone="warning" emphasis={what} reason={copyNotWritten ? `${what} ${why}` : why} />;
        }
        const what = t(copyNotWritten ? 'files.pane.page.connectedEditorCopyFailed' : 'files.pane.page.connectedEditorChoiceFailed');
        return <SurfaceFreshnessLine testID={copyNotWritten ? 'connected-editor-copy-failed' : 'connected-editor-choice-failed'}
            tone="warning" emphasis={what} reason={what} />;
    }
    if (news.kind === 'unconfirmed') {
        const what = t('files.pane.page.connectedEditorUnconfirmed');
        return <SurfaceFreshnessLine testID="connected-editor-unconfirmed" tone="warning" emphasis={what}
            reason={`${what} ${t('files.pane.page.connectedEditorUnconfirmedMore')}`} />;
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
