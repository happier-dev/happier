import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentVersionActions, DeploymentVersionChoiceView, DeploymentVersionDraftView } from './deploymentVersionViews';
import type { TestMakingFacts } from './TestMaking';
import { TestLinks, VersionDesignLink } from './TestLinks';
import { TestNextStepLine, testNextStepAction } from './TestNextStepLine';
import { useVersionEffect } from './useVersionEffect';
import { TestSteps, testSteps } from './TestSteps';
import { VersionBadge } from './VersionBadge';
import { VersionLanes } from './VersionLanes';
import { VersionEffectLine, VersionNotes } from './VersionNotes';
import { changeTitle } from './versionWords';

type Words = Pick<DeploymentVersionDraftView, 'title' | 'sentence' | 'choices'>;
type DraftEdit = Readonly<{ baseline: Words; revision: number; words: Words }>;
const wordsOf = ({ title, sentence, choices }: DeploymentVersionDraftView): Words => ({ title, sentence, choices });

/** A change that is still being made: where it stands, its versions beside today's, and what comes next. Its words can be changed; nothing reaches a visitor. */
export const DeploymentDraftView = React.memo(function DeploymentDraftView({ draft, making, actions, onBack, onOpenApproval, onChangeOnPage }: Readonly<{
    draft: DeploymentVersionDraftView;
    making: TestMakingFacts;
    actions: Pick<DeploymentVersionActions, 'saveDraft'>;
    onBack: () => void;
    onOpenApproval: (approvalId: string) => void;
    /** Its versions are made on the live page: goes on there. */
    onChangeOnPage?: () => void;
}>) {
    const { environmentId, environmentName, key, revision } = draft;
    const phone = useDeviceType() === 'phone';
    const backControl = usePageBackControl('visitor-draft.back', onBack, t('visitorVersions.flags'));
    const { busy, note, run } = useVersionEffect(environmentName, t('visitorVersions.draftChangedMeanwhile'));
    const [edit, setEdit] = React.useState<DraftEdit | null>(null);
    const [writing, setWriting] = React.useState(false);
    const saved = wordsOf(draft);
    const words = edit?.words ?? saved;
    const changeWords = (next: Words) => {
        const baseline = edit?.baseline ?? saved;
        setEdit(JSON.stringify(next) === JSON.stringify(baseline) ? null : {
            baseline, revision: edit?.revision ?? revision, words: next,
        });
    };
    const setChoice = (id: string, next: Partial<Words['choices'][number]>) => changeWords({ ...words, choices: words.choices.map((choice) => choice.id === id ? { ...choice, ...next } : choice) });
    const save = async () => {
        if (!edit) return;
        const result = await run('save', () => actions.saveDraft({ environmentId, key, expectedRevision: edit.revision, draft: {
            title: words.title?.trim() || null, sentence: words.sentence?.trim() || null,
            ...(draft.links === undefined ? {} : { links: draft.links }),
            choices: words.choices.map((choice) => ({ ...choice, name: choice.name.trim(), sentence: choice.sentence?.trim() || null })) } }));
        if (result?.status === 'done') { setEdit(null); setWriting(false); }
    };
    const field = (id: string, label: string, value: string, onChange: (text: string) => void) => (
        <FieldItem label={label} labelNativeID={`visitor-draft.${id}.label`}>
            <FieldTextInput testID={`visitor-draft.${id}`} accessibilityLabel={label} accessibilityLabelledBy={`visitor-draft.${id}.label`} value={value} editable={busy === null} onChangeText={onChange} />
        </FieldItem>
    );
    // The next step is the page's one button; while somebody writes, it is keeping the words.
    const next = testNextStepAction(making.nextStep)
        ?? (onChangeOnPage ? { title: t('visitorVersions.changeOnPage'), testID: 'visitor-draft.page', onPress: onChangeOnPage } : undefined);
    const linked = (kind: TestMakingFacts['links'][number]['kind']) => making.links.some((link) => link.kind === kind);
    const steps = testSteps(making.links);
    const change = <RoundButton testID="visitor-draft.edit" display="secondary" {...(phone ? { size: 'sheet' as const } : {})} title={t('common.edit')} onPress={() => setWriting(true)} />;
    const choices = saved.choices.map((choice, index): DeploymentVersionChoiceView => ({ id: choice.id, original: index === 0, name: null, sentence: choice.sentence, value: { kind: 'text', text: choice.name }, picture: null }));
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-draft" pageColumn="wide">
                <PageHeader testID="visitor-draft.header" title={changeTitle(draft)} alwaysShowTitle alwaysShowBack
                    titleStatement description={t('visitorVersions.draftPurpose', { environment: environmentName })} actionsPlacement="page"
                    {...(writing ? {
                        actions: <RoundButton testID="visitor-draft.cancel" display="secondary" title={t('common.cancel')} disabled={busy !== null} onPress={() => { setEdit(null); setWriting(false); }} />,
                        primaryAction: { title: t('common.save'), testID: 'visitor-draft.save', disabled: edit === null, loading: busy === 'save', onPress: () => void save() },
                    } : phone ? {} : { actions: change, primaryAction: next })} />
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.page}>
                    <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                    {writing ? <>
                    <View style={styles.about}>
                        {field('title', t('visitorVersions.draftTitle'), words.title ?? '', (title) => changeWords({ ...words, title }))}
                        {field('sentence', t('visitorVersions.draftSentence'), words.sentence ?? '', (sentence) => changeWords({ ...words, sentence }))}
                    </View>
                    <View style={[styles.choices, phone ? styles.choicesPhone : null]}>
                        {words.choices.map((choice, index) => (
                            <View key={choice.id} testID={`visitor-draft.choice.${choice.id}`} style={[styles.choice, phone ? styles.choicePhone : null]}>
                                <View style={styles.badge}><VersionBadge original={index === 0} index={index} /></View>
                                {field(`${choice.id}.name`, t('visitorVersions.draftName'), choice.name, (name) => setChoice(choice.id, { name }))}
                                {field(`${choice.id}.sentence`, t('visitorVersions.draftSentence'), choice.sentence ?? '', (sentence) => setChoice(choice.id, { sentence }))}
                            </View>
                        ))}
                    </View>
                    </> : <>
                        {steps.includes('built') ? <TestSteps steps={steps} at={linked('design') && !linked('pullRequest') ? 'designs' : 'built'} /> : null}
                        {saved.sentence ? <VersionNotes notes={[{ id: 'about', icon: 'info', text: saved.sentence }]} /> : null}
                        <VersionLanes testID="visitor-draft.versions" choices={choices} shares={choices.map(({ original }) => original ? 100 : 0)} active={false}
                            line={({ original, sentence }) => ({ text: original ? t('visitorVersions.everybody') : sentence ?? t('visitorVersions.onlyBeforeStart') })}
                            {...(linked('design') ? { foot: ({ id }, narrow) => <VersionDesignLink links={making.links} versionId={id} short={narrow} /> } : {})} />
                        <TestNextStepLine step={making.nextStep} />
                        {phone ? <View style={styles.phoneActions}>{next ? <RoundButton testID={next.testID} size="sheet" title={next.title} onPress={next.onPress} /> : null}{change}</View> : null}
                    </>}
                    <TestLinks links={making.links} />
                </View></BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    phoneActions: { gap: theme.space.s12 },
    about: { gap: theme.space.s16, maxWidth: 560 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    choicesPhone: { flexDirection: 'column', flexWrap: 'nowrap' },
    choice: { flexGrow: 1, flexShrink: 1, flexBasis: 280, maxWidth: 520, gap: theme.space.s14, padding: theme.space.s16, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    choicePhone: { flexBasis: 'auto', maxWidth: undefined },
    badge: { flexDirection: 'row' },
}));
