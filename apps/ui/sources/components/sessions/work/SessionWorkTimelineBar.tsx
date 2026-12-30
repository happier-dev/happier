import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierWorkTimelineLegendGlyph, type HappierWorkTimelineLegendMark, type HappierWorkTimelineSize } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

const MARKS_PORTAL = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, anchorAlign: 'end', sizeToContent: true } as const;
const NAMES_FADE = 24;

/** What each mark in the picture says, for those that are in it. */
function WorkTimelineMarksButton({ marks }: Readonly<{ marks: readonly HappierWorkTimelineLegendMark[] }>) {
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const theme = useWorkTheme();
    return <>
        <View ref={anchorRef} collapsable={false}>
            <IconButton testID="session-work-timeline-marks" iconName="info" variant="plain" size={28} accessibilityLabel={t('sessionWork.timeline.marksTitle')}
                tooltip={t('sessionWork.timeline.marksTitle')} tooltipHidden={open} expanded={open} selected={open} onPress={() => setOpen(!open)} />
        </View>
        {open ? (
            <Popover open anchorRef={anchorRef} placement="bottom" gap={6} onRequestClose={() => setOpen(false)} backdrop={{ enabled: false }}
                phonePresentation="sheet" portal={MARKS_PORTAL} accessibilityLabel={t('sessionWork.timeline.marksTitle')}>
                {({ maxHeight }) => (
                    <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
                        <View style={styles.marks}>
                            {marks.map(mark => (
                                <View key={mark} style={styles.mark}>
                                    <HappierWorkTimelineLegendGlyph mark={mark} theme={theme} />
                                    <Text variant="body">{t(`sessionWork.timeline.marks.${mark}`)}</Text>
                                </View>
                            ))}
                        </View>
                    </FloatingOverlay>
                )}
            </Popover>
        ) : null}
    </>;
}

/** Above the lines, and it stays there: whose line to follow, their messages on or off, and what the marks mean. */
export const SessionWorkTimelineBar = React.memo(function SessionWorkTimelineBar(props: Readonly<{
    size: HappierWorkTimelineSize;
    names: readonly Readonly<{ key: string; label: string; icon: React.ReactNode }>[];
    followed: string | null;
    onFollow: (key: string) => void;
    /** Some that began together stand open: the way back to all. */
    group: Readonly<{ name: string; close: () => void }> | null;
    messages: Readonly<{ shown: boolean; toggle: () => void }> | null;
    marks: readonly HappierWorkTimelineLegendMark[];
}>) {
    const { theme } = useUnistyles();
    const ground = theme.colors.surface.base;
    return (
        <View style={styles.bar}>
            <View style={styles.names}>
                {props.group ? (
                    <RoundButton testID="session-work-timeline-close-group" size="small" display="secondary" title={t('sessionWork.timeline.closeGroup', { name: props.group.name })}
                        leading={<Icon name="caret-up" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} onPress={props.group.close} style={styles.close} />
                ) : props.names.length > 1 ? <>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.namesContent}>
                        <SegmentedTabBar presentation="plain" segmentSizing="content" role="radiogroup"
                            accessibilityLabel={t('sessionWork.timeline.follow')} testIDPrefix="session-work-timeline-follow"
                            // Beside the chat the names stand alone; with more room, or alone on a phone, each has its Agent's mark.
                            tabs={props.names.map(({ key, label, icon }) => ({ id: key, label, icon: props.size === 'pane' ? undefined : icon }))}
                            activeTabId={props.followed} onSelectTab={props.onFollow} />
                    </ScrollView>
                    <ScrollEdgeFades color={ground} size={NAMES_FADE} edges={{ right: true }} />
                </> : null}
            </View>
            {props.messages ? (
                <IconButton testID="session-work-timeline-messages" iconName="chat-circle-dots" variant="plain" size={28} selected={props.messages.shown} selectedBackground
                    accessibilityLabel={t('sessionWork.timeline.showMessages')} tooltip={t('sessionWork.timeline.showMessages')} onPress={props.messages.toggle} />
            ) : null}
            {props.marks.length > 0 ? <WorkTimelineMarksButton marks={props.marks} /> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    bar: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingTop: theme.space.s2, paddingBottom: theme.space.s6 },
    names: { flex: 1, minWidth: 0 },
    namesContent: { paddingEnd: NAMES_FADE + theme.space.s2 },
    close: { alignSelf: 'flex-start' },
    marks: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s2 },
    mark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 28 },
}));
