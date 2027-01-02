import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { useSavedDataViews, type HostedDataViewSelection, type SavedReading, type SavedReadingPlace } from '@/components/workflows/triggers/useSavedDataViews';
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
import { CheckEventRows } from './CheckEventRows';
import { CheckPluginReadingRows, CheckPluginReadingStep, type OpenedPluginReading, type PluginReadingSelection } from './CheckPluginReadingRows';
import { CheckScriptRows } from './CheckScriptRows';
import { CheckServiceGroup, CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';
import { useSavedReadingPlaceName } from './useSavedReadingPlaceName';

const n = 'projects.deployments.monitoring.metric' as const;
const TEST_ID = 'check-number';

type CheckNumberPickSheetProps = Readonly<{
    lifetime: ServerAccountScopeLifetime;
}> & (Readonly<{
    onPick: (view: HostedDataViewSelection) => void;
    onPickPluginReading?: (choice: PluginReadingSelection) => void;
    onPickScript: React.ComponentProps<typeof CheckScriptRows>['onPick'];
    /** Left out where only a number will do. */
    onPickDiscussion?: React.ComponentProps<typeof CheckDiscussionRows>['onPick'];
    onPickEvent?: React.ComponentProps<typeof CheckEventRows>['onPick'];
    onPickReading?: undefined;
}> | Readonly<{
    /** Only saved numbers that can be read for any period, with what reads them. */
    onPickReading: (reading: SavedReading) => void;
    onPickPluginReading?: undefined;
    onPick?: undefined;
    onPickScript?: undefined;
    onPickDiscussion?: undefined;
    onPickEvent?: undefined;
}>);

/** "What should I look at?": the person's saved numbers; picking one goes on to its check. */
export function showCheckNumberPickSheet(props: CheckNumberPickSheetProps): string {
    return Modal.show({ component: CheckNumberPickSheet, props, webPlacement: 'top', closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet`, title: t(`${n}.pickTitle`) } });
}

export function CheckNumberPickSheet(props: CheckNumberPickSheetProps & CustomModalInjectedProps) {
    const { lifetime, onClose, onPick, onPickReading, onPickScript, onPickDiscussion, onPickEvent, setChrome } = props;
    const gutter = useFlowSheetGutterPx();
    const { views, nextCursor, failed, loading, loadPage } = useSavedDataViews({ accountLifetime: lifetime, readings: onPickReading !== undefined });
    const [query, setQuery] = React.useState('');
    const [scripts, setScripts] = React.useState<number | null>(onPickScript ? null : 0);
    const [discussions, setDiscussions] = React.useState(0);
    const [events, setEvents] = React.useState<number | null>(onPickEvent ? null : 0);
    const [pluginReadings, setPluginReadings] = React.useState<number | null>(props.onPickPluginReading ? null : 0);
    const [opened, open] = React.useState<OpenedPluginReading | null>(null);
    const closeReading = React.useCallback(() => open(null), []);
    const others = (scripts ?? 0) + discussions + (events ?? 0) + (pluginReadings ?? 0);
    // Nothing is called missing before every computer has answered.
    const asking = others === 0 && [scripts, events, pluginReadings].includes(null);
    // Searching needs all of them, so the pages follow each other by themselves.
    React.useEffect(() => {
        if (!loading && !failed && (views === null || nextCursor)) loadPage(nextCursor);
    }, [failed, loadPage, loading, nextCursor, views]);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    React.useEffect(() => {
        // A reading that was opened shows its own question until the person goes back.
        if (opened) return;
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`), subtitle: null,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${TEST_ID}.back`, title: t('common.back') }} phoneCancel /> });
    }, [onClose, opened, setChrome]);
    const wanted = query.trim().toLocaleLowerCase();
    const shown = (views ?? []).filter(({ title }) => title.toLocaleLowerCase().includes(wanted));
    if (opened) return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <CheckPluginReadingStep opened={opened} lifetime={lifetime} setChrome={setChrome} onBack={closeReading}
            onPick={selection => { onClose(); props.onPickPluginReading?.(selection); }} />
    </View>;
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {views?.length === 0 && !nextCursor && !wanted && others === 0 && !asking ? (
                <CheckNothingToPick query="" />
            ) : (
                <>
                    <CompactSearchField testID={`${TEST_ID}.search`} value={query} onChangeText={setQuery} placeholder={t(`${n}.pickSearch`)} />
                    {shown.length > 0 ? (
                        <CheckSourceGroup>
                            {shown.map(view => (
                                <SavedNumberRow key={view.artifactId} testID={`${TEST_ID}.pick.${view.artifactId}`} title={view.title} serverId={lifetime.scope.serverId} place={view.place}
                                    onPress={() => { onClose(); if (view.binding) onPickReading?.({ title: view.title, binding: view.binding }); onPick?.(view); }} />
                            ))}
                        </CheckSourceGroup>
                    ) : views !== null && !loading && !failed && others === 0 && !asking ? (
                        <CheckNothingToPick query={query.trim()} />
                    ) : null}
                </>
            )}
            {failed ? <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID={`${TEST_ID}.failed`} kind="error" size="line" title={t(`${n}.pickFailed`)}
                action={{ label: t('common.retry'), onPress: () => loadPage(nextCursor), testID: `${TEST_ID}.retry` }} /></HappierBodyEdgeContext.Provider>
                : views === null || loading || (asking && shown.length === 0) ? <SkeletonRows rows={3} testID={`${TEST_ID}.loading`} /> : null}
            {onPickEvent || props.onPickPluginReading ? <CheckServiceGroup shown={(events ?? 0) + (pluginReadings ?? 0) > 0}>
                {onPickEvent ? <CheckEventRows lifetime={lifetime} wanted={wanted} onCount={setEvents}
                    onPick={event => { onClose(); onPickEvent(event); }} /> : null}
                {props.onPickPluginReading ? <CheckPluginReadingRows lifetime={lifetime} wanted={wanted} onCount={setPluginReadings} onOpen={open} /> : null}
            </CheckServiceGroup> : null}
            {onPickScript ? <CheckScriptRows lifetime={lifetime} wanted={wanted} onCount={setScripts}
                onPick={(source, once) => { onClose(); onPickScript(source, once); }} /> : null}
            {onPickDiscussion ? <CheckDiscussionRows lifetime={lifetime} wanted={wanted} onCount={setDiscussions}
                onPick={discussion => { onClose(); onPickDiscussion(discussion); }} /> : null}
        </View>
    );
}

/** Nothing is called what somebody looked for, or nothing was saved yet; it stands on the search field's edge. */
export function CheckNothingToPick({ query }: Readonly<{ query: string }>) {
    return <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID={`${TEST_ID}.${query ? 'no-match' : 'empty'}`} kind="empty" size="line"
        title={query ? t(`${n}.pickNone`, { query }) : t(`${n}.pickEmpty`)} /></HappierBodyEdgeContext.Provider>;
}

/** Two numbers can have the same name, so a number says where it is counted. */
function SavedNumberRow({ serverId, place, ...row }: Pick<React.ComponentProps<typeof CheckSourceRow>, 'testID' | 'title' | 'onPress'> & Readonly<{ serverId: string; place?: SavedReadingPlace }>) {
    return <CheckSourceRow {...row} icon="chart-line" subtitle={useSavedReadingPlaceName(serverId, place ?? null)} />;
}

const styles = StyleSheet.create(theme => ({ body: { gap: theme.space.s12, paddingBottom: theme.space.s16 } }));
