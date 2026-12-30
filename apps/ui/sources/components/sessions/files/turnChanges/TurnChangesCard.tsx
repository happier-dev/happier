import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { WorkspaceRepositoryTreeList } from '@/components/projects/files/WorkspaceRepositoryTreeList';
import { ChangedFilesLayoutSwitch, useGitDisplaySettings } from '@/components/sessions/panes/git/display/GitDisplayMenu';
import { resolveChangedOnlyTreeInitiallyClosedPaths } from '@/components/workspaces/files/repositoryTree/buildChangedFilesOutlineTree';
import { ScmChangeRow, resolveScmChangeStatsColumnWidth } from '@/components/workspaces/scm/changes/ScmChangeRow';
import { useSessionFileTabFront } from '@/components/appShell/panes/details/useFileTabFront';
import { normalizeCheckpointAttributionScope } from '@happier-dev/protocol/sessions/changes/checkpointAttributionScope';
import type { RepositoryCheckpointTurnMetadata } from '@happier-dev/protocol/sessions/changes/types';
import { checkpointAttributionDescription } from '@/components/workspaces/scm/changes/ChangedFileEvidenceDisclosure';
import { DiffStat } from '@/components/workspaces/scm/DiffStat';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveScmChangePathTag } from '@/scm/scmChangePathTag';
import { projectChangedFilesAsScmSnapshot, type ScmFileStatus } from '@/scm/scmStatusFiles';
import { t } from '@/text';
import { ToolFindText, useToolFindState } from '@/components/tools/renderers/core/ToolFindText';
import { resolveTurnChangesCardDisplayText } from './turnChangesCardDisplayText';
export { projectTurnChangesCardDisplayText } from './turnChangesCardDisplayText';

import {
    TURN_CHANGES_PAGE_ROWS,
    nextTurnChangesVisibleCount,
} from './turnChangesCardModel';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

export type TurnChangesCardWorkspace = Readonly<{
    serverId?: string | null;
    machineId?: string | null;
    rootPath?: string | null;
}>;

export type TurnChangesFrontSession = Readonly<{ sessionId: string; serverId?: string | null; rootPath?: string }>;

export type TurnChangesCardProps = Readonly<{
    /** Every file the turn changed, from the turn's own evidence (never the later working copy), the Agent's own first. */
    files: readonly ScmFileStatus[];
    /** How many of `files`, from the start, the Agent reported; the rest only changed during the turn. Absent: all. */
    agentFileCount?: number;
    repositoryCheckpoint?: RepositoryCheckpointTurnMetadata;
    /** Where those files live: the tree's identity. The card reads no folder listing. */
    workspace?: TurnChangesCardWorkspace | null;
    onOpenFile: (fullPath: string) => void;
    /** The Session whose Details pane the rows open into: a row whose file is that pane's front tab keeps the selection fill. */
    frontSession?: TurnChangesFrontSession | null;
    /** Opens this turn's comparison in Files. Absent: the action is not offered. */
    onOpenInFiles?: (() => void) | null;
    /** Opens this turn's walkthrough. Absent while no walkthrough destination exists. */
    onWalkThrough?: (() => void) | null;
    /** A copied Session: reviews the sandbox's changes to bring back to the folder (lab F3). Absent otherwise. */
    onBringBack?: (() => void) | null;
    /** Starts open (a surface that is itself about this turn); the transcript card starts collapsed. */
    initiallyOpen?: boolean;
    testID?: string;
    messageId?: string;
}>;

/**
 * A turn's changes at the end of the turn (Walkthrough lab WT9, variant R).
 *
 * One line while collapsed: the title ("Edited 4 files +65 −5") is the expand control and the two
 * actions close the same line. Opening it grows the list below a quiet toolbar; the actions never move,
 * so the button under the pointer is still the button. Narrow widths wrap the actions under the title.
 * List | tree is the one account preference shared with Git and Files (`scmChangedFilesLayout`).
 */
export const TurnChangesCard = React.memo(function TurnChangesCard(props: TurnChangesCardProps) {
    const { theme } = useUnistyles();
    const testID = props.testID ?? 'turn-changes-card';
    const [open, setOpen] = React.useState(props.initiallyOpen === true);
    const find = useToolFindState(props.messageId);
    const displayText = React.useMemo(
        () => resolveTurnChangesCardDisplayText(props.files, props.agentFileCount),
        [props.files, props.agentFileCount],
    );
    const summary = displayText.summary;
    const titleLabel = displayText.title;
    const isBodyBlock = (id: string) => id === 'tool-turn-changes-count' || id === 'tool-turn-changes-also' || id.startsWith('tool-turn-changes-file-');
    const revealBody = Boolean(find.blocks?.some((block) => isBodyBlock(block.id) && block.sourceRanges.length > 0)
        || (find.reveal && isBodyBlock(find.reveal.blockId)));
    const attribution = normalizeCheckpointAttributionScope(props.repositoryCheckpoint?.attributionScope) === 'shared_worktree'
        ? checkpointAttributionDescription(props.repositoryCheckpoint)
        : null;
    const hasActions = Boolean(props.onBringBack || props.onWalkThrough || props.onOpenInFiles);

    const header = (state: Readonly<{ expanded: boolean; headerProps: Readonly<{ onPress: () => void }> }>) => (
        <View testID={`${testID}-header`} style={styles.header}>
            <Pressable
                testID={`${testID}-toggle`}
                onPress={state.headerProps.onPress}
                accessibilityRole="button"
                accessibilityState={{ expanded: state.expanded }}
                accessibilityLabel={titleLabel}
                style={styles.title}
            >
                <DisclosureCaret expanded={state.expanded} size={ICON_SIZE.xs} />
                {/* The counts are a smaller step than the title: they share its baseline, not its centre. */}
                <View style={styles.titleLine}>
                    <ToolFindText text={titleLabel} blockId="tool-turn-changes-title" messageId={props.messageId} style={styles.titleText} numberOfLines={1} />
                    {summary.linesKnown ? <DiffStat added={summary.added} removed={summary.removed}
                        renderCount={(kind, text, style) => <ToolFindText text={text} blockId={`tool-turn-changes-${kind}`} messageId={props.messageId} style={style} />} /> : null}
                </View>
            </Pressable>
            {hasActions ? (
                <View testID={`${testID}-actions`} style={styles.actions}>
                    {props.onBringBack ? (
                        <RoundButton
                            testID={`${testID}-bring-back`}
                            size="small"
                            display="secondary"
                            title={t('machineDetailPage.projectFiles.bringBack')}
                            onPress={props.onBringBack}
                        />
                    ) : null}
                    {props.onWalkThrough ? (
                        <RoundButton
                            testID={`${testID}-walk`}
                            size="small"
                            display="secondary"
                            title={t('turnChanges.card.walkThrough')}
                            leading={<Icon name="path" size={ICON_SIZE.xs} color={theme.colors.text.primary} />}
                            onPress={props.onWalkThrough}
                        />
                    ) : null}
                    {props.onOpenInFiles ? (
                        <RoundButton
                            testID={`${testID}-open-files`}
                            size="small"
                            display="inverted"
                            title={t('turnChanges.card.openInFiles')}
                            textStyle={styles.quietActionText}
                            onPress={props.onOpenInFiles}
                        />
                    ) : null}
                </View>
            ) : null}
        </View>
    );

    return (
        <View testID={testID} accessibilityLabel={t('turnChanges.card.groupA11y')} style={styles.card}>
            <ExpandableItem testID={`${testID}-disclosure`} expanded={open || revealBody} onExpandedChange={setOpen} header={header} showDivider={false}>
                <TurnChangesCardBody
                    testID={testID}
                    files={props.files}
                    leadCount={displayText.leadCount}
                    workspace={props.workspace ?? null}
                    onOpenFile={props.onOpenFile}
                    frontSession={props.frontSession ?? null}
                    messageId={props.messageId}
                    findBodyActive={revealBody}
                    countLabel={displayText.count}
                    alsoLabel={displayText.also}
                />
            </ExpandableItem>
            {attribution ? <Text testID={`${testID}-checkpoint-attribution`} style={styles.attribution}>{attribution}</Text> : null}
        </View>
    );
});

const NO_FILES: readonly ScmFileStatus[] = [];

/** Mounted only while open, so a closed card in a long transcript builds no rows, tree or preference reads. */
const TurnChangesCardBody = React.memo(function TurnChangesCardBody(props: Readonly<{
    testID: string;
    files: readonly ScmFileStatus[];
    leadCount: number;
    workspace: TurnChangesCardWorkspace | null;
    onOpenFile: (fullPath: string) => void;
    frontSession: TurnChangesFrontSession | null;
    messageId?: string;
    findBodyActive: boolean;
    countLabel: string;
    /** Names the files after the first `leadCount`; null when there are none. */
    alsoLabel: string | null;
}>) {
    const display = useGitDisplaySettings();
    const pageRows = useHappierTouchPrimaryPointer(Platform.OS) ? TURN_CHANGES_PAGE_ROWS.touch : TURN_CHANGES_PAGE_ROWS.precise;
    const [visibleCount, setVisibleCount] = React.useState(() => nextTurnChangesVisibleCount({ visible: 0, total: props.files.length, pageRows }));
    const shownCount = props.findBodyActive ? props.files.length : Math.min(visibleCount, props.files.length);
    const showMore = React.useCallback(() => {
        setVisibleCount((current) => nextTurnChangesVisibleCount({ visible: current, total: props.files.length, pageRows }));
    }, [pageRows, props.files.length]);

    return (
        <View testID={`${props.testID}-body`} style={styles.body}>
            <View testID={`${props.testID}-toolbar`} style={styles.toolbar}>
                <ToolFindText text={props.countLabel} blockId="tool-turn-changes-count" messageId={props.messageId} style={styles.toolbarText} />
                {!props.findBodyActive ? <ChangedFilesLayoutSwitch testIDPrefix={`${props.testID}-layout`} /> : null}
            </View>
            {display.changesLayout === 'tree' && !props.findBodyActive ? (
                <>
                    <TurnChangesTree files={props.files} from={0} to={props.leadCount} workspace={props.workspace} pageRows={pageRows} onOpenFile={props.onOpenFile} />
                    {props.alsoLabel ? <>
                        <TurnChangesAlsoLabel text={props.alsoLabel} messageId={props.messageId} />
                        <TurnChangesTree files={props.files} from={props.leadCount} to={props.files.length} workspace={props.workspace} pageRows={pageRows} onOpenFile={props.onOpenFile} />
                    </> : null}
                </>
            ) : (
                <TurnChangesList
                    testID={props.testID}
                    files={props.files.length > shownCount ? props.files.slice(0, shownCount) : props.files}
                    leadCount={props.leadCount}
                    alsoLabel={props.alsoLabel}
                    remaining={props.files.length - shownCount}
                    statsFiles={props.files}
                    onShowMore={showMore}
                    onOpenFile={props.onOpenFile}
                    frontSession={props.frontSession}
                    messageId={props.messageId}
                    findBodyActive={props.findBodyActive}
                />
            )}
        </View>
    );
});

/** The files that changed while the Agent worked and that it did not report: a command's, or somebody else's. */
function TurnChangesAlsoLabel(props: Readonly<{ text: string; messageId?: string }>) {
    return (
        <View testID="turn-changes-also" style={styles.also}>
            <ToolFindText text={props.text} blockId="tool-turn-changes-also" messageId={props.messageId} style={styles.toolbarText} />
        </View>
    );
}

const TurnChangesList = React.memo(function TurnChangesList(props: Readonly<{
    testID: string;
    files: readonly ScmFileStatus[];
    leadCount: number;
    alsoLabel: string | null;
    remaining: number;
    /** Every file, so the counts column does not jump as pages arrive. */
    statsFiles: readonly ScmFileStatus[];
    onShowMore: () => void;
    onOpenFile: (fullPath: string) => void;
    frontSession: TurnChangesFrontSession | null;
    messageId?: string;
    findBodyActive: boolean;
}>) {
    const { theme } = useUnistyles();
    const find = useToolFindState(props.messageId);
    const statsColumnWidth = React.useMemo(() => resolveScmChangeStatsColumnWidth(props.statsFiles), [props.statsFiles]);
    return (
        <View style={styles.rows}>
            {props.files.map((file, index) => (
                <React.Fragment key={file.fullPath}>
                {props.alsoLabel && index === props.leadCount ? <TurnChangesAlsoLabel text={props.alsoLabel} messageId={props.messageId} /> : null}
                <TurnChangesFileRow
                    frontSession={props.frontSession}
                    theme={theme}
                    file={file}
                    layout="compact"
                    density="compact"
                    statsColumnWidth={statsColumnWidth}
                    tag={resolveScmChangePathTag(file.fullPath)}
                    onPress={() => props.onOpenFile(file.fullPath)}
                    findRanges={props.findBodyActive ? {
                        path: find.ranges(`tool-turn-changes-file-${index}-path`) ?? [],
                        tag: find.ranges(`tool-turn-changes-file-${index}-tag`),
                        mark: find.ranges(`tool-turn-changes-file-${index}-mark`),
                        added: find.ranges(`tool-turn-changes-file-${index}-added`),
                        removed: find.ranges(`tool-turn-changes-file-${index}-removed`),
                        unavailable: find.ranges(`tool-turn-changes-file-${index}-unavailable`),
                        rename: find.ranges(`tool-turn-changes-file-${index}-rename`),
                    } : undefined}
                />
                </React.Fragment>
            ))}
            {props.remaining > 0 ? (
                <Pressable
                    testID={`${props.testID}-more`}
                    accessibilityRole="button"
                    onPress={props.onShowMore}
                    style={styles.more}
                >
                    <Icon name="caret-down" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                    <Text style={styles.moreText}>{t('turnChanges.card.showMore', { count: props.remaining })}</Text>
                </Pressable>
            ) : null}
        </View>
    );
});

/** One changed-file row; it alone subscribes to whether its file is the front tab (one boolean, per row). */
function TurnChangesFileRow(props: React.ComponentProps<typeof ScmChangeRow> & Readonly<{ frontSession: TurnChangesFrontSession | null }>) {
    const { frontSession, ...row } = props;
    const front = useSessionFileTabFront(frontSession?.sessionId, frontSession?.serverId, row.file.fullPath, frontSession?.rootPath);
    return <ScmChangeRow {...row} selected={front} />;
}

const TurnChangesTree = React.memo(function TurnChangesTree(props: Readonly<{
    files: readonly ScmFileStatus[];
    /** The part of `files` this tree holds. */
    from: number;
    to: number;
    workspace: TurnChangesCardWorkspace | null;
    pageRows: number;
    onOpenFile: (fullPath: string) => void;
}>) {
    const { theme } = useUnistyles();
    const rootPath = props.workspace?.rootPath ?? null;
    const files = React.useMemo(
        () => props.from === 0 && props.to === props.files.length ? props.files : props.files.slice(props.from, props.to),
        [props.files, props.from, props.to],
    );
    const snapshot = React.useMemo(
        () => projectChangedFilesAsScmSnapshot(files.length > 0 ? files : NO_FILES, { projectKey: `turn:${rootPath ?? ''}`, rootPath }),
        [files, rootPath],
    );
    // A large turn opens as a page of folders; a small one opens whole.
    const initiallyClosed = React.useMemo(
        () => resolveChangedOnlyTreeInitiallyClosedPaths(files, props.pageRows),
        [files, props.pageRows],
    );
    const scope = React.useMemo(() => ({
        serverId: props.workspace?.serverId ?? '',
        machineId: props.workspace?.machineId ?? '',
        rootPath: rootPath ?? '',
    }), [props.workspace?.machineId, props.workspace?.serverId, rootPath]);
    return (
        <View style={styles.rows}>
            <WorkspaceRepositoryTreeList
                theme={theme}
                scope={scope}
                scmSnapshot={snapshot}
                changedOnly
                rowStyle="changes"
                directoryListing={false}
                presentation="inline"
                initialClosedChangedPaths={initiallyClosed}
                expandedPaths={NO_EXPANDED_PATHS}
                onExpandedPathsChange={noop}
                onOpenFile={props.onOpenFile}
            />
        </View>
    );
});

const NO_EXPANDED_PATHS: readonly string[] = [];
const noop = () => {};

const styles = StyleSheet.create((theme) => ({
    card: {
        borderRadius: theme.borderRadius.xl,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        overflow: 'hidden',
        marginVertical: theme.space.s4,
    },
    attribution: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s8,
    },
    header: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s8,
        rowGap: theme.space.s4,
        minHeight: 44,
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s8,
        paddingVertical: theme.space.s6,
    },
    title: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 32,
    },
    titleLine: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s8,
        flexShrink: 1,
        minWidth: 0,
    },
    titleText: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    quietActionText: {
        color: theme.colors.text.secondary,
    },
    body: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        paddingTop: theme.space.s6,
        paddingBottom: theme.space.s2,
    },
    also: {
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s8,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s2,
    },
    toolbarText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    rows: {
        paddingHorizontal: theme.space.s4,
        paddingBottom: theme.space.s6,
    },
    more: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minHeight: 32,
        paddingHorizontal: theme.space.s12,
    },
    moreText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
}));
