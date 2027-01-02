import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

type UnreadableFiles = Readonly<{ unreadable?: number; unreadableFiles?: readonly string[] }>;
/** Why the saved map, or a part of it, isn't on screen. Empty when the whole of it couldn't be read. */
export type AppMapReadIssue = UnreadableFiles & Readonly<{ othersShown?: boolean }>;

export function appMapReadIssue(result: (UnreadableFiles & (
    | Readonly<{ state: 'ready'; pages: readonly unknown[] }>
    | Readonly<{ state: 'unavailable'; reason: string }>
)) | null | undefined): AppMapReadIssue | undefined {
    if (!result || (result.state === 'ready' ? !result.unreadable : result.reason !== 'unreadable')) return undefined;
    return { unreadable: result.unreadable, unreadableFiles: result.unreadableFiles, othersShown: result.state === 'ready' && result.pages.length > 0 };
}

export function AppMapReadWarning(props: Readonly<{ issue?: AppMapReadIssue; onRetry?: () => void; retrying?: boolean; testID: string;
    /** The readable pages aren't on this screen right now, so it doesn't say that they are shown. */
    othersHidden?: boolean;
}>) {
    const { issue, onRetry, testID } = props;
    if (!issue) return null;
    const { unreadable: count, unreadableFiles: files = [], othersShown } = issue;
    const only = count === 1 ? files[0] : undefined;
    const title = only ? t('appMap.unreadOne', { file: only }) : count && othersShown ? t('appMap.unreadSome', { count }) : t('appMap.unread');
    const facts = only ? [] : [count && !othersShown ? t('reviewWalkthrough.start.countedFiles', { count }) : '', files.length ? joinList(files) : ''];
    return <SurfaceStateCard testID={testID} kind="warning" size="line" title={title}
        reason={joinHappierFacts(...facts, othersShown && !props.othersHidden ? t('appMap.unreadOthers') : '') || undefined}
        action={onRetry ? { label: t('common.retry'), onPress: onRetry, busy: props.retrying } : undefined} />;
}
