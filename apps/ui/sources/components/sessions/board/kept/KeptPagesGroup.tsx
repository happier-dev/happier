import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ResultPictureSize } from '@/components/results/ResultPicture';
import { ResultRow, ResultSheet } from '@/components/results/WhatCameBack';
import { useSessionCompanionRevealPort } from '@/components/sessions/companion/presentation/SessionCompanionRevealPort';
import { buildSessionDetailsHref } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { t } from '@/text';

import { SESSION_BOARD_DESTINATION } from '../sessionBoardDestination';
import { useKeepPage } from './useKeepPage';
import { useKeptPages, type KeptPage } from './useKeptPages';

/**
 * "You keep here": the live pages the person keeps at hand from this Session, each opening the page as it is now.
 * Nothing kept draws nothing. A page that is gone, or can't be opened just now, stays until the person takes it out.
 */
export const KeptPagesGroup = React.memo(function KeptPagesGroup(props: Readonly<{
    serverId: string;
    sessionId: string;
    /** On screen. False reads and watches nothing and still draws what is held. */
    enabled: boolean;
    pictures?: ResultPictureSize;
    testID: string;
}>) {
    const { serverId, sessionId, enabled } = props;
    const belongs = React.useCallback((id: string) => id === sessionId, [sessionId]);
    const { entries } = useKeptPages({ serverId, belongs, enabled });
    return entries.length === 0 ? null : <View style={styles.group}><KeptPagesSection pages={entries} pictures={props.pictures} testID={props.testID} /></View>;
});

/** The kept pages under their heading, for a place that reads them itself. */
export function KeptPagesSection(props: Readonly<{ pages: readonly KeptPage[]; pictures?: ResultPictureSize; testID: string }>) {
    return (
        <WorkSection testID={props.testID} title={t('keptPages.title')} count={props.pages.length} countMode="quiet">
            <View style={styles.cards}>
                {props.pages.map(page => (
                    <ResultSheet key={page.id}><KeptPageRow page={page} pictures={props.pictures} testID={`${props.testID}:${page.itemId}`} /></ResultSheet>
                ))}
            </View>
        </WorkSection>
    );
}

function KeptPageRow({ page, pictures, testID }: Readonly<{ page: KeptPage; pictures?: ResultPictureSize; testID: string }>) {
    const { serverId, sessionId, itemId } = page;
    const router = useRouter();
    const address = React.useMemo(() => ({ serverId, sessionId }), [serverId, sessionId]);
    const reveal = useSessionCompanionRevealPort(address)?.revealBoardItem;
    if (page.availability === 'loading') return <SkeletonRows testID={`${testID}:loading`} rows={1} accessibilityLabel={t('keptPages.title')} />;
    if (page.availability !== 'available' || page.title === null) {
        return <ResultRow testID={testID} icon={SESSION_BOARD_DESTINATION.icon} plain pictures={pictures} problem
            title={t(page.availability === 'gone' ? 'keptPages.gone' : 'keptPages.unavailable')}
            trailing={<TakeOutUnopenablePage page={page} testID={`${testID}:remove`} />} />;
    }
    return <ResultRow testID={testID} icon={SESSION_BOARD_DESTINATION.icon} plain livePage={page.page} pictures={pictures} title={page.title}
        open={{
            label: t('sessionWork.cameBack.open.page'),
            // In its own Session the page opens beside the chat; from anywhere else, at its place in that Session.
            onPress: () => reveal ? reveal(itemId) : router.push(buildSessionDetailsHref({
                sessionId, serverId, details: { kind: 'board', focusTarget: { kind: 'item', itemId } },
            }) as never),
        }} />;
}

function TakeOutUnopenablePage({ page, testID }: Readonly<{ page: KeptPage; testID: string }>) {
    const { takeOut, pending } = useKeepPage({ serverId: page.serverId, sessionId: page.sessionId, itemId: page.itemId, enabled: true });
    return <TextLinkButton testID={testID} label={t('keptPages.remove')} size="meta" disabled={pending} onPress={() => {
        void takeOut().then(result => {
            if (!result.ok) publishPresentationNotice({ key: `${page.id}:remove`, severity: 'error', message: t('keptPages.failed') });
        });
    }} />;
}

const styles = StyleSheet.create(theme => ({
    group: { paddingBottom: theme.space.s8 },
    cards: { gap: theme.space.s8 },
}));
