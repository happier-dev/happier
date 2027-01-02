import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { HAPPIER_CHOICE_ROW_METRICS, HAPPIER_STATE_LINE_METRICS, HappierField, HappierPressable, HappierRadioChoiceList, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppMapPicture } from './AppMapPicture';
import { AppMapPlace } from './AppMapPlace';
import type { AppMapWriter, AppMapWriteResult, AppMapWriteWay } from './appMapWriter';

/** One page that goes in, as it will stand in the project. */
export type AppMapKeptPage = Readonly<{ name: string; title: string; text: string; previousText?: string; picture: FilePreviewSource | null; words: string | undefined; notReached: boolean }>;

export type AppMapKeepSheetProps = Readonly<{
    pages: readonly AppMapKeptPage[];
    /** How many new pictures are written. */
    pictures: number;
    /** Files that go away, because their page was joined into another or its picture was left out. */
    removed: readonly string[];
    writer: AppMapWriter;
    /** The computer whose folder is written. */
    machine: string | null;
    write: (way: AppMapWriteWay, signal: AbortSignal) => Promise<AppMapWriteResult>;
    onWritten: (result: Extract<AppMapWriteResult, { kind: 'committed' | 'pull_request' }>) => void;
    onWriting?: (writing: boolean) => void;
    /** Reads the project again and keeps what was corrected. */
    onReadAgain?: () => void;
}>;

export const keepSheetChrome = (counts: Readonly<{ pages: number; pictures: number }>, footer?: React.ReactNode): CustomModalChromeCardConfig => ({ kind: 'card', header: 'question', title: t('appMap.keepTitle'),
    subtitle: t('appMap.keepSubtitle', { ...counts, folder: `${APP_FEATURE_PAGE_FOLDER}/` }),
    phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'lg' }, testID: 'app-map-keep', ...(footer ? { footer } : {}) });

/** Lab `keepDlg`: everything that goes into the project, where it goes and who can read it there, by Commit or Pull request. */
export function AppMapKeepSheet(props: AppMapKeepSheetProps & Partial<CustomModalInjectedProps> & Readonly<{ onClose: () => void }>) {
    const { machine, onClose, onReadAgain, onWriting, onWritten, pages, pictures, removed, write, writer } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useDeviceType() === 'phone';
    const gutter = useFlowSheetGutterPx();
    const [open, setOpen] = React.useState<string | null>(null);
    const [selectedWay, setWay] = React.useState<AppMapWriteWay>('pull_request');
    const way = writer.ways.includes(selectedWay) ? selectedWay : writer.ways[0] ?? null;
    const [writing, setWriting] = React.useState(false);
    const [problem, setProblem] = React.useState<Readonly<{ title: string; reason?: string; next?: 'copy' | 'read_again' }> | null>(null);
    const [copied, setCopied] = React.useState(false);
    const copyText = useClipboardWrite();
    const running = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => running.current?.abort(), []);
    const shown = pages.find(page => page.name === open) ?? null;
    const save = useEventCallback(async () => {
        if (running.current || !way) return;
        const controller = new AbortController();
        running.current = controller;
        setWriting(true);
        onWriting?.(true);
        setProblem(null);
        const result = await write(way, controller.signal).catch((error: unknown): AppMapWriteResult => ({ kind: 'refused', message: error instanceof Error && error.message ? error.message : t('common.requestFailed') }));
        running.current = null;
        onWriting?.(false);
        if (controller.signal.aborted) return;
        setWriting(false);
        if (result.kind === 'committed' || result.kind === 'pull_request') { onWritten(result); onClose(); return; }
        if (result.kind === 'not_run') return;
        if (result.kind === 'unknown') { setProblem({ title: t('appMap.unknown'), reason: t('appMap.unknownLine') }); return; }
        if (result.kind === 'refused' && result.readOnly) { setCopied(false); setProblem({ title: t('appMap.filesNotWritable', { machine }), next: 'copy' }); return; }
        if (result.kind === 'refused') { setProblem({ title: t('appMap.refused'), reason: result.message, ...(result.changed ? { next: 'read_again' } : {}) }); return; }
        setProblem({ title: t('appMap.partly'), reason: [result.message,
            ...(result.paths.length > 0 ? [t('appMap.partlyPaths', { paths: result.paths.join(', ') })] : []),
            ...(result.leftover ? [t('reviewTests.howToTry.leftover', { folder: result.leftover })] : [])].join('\n') });
    });
    /** The pages as they would have been written, for somebody who can put them there another way. */
    const copy = useEventCallback(async () => {
        const text = pages.length === 1 ? pages[0]!.text : pages.map(page => `${APP_FEATURE_PAGE_FOLDER}/${page.name}.md\n\n${page.text}`).join('\n\n');
        setCopied(await copyText(text));
    });
    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'app-map-keep:cancel', disabled: writing }}>
        <RoundButton testID="app-map-keep:write" title={t(way === 'commit' ? 'appMap.commit' : 'appMap.openPullRequest')} loading={writing} disabled={writing || !way} onPress={() => { void save(); }} />
    </ModalCardFooterActions>, [onClose, save, way, writing]);
    useModalCardChrome(props.setChrome, React.useMemo(() => keepSheetChrome({ pages: pages.length, pictures }, footer), [footer, pages.length, pictures]));
    return <CorePluginUiPresentationScope><View testID="app-map-keep:body" style={[styles.body, { paddingHorizontal: gutter }]}>
        <View accessibilityLabel={t('appMap.whatGoesIn')} style={styles.pages}>
            {pages.map(page => <View key={page.name} style={{ width: phone ? '33.333%' : '20%', paddingHorizontal: theme.space.s8 }}>
                <HappierPressable testID={`app-map-keep:page:${page.name}`} expanded={open === page.name} accessibilityLabel={t('appMap.readPage', { title: page.title })}
                    onPress={() => setOpen(current => current === page.name ? null : page.name)}
                    style={({ focused }: HappierPressableStyleState) => [styles.page, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
                    <View style={[styles.thumb, open === page.name ? styles.on : null]}><AppMapPicture source={page.picture} words={page.notReached ? t('appMap.notReached') : page.words} size={phone ? 'phoneWindow' : 'window'} /></View>
                    <Text variant="meta" emphasis="medium" style={styles.ink}>{page.title}</Text>
                </HappierPressable>
            </View>)}
        </View>
        {shown ? <View style={styles.file} testID={`app-map-keep:text:${shown.name}`}>
            <View style={styles.head}>
                <Icon name="file" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text variant="meta" numberOfLines={1} ellipsizeMode="middle" style={styles.path}>{`${APP_FEATURE_PAGE_FOLDER}/${shown.name}.md`}</Text>
                <Text variant="meta" style={styles.quiet}>{t(shown.previousText === undefined ? 'appMap.newFile' : 'appMap.changedFile')}</Text>
            </View>
            <DiffViewer mode="text" oldText={shown.previousText ?? ''} newText={shown.text} filePath={`${APP_FEATURE_PAGE_FOLDER}/${shown.name}.md`} contextLines={3} wrapLines showPrefix showLineNumbers />
        </View> : pages.length > 0 ? <Text variant="body" style={styles.quiet}>{t('appMap.readHint')}</Text> : null}
        {removed.length > 0 ? <Text variant="body" testID="app-map-keep:removed" style={styles.quiet}>{t('appMap.goesAway', { files: removed.join(', ') })}</Text> : null}
        <HappierField label={t('appMap.whereItGoes')} theme={pluginTheme}>
            <View style={styles.where}>
                <AppMapPlace writer={writer} what={pictures > 0 ? 'all' : 'pages'} />
                <HappierRadioChoiceList<AppMapWriteWay> presentation="rows" theme={pluginTheme} accessibilityLabel={t('appMap.whereItGoes')} value={way} disabled={writing}
                    options={([{ id: 'pull_request', testID: 'app-map-keep:way:pull_request', title: t('appMap.pullRequest'), description: t('appMap.pullRequestLine') },
                        { id: 'commit', testID: 'app-map-keep:way:commit', title: t('appMap.commit'), description: t('appMap.commitLine', { branch: writer.branch }) }] as const).filter(option => writer.ways.includes(option.id))}
                    onChange={next => { setWay(next); setProblem(null); }} />
            </View>
        </HappierField>
        {problem ? <View style={styles.stateLine}><SurfaceStateCard testID="app-map-keep:problem" kind="error" size="line" accessibilitySemantics="alert" title={problem.title} reason={problem.reason}
            action={problem.next === 'copy' && pages.length > 0 ? { label: t(copied ? 'common.copied' : 'common.copy'), onPress: () => { void copy(); } }
                : problem.next === 'read_again' && onReadAgain ? { label: t('reviewTests.howToTry.readAgain'), onPress: () => { onClose(); onReadAgain(); } } : undefined} /></View> : null}
        {props.setChrome ? null : footer}
    </View></CorePluginUiPresentationScope>;
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s16 },
    pages: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -theme.space.s8, rowGap: theme.space.s16, paddingTop: theme.space.s4 },
    page: { gap: theme.space.s6, borderRadius: 8 },
    thumb: { borderRadius: 8 },
    on: { boxShadow: `0 0 0 2px ${theme.colors.surface.elevated}, 0 0 0 4px ${theme.colors.text.primary}` },
    ink: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    file: { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx, overflow: 'hidden' },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    path: { ...Typography.mono(), flex: 1, minWidth: 0, color: theme.colors.text.primary },
    where: { gap: theme.space.s12 },
    /** Its mark, not its own inset, stands on the edge of the rows above. */
    stateLine: { marginHorizontal: -HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx },
}));
