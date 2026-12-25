import * as React from 'react';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { BotTemplateContentV1, BotTemplateSkillV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { decodeBase64 } from '@/encryption/base64';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { extractFrontMatter } from '@/components/ui/markdown/editor/core/eligibility/markdownFrontmatter';
import { readSkillText } from '@/components/settings/skills/detail/skillFileContent';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { FileViewerBody } from '@/components/workspaces/files/file/FileViewerBody';
import { Text } from '@/components/ui/text/Text';
import { UserMessageBubble, userMessageBubbleAlignerStyle } from '@/components/sessions/transcript/UserMessageBubble';
import { BotTemplateFace } from './BotTemplateFace';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { t } from '@/text';

export type BotTemplatePreviewProps = Readonly<{
    content: BotTemplateContentV1;
    onDownloadFile?: (skillKey: string, path: string) => void;
    showNeeds?: boolean;
    /** The computer chosen for the copy gets no sign-in, so the Account's setting switches nothing on there. */
    upkeepStartsOff?: boolean;
}>;

type SkillFile = BotTemplateSkillV1['entries'][number];

/** Instructions and carried files share one closed-by-default inspection control. */
/** A row that opens its content in place; the closed row carries its summary and detail. */
export function BotTemplateDisclosure(props: Readonly<{
    children: React.ReactNode; title: string; description?: string; detail?: string; testID: string; icon?: React.ReactNode; belowHeader?: React.ReactNode;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem expanded={expanded} onExpandedChange={setExpanded} testID={`${props.testID}:disclosure`}
        header={({ headerProps }) => <>
            <Item {...headerProps} testID={props.testID}
                title={props.title} subtitle={props.description} detail={props.detail} icon={props.icon} showChevron={false} />
            {props.belowHeader}
        </>}>
        {expanded ? props.children : null}
    </ExpandableItem>;
}

export function BotTemplateInstructions(props: Readonly<{ children: React.ReactNode; description?: string }>) {
    return <ItemGroup><BotTemplateDisclosure testID="bot-template-instructions-disclosure"
        title={t('botTemplates.instructions')} description={props.description} icon={<Icon name="book-open" />}>
        {props.children}
    </BotTemplateDisclosure></ItemGroup>;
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
    const mode = props.file.unixMode;
    const subtitle = typeof mode === 'number' ? `0o${mode.toString(8)}${mode & 0o111 ? ` · ${t('botTemplateRecipient.executable')}` : ''}` : undefined;
    return <BotTemplateDisclosure testID={testID} title={props.file.path} description={subtitle}>
        <SectionContentRow><BotTemplateFilePreview file={props.file} testID={testID}
            onDownload={downloadFile ? () => downloadFile(props.skillKey, props.file.path) : undefined} /></SectionContentRow>
    </BotTemplateDisclosure>;
}

type Need = NonNullable<BotTemplateContentV1['needs'][keyof BotTemplateContentV1['needs']]>[number];
/**
 * A template's Automations as they arrive (lab session-orchestration G2): each under its clock mark, with what it needs
 * or follows beneath, and the state it arrives in said once at the row's end. Memory upkeep follows the Account's
 * setting, so it carries no state word of its own, except where it starts off like the others.
 */
export function BotTemplateSuggestedAutomationRows({ workflows, upkeepStartsOff }: Readonly<{ workflows: BotTemplateContentV1['pausedWorkflows'];
    upkeepStartsOff?: boolean }>) {
    if (!workflows?.length) return null;
    const followsSetting = (workflow: NonNullable<typeof workflows>[number]) => workflow.kind === 'memoryUpkeep' && !upkeepStartsOff;
    return <ItemGroup title={t('botTemplateRecipient.suggestedAutomations')}>
        {workflows.map(workflow => <Item key={workflow.key} testID={`bot-template-automation:${workflow.key}`} mode="info"
            icon={<Icon name="calendar" />}
            title={workflow.kind === 'memoryUpkeep' ? t('botTemplateRecipient.memoryUpkeep') : workflow.title}
            subtitle={workflow.kind === 'sourceBound'
                ? t('botTemplateRecipient.automationNeedsSource', { source: workflow.source.name })
                : t(followsSetting(workflow) ? 'botTemplateRecipient.usesMemoryUpkeepDefault' : 'botTemplateRecipient.automationStartsOff')}
            rightElement={followsSetting(workflow) ? undefined
                : <StatusPill variant="neutral" hideDot label={t('botTemplateRecipient.startsOff')} testID={`bot-template-automation:${workflow.key}:state`} />}
            subtitleLines={0} showChevron={false} />)}
    </ItemGroup>;
}

/** The reply line's face: a mark beside the text, as the transcript's own small identity marks are. */
const EXAMPLE_FACE_PX = 18;

/**
 * The worked example as the conversation it stands for (lab session-orchestration G2): the person's request in the
 * transcript's own bubble, then the Bot's reply beside its face, together on one quiet well.
 */
export function BotTemplateExampleRows({ example, identity, pet }: Readonly<{
    example: BotTemplateContentV1['workedExample'];
    identity: BotTemplateContentV1['identity'];
    pet?: BotTemplateContentV1['pet'];
}>) {
    if (!example) return null;
    return <ItemGroup title={t('botTemplateRecipient.workedExample')} surface="none">
        <View testID="bot-template-example" style={styles.exampleWell}>
            <View style={userMessageBubbleAlignerStyle}>
                <UserMessageBubble testID="bot-template-example-request">
                    <Text variant="body" selectable accessibilityLabel={`${t('botTemplateRecipient.exampleRequest')}: ${example.request}`}>
                        {example.request}
                    </Text>
                </UserMessageBubble>
            </View>
            <View testID="bot-template-example-reply" style={styles.exampleReply}>
                <View style={styles.exampleFace}><BotTemplateFace identity={identity} pet={pet} size={EXAMPLE_FACE_PX} /></View>
                <Text variant="body" selectable style={styles.exampleReplyText}
                    accessibilityLabel={`${t('botTemplateRecipient.exampleReply')}: ${example.reply}`}>
                    {example.reply}
                </Text>
            </View>
        </View>
    </ItemGroup>;
}
export const SETUP_NEED_KINDS = [
    { kind: 'software', icon: 'terminal', label: 'botTemplates.kindSoftware' },
    { kind: 'connectedAccounts', icon: 'user-circle', label: 'botTemplates.kindAccount' },
    { kind: 'mcpServers', icon: 'plug', label: 'botTemplates.kindMcp' },
] as const;

/** A need in the preview says what kind it is, then what it is for or what happens without it (lab G2). */
function previewNeedLine(need: Need, kindLabel: string) {
    return need.requirement === 'required' ? `${kindLabel} · ${need.purpose}` : `${kindLabel} · ${botTemplateNeedLine(need)}`;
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
export function BotTemplatePreview({ content, onDownloadFile, showNeeds = true, upkeepStartsOff }: BotTemplatePreviewProps) {
    const needs = SETUP_NEED_KINDS.flatMap(({ kind, icon, label }) => content.needs[kind].map((need: Need) => ({ kind, icon, label, need })));
    const channels = content.needs.channels ?? [];
    return <>
        <BotTemplateExampleRows example={content.workedExample} identity={content.identity} pet={content.pet} />
        {/* Both sections keep their place when empty, so every template reads the same way (lab r2 install-preview). */}
        <ItemGroup title={t('botTemplates.tryItWith')}>
            {content.firstTask ? <Item testID="bot-template-first-task" title={content.firstTask} subtitle={t('botTemplates.firstTaskHint')}
                icon={<Icon name="sparkle" />} showChevron={false} />
                : <Item testID="bot-template-first-task-empty" title={t('botTemplates.noFirstTask')}
                    subtitle={t('botTemplates.noFirstTaskHint')} icon={<Icon name="sparkle" />} showChevron={false} mode="info" />}
        </ItemGroup>
        {showNeeds ? <ItemGroup title={t('botTemplates.whatItNeeds')}>
            {needs.length > 0 || channels.length > 0 ? needs.flatMap(({ kind, icon, label, need }) => [
                <Item key={`${kind}:${need.key}`} testID={`bot-template-need:${kind}:${need.key}`} title={need.name} subtitle={previewNeedLine(need, t(label))}
                    icon={<Icon name={icon} />} showChevron={false} />,
                ...('definition' in need ? [<SectionContentRow key={`${kind}:${need.key}:definition`}>
                    <CodeBlockView code={JSON.stringify(need.definition, null, 2)} language="json" wrap />
                </SectionContentRow>] : []),
            ]) : <Item testID="bot-template-needs-empty" title={t('botTemplates.needsNothing')}
                subtitle={t('botTemplates.needsNothingHint')} icon={<Icon name="check-circle" />} showChevron={false} mode="info" />}
            {channels.map(need => <Item key={need.key} testID={`bot-template-need:channels:${need.key}`}
                title={need.name} subtitle={previewNeedLine(need, t('botTemplateRecipient.conversations'))}
                icon={<Icon name="paper-plane" />} mode="info" showChevron={false} />)}
        </ItemGroup> : null}
        <BotTemplateSuggestedAutomationRows workflows={content.pausedWorkflows} upkeepStartsOff={upkeepStartsOff} />
        <BotTemplateInstructions>
            <SectionContentRow><MarkdownView testID="bot-template-instructions-document" markdown={readRoleInlineInstructionsV1(content.startsAs.role.instructions)} selectable /></SectionContentRow>
        </BotTemplateInstructions>
        {content.memoryRules.length > 0 ? <ItemGroup title={t('botTemplateRecipient.memoryRules')}>
            {content.memoryRules.map(rule => <Item key={rule.key} title={rule.text} subtitle={rule.topic} icon={<Icon name="brain" />} showChevron={false} />)}
        </ItemGroup> : null}
        {content.startsAs.skills.length > 0 ? <ItemGroup title={t('botTemplateRecipient.skills')}>
            {content.startsAs.skills.map(skill => <PreviewSkill key={skill.key} skill={skill} onDownloadFile={onDownloadFile} />)}
        </ItemGroup> : null}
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
function PreviewSkill(props: Readonly<{ skill: BotTemplateSkillV1; onDownloadFile?: BotTemplatePreviewProps['onDownloadFile'] }>) {
    const document = React.useMemo(() => readSkillDocument(props.skill), [props.skill]);
    const files = props.skill.entries.filter(file => !(document && file.path === 'SKILL.md'));
    return <BotTemplateDisclosure testID={`bot-template-skill:${props.skill.key}`} title={props.skill.title}
        description={document?.description} icon={<Icon name="lightbulb" />}>
        {document?.body ? <SectionContentRow><MarkdownView markdown={document.body} selectable /></SectionContentRow> : null}
        {files.map(file => <PreviewFile key={file.path} skillKey={props.skill.key} file={file} onDownloadFile={props.onDownloadFile} />)}
    </BotTemplateDisclosure>;
}

const styles = StyleSheet.create((theme) => ({
    // The worked example sits on the warm stone, a card on the section margin with the card's own radius, so the
    // bubble inside it nests concentrically (lab session-orchestration R6 `.mc7`).
    exampleWell: {
        gap: theme.space.s12,
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        borderRadius: theme.parts.card.radius,
        backgroundColor: theme.colors.surface.warm,
    },
    exampleReply: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
    },
    // The face sits on the first line of the reply, never centred on a long paragraph.
    exampleFace: {
        paddingTop: theme.space.s2,
    },
    exampleReplyText: {
        flex: 1,
        color: theme.colors.text.primary,
    },
}));
