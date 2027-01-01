import * as React from 'react';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { BotTemplateContentV1, BotTemplateSkillV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { decodeBase64 } from '@/encryption/base64';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { extractFrontMatter } from '@/components/ui/markdown/editor/core/eligibility/markdownFrontmatter';
import { formatSkillFileMode, readSkillText } from '@/components/settings/skills/detail/skillFileContent';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { FileViewerBody } from '@/components/workspaces/files/file/FileViewerBody';
import { Text } from '@/components/ui/text/Text';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { formatCronSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { BotTemplateExample } from './BotTemplateExample';
import { AutomationPicture, PagePicture, RulePicture, TEMPLATE_PICTURE_PX } from './BotTemplatePictures';
import type { BotDraftNeed, BotTemplateTryModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { SetupNeedMark } from './SetupNeedMark';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { t } from '@/text';

export type BotTemplatePreviewProps = Readonly<{
    content: BotTemplateContentV1;
    onDownloadFile?: (skillKey: string, path: string) => void;
    showNeeds?: boolean;
    /** The computer chosen for the copy gets no sign-in, so the Account's setting switches nothing on there. */
    upkeepStartsOff?: boolean;
    /** The page's summary already stands beside these sections under "What you get". */
    summaryBeside?: boolean;
    /** What can be given right here, and how it stands; without it the rows only say what is needed. */
    setup?: BotTemplateGiveSetup;
    /** Asks this template a question of the person's own; absent when nothing can answer here. */
    tryIt?: BotTemplateTryModel;
    /** Beside the example's heading: what it is not. */
    exampleNote?: string;
}>;

export type BotTemplateGiveSetup = Readonly<{ needs: readonly BotDraftNeed[]; onRepair: (key: string) => void }>;

type SkillFile = BotTemplateSkillV1['entries'][number];

/** A row that opens its content in place; the closed row carries its summary and detail. */
export function BotTemplateDisclosure(props: Readonly<{
    children: React.ReactNode; title: string; description?: string; detail?: string; testID: string; icon?: React.ReactNode; belowHeader?: React.ReactNode;
    /** A drawn picture in place of the row's glyph: what comes along, seen before it is opened. */
    picture?: React.ReactNode; rightElement?: React.ReactNode; showCaret?: boolean;
    /** The section's own answer for the line below this row. */
    showDivider?: boolean;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem expanded={expanded} onExpandedChange={setExpanded} testID={`${props.testID}:disclosure`}
        showDivider={props.showDivider} leadingSpanPx={props.picture ? TEMPLATE_PICTURE_PX + PAGE_LIST_METRICS.rowLeadingGapPx : undefined}
        header={({ headerProps }) => <>
            <Item {...headerProps} testID={props.testID}
                title={props.title} subtitle={props.description} detail={props.detail} icon={props.picture ?? props.icon}
                iconBoxSize={props.picture ? TEMPLATE_PICTURE_PX : undefined} rightElement={props.rightElement} showChevron={props.showCaret === true} showDivider={false} />
            {props.belowHeader}
        </>}>
        {expanded ? props.children : null}
    </ExpandableItem>;
}

const sharedTextDecoder = new TextDecoder();

/** Decode carried bytes only while the person is inspecting this file. */
export function BotTemplateFilePreview(props: Readonly<{
    file: Pick<SkillFile, 'path' | 'contentKind' | 'contentBase64'>; testID: string; onDownload?: () => void }>) {
    const isActive = useLayoutPresentationActive();
    const bytes = React.useMemo(() => decodeBase64(props.file.contentBase64), [props.file.contentBase64]);
    const decodedText = React.useMemo(
        () => (props.file.contentKind === 'utf8' ? sharedTextDecoder.decode(bytes) : null),
        [bytes, props.file.contentKind],
    );
    const viewer = React.useMemo(() => resolveFileViewerKind({ path: props.file.path,
        isBinaryContent: props.file.contentKind === 'binary', head: bytes }), [bytes, props.file.path, props.file.contentKind]);
    const source = React.useMemo(() => ({ enabled: isActive,
        source: { kind: 'bytes' as const, bytes, name: props.file.path }, mimeType: viewer.mimeType,
    }), [bytes, isActive, props.file.path, viewer.mimeType]);
    if (decodedText !== null) return <>
        <CodeBlockView code={decodedText} wrap showHeaderRow={false} />
        {props.onDownload ? <SectionActionButton title={t('botTemplateRecipient.download')} icon="download"
            testID={`${props.testID}:download`} onPress={props.onDownload} /> : null}
    </>;
    return <FileViewerBody viewer={viewer} title={props.file.path} source={source} sizeBytes={bytes.length}
        isActive={isActive} findSurfaceId={props.testID} layout="inline" onDownload={props.onDownload} testID={props.testID} />;
}

function PreviewFile(props: Readonly<{ file: SkillFile; skillKey: string; onDownloadFile?: BotTemplatePreviewProps['onDownloadFile'] }>) {
    const testID = `bot-template:file:${props.skillKey}:${props.file.path}`;
    const downloadFile = props.onDownloadFile;
    return <BotTemplateDisclosure testID={testID} title={props.file.path} description={formatSkillFileMode(props.file.unixMode)}>
        <SectionContentRow><BotTemplateFilePreview file={props.file} testID={testID}
            onDownload={downloadFile ? () => downloadFile(props.skillKey, props.file.path) : undefined} /></SectionContentRow>
    </BotTemplateDisclosure>;
}

type Need = NonNullable<BotTemplateContentV1['needs'][keyof BotTemplateContentV1['needs']]>[number];
type SuggestedAutomation = NonNullable<BotTemplateContentV1['pausedWorkflows']>[number];

/**
 * A template's Automations as they arrive (lab agents-at-work story 5): each with a picture of when it runs and the state
 * it arrives in, opening in place to who starts it and the words it is given. Memory upkeep follows the Account's
 * setting, so it carries no state word of its own, except where it starts off like the others.
 */
export function BotTemplateSuggestedAutomationRows({ workflows, accounts, upkeepStartsOff }: Readonly<{ workflows: BotTemplateContentV1['pausedWorkflows'];
    /** The services the template asks an account for: an Automation one of them starts shows the same mark. */
    accounts: readonly string[];
    upkeepStartsOff?: boolean }>) {
    if (!workflows?.length) return null;
    return <ItemGroup title={t('botTemplateRecipient.suggestedAutomations')}>
        {workflows.map(workflow => {
            const followsSetting = workflow.kind === 'memoryUpkeep' && !upkeepStartsOff;
            const words = automationWords(workflow);
            // The time leads, as it does for memory upkeep, and what it does then stands under it.
            const timed = workflow.kind === 'inline' && words.when !== undefined;
            return <BotTemplateDisclosure key={workflow.key} testID={`bot-template-automation:${workflow.key}`}
                title={timed ? words.when! : words.title} description={timed ? words.title : words.when} picture={<AutomationPicture workflow={workflow} accounts={accounts} />} showCaret={followsSetting}
                rightElement={followsSetting ? undefined
                    : <StatusPill variant="neutral" hideDot label={t('botTemplateRecipient.startsOff')} testID={`bot-template-automation:${workflow.key}:state`} />}>
                <SectionContentRow showDivider={false}>
                    <View style={styles.opened}>
                        {words.starter ? <View style={styles.starter}>
                            <Icon name={words.starter.icon} size={ICON_SIZE.sm} />
                            <Text variant="body" emphasis="medium" style={styles.ink}>{words.starter.text}</Text>
                        </View> : null}
                        {words.told ? <TextCard><Text variant="body" selectable style={styles.ink}>{words.told}</Text></TextCard> : null}
                        <Text variant="body" style={styles.quiet}>
                            {t(followsSetting ? 'botTemplateRecipient.usesMemoryUpkeepDefault' : 'botTemplateRecipient.automationStartsOff')}
                        </Text>
                    </View>
                </SectionContentRow>
            </BotTemplateDisclosure>;
        })}
    </ItemGroup>;
}

/** What a suggested Automation is, when it runs, who starts it and what it is told, in the words its own data gives. */
export function automationWords(workflow: SuggestedAutomation,
    /** The schedule it has now, where the person changed the template's. */
    schedule?: Readonly<{ kind: string; scheduleExpr?: string | null }>): Readonly<{ title: string; when?: string; told?: string;
    starter?: Readonly<{ icon: 'clock' | 'lightning'; text: string }> }> {
    const byTheClock = { icon: 'clock', text: t('botTemplates.byTheClock') } as const;
    if (workflow.kind === 'memoryUpkeep') {
        return { title: t('botTemplates.upkeepWeekly'), when: t('botTemplates.upkeepTidies'), starter: byTheClock };
    }
    const first = workflow.definition.blocks.find(block => block.kind === 'step');
    const told = first?.kind === 'step' ? first.document.text.trim() || undefined : undefined;
    if (workflow.kind === 'sourceBound') {
        return { title: workflow.title, told, when: t('botTemplateRecipient.automationNeedsSource', { source: workflow.source.name }),
            starter: { icon: 'lightning', text: t('botTemplates.sourceStarts', { source: workflow.source.name }) } };
    }
    const set = schedule ?? (workflow.trigger.kind === 'schedule' ? workflow.trigger.schedule : undefined);
    const cron = set?.kind === 'cron' ? set.scheduleExpr ?? null : null;
    return { title: workflow.title, told, when: cron ? formatCronSentence(cron) ?? undefined : undefined,
        starter: workflow.trigger.kind === 'schedule' ? byTheClock : undefined };
}

/** The template's own words on paper of their own, apart from what the page says about them. */
function TextCard(props: Readonly<{ children: React.ReactNode }>) {
    return <View style={styles.textCard}>{props.children}</View>;
}

/** What it is asked first, once it is the person's. */
export function BotTemplateFirstTask({ task }: Readonly<{ task: string }>) {
    return <Item testID="bot-template-first-task" title={task} titleLines={0} subtitle={t('botTemplates.firstTaskHint')}
        icon={<Icon name="sparkle" />} showChevron={false} mode="info" />;
}

export const SETUP_NEED_KINDS = [
    { kind: 'software', icon: 'terminal', label: 'botTemplates.kindSoftware' },
    { kind: 'connectedAccounts', icon: 'user-circle', label: 'botTemplates.kindAccount' },
    { kind: 'mcpServers', icon: 'plug', label: 'botTemplates.kindMcp' },
] as const;

/** A need in the preview says what kind it is and what it is for; what happens without it is one press away. */
function previewNeedLine(need: Need, kindLabel: string, withoutIt: boolean, given?: BotDraftNeed) {
    const line = given?.state === 'working' ? t('botTemplates.needWaiting')
        : [kindLabel, need.requirement === 'optional' ? t('botTemplateRecipient.optional') : null,
            (given?.state === 'ready' ? given.connectedAs : undefined) ?? need.purpose].filter(Boolean).join(' · ');
    return withoutIt && need.skipConsequence ? `${line}\n${t('botTemplates.needWithout', { consequence: need.skipConsequence })}` : line;
}

/** The draft's own key for a template's need. */
const NEED_KEY_KIND = { software: 'software', connectedAccounts: 'account', mcpServers: 'mcp' } as const;

/** Given: the row's own mark for it, inked like the choice it is. */
function GivenMark() {
    const { theme } = useUnistyles();
    return <View style={styles.givenMark}><Icon name="check" size={ICON_SIZE.xs} color={theme.colors.surface.base} /></View>;
}

/** Everything the Bot needs, by its own mark (lab agents-at-work story 5), given right here where that is possible. */
function PreviewNeeds({ content, setup }: Readonly<{ content: BotTemplateContentV1; setup?: BotTemplateGiveSetup }>) {
    const [withoutIt, setWithoutIt] = React.useState(false);
    const needs = SETUP_NEED_KINDS.flatMap(({ kind, label }) => content.needs[kind].map((need: Need) => ({ kind, label, need })));
    const channels = content.needs.channels ?? [];
    const all: readonly Need[] = [...needs.map(({ need }) => need), ...channels];
    return <ItemGroup title={t('botTemplates.whatItNeeds')} action={all.some(need => need.skipConsequence) ? <TextLinkButton testID="bot-template-needs-without"
        size="body" label={withoutIt ? t('usage.showLess') : t('botTemplates.needsWithout')} expanded={withoutIt}
        onPress={() => setWithoutIt(value => !value)} /> : undefined}>
        {all.length > 0 ? needs.flatMap(({ kind, label, need }) => {
            const given = setup?.needs.find(entry => entry.key === `${NEED_KEY_KIND[kind]}:${need.key}`);
            const testID = `bot-template-need:${kind}:${need.key}`;
            const takeBack = given?.state === 'ready' ? given.onRemove : undefined;
            return [
                <Item key={`${kind}:${need.key}`} testID={testID} title={need.name} subtitle={previewNeedLine(need, t(label), withoutIt, given)}
                    subtitleLines={0} showChevron={false} rightElement={given && setup ? <NeedState need={given} testID={testID} onRepair={setup.onRepair} /> : undefined}
                    {...(takeBack ? { onPress: takeBack, accessibilityLabel: t('botTemplates.needRemove', { name: need.name }) } : { mode: 'info' as const })}
                    icon={<SetupNeedMark size="column" kind={kind === 'software' ? 'software' : kind === 'mcpServers' ? 'mcp' : 'account'}
                        serviceId={'serviceId' in need ? need.serviceId : undefined} />} />,
                ...('definition' in need ? [<SectionContentRow key={`${kind}:${need.key}:definition`} continuesRow inset="text">
                    <CodeBlockView code={JSON.stringify(need.definition, null, 2)} language="json" wrap />
                </SectionContentRow>] : []),
            ];
        }) : <Item testID="bot-template-needs-empty" title={t('botTemplates.needsNothing')}
            subtitle={t('botTemplates.needsNothingHint')} icon={<Icon name="check-circle" />} showChevron={false} mode="info" />}
        {channels.map(need => <Item key={need.key} testID={`bot-template-need:channels:${need.key}`}
            title={need.name} subtitle={previewNeedLine(need, t('botTemplateRecipient.conversations'), withoutIt)} subtitleLines={0}
            icon={<SetupNeedMark kind="channel" size="column" />} mode="info" showChevron={false} />)}
    </ItemGroup>;
}

/** Where a need stands, at the end of its row: to give, on its way, or given. What has to be typed is asked on the draft. */
function NeedState({ need, testID, onRepair }: Readonly<{ need: BotDraftNeed; testID: string; onRepair: (key: string) => void }>) {
    const { theme } = useUnistyles();
    if (need.state === 'ready') return <GivenMark />;
    if (need.state === 'working') return <ActivitySpinner size="small" color={theme.colors.text.secondary} />;
    if (!need.canRepair || need.inputs) return null;
    return <RoundButton testID={`${testID}:give`} size="small" display="secondary" title={t(need.alreadyConnected ? 'botTemplates.needGive' : 'botTemplates.needConnect')}
        accessibilityLabel={need.alreadyConnected ? t('botTemplates.giveNamed', { name: need.name }) : t('botTemplates.connectNamed', { name: need.name })}
        onPress={() => onRepair(need.key)} />;
}

/** Required needs say what they are for; optional ones say what happens without them (preview and setup alike). */
export function botTemplateNeedLine(need: Need) {
    return need.requirement === 'required'
        ? `${t('botTemplateRecipient.required')} · ${need.purpose}`
        : `${t('botTemplateRecipient.optional')} · ${need.skipConsequence}`;
}

/**
 * Content only: every channel and the author editor share BT2's surrounding identity header. Ordered
 * as a person decides: its first task, what it needs, then everything it carries, complete, before
 * anything is created (MCP definitions stay visible, never folded).
 */
export function BotTemplatePreview({ content, onDownloadFile, showNeeds = true, upkeepStartsOff, summaryBeside, setup, tryIt, exampleNote }: BotTemplatePreviewProps) {
    const instructions = readRoleInlineInstructionsV1(content.startsAs.role.instructions);
    return <>
        <BotTemplateExample content={content} tryIt={tryIt} note={exampleNote} />
        {/* Both sections keep their place when empty, so every template reads the same way (lab r2 install-preview). */}
        <ItemGroup title={t('botTemplates.tryItWith')}>
            {content.firstTask ? <BotTemplateFirstTask task={content.firstTask} />
                : <Item testID="bot-template-first-task-empty" title={t('botTemplates.noFirstTask')}
                    subtitle={t('botTemplates.noFirstTaskHint')} icon={<Icon name="sparkle" />} showChevron={false} mode="info" />}
        </ItemGroup>
        {showNeeds ? <PreviewNeeds content={content} setup={setup} /> : null}
        <BotTemplateSuggestedAutomationRows workflows={content.pausedWorkflows}
            accounts={content.needs.connectedAccounts.map(need => need.serviceId)} upkeepStartsOff={upkeepStartsOff} />
        <ItemGroup title={summaryBeside ? undefined : t('botTemplates.whatYouGet')} testID="bot-template-parts">
            <BotTemplateDisclosure testID="bot-template-instructions-disclosure" title={t('botTemplates.instructions')}
                description={t('botTemplates.instructionsYours')} showCaret
                picture={<PagePicture title={content.identity.name} text={instructions} />}>
                <SectionContentRow showDivider={false}><View style={styles.opened}>
                    <TextCard><MarkdownView testID="bot-template-instructions-document" markdown={instructions} selectable /></TextCard>
                    <Text variant="body" style={styles.quiet}>{t('botTemplates.instructionsChange')}</Text>
                </View></SectionContentRow>
            </BotTemplateDisclosure>
            {content.startsAs.skills.map(skill => <PreviewSkill key={skill.key} skill={skill} onDownloadFile={onDownloadFile} />)}
            {content.memoryRules.map(rule => <BotTemplateDisclosure key={rule.key} testID={`bot-template-memory:${rule.key}`}
                title={rule.text} description={rule.topic} picture={<RulePicture />} showCaret>
                <SectionContentRow showDivider={false}><Text variant="body" style={styles.quiet}>{t('botTemplates.ruleLater')}</Text></SectionContentRow>
            </BotTemplateDisclosure>)}
        </ItemGroup>
    </>;
}

/** The skill's own instructions: SKILL.md read as the skill (its front matter says what it is for), never as a file. */
function readSkillDocument(skill: BotTemplateSkillV1) {
    const entry = skill.entries.find(file => file.path === 'SKILL.md' && file.contentKind === 'utf8');
    if (!entry) return null;
    const markdown = readSkillText(entry.contentBase64);
    return { description: readSkillFrontmatterV1(markdown).description ?? undefined, body: extractFrontMatter(markdown).body.trimStart() };
}

/** One row per skill: its name and purpose; opened, its instructions as a document, then any files it carries. */
function PreviewSkill(props: Readonly<{ skill: BotTemplateSkillV1; onDownloadFile?: BotTemplatePreviewProps['onDownloadFile']; showDivider?: boolean }>) {
    const document = React.useMemo(() => readSkillDocument(props.skill), [props.skill]);
    const files = props.skill.entries.filter(file => !(document && file.path === 'SKILL.md'));
    return <BotTemplateDisclosure testID={`bot-template-skill:${props.skill.key}`} title={props.skill.title}
        description={document?.description} showDivider={props.showDivider} showCaret picture={<PagePicture title={props.skill.title} text={document?.body ?? ''} />}>
        {document?.body ? <SectionContentRow showDivider={files.length > 0}><TextCard><MarkdownView markdown={document.body} selectable /></TextCard></SectionContentRow> : null}
        {files.map(file => <PreviewFile key={file.path} skillKey={props.skill.key} file={file} onDownloadFile={props.onDownloadFile} />)}
    </BotTemplateDisclosure>;
}

const styles = StyleSheet.create((theme) => ({
    ink: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    opened: { gap: theme.space.s10 },
    starter: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    givenMark: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.text.primary },
    textCard: {
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s12,
        borderRadius: theme.borderRadius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.edge.floatingFill,
    },
}));
