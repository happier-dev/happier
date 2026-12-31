import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSavedDataViews, type HostedDataViewSelection } from '@/components/workflows/triggers/useSavedDataViews';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { CheckDiscussionRows } from './CheckDiscussionRows';
import { CheckScriptRows } from './CheckScriptRows';
import { CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';

const n = 'projects.deployments.monitoring.metric' as const;
const TEST_ID = 'check-number';

type CheckNumberPickSheetProps = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    onPick: (view: HostedDataViewSelection) => void;
    onPickScript: React.ComponentProps<typeof CheckScriptRows>['onPick'];
    onPickDiscussion: React.ComponentProps<typeof CheckDiscussionRows>['onPick'];
}>;

/** "What should I look at?": the person's saved numbers; picking one goes on to its check. */
export function showCheckNumberPickSheet(props: CheckNumberPickSheetProps): string {
    return Modal.show({ component: CheckNumberPickSheet, props, webPlacement: 'top', closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet`, title: t(`${n}.pickTitle`) } });
}

export function CheckNumberPickSheet(props: CheckNumberPickSheetProps & CustomModalInjectedProps) {
    const { lifetime, onClose, onPick, onPickScript, onPickDiscussion, setChrome } = props;
    const gutter = useFlowSheetGutterPx();
    const { views, nextCursor, failed, loading, loadPage } = useSavedDataViews({ accountLifetime: lifetime });
    const [query, setQuery] = React.useState('');
    const [scripts, setScripts] = React.useState(0);
    const [discussions, setDiscussions] = React.useState(0);
    const others = scripts + discussions;
    // Searching needs all of them, so the pages follow each other by themselves.
    React.useEffect(() => {
        if (!loading && !failed && (views === null || nextCursor)) loadPage(nextCursor);
    }, [failed, loadPage, loading, nextCursor, views]);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${TEST_ID}.back`, title: t('common.back') }} /> });
    }, [onClose, setChrome]);
    const wanted = query.trim().toLocaleLowerCase();
    const shown = (views ?? []).filter(({ title }) => title.toLocaleLowerCase().includes(wanted));
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {views?.length === 0 && !nextCursor && !wanted && others === 0 ? (
                <SurfaceStateCard testID={`${TEST_ID}.empty`} kind="empty" size="line" title={t(`${n}.pickEmpty`)} />
            ) : (
                <>
                    <CompactSearchField testID={`${TEST_ID}.search`} value={query} onChangeText={setQuery} placeholder={t(`${n}.pickSearch`)} />
                    {shown.length > 0 ? (
                        <CheckSourceGroup>
                            {shown.map(view => (
                                <CheckSourceRow key={view.artifactId} testID={`${TEST_ID}.pick.${view.artifactId}`} title={view.title} icon="chart-line"
                                    onPress={() => { onClose(); onPick(view); }} />
                            ))}
                        </CheckSourceGroup>
                    ) : views !== null && !loading && !failed && others === 0 ? (
                        <SurfaceStateCard testID={`${TEST_ID}.no-match`} kind="empty" size="line" title={t('common.noMatches')} />
                    ) : null}
                </>
            )}
            {failed ? <SurfaceStateCard testID={`${TEST_ID}.failed`} kind="error" size="line" title={t(`${n}.pickFailed`)}
                action={{ label: t('common.retry'), onPress: () => loadPage(nextCursor), testID: `${TEST_ID}.retry` }} />
                : views === null || loading ? <SkeletonRows rows={3} testID={`${TEST_ID}.loading`} /> : null}
            <CheckScriptRows lifetime={lifetime} wanted={wanted} onCount={setScripts}
                onPick={(source, once) => { onClose(); onPickScript(source, once); }} />
            <CheckDiscussionRows lifetime={lifetime} wanted={wanted} onCount={setDiscussions}
                onPick={discussion => { onClose(); onPickDiscussion(discussion); }} />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({ body: { gap: theme.space.s12, paddingBottom: theme.space.s16 } }));
