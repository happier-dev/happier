import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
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
 * "You keep here": the live pages the person keeps at hand from these Sessions, each opening the page as it is now.
 * Nothing kept draws nothing. A page that is gone, or can't be opened just now, stays until the person takes it out.
 */
export const KeptPagesGroup = React.memo(function KeptPagesGroup(props: Readonly<{
    serverId: string;
    sessionIds: readonly string[];
    /** On screen. False reads and watches nothing and still draws what is held. */
    enabled: boolean;
    testID: string;
}>) {
    const { entries } = useKeptPages(props);
    if (entries.length === 0) return null;
    return (
        <View style={styles.group}><WorkSection testID={props.testID} title={t('keptPages.title')} count={entries.length} countMode="quiet">
            <ResultSheet>
                {entries.map((page, index) => (
                    <KeptPageRow key={page.id} page={page} divided={index > 0} testID={`${props.testID}:${page.itemId}`} />
                ))}
            </ResultSheet>
        </WorkSection></View>
    );
});

function KeptPageRow({ page, divided, testID }: Readonly<{ page: KeptPage; divided: boolean; testID: string }>) {
    const { serverId, sessionId, itemId } = page;
    const router = useRouter();
    const address = React.useMemo(() => ({ serverId, sessionId }), [serverId, sessionId]);
    const reveal = useSessionCompanionRevealPort(address)?.revealBoardItem;
    if (page.availability === 'loading') return <SkeletonRows testID={`${testID}:loading`} rows={1} accessibilityLabel={t('keptPages.title')} />;
    if (page.availability !== 'available' || page.title === null) {
        return <ResultRow testID={testID} icon={SESSION_BOARD_DESTINATION.icon} divided={divided} problem
            title={t(page.availability === 'gone' ? 'keptPages.gone' : 'keptPages.unavailable')}
            trailing={<TakeOutUnopenablePage page={page} testID={`${testID}:remove`} />} />;
    }
    return <ResultRow testID={testID} icon={SESSION_BOARD_DESTINATION.icon} divided={divided} title={page.title}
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
}));
