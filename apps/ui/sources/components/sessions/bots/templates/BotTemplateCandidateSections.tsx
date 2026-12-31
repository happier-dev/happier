import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { botTemplateEditorStyles as styles } from './botTemplateEditorStyles';
import { decodeBase64 } from '@/encryption/base64';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { readSessionCaptureRequestMessageId } from '@/components/workflows/authoring/sessionCaptureRequestRef';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useSkillsLibrary } from '@/sync/domains/skills/useSkillsLibrary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Switch } from '@/components/ui/forms/Switch';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { Text } from '@/components/ui/text/Text';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { t } from '@/text';
import { useBotTemplateEditorValue } from './useBotTemplateEditor';
import { BotTemplateDisclosure } from './BotTemplatePreview';
import type { BotTemplateEditorBuffer, BotTemplateSave } from './botTemplateEditorBuffer';

const sharedUtf8Decoder = new TextDecoder();

type Props = Readonly<{ buffer: BotTemplateEditorBuffer; save: BotTemplateSave }>;

export function BotTemplateMemorySection({ buffer, save }: Props) {
    const candidates = useBotTemplateEditorValue(buffer, state => state.draft.candidates.memoryRules);
    const copied = useBotTemplateEditorValue(buffer, state => state.draft.content.memoryRules);
    const source = useBotTemplateEditorValue(buffer, state => state.draft.sourceSessionRef);
    const router = useRouter();
    const [personalExpanded, setPersonalExpanded] = React.useState(false);
    const personal = candidates.filter(candidate => candidate.personal);
    // What the person asked in a Session (Save as Bot template) is no memory; each rule leads back to its message.
    const asked = candidates.length > 0 && candidates.every(candidate => readSessionCaptureRequestMessageId(candidate.sourceRef) !== null);
    const renderSource = (candidate: (typeof candidates)[number]) => {
        const messageId = readSessionCaptureRequestMessageId(candidate.sourceRef);
        return messageId === null ? null : <TextLinkButton testID={`bot-template-memory-source:${candidate.key}`} label={t('botTemplates.showMessage')}
            onPress={() => router.push(buildScopedSessionRouteHref({ ...source, messageId }) as never)} />;
    };
    const renderCandidate = (candidate: (typeof candidates)[number]) => <Item key={candidate.key} title={candidate.text}
        subtitle={candidate.personal ? t('botTemplates.personalFact') : candidate.topic ?? renderSource(candidate)} showChevron={false}
        // A request can be a whole page; its message shows the rest.
        titleLines={candidate.sourceRef === undefined ? undefined : 4}
        rightElement={<Switch testID={`bot-template-memory:${candidate.key}`} value={candidate.selected}
            onValueChange={selected => { buffer.selectMemory(candidate.key, selected); void buffer.commit(save); }} />} />;
    return <ItemGroup title={t(asked ? 'workflows.start.capture.session.requestsTitle' : 'botTemplates.fromMemory')}
        description={asked ? `${t('botTemplates.askedRulesHint')} ${t('botTemplates.saveAsStays')}` : t('botTemplates.memoryDescription')}>
        {candidates.filter(candidate => !candidate.personal).map(renderCandidate)}
        {copied.filter(rule => !candidates.some(candidate => candidate.key === rule.key)).map(rule =>
            <Item key={rule.key} title={rule.text} subtitle={rule.topic} showChevron={false}
                rightElement={<Switch testID={`bot-template-memory:${rule.key}`} value onValueChange={() => {
                    buffer.edit(draft => ({ ...draft, candidates: { ...draft.candidates,
                        memoryRules: [...draft.candidates.memoryRules, { ...rule, selected: false, personal: false }] } }));
                    void buffer.commit(save);
                }} />} />)}
        {personal.length ? <ExpandableItem expanded={personalExpanded} onExpandedChange={setPersonalExpanded}
            header={({ headerProps }) => <Item {...headerProps} testID="bot-template-personal-facts"
                title={t('botTemplates.personalFacts', { count: personal.length })}
                detail={personal.some(candidate => candidate.selected) ? undefined : t('botTemplates.leftOut')} />}>
            {personalExpanded ? personal.map(renderCandidate) : null}
        </ExpandableItem> : null}
        {!candidates.length && !copied.length ? <SectionContentRow><Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.noMemory')}</Text></SectionContentRow> : null}
    </ItemGroup>;
}

type ScopedSkillProps = Props & Readonly<{ scope: ServerAccountScope }>;

export function BotTemplateSkillsSection(props: ScopedSkillProps) {
    const keyList = useBotTemplateEditorValue(props.buffer, state => JSON.stringify([
        ...state.draft.content.startsAs.skills.filter(skill => !state.draft.candidates.skills.some(candidate => candidate.key === skill.key)),
        ...state.draft.candidates.skills,
    ].map(skill => skill.key)));
    const keys = React.useMemo(() => JSON.parse(keyList) as string[], [keyList]);
    // The closed row names what travels; each skill's choice and files open in place under it.
    const titleList = useBotTemplateEditorValue(props.buffer, state => JSON.stringify([
        ...state.draft.content.startsAs.skills.filter(skill => !state.draft.candidates.skills.some(candidate => candidate.key === skill.key)),
        ...state.draft.candidates.skills.filter(candidate => candidate.selection !== 'private')
            .map(candidate => candidate.selection === 'general_copy' && candidate.generalCopy ? candidate.generalCopy : candidate),
    ].map(skill => skill.title)));
    const titles = React.useMemo(() => JSON.parse(titleList) as string[], [titleList]);
    const candidates = useBotTemplateEditorValue(props.buffer, state => state.draft.candidates.skills);
    const included = React.useMemo(() => candidates.flatMap(candidate =>
        candidate.selection !== 'private' && candidate.sourceSkillId
            ? [{ key: candidate.key, title: candidate.title, sourceSkillId: candidate.sourceSkillId }] : []), [candidates]);
    return <BotTemplateDisclosure testID="bot-template-tools" title={t('capabilities.session.sheet.title')}
        description={titles.length ? titles.join(', ') : t('botTemplates.noSkills')}
        detail={titles.length ? t('botTemplates.skillCount', { count: titles.length }) : undefined}
        belowHeader={included.length > 0 ? <BotTemplateSkillWithdrawals {...props} included={included} /> : undefined}>
        <SectionContentRow><Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.skillsDescription')}</Text></SectionContentRow>
        {keys.map(key => <SkillCandidate key={key} {...props} skillKey={key} />)}
    </BotTemplateDisclosure>;
}

function BotTemplateSkillWithdrawals({ buffer, save, scope, included }: ScopedSkillProps & Readonly<{
    included: readonly Readonly<{ key: string; title: string; sourceSkillId: string }>[];
}>) {
    const { items } = useSkillsLibrary(scope, { skillIds: included.map(candidate => candidate.sourceSkillId) });
    return <>{included.map(candidate => {
        const source = items.find(item => item.skillId === candidate.sourceSkillId);
        if (source?.provenance.kind !== 'registry' || source.upstream?.state !== 'removed_from_source') return null;
        return <Item key={candidate.key} title={t('botTemplates.skillWithdrawn', { name: candidate.title })}
            rightElement={<SectionActionButton title={t('botTemplates.leaveOutSkill')}
                testID={`bot-template-skill:${candidate.key}:leave-out`} onPress={() => {
                    buffer.selectSkill(candidate.key, 'private');
                    void buffer.commit(save);
                }} />} />;
    })}</>;
}

function SkillCandidate({ buffer, save, skillKey }: Props & Readonly<{ skillKey: string }>) {
    const candidate = useBotTemplateEditorValue(buffer, state => state.draft.candidates.skills.find(skill => skill.key === skillKey));
    const original = useBotTemplateEditorValue(buffer, state => state.draft.content.startsAs.skills.find(skill => skill.key === skillKey));
    const skill = candidate ?? original;
    const [expanded, setExpanded] = React.useState(false);
    if (!skill) return null;
    const selection = candidate?.selection ?? 'as_is';
    const selected = selection === 'general_copy' && candidate?.generalCopy ? candidate.generalCopy : skill;
    const choose = (next: 'private' | 'as_is' | 'general_copy') => {
        if (!candidate) buffer.edit(draft => ({ ...draft, candidates: { ...draft.candidates,
            skills: [...draft.candidates.skills, { ...skill, selection: 'as_is' }] } }));
        buffer.selectSkill(skillKey, next);
        if (next === 'general_copy') setExpanded(true);
        void buffer.commit(save);
    };
    return <>
        <SegmentedChoiceItem title={skill.title} value={selection} onChange={choose} testIDPrefix={`bot-template-skill:${skillKey}`}
            options={[{ id: 'private', label: t('botTemplates.keepPrivate') }, { id: 'as_is', label: t('botTemplates.asIs') },
                { id: 'general_copy', label: t('botTemplates.generalCopy') }]} />
        {selection !== 'private' ? <ExpandableItem expanded={expanded} onExpandedChange={setExpanded}
            header={({ headerProps }) => <Item {...headerProps} title={t('botTemplates.reviewFiles')} testID={`bot-template-skill-files:${skillKey}`} />}>
            {expanded ? <>
                {selection === 'general_copy' ? <Item title={t('common.name')} rightElement={<InlineTextField style={styles.field} editor={{
                    value: selected.title, accessibilityLabel: t('common.name'), placeholder: t('common.name'),
                    onChangeText: title => buffer.edit(draft => ({ ...draft, candidates: { ...draft.candidates,
                        skills: draft.candidates.skills.map(item => item.key === skillKey && item.generalCopy
                            ? { ...item, generalCopy: { ...item.generalCopy, title } } : item) } })),
                    onCommit: () => { void buffer.commit(save); },
                }} />} /> : null}
                {selected.entries.map(file => <SkillCandidateFileRow key={file.path} buffer={buffer} save={save} skillKey={skillKey} file={file} editable={selection === 'general_copy'} />)}
            </> : null}
        </ExpandableItem> : null}
    </>;
}

function SkillCandidateFileRow({ buffer, save, skillKey, file, editable }: Props & Readonly<{
    skillKey: string;
    file: Readonly<{ path: string; contentKind: string; contentBase64: string }>;
    editable: boolean;
}>) {
    const decodedText = React.useMemo(
        () => (file.contentKind === 'utf8' ? sharedUtf8Decoder.decode(decodeBase64(file.contentBase64)) : null),
        [file.contentBase64, file.contentKind],
    );
    return <SectionContentRow>
        <Text variant="meta" style={inkStyles.ink}>{file.path}</Text>
        {decodedText !== null ? editable
            ? <InlineTextField style={styles.field} multiline editor={{ value: decodedText,
                accessibilityLabel: file.path, placeholder: file.path, testID: `bot-template-skill-file:${skillKey}:${file.path}`,
                onChangeText: text => buffer.editSkillFile(skillKey, file.path, text), onCommit: () => { void buffer.commit(save); } }} />
            : <CodeBlockView code={decodedText} wrap showHeaderRow={false} />
            : <Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.binaryKept')}</Text>}
    </SectionContentRow>;
}

const inkStyles = StyleSheet.create(theme => ({
    ink: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
