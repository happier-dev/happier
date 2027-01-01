import * as React from 'react';
import { View } from 'react-native';
import { listBotTemplateNeedNamesV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { StyleSheet } from 'react-native-unistyles';
import { resolveThreeWayTextV1, BotTemplateUpdateFailureDetailsV1Schema, type BotTemplateUpdateApplyInputV1,
    type BotTemplateUpdateDiffResultV1, type BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import type { ThreeWayTextChoiceV1, ThreeWayTextComparisonV1 } from '@happier-dev/protocol/diff/threeWayText';
import type { SkillUpdateFileV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { resolveSkillUpdateWholeFileChoiceV1 } from '@happier-dev/protocol/prompts/library/skills/skillUpdateFilesV1';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Item } from '@/components/ui/lists/Item';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { readSessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotFaceV1';
import { useSessionSelector } from '@/sync/store/hooks';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { readSkillText } from '@/components/settings/skills/detail/skillFileContent';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { t } from '@/text';
import { tBotTemplateUpdate } from './botTemplateUpdateCopy';
import { BotTemplateHeader } from './BotTemplateHeader';
import { BotTemplatePinnedFooter } from './BotTemplatePageLayout';
import { BotTemplateFilePreview } from './BotTemplatePreview';
import { useBotTemplateUpdate } from './useBotTemplateUpdate';
import { BotTemplateOpenFailure } from './BotTemplateOpenFailure';
import { BotTemplateSetup, EMPTY_BOT_TEMPLATE_SETUP, getBotTemplateSetupReadiness } from './BotTemplateSetup';
import { BotTemplateReviewDraftPatchSchema, useBotTemplateDraftCommands } from './useBotTemplateDraftCommands';

type SkillSelection = NonNullable<BotTemplateUpdateApplyInputV1['skills']>[string];
type TextChoices = Readonly<Record<string, ThreeWayTextChoiceV1>>;
const inactiveDraft = () => false;
/** Who made the offered version: each changed line is labelled by person (the author, then "You"), lab r2 update-whatsnew. */
const AuthorNameContext = React.createContext<string>('');
type EditedControl = Readonly<{ setValue(value: string): void }>;

function reviewSkillSelections(review: BotTemplateUpdateDiffResultV1['skills'], selections: Readonly<Partial<Record<string, SkillSelection>>>) {
    return Object.fromEntries(review.map(skill => [skill.key, {
        choice: skill.status === 'added' || skill.status === 'existing' ? 'take' as const : skill.status === 'removed' ? 'keep' as const : 'skip' as const,
        ...(skill.revision ? { expectedRevision: skill.revision } : {}), ...selections[skill.key],
    }]));
}

export function BotTemplateUpdateReview({ sessionRef }: Readonly<{ sessionRef: BotTemplateSourceSessionRefV1 }>) {
    const update = useBotTemplateUpdate(sessionRef);
    if (!update.review) return update.errorCode
        ? <BotTemplateOpenFailure testID="bot-template-update-load" refusal={update.refusal} diagnosticCode={update.errorCode} retry={update.reload} />
        : <SurfaceStateCard testID="bot-template-update-load" kind="loading" title={t('common.loading')} />;
    return <LoadedUpdateReview key={JSON.stringify([update.execution.binding?.scope, update.execution.binding?.revision,
        update.review.sessionRef, update.review.metadataRevision, update.review.upstream.revision,
        update.review.upstream.release.version, update.review.startsAs.role.revision, update.review.startsAs.preset.revision, update.review.skills.map(skill => [skill.key, skill.revision])])}
        review={update.review} update={update} />;
}

type UpdateControls = Pick<ReturnType<typeof useBotTemplateUpdate>, 'mutation' | 'errorCode' | 'reload' | 'apply' | 'skip' | 'stop'>
    & Partial<Pick<ReturnType<typeof useBotTemplateUpdate>, 'refusal'>>;
type UpdateSetup = Readonly<{ value: BotTemplateSetupSelectionsV1; ready: boolean; content: React.ReactNode;
    onChange?: (value: BotTemplateSetupSelectionsV1) => void }>;

function LoadedUpdateReview({ review, update }: Readonly<{ review: BotTemplateUpdateDiffResultV1; update: ReturnType<typeof useBotTemplateUpdate> }>) {
    const [selections, setSelections] = React.useState(EMPTY_BOT_TEMPLATE_SETUP);
    const [softwareValid, setSoftwareValid] = React.useState(true);
    const machineId = review.executionTarget?.machineId ?? null;
    const presence = useMachinePresenceSummary(review.sessionRef.serverId, machineId, update.execution.binding);
    // A direct load reaches this page before the Bot's Session is in the store; its name and face lead the header.
    useHydrateSession(review.sessionRef.sessionId, 'botTemplate.updateReview', { serverId: review.sessionRef.serverId, hydrateMessages: false });
    const readiness = getBotTemplateSetupReadiness(review.needs, selections);
    return <BotTemplateUpdateForm review={review} update={update} ready={update.execution.ready} isCurrent={update.execution.isCurrent}
        setup={{ value: selections, onChange: setSelections, ready: readiness.ready && softwareValid, content: <BotTemplateSetup needs={review.needs}
            value={selections} onChange={setSelections} machineId={machineId} serverId={review.sessionRef.serverId}
            machineOnline={presence.reachability === 'unknown' ? null : presence.reachability === 'reachable'}
            execution={update.execution} onValidityChange={setSoftwareValid} /> }} />;
}

/** The reviewed owner result drives every choice; the page never reconstructs a merge base. */
export function BotTemplateUpdateForm({ review, update, ready, setup, isCurrent = inactiveDraft }: Readonly<{ review: BotTemplateUpdateDiffResultV1;
    update: UpdateControls; ready: boolean; setup?: UpdateSetup; isCurrent?: () => boolean }>) {
    const [instructions, setInstructions] = React.useState<TextChoices>({});
    const [skills, setSkills] = React.useState<Readonly<Partial<Record<string, SkillSelection>>>>({});
    const reviewedSkills = React.useMemo(() => reviewSkillSelections(review.skills, skills), [review.skills, skills]);
    const [takeIdentity, setTakeIdentity] = React.useState(false);
    const [takePreset, setTakePreset] = React.useState(true);
    const { role, preset } = review.startsAs;
    const edited = React.useRef<Readonly<{ source: string; markdown: string }> | null>(null);
    const editor = React.useRef<EditedControl | null>(null);
    const preview = React.useMemo(() => resolveThreeWayTextV1(role.comparison, instructions), [role.comparison, instructions]);
    const accepted = review.acceptedSuggestions;
    const offered = review.upstream.release.content;
    const firstTaskChanged = accepted.firstTask !== offered.firstTask;
    const templateFacts = React.useMemo(() => {
        const workflowLine = (workflow: NonNullable<typeof offered.pausedWorkflows>[number]) => {
            if (workflow.kind === 'memoryUpkeep') return t('botTemplateRecipient.memoryUpkeep');
            if (workflow.kind === 'sourceBound') return `${workflow.title} · ${t('botTemplateRecipient.automationNeedsSource', { source: workflow.source.name })}`;
            return workflow.title;
        };
        const changed = <T,>(title: string, previous: T, next: T, line: (value: T) => string | undefined) =>
            sameStrictJsonValue(previous, next) ? [] : [{ title, previous: line(previous), next: line(next) }];
        return [
            ...changed(t('botTemplateRecipient.needs'), accepted.needs ?? [], listBotTemplateNeedNamesV1(offered.needs),
                names => names.join('\n') || undefined),
            ...changed(t('botTemplateRecipient.conversations'), accepted.channels, offered.needs.channels,
                channels => channels?.map(need => `${need.name} · ${need.providerKinds.join(', ')}`).join('\n')),
            ...changed(t('botTemplateRecipient.suggestedAutomations'), accepted.pausedWorkflows, offered.pausedWorkflows,
                workflows => workflows?.map(workflowLine).join('\n')),
            ...changed(t('botTemplateRecipient.workedExample'), accepted.workedExample, offered.workedExample,
                example => example && [example.request, example.reply, example.sources?.map(source => source.name).join(' · ')].filter(Boolean).join('\n\n')),
        ];
    }, [accepted, offered]);
    const busy = ['applying', 'skipping', 'stopping'].includes(update.mutation.kind);
    const finished = ['updated', 'skipped', 'stopped'].includes(update.mutation.kind);
    const latest = React.useRef({ instructions, skills: reviewedSkills, takeIdentity, takePreset, setup, preview, busy, finished });
    latest.current = { instructions, skills: reviewedSkills, takeIdentity, takePreset, setup, preview, busy, finished };
    useBotTemplateDraftCommands({ kind: 'review', isCurrent,
        read: () => {
            const current = latest.current;
            return { instructions: current.instructions, skills: current.skills, takeIdentity: current.takeIdentity, takePreset: current.takePreset,
                editedInstructions: edited.current?.source === current.preview ? edited.current.markdown : null,
                selections: current.setup?.value ?? EMPTY_BOT_TEMPLATE_SETUP,
                reviewContext: { sessionRef: review.sessionRef, metadataRevision: review.metadataRevision,
                    source: review.upstream.source, version: review.upstream.release.version, revision: review.upstream.revision ?? null,
                    roleRevision: role.revision, presetRevision: preset.revision,
                    skills: review.skills.map(skill => ({ key: skill.key, status: skill.status, canTake: skill.canTake, revision: skill.revision ?? null })), needs: review.needs } };
        },
        patch: value => {
            const parsed = BotTemplateReviewDraftPatchSchema.safeParse(value);
            const current = latest.current;
            if (!parsed.success || current.busy || current.finished || review.offer !== 'available') return false;
            const next = parsed.data;
            if (next.selections !== undefined && !current.setup?.onChange) return false;
            const nextInstructions = next.instructions ?? current.instructions;
            const nextPreview = resolveThreeWayTextV1(role.comparison, nextInstructions);
            latest.current = { ...current, instructions: nextInstructions, skills: next.skills ? reviewSkillSelections(review.skills, next.skills) : current.skills,
                takeIdentity: next.takeIdentity ?? current.takeIdentity, takePreset: next.takePreset ?? current.takePreset, preview: nextPreview,
                setup: next.selections !== undefined && current.setup ? { ...current.setup, value: next.selections } : current.setup };
            if (next.instructions !== undefined) setInstructions(next.instructions);
            if (next.skills !== undefined) setSkills(next.skills);
            if (next.takeIdentity !== undefined) setTakeIdentity(next.takeIdentity);
            if (next.takePreset !== undefined) setTakePreset(next.takePreset);
            if (next.selections !== undefined) current.setup?.onChange?.(next.selections);
            if (next.editedInstructions !== undefined) {
                edited.current = next.editedInstructions === null ? null : { source: nextPreview, markdown: next.editedInstructions };
                editor.current?.setValue(next.editedInstructions ?? nextPreview);
            }
            return true;
        },
    });
    const apply = () => {
        const markdown = edited.current?.source === preview ? edited.current.markdown : undefined;
        void update.apply({ sessionRef: review.sessionRef, expectedVersion: review.upstream.release.version,
            ...(review.upstream.revision ? { expectedRevision: review.upstream.revision } : {}),
            startsAs: {
                role: { expectedRevision: role.revision, choices: instructions, ...(markdown !== undefined ? { markdown } : {}) },
                ...(takePreset ? { preset: { expectedRevision: preset.revision } } : {}),
            },
            skills: reviewedSkills, takeIdentity, ...(setup ? { setup: setup.value } : {}) });
    };
    const choosing = review.offer === 'available' && !finished;
    const conflicts = role.comparison.segments.filter(segment => segment.kind === 'conflict').length;
    const botIdentity = useRecipientBotIdentity(review);
    const author = review.upstream.presentation?.ownerDisplayName ?? t('capabilities.skillDetail.instructions.theirs');
    return <AuthorNameContext.Provider value={author}><View style={styles.page}>
    <ItemList keyboardAware testID="bot-template-update-review">
        {/* The recipient's own Bot leads (lab r2 update-whatsnew): this page changes it, not the template. */}
        <BotTemplateHeader identity={botIdentity}
            presentation={review.upstream.presentation}
            version={review.instance.acceptedVersion === review.upstream.release.version ? review.instance.acceptedVersion
                : `${review.instance.acceptedVersion} → v${review.upstream.release.version}`}
            actions={review.instance.follow && !finished ? <ItemRowActions title={t('common.moreActions')} overflowOnly
                overflowTriggerTestID="bot-template-update:more" overflowTriggerAccessibilityLabel={t('common.moreActions')} actions={[{ id: 'bot-template-update:stop',
                    title: t('botTemplateRecipient.stopFollowing'), icon: 'bell-slash', disabled: busy,
                    onPress: () => { void update.stop(); } }]} /> : undefined} />
        {update.errorCode ? <BotTemplateOpenFailure refusal={update.refusal ?? null} diagnosticCode={update.errorCode} retry={update.reload} /> : null}
        <UpdateOutcome update={update} review={review} />
        {review.offer !== 'available' ? <SurfaceStateCard kind="empty" title={tBotTemplateUpdate(review.offer === 'current'
            ? 'botTemplateRecipient.currentVersion' : review.offer === 'skipped'
                ? 'botTemplateRecipient.skippedVersion' : 'botTemplateRecipient.stoppedFollowing')} /> : null}
        {/* The author's note, with the one promise that holds for every choice below said once above it (lab r2 update-whatsnew). */}
        <ItemGroup title={t('botTemplateRecipient.updatesTitle')} description={choosing ? tBotTemplateUpdate('botTemplateRecipient.updatePromise') : undefined}
            surface={review.upstream.release.changelog ? undefined : 'none'}>
            {review.upstream.release.changelog
                ? <SectionContentRow><AuthorNote author={author} releasedAtMs={review.upstream.release.releasedAtMs}
                    note={review.upstream.release.changelog} /></SectionContentRow> : null}
        </ItemGroup>
        {review.offer === 'available' && !finished ? <>
            {/* One row says it; a section title repeating the row's label would say it twice. */}
            <ItemGroup>
                <SegmentedChoiceItem title={tBotTemplateUpdate('botTemplateRecipient.updateIdentity')} value={takeIdentity ? 'theirs' : 'mine'}
                    options={textOptions(false)} disabled={busy} testIDPrefix="bot-template-update:identity"
                    onChange={next => setTakeIdentity(next === 'theirs')} />
            </ItemGroup>
            {firstTaskChanged ? <ItemGroup title={t('botTemplates.firstTask')}>
                <Item title={t('botTemplateRecipient.acceptedVersion', { version: review.instance.acceptedVersion })}
                    subtitle={accepted.firstTask || t('common.none')} subtitleLines={0} mode="info" showChevron={false} />
                <Item title={t('botTemplateRecipient.availableVersion', { version: review.upstream.release.version })}
                    subtitle={offered.firstTask || t('common.none')} subtitleLines={0} mode="info" showChevron={false} />
            </ItemGroup> : null}
            {templateFacts.map(fact => <ItemGroup key={fact.title} title={fact.title}
                description={tBotTemplateUpdate('botTemplateRecipient.updateSetupSuggestions')}>
                <Item title={t('botTemplateRecipient.acceptedVersion', { version: review.instance.acceptedVersion })}
                    subtitle={fact.previous || t('common.none')} subtitleLines={0} mode="info" showChevron={false} />
                <Item title={t('botTemplateRecipient.availableVersion', { version: review.upstream.release.version })}
                    subtitle={fact.next || t('common.none')} subtitleLines={0} mode="info" showChevron={false} />
            </ItemGroup>)}
            {/* Only what changed: lines both sides edited ask for a choice, the author's other changes are taken and
                fold into one row, and the whole resulting document waits behind its own disclosure. */}
            <ItemGroup title={role.name} description={conflicts > 0 ? t('botTemplates.changedLinesYouEdited') : undefined}>
                <StartFieldChanges fields={role.fields} />
                <TextConflictChoices comparison={role.comparison} choices={instructions} onChange={setInstructions}
                    testID="bot-template-update:instructions" disabled={busy} />
                <TakenChanges comparison={role.comparison} />
                <Disclosure testID="bot-template-update:preview-disclosure" title={tBotTemplateUpdate('botTemplateRecipient.resultPreview')}>
                    <SectionContentRow><EditedPreview source={preview} edited={edited} control={editor} disabled={busy} /></SectionContentRow>
                </Disclosure>
            </ItemGroup>
            {preset.fields.some(field => field.choice === 'offered' || field.choice === 'conflict') ? <ItemGroup title={preset.name}>
                <StartFieldChanges fields={preset.fields} />
                {preset.fields.some(field => field.choice === 'offered') ? <SegmentedChoiceItem title={t('common.update')} value={takePreset ? 'theirs' : 'mine'}
                    options={textOptions(false)} disabled={busy} testIDPrefix="bot-template-update:preset"
                    onChange={next => setTakePreset(next === 'theirs')} /> : null}
            </ItemGroup> : null}
            {review.skills.length > 0 ? <ItemGroup title={t('botTemplateRecipient.skills')}>
                {review.skills.map(skill => <UpdateSkill key={skill.key} skill={skill} selection={reviewedSkills[skill.key]!} disabled={busy}
                    onChange={selection => setSkills(previous => ({ ...previous, [skill.key]: selection }))} />)}
            </ItemGroup> : null}
            {setup?.content}
        </> : null}
    </ItemList>
    {/* One pinned step, like setup's Create: Skip this version beside the one primary Update. */}
    {choosing ? <BotTemplatePinnedFooter column="reading" note={setup?.ready === false
        ? <Text variant="meta" style={styles.alert} accessibilityRole="alert">{t('botTemplateRecipient.setupIncomplete')}</Text>
        : <Text variant="meta" style={styles.alert} testID="bot-template-update:consequence">
            {t('botTemplates.updateConsequence', { name: botIdentity.name, version: review.upstream.release.version })}</Text>}>
        <RoundButton title={tBotTemplateUpdate('botTemplateRecipient.skipVersion')} testID="bot-template-update:skip" display="secondary" disabled={busy}
            onPress={() => { void update.skip(review.upstream.release.version); }} />
        <RoundButton title={tBotTemplateUpdate('botTemplateRecipient.update')} testID="bot-template-update:apply"
            disabled={busy || !ready || setup?.ready === false || Boolean(update.errorCode)} loading={update.mutation.kind === 'applying'} onPress={apply} />
    </BotTemplatePinnedFooter> : null}
    </View></AuthorNameContext.Provider>;
}

/** The author's own note on this version: their mark, name and when it was published, then what they wrote. */
function AuthorNote(props: Readonly<{ author: string; releasedAtMs: number; note: string }>) {
    return <View style={styles.note} testID="bot-template-update:note">
        <Avatar id={props.author} monogram={props.author} title size={ICON_SIZE.lg} />
        <View style={styles.noteBody}>
            <Text variant="meta" style={styles.noteBy}><Text variant="meta" emphasis="medium" style={styles.ink}>{props.author}</Text>
                {` · ${formatRelativeTime(props.releasedAtMs)}`}</Text>
            <Text selectable style={styles.ink}>{props.note}</Text>
        </View>
    </View>;
}

function StartFieldChanges({ fields }: Readonly<{ fields: BotTemplateUpdateDiffResultV1['startsAs']['preset']['fields'] }>) {
    return <>{fields.map(({ field, choice }) => <Item key={field}
        title={field.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^[a-z]/, letter => letter.toUpperCase())}
        detail={t(choice === 'offered' ? 'capabilities.skillDetail.instructions.theirs'
            : 'capabilities.skillDetail.instructions.keepMine')}
        mode="info" showChevron={false} />)}</>;
}

function textOptions(both: boolean) {
    return [{ id: 'mine' as const, label: t('capabilities.skillDetail.instructions.keepMine') },
        { id: 'theirs' as const, label: t('capabilities.skillDetail.instructions.takeTheirs') },
        ...(both ? [{ id: 'both' as const, label: tBotTemplateUpdate('botTemplateRecipient.both') }] : [])];
}

const CHOICE_CONSEQUENCE = { mine: 'botTemplateRecipient.keepMineConsequence', theirs: 'botTemplateRecipient.takeTheirsConsequence',
    both: 'botTemplateRecipient.bothConsequence' } as const satisfies Record<ThreeWayTextChoiceV1, string>;

function TextConflictChoices(props: Readonly<{ comparison: ThreeWayTextComparisonV1; choices: TextChoices;
    onChange: (choices: TextChoices) => void; testID: string; disabled: boolean }>) {
    const author = React.useContext(AuthorNameContext);
    // The line both people changed, each side by name with only their own changed words marked, then the choice.
    return <>{props.comparison.segments.filter(segment => segment.kind === 'conflict').map(segment => {
        const choice = props.choices[segment.index] ?? 'mine';
        return <React.Fragment key={segment.index}>
            <SectionContentRow testID={`${props.testID}:${segment.index}:lines`}>
                <DiffViewer mode="text" face="prose" oldText={segment.base} newText={segment.theirs} filePath="instructions.md"
                    prose={{ by: author, kept: choice === 'mine' ? 'old' : null }} testID={`${props.testID}:${segment.index}:theirs`} />
                <DiffViewer mode="text" face="prose" oldText={segment.base} newText={segment.mine} filePath="instructions.md"
                    prose={{ by: tBotTemplateUpdate('botTemplateRecipient.you'), kept: choice === 'theirs' ? 'old' : null }} testID={`${props.testID}:${segment.index}:mine`} />
            </SectionContentRow>
            {/* Beside the choice, what it does to this line; the section or file name above already says which document. */}
            <SegmentedChoiceItem title={tBotTemplateUpdate(CHOICE_CONSEQUENCE[choice])} value={choice}
                options={textOptions(true)} disabled={props.disabled} testIDPrefix={`${props.testID}:${segment.index}`}
                onChange={next => props.onChange({ ...props.choices, [segment.index]: next })} />
        </React.Fragment>;
    })}</>;
}

/**
 * The resulting document reads as Markdown; Edit turns it into the field, whose typing stays in this leaf and is read
 * once when the person presses Update.
 */
function EditedPreview(props: Readonly<{ source: string; edited: React.RefObject<Readonly<{ source: string; markdown: string }> | null>;
    control: React.RefObject<EditedControl | null>; disabled: boolean }>) {
    const [value, setValue] = React.useState(props.source);
    const [editing, setEditing] = React.useState(false);
    React.useLayoutEffect(() => {
        props.control.current = { setValue };
        // Closing the preview keeps what was typed; the edit stays tied to the document it was made on.
        return () => { props.control.current = null; };
    }, [props.control, props.edited]);
    React.useLayoutEffect(() => {
        if (props.edited.current?.source === props.source) setValue(props.edited.current.markdown);
        else { props.edited.current = null; setValue(props.source); }
    }, [props.edited, props.source]);
    return <>
        {editing ? <FieldTextInput multiline growWithText presentation="document" value={value} editable={!props.disabled}
            accessibilityLabel={tBotTemplateUpdate('botTemplateRecipient.resultPreview')} testID="bot-template-update:preview"
            onChangeText={markdown => { setValue(markdown); props.edited.current = { source: props.source, markdown }; }} />
            : <MarkdownView testID="bot-template-update:preview-read" markdown={value} selectable />}
        <View style={styles.previewAction}>
            <RoundButton size="small" display="secondary" title={t(editing ? 'common.done' : 'common.edit')}
                testID="bot-template-update:preview-edit" disabled={props.disabled} onPress={() => setEditing(open => !open)} />
        </View>
    </>;
}

function UpdateSkill(props: Readonly<{ skill: BotTemplateUpdateDiffResultV1['skills'][number]; selection: SkillSelection;
    onChange: (selection: SkillSelection) => void; disabled: boolean }>) {
    const { skill, selection, onChange, disabled } = props;
    const choice = selection.choice;
    const options = skill.status === 'removed' ? [{ id: 'keep' as const, label: t('common.keep') }, { id: 'remove' as const, label: t('common.remove') }]
        : skill.status === 'added' || skill.status === 'deleted' ? [{ id: 'skip' as const, label: t('common.skip') },
            { id: 'take' as const, label: t('common.add'), disabled: !skill.canTake,
                ...(!skill.canTake ? { unavailableReason: t('botTemplates.unavailable') } : {}) }]
            // An updated skill is kept whole or updated; which side of each changed line wins is asked beneath it, so this
            // row never says "Take theirs" above a line that keeps yours.
            : [{ id: 'keep' as const, label: t('capabilities.skillDetail.instructions.keepMine') }, { id: 'take' as const, label: t('common.update') }];
    // One row per skill inside the review's single Skills section, saying what it is for (its own front matter); a new
    // skill is that row alone, an updated one is followed by the lines that changed.
    const skillDocument = skill.files.find(file => file.path === 'SKILL.md')?.theirs;
    const purpose = skillDocument?.contentKind === 'utf8' ? readSkillFrontmatterV1(readSkillText(skillDocument.contentBase64)).description : undefined;
    return <>
        <SegmentedChoiceItem<SkillSelection['choice']> title={skill.title} subtitle={purpose} icon={<Icon name="lightbulb" />}
            value={choice} options={options}
            disabled={disabled} testIDPrefix={`bot-template-update:skill:${skill.key}`}
            onChange={next => onChange({ ...selection, choice: next })} />
        {skill.status === 'existing' && skill.canTake && skill.files.filter(file => file.changed).map(file => <UpdateSkillFile key={file.path} file={file} disabled={disabled}
            testID={`bot-template-update:file:${skill.key}:${file.path}`} choice={selection?.choices?.[file.path]}
            hunkChoices={selection?.hunkChoices?.[file.path]}
            onHunkChange={next => onChange({ ...selection, choice: 'take',
                hunkChoices: { ...selection?.hunkChoices, [file.path]: next } })}
            onChange={next => onChange({ ...selection, choice: 'take', choices: { ...selection?.choices, [file.path]: next } })} />)}
    </>;
}

function UpdateSkillFile(props: Readonly<{ file: SkillUpdateFileV1; choice?: ThreeWayTextChoiceV1; disabled: boolean;
    onChange: (choice: ThreeWayTextChoiceV1) => void; testID: string; hunkChoices?: TextChoices;
    onHunkChange: (choices: TextChoices) => void }>) {
    const { file } = props;
    const author = React.useContext(AuthorNameContext);
    const binary = file.mine?.contentKind === 'binary' || file.theirs?.contentKind === 'binary';
    // A file's name heads its lines only where they ask for a choice; taken changes fold into their own row.
    const asks = file.comparison?.segments.some(segment => segment.kind === 'conflict') ?? false;
    if (file.comparison && !binary) return <>
        {asks ? <Item title={file.path} mode="info" showChevron={false} /> : null}
        <TextConflictChoices comparison={file.comparison} choices={props.hunkChoices ?? {}}
            onChange={props.onHunkChange} testID={props.testID} disabled={props.disabled} />
        <TakenChanges comparison={file.comparison} />
    </>;
    const choice = resolveSkillUpdateWholeFileChoiceV1(file, props.choice === 'both' ? undefined : props.choice);
    return <>
        <SegmentedChoiceItem title={file.path} value={choice} options={textOptions(false)}
            disabled={props.disabled} testIDPrefix={props.testID} onChange={props.onChange} />
        {/* A whole file is chosen as a whole: each side by name, the author first and then You, as the changed lines read. */}
        <SectionContentRow>{binary ? <>
            {file.theirs ? <><Text variant="meta" style={styles.side}>{author}</Text>
                <BotTemplateFilePreview file={file.theirs} testID={`${props.testID}:theirs`} /></> : null}
            {file.mine ? <><Text variant="meta" style={styles.side}>{tBotTemplateUpdate('botTemplateRecipient.you')}</Text>
                <BotTemplateFilePreview file={file.mine} testID={`${props.testID}:mine`} /></> : null}
        </>
            : <DiffViewer mode="text" face="prose" oldText={file.mine ? readSkillText(file.mine.contentBase64) : ''}
                newText={file.theirs ? readSkillText(file.theirs.contentBase64) : ''} filePath={file.path} wrapLines
                prose={{ oldLabel: t('capabilities.skillDetail.instructions.yours'), newLabel: t('capabilities.skillDetail.instructions.theirs'),
                    kept: choice === 'theirs' ? 'new' : 'old' }} />}</SectionContentRow>
    </>;
}

function UpdateOutcome({ update, review }: Readonly<{ update: UpdateControls; review: BotTemplateUpdateDiffResultV1 }>) {
    const { mutation } = update;
    if (mutation.kind === 'updated') return <ItemGroup title={tBotTemplateUpdate('botTemplateRecipient.updated')}>
        <Item title={t('botTemplateRecipient.acceptedVersion', { version: mutation.result.acceptedVersion })} mode="info" showChevron={false} />
        <ResultRows resources={mutation.result.applied} review={review} outcome={tBotTemplateUpdate('botTemplateRecipient.appliedChanges')} />
        <ResultRows resources={mutation.result.kept} review={review} outcome={tBotTemplateUpdate('botTemplateRecipient.keptChanges')} />
    </ItemGroup>;
    if (mutation.kind === 'skipped' || mutation.kind === 'stopped') return <SectionContentRow>
        <Text style={styles.ink}>{tBotTemplateUpdate(mutation.kind === 'skipped' ? 'botTemplateRecipient.skippedVersion' : 'botTemplateRecipient.stoppedFollowing')}</Text>
    </SectionContentRow>;
    if (mutation.kind !== 'failed') return null;
    const partial = BotTemplateUpdateFailureDetailsV1Schema.safeParse(mutation.result.details);
    return <>
        <SurfaceStateCard kind="error" title={tBotTemplateUpdate('botTemplateRecipient.updateFailed')} diagnosticCode={mutation.result.errorCode}
            action={{ label: tBotTemplateUpdate('botTemplateRecipient.reviewAgain'), onPress: update.reload }} />
        {partial.success ? <ItemGroup>
            <ResultRows resources={partial.data.applied} review={review} outcome={tBotTemplateUpdate('botTemplateRecipient.appliedChanges')} />
            <ResultRows resources={partial.data.remaining} review={review} outcome={tBotTemplateUpdate('botTemplateRecipient.remainingChanges')} />
        </ItemGroup> : null}
    </>;
}

function ResultRows(props: Readonly<{ resources: readonly string[]; review: BotTemplateUpdateDiffResultV1; outcome: string }>) {
    return <>{props.resources.filter(resource => resource !== 'settlement').map(resource => {
        const skill = resource.startsWith('skill:') ? props.review.skills.find(skill => skill.key === resource.slice(6)) : null;
        const mcp = resource.startsWith('mcp:') ? props.review.needs.mcpServers.find(need => need.key === resource.slice(4)) : null;
        const title = resource === 'role' ? props.review.startsAs.role.name : resource === 'preset' ? props.review.startsAs.preset.name : resource === 'identity'
            ? tBotTemplateUpdate('botTemplateRecipient.updateIdentity') : resource === 'software' ? t('botTemplates.kindSoftware')
                : resource === 'accounts' ? t('botTemplates.kindAccount') : skill?.title ?? mcp?.name ?? t('botTemplateRecipient.needs');
        return <Item key={resource} title={title} detail={props.outcome} mode="info" showChevron={false} />;
    })}</>;
}

/** The recipient Bot's own name and face from its Session; the template's identity until the Session is known here. */
function useRecipientBotIdentity(review: BotTemplateUpdateDiffResultV1) {
    const { serverId, sessionId } = review.sessionRef;
    const name = useSessionSelector(sessionId, serverId, session => session ? getSessionName(session, serverId) : null);
    const rawFace = useSessionSelector(sessionId, serverId, session => session?.metadata?.botFace);
    const template = review.upstream.release.content.identity;
    return React.useMemo(() => {
        const face = readSessionBotFaceV1(rawFace);
        return { name: name ?? template.name, description: template.description, ...(face ? { face } : template.face ? { face: template.face } : {}) };
    }, [name, rawFace, template]);
}

/** The author's changes to lines the recipient never touched: taken, folded into one row that opens to show them. */
function TakenChanges({ comparison }: Readonly<{ comparison: ThreeWayTextComparisonV1 }>) {
    const author = React.useContext(AuthorNameContext);
    const taken = comparison.segments.filter(segment => segment.kind === 'theirs');
    if (taken.length === 0) return null;
    // Folded by default; opened, each change is only its changed lines, the author's words marked.
    return <Disclosure testID="bot-template-update:taken" title={t('botTemplates.unchangedLines', { count: taken.length })}
        detail={t('botTemplates.taken')}>
        {taken.map(segment => <SectionContentRow key={segment.index}>
            <DiffViewer mode="text" face="prose" oldText={segment.base} newText={segment.theirs} filePath="instructions.md"
                prose={{ by: author }} testID={`bot-template-update:taken:${segment.index}:theirs`} />
            <DiffViewer mode="text" face="prose" oldText={segment.theirs} newText={segment.base} filePath="instructions.md"
                prose={{ by: tBotTemplateUpdate('botTemplateRecipient.you'), kept: 'old', before: true }} testID={`bot-template-update:taken:${segment.index}:mine`} />
        </SectionContentRow>)}
    </Disclosure>;
}

/** A closed-by-default row with a leading caret; its content mounts only while open. */
function Disclosure(props: Readonly<{ testID: string; title: string; detail?: string; children: React.ReactNode }>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem expanded={expanded} onExpandedChange={setExpanded} testID={`${props.testID}:disclosure`}
        header={({ headerProps, expanded: open }) => <Item {...headerProps} testID={props.testID} title={props.title} detail={props.detail}
            icon={<DisclosureCaret expanded={open} />} showChevron={false} />}>
        {expanded ? props.children : null}
    </ExpandableItem>;
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, minHeight: 0 },
    alert: { color: theme.colors.text.secondary },
    previewAction: { alignSelf: 'flex-start', marginTop: theme.space.s8 },
    note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    noteBody: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    noteBy: { color: theme.colors.text.secondary },
    side: { color: theme.colors.text.secondary },
    // App Text carries no colour of its own here; body copy takes the theme's ink so it reads in dark.
    ink: { color: theme.colors.text.primary },
}));
