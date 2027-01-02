import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { collectWorkflowLeavesV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { AccountAvatar } from '@/components/account/AccountAvatar';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useArtifactAudience } from '@/components/artifacts/useArtifactAudience';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { useArtifactVersion } from '@/components/artifacts/useArtifactVersion';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useReturnedResults, type ReturnedResultRow } from '@/components/results/useReturnedResults';
import { isGrantToOwningTeam, presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { projectArtifactOwnerFacts } from '@/sync/domains/artifacts/artifactOwnerAccess';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { useActiveServerAccountScope, useArtifacts, useProfile } from '@/sync/domains/state/storage';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { joinList } from '@/utils/text/joinList';
import { RepeatFrontCard } from '../repeat/RepeatDeck';
import { describeRepeatResultCard } from '../repeat/repeatResultCard';
import { readChosenFiles, savedDay, showChooseFileSheet, type ChosenFile } from './ChooseFileSheet';
import { workflowRunFileKey } from './workflowFileInputs';
import type { WorkflowRunFileRead, WorkflowRunRepeatAudience, WorkflowRunReuseChoice, WorkflowRunReuseFile, WorkflowRunReuseInput, WorkflowRunReuseReview } from './WorkflowRunComposer';

type ViewProps = Readonly<{
    review: WorkflowRunReuseReview;
    /** Null while a changed input still has to say where it goes. */
    audience: WorkflowRunRepeatAudience | null;
    onlyYou: boolean;
    canChangeInputs: boolean;
    /** What this start takes differently from then, and every date it is about. */
    inputs: readonly WorkflowRunReuseInput[];
    files: readonly WorkflowRunReuseFile[];
    onFileRead: (key: string, read: WorkflowRunFileRead) => void;
    /** Other files for these, the ones from then again, or none. */
    onReplaceFiles: (replacements: readonly Readonly<{ file: WorkflowRunReuseFile; by: ChosenFile | 'then' | 'without' }>[]) => void;
    /** Leaves for the result from then. */
    onLeave: () => void;
    serverId?: string;
    disabled: boolean;
}>;

/**
 * A finished Run, used again (lab agents-at-work, story 4, "Repeat it exactly"): the result it gave, which files it takes,
 * what is read again now, who gets it and what does or doesn't happen a second time.
 */
export function WorkflowRunReuseChoiceView(props: ViewProps) {
    const { review, files, disabled } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const router = useRouter();
    const phone = useViewportClass() === 'compact';
    const { choice, privateStart: start } = review;
    const fresh = choice === 'private';
    const unavailable = fresh && start.kind === 'unavailable' ? start : null;
    const row = useReturnedResults({ kind: 'run', serverId: props.serverId ?? '', runId: review.runId }, { enabled: true }).rows[0];
    const card = React.useMemo(() => {
        if (!row) return null;
        const result = describeRepeatResultCard(row, Date.now());
        return choice !== 'private' && choice !== 'changed' ? { ...result, fact: t('repeatResult.reuse.onceMore') } : result;
    }, [choice, row]);
    const changedSteps = review.changedSteps;
    const openThen = () => {
        props.onLeave();
        if (row) router.pushRetainingCurrent(artifactViewRoute(row.artifact.id, { serverId: row.serverId, bodyVersion: row.returnedVersion }));
    };
    const options: HappierRadioChoiceOption<WorkflowRunReuseChoice>[] = [
        { id: 'private', testID: 'workflow-run-reuse-private', title: t('repeatResult.reuse.fresh') },
        // Both say what they run, so they can be told apart before one is chosen.
        ...(changedSteps ? [
            { id: 'last' as const, testID: 'workflow-run-reuse-last', title: t('repeatResult.reuse.lastSteps'), description: describeSteps(changedSteps.last) },
            { id: 'first' as const, testID: 'workflow-run-reuse-first', title: t('repeatResult.reuse.firstSteps'), description: describeSteps(changedSteps.first) },
        ] : [{ id: 'repeat' as const, testID: 'workflow-run-reuse-repeat', title: t('repeatResult.reuse.exact') }]),
        ...(props.canChangeInputs && !changedSteps ? [{ id: 'changed' as const, testID: 'workflow-run-reuse-changed', title: t('repeatResult.reuse.changed') }] : []),
    ];
    return <View style={styles.window}>
        {/* Another file counts only once it opens too. */}
        {[...new Map(files.flatMap(file => [file.accepted, ...(file.replacement ? [{ artifactId: file.replacement.artifactId, bodyVersion: file.replacement.revision.bodyVersion }] : [])])
            .map(edition => [workflowRunFileKey(edition.artifactId, edition.bodyVersion), edition])).values()]
            .map(edition => <ReadEdition key={workflowRunFileKey(edition.artifactId, edition.bodyVersion)} {...edition} onRead={props.onFileRead} />)}
        {/* With one way left there is nothing to choose. */}
        {review.repeatAvailable ? <CorePluginUiPresentationScope>
            <HappierRadioChoiceList<WorkflowRunReuseChoice> presentation="rows" theme={pluginTheme} accessibilityLabel={t('repeatResult.again')}
                value={choice} disabled={disabled} onChange={review.onChangeChoice} options={options} />
        </CorePluginUiPresentationScope> : null}
        <View style={phone ? styles.stacked : styles.columns}>
            {card ? <RepeatFrontCard card={card} phone={phone}>{props.onlyYou ? <View style={styles.face}><OwnFace size={32} /></View> : null}</RepeatFrontCard> : null}
            <View testID={fresh ? review.repeatAvailable ? undefined : 'workflow-run-reuse-private' : 'workflow-run-reuse-again'} style={phone ? styles.groups : styles.groupsBeside}>
                {unavailable ? <Unavailable start={unavailable} /> : <>
                    <Files {...props} />
                    {fresh && review.replacementsRefusal ? <Refusal testID="workflow-run-reuse-needs-file">
                        <Text variant="body">{review.replacementsRefusal.name ? t('repeatResult.reuse.stepNeedsFile', { name: review.replacementsRefusal.name }) : t('repeatResult.reuse.stepsNeedFile')}</Text>
                    </Refusal> : null}
                    {start.kind !== 'ready' || start.liveFiles.length === 0 ? null : <Group testID="workflow-run-reuse-live" title={t('repeatResult.reuse.readAgain')}>
                        {/* A file several steps read is one file. */}
                        {[...new Map(start.liveFiles.map(file => [file.path, file])).values()].map(file => <Fact key={file.path} dashed mark={<Icon name="file-text" size={16} color={theme.colors.text.secondary} />}
                            title={file.name} body={t(fresh ? 'repeatResult.reuse.readFromChosen' : 'repeatResult.reuse.readThere', { path: file.path })} />)}
                    </Group>}
                    {props.inputs.length === 0 ? null : <Group testID="workflow-run-reuse-inputs" title={t('repeatResult.reuse.thenAndNow')}>
                        {props.inputs.map(input => <Fact key={input.name} icon="calendar" title={input.now ? `${input.title}: ${input.now}` : input.title}
                            body={input.now === input.then ? t('repeatResult.reuse.sameAsThen') : input.then ? t('repeatResult.reuse.then', { value: input.then }) : undefined} />)}
                    </Group>}
                    <GoesTo {...props} />
                    <Again review={review} result={row} />
                    <View style={styles.then}>
                        <TextLinkButton testID="workflow-run-reuse-then" presentation="inline" emphasis="semiBold" size="meta" label={t('repeatResult.reuse.seeThen')} onPress={openThen} />
                        <Text variant="meta" style={styles.quiet}>{t('repeatResult.reuse.seeThenRest')}</Text>
                    </View>
                </>}
            </View>
        </View>
    </View>;
}

/** Every step by its name on the Map, in the order they run. */
function describeSteps(definition: WorkflowDefinitionV1 | null): string | undefined {
    return definition === null ? undefined : collectWorkflowLeavesV1(definition).map(step => workflowBlockCardName(step)).join(' → ');
}

/** Whether the Home still has one edition, as the App reads any kept version. */
function ReadEdition({ artifactId, bodyVersion, onRead }: Readonly<{ artifactId: string; bodyVersion: number; onRead: ViewProps['onFileRead'] }>) {
    const { state, result, unavailable, retry } = useArtifactVersion(artifactId, bodyVersion);
    const answer = unavailable || state === 'missing' ? 'gone' : state === 'ready' || state === 'failed' ? state : null;
    const title = result?.artifact.title || undefined;
    const savedAt = result?.artifact.updatedAt;
    React.useEffect(() => { if (answer) onRead(workflowRunFileKey(artifactId, bodyVersion), { state: answer, title, savedAt, retry }); },
        [answer, artifactId, bodyVersion, onRead, retry, savedAt, title]);
    return null;
}

/** "Its two files": the ones from then or the newest of the same names. One that is gone asks for another. */
function Files({ review, files, disabled, onReplaceFiles }: ViewProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const enabled = files.length > 0;
    useArtifactInventoryRead(enabled, 'browserListed');
    const artifacts = useArtifacts(enabled ? 'browserListed' : 'none');
    const saved = React.useMemo(() => readChosenFiles(artifacts), [artifacts]);
    if (!enabled) return null;
    const shown = files.map(file => {
        const name = file.read?.title ?? saved.find(row => row.artifactId === file.accepted.artifactId)?.title ?? file.name;
        const last = saved.filter(row => row.artifactId === file.accepted.artifactId || row.title === name).sort((left, right) => right.savedAt - left.savedAt)[0];
        // The edition from then can be the newest one itself.
        const newest = last && (last.artifactId !== file.accepted.artifactId || last.bodyVersion !== file.accepted.bodyVersion)
            && (file.read?.savedAt === undefined || last.savedAt > file.read.savedAt) ? last : undefined;
        return { file, name, newest };
    });
    const kept = shown.filter(({ file }) => file.read?.state !== 'gone');
    const newer = kept.flatMap(({ file, newest }) => file.replaceable && newest ? [{ file, by: newest }] : []);
    const fromThen = { title: t('repeatResult.reuse.fromThen', { count: kept.length }), kept: review.ranAt === null ? undefined : t('repeatResult.reuse.keptOn', { date: savedDay(review.ranAt) }) };
    const title = t('repeatResult.reuse.itsFiles', { count: files.length });
    return <Group testID="workflow-run-reuse-files" title={title}>
        {newer.length > 0 ? <View style={styles.choices}><CorePluginUiPresentationScope>
            <HappierRadioChoiceList presentation="open" theme={pluginTheme} accessibilityLabel={title} testIDPrefix="workflow-run-reuse-files" disabled={disabled}
                value={newer.some(({ file }) => file.replacement) ? 'newest' : 'then'}
                onChange={id => onReplaceFiles(newer.map(({ file, by }) => ({ file, by: id === 'newest' ? by : 'then' })))}
                options={[{ id: 'then', title: fromThen.title, description: fromThen.kept }, { id: 'newest', title: t('repeatResult.reuse.newest', { count: kept.length }),
                    description: newer.map(({ by }) => t('repeatResult.reuse.savedAgain', { name: by.title, date: savedDay(by.savedAt) })).join(' · ') }]} />
        </CorePluginUiPresentationScope></View> : kept.length === 0 ? null : <Fact icon="file-text" title={joinList(kept.map(({ name }) => name))}
            body={[fromThen.title, fromThen.kept].filter(Boolean).join(' · ')} />}
        {shown.filter(({ file }) => file.read?.state === 'gone').map(({ file, name, newest }) => <GoneFile key={file.key} file={file} name={name} newest={newest} saved={saved} disabled={disabled} onReplaceFiles={onReplaceFiles} />)}
        {shown.map(({ file, name }) => file.replacement !== null && file.takes?.state === 'failed' ? <Refusal key={file.key} testID="workflow-run-reuse-file-failed">
            <Text variant="body">{name}: {t('sessionWork.cameBack.couldNotOpen.file')}</Text>
            <TextLinkButton testID="workflow-run-reuse-file-retry" presentation="inline" size="meta" label={t('common.retry')} onPress={file.takes.retry} />
        </Refusal> : null)}
    </Group>;
}

/** The edition from then is gone: the newest of that name, or any other file, before this can start. */
function GoneFile({ file, name, newest, saved, disabled, onReplaceFiles }: Readonly<{
    file: WorkflowRunReuseFile;
    name: string;
    newest: ChosenFile | undefined;
    saved: readonly ChosenFile[];
    disabled: boolean;
    onReplaceFiles: ViewProps['onReplaceFiles'];
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const { replacement } = file;
    const takesNewest = replacement != null && newest !== undefined && replacement.artifactId === newest.artifactId && replacement.revision.bodyVersion === newest.bodyVersion;
    const other = replacement == null || takesNewest ? undefined : saved.find(row => row.artifactId === replacement.artifactId);
    const differs = (row: ChosenFile) => t('repeatResult.reuse.canDiffer', { date: savedDay(row.savedAt) });
    const testID = `workflow-run-reuse-gone:${file.key}`;
    const [before, ...after] = t('repeatResult.reuse.goneFromThen', { name }).split(name);
    return <View testID="workflow-run-reuse-gone" style={styles.goneFile}>
        <View style={styles.gone} accessibilityLiveRegion="polite">
            <View style={styles.goneMark}><Icon name="warning-circle" size={16} color={theme.colors.state.warning.foreground} /></View>
            <Text variant="body" style={styles.goneWords}>{before}<Text variant="body" emphasis="semiBold">{name}</Text>{after.join(name)}</Text>
        </View>
        {file.replaceable ? <CorePluginUiPresentationScope>
            <HappierRadioChoiceList presentation="open" theme={pluginTheme} accessibilityLabel={name} disabled={disabled} value={takesNewest ? 'newest' : replacement === null ? 'without' : replacement ? 'other' : null}
                onChange={id => {
                    if (id === 'newest' && newest) onReplaceFiles([{ file, by: newest }]);
                    else if (id === 'without') onReplaceFiles([{ file, by: 'without' }]);
                    else showChooseFileSheet({ chosenId: other?.artifactId ?? null, onChoose: by => onReplaceFiles([{ file, by }]) });
                }}
                options={[...(newest ? [{ id: 'newest', testID: `${testID}:newest`, title: t('repeatResult.reuse.takeNewest'), description: differs(newest) }] : []),
                    { id: 'other', testID: `${testID}:other`, title: other?.title ?? t('repeatResult.reuse.chooseFile'), description: other ? differs(other) : undefined },
                    { id: 'without', testID: `${testID}:without`, title: t('repeatResult.reuse.goOnWithout'), description: t('repeatResult.reuse.goOnWithoutBody') }]} />
        </CorePluginUiPresentationScope> : null}
    </View>;
}

function GoesTo({ review, audience, onlyYou, serverId }: ViewProps) {
    const sessionIds = audience?.sessionIds;
    const addresses = React.useMemo(() => (sessionIds ?? []).map(sessionId => ({ serverId, sessionId })), [serverId, sessionIds]);
    const titles = useSessionDisplayTitles(addresses);
    const isSessionVisible = useSessionRecordingVisibility();
    const then = review.acceptedAudience;
    const wasShared = then.visibleTeamId !== null || then.discussion !== undefined || then.sessionIds.length > 0;
    if (onlyYou) return <Group testID="workflow-run-reuse-only-you" title={t('repeatResult.reuse.goesTo')}>
        <Fact filled mark={<OwnFace size={28} />} title={t('sessionsList.library.starter.you')} body={t(wasShared ? 'repeatResult.reuse.youNow' : 'repeatResult.reuse.youOnly')} />
    </Group>;
    return <Group title={t('repeatResult.reuse.goesTo')}>
        {audience === null ? <Text variant="body" style={styles.quiet}>{t('repeatResult.reuse.changeFirst')}</Text> : <>
            {audience.visibleTeamId ? <Fact filled icon="users" title={audience.teamLabel ?? t('repeatResult.reuse.team')} body={t('repeatResult.reuse.teamBody')} /> : null}
            {audience.discussion ? <Fact filled icon="chats-circle" title={t('session.participants.talk.discussion')} body={t('repeatResult.reuse.discussionBody')} /> : null}
            {addresses.map((address, index) => <Fact key={address.sessionId} filled icon="chat-circle"
                title={(isSessionVisible(address) ? titles[index] : null) ?? t('message.sessionReferenceUnavailable')}
                body={t('repeatResult.reuse.sessionBody')} />)}
        </>}
    </Group>;
}

/** What went out of the first Run: left out of one only for this person, done once more in a repeat. Nobody it was shared with since gets either. */
function Again({ review, result }: Readonly<{ review: WorkflowRunReuseReview; result: ReturnedResultRow | undefined }>) {
    const people = useSharedSince(result, review.acceptedAudience.visibleTeamId);
    const again = review.choice !== 'private';
    const omitted = again ? [] : review.omittedBlocks;
    const sending = !again && review.privateStart.kind === 'ready' ? review.privateStart.omittedBlocks.length : 0;
    return <>
        {again ? <Group title={t('repeatResult.reuse.happensAgain')}>
            {review.effects.map(effect => <Fact key={JSON.stringify([effect.sourceKey, effect.blockId])} icon="arrow-clockwise" title={effect.name} />)}
            <Text variant="meta" style={styles.quiet}>{t('workflows.recovery.repeatedEffectWarning')}</Text>
        </Group> : null}
        {omitted.length + people.length === 0 ? null : <Group testID="workflow-run-reuse-left-out" title={t('repeatResult.reuse.notAgain')}>
            {people.map(person => <Fact key={person.key} out title={person.displayName} body={t('repeatResult.reuse.gotLater')}
                {...(person.avatar ? { mark: <Avatar id={person.avatar.id} imageUrl={person.avatar.imageUrl} size={28} monochrome /> } : { icon: 'users' as const })} />)}
            {omitted.map((block, index) => <Fact key={index} icon="minus-circle" title={block.name} out />)}
            {sending === 0 ? null : <Text variant="meta" style={styles.quiet}>{t('repeatResult.reuse.notAgainBody', { count: sending })}</Text>}
        </Group>}
    </>;
}

/** Who the result was shared with; its own Team had it from the start. */
function useSharedSince(result: ReturnedResultRow | undefined, runTeamId: string | null) {
    const artifact = result?.artifact;
    const audience = useArtifactAudience(artifact ? { artifactId: artifact.id, header: artifact.rawHeader ?? {}, ...projectArtifactOwnerFacts(artifact),
        access: artifact.access, publicAudience: artifact.publicAudience } : null, result?.serverId);
    const viewerAccountId = useActiveServerAccountScope()?.accountId;
    return (audience?.grants ?? []).filter(({ principal }) => !isGrantToOwningTeam(artifact?.owner, principal) && !(principal.kind === 'team' && principal.teamId === runTeamId))
        .map(({ principal, display }) => presentSharePrincipal({ ref: principal, name: display.name, username: display.username, viewerAccountId }))
        .filter(person => !person.viewer);
}

function Unavailable({ start }: Readonly<{ start: Extract<WorkflowRunReuseReview['privateStart'], { kind: 'unavailable' }> }>) {
    const why = describeUnavailable(start);
    return <Refusal testID="workflow-run-reuse-unavailable">
        {why ? <Text variant="body" emphasis="semiBold">{why}</Text> : null}
        <Text variant="body">{t('repeatResult.reuse.cannotStart')}</Text>
    </Refusal>;
}

function Refusal(props: React.PropsWithChildren<Readonly<{ testID: string }>>) {
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={styles.gone} accessibilityLiveRegion="polite">
        <View style={styles.goneMark}><Icon name="warning-circle" size={16} color={theme.colors.state.warning.foreground} /></View>
        <View style={styles.goneWords}>{props.children}</View>
    </View>;
}

function describeUnavailable({ name, reason }: Extract<WorkflowRunReuseReview['privateStart'], { kind: 'unavailable' }>): string | null {
    if (!name) return null;
    if (reason === 'invalid_definition') return t('repeatResult.reuse.stepNeedsLeftOut', { name });
    if (reason === 'file_edition_unavailable') return t('repeatResult.reuse.fileGone', { name });
    return t(reason === 'child_workflow' ? 'repeatResult.reuse.startsAnother' : 'repeatResult.reuse.belongsToFirst', { name });
}

const PROFILE_KEYS = ['id', 'avatar', 'linkedProviders'] as const;
const selectAvatar = (profile: ReturnType<typeof useProfile>) => ({ id: profile.id, imageUrl: getAvatarUrl(profile), thumbhash: profile.avatar?.thumbhash });

function OwnFace({ size }: Readonly<{ size: number }>) {
    return <AccountAvatar {...useProfile(selectAvatar, PROFILE_KEYS)} size={size} />;
}

function Group(props: React.PropsWithChildren<Readonly<{ title: string; testID?: string }>>) {
    return <View testID={props.testID} style={styles.group}>
        <Text variant="label">{props.title}</Text>
        {props.children}
    </View>;
}

function Fact(props: Readonly<({ icon: React.ComponentProps<typeof Icon>['name']; mark?: undefined } | { icon?: undefined; mark: React.ReactNode }) & {
    title: string;
    body?: string;
    /** It gets this one. */
    filled?: true;
    /** It is left out. */
    out?: true;
    /** Read anew, so it may say something else. */
    dashed?: true;
}>) {
    const { theme } = useUnistyles();
    return <View style={[styles.fact, props.filled ? styles.filled : null, props.out ? styles.out : null]}>
        <View style={[styles.mark, props.dashed ? styles.dashed : null]}>{props.icon === undefined ? props.mark : <Icon name={props.icon} size={18} color={theme.colors.text.secondary} />}</View>
        <View style={styles.words}>
            <Text variant="label">{props.title}</Text>
            {props.body ? <Text variant="body" style={styles.quiet}>{props.body}</Text> : null}
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    window: { gap: theme.space.s20 },
    columns: { flexDirection: 'row', alignItems: 'flex-start', gap: 26 },
    stacked: { gap: theme.space.s16 },
    groups: { gap: theme.space.s16 },
    groupsBeside: { flex: 1, minWidth: 0, gap: theme.space.s16 },
    group: { gap: theme.space.s4 },
    choices: { marginTop: theme.space.s8 },
    face: { position: 'absolute', right: -10, bottom: -8, borderRadius: 18, borderWidth: 2, borderColor: theme.colors.surface.base, backgroundColor: theme.colors.surface.base },
    quiet: { color: theme.colors.text.secondary },
    // Its fill reaches past the text's edge, so the mark lines up with the words above it.
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 52, padding: 10, marginHorizontal: -10, borderRadius: 10 },
    filled: { backgroundColor: theme.colors.surface.selected },
    out: { opacity: 0.62 },
    mark: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    dashed: { borderRadius: 14, borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary },
    words: { flex: 1, minWidth: 0 },
    then: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 },
    goneFile: { gap: theme.space.s12 },
    gone: { flexDirection: 'row', gap: theme.space.s8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: theme.colors.surface.inset },
    goneMark: { height: 20, justifyContent: 'center' },
    goneWords: { flex: 1, minWidth: 0 },
}));
