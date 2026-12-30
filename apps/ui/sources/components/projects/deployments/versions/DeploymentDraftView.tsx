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

import type { DeploymentVersionActions, DeploymentVersionDraftView } from './deploymentVersionViews';
import type { TestMakingFacts } from './TestMaking';
import { TestLinks, VersionDesignLink } from './TestLinks';
import { TestNextStepLine, testNextStepAction } from './TestNextStepLine';
import { useVersionEffect } from './useVersionEffect';
import { VersionBadge } from './VersionBadge';
import { VersionEffectLine } from './VersionNotes';
import { changeTitle } from './versionWords';

type Words = Pick<DeploymentVersionDraftView, 'title' | 'sentence' | 'choices'>;
type DraftEdit = Readonly<{ baseline: Words; revision: number; words: Words }>;
const wordsOf = ({ title, sentence, choices }: DeploymentVersionDraftView): Words => ({ title, sentence, choices });

/** A change that has only words so far: they can be read and changed here, and nothing reaches a visitor. */
export const DeploymentDraftView = React.memo(function DeploymentDraftView({ draft, making, actions, onBack, onOpenApproval }: Readonly<{
    draft: DeploymentVersionDraftView;
    making: TestMakingFacts;
    actions: Pick<DeploymentVersionActions, 'saveDraft'>;
    onBack: () => void;
    onOpenApproval: (approvalId: string) => void;
}>) {
    const { environmentId, environmentName, key, revision } = draft;
    const phone = useDeviceType() === 'phone';
    const backControl = usePageBackControl('visitor-draft.back', onBack);
    const { busy, note, run } = useVersionEffect(environmentName, t('visitorVersions.draftChangedMeanwhile'));
    const [edit, setEdit] = React.useState<DraftEdit | null>(null);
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
        if (result?.status === 'done') setEdit(null);
    };
    const field = (id: string, label: string, value: string, onChange: (text: string) => void) => (
        <FieldItem label={label} labelNativeID={`visitor-draft.${id}.label`}>
            <FieldTextInput testID={`visitor-draft.${id}`} accessibilityLabel={label} accessibilityLabelledBy={`visitor-draft.${id}.label`} value={value} editable={busy === null} onChangeText={onChange} />
        </FieldItem>
    );
    // The next step is the page's one button until somebody types; then keeping the words comes first.
    const next = edit === null && busy === null ? testNextStepAction(making.nextStep) : undefined;
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-draft" pageColumn="wide">
                <PageHeader testID="visitor-draft.header" title={changeTitle(draft)} alwaysShowTitle alwaysShowBack navigationTitle={t('visitorVersions.flags')}
                    description={t('visitorVersions.draftPurpose', { environment: environmentName })} actionsPlacement="page"
                    {...(next ? { actions: <RoundButton testID="visitor-draft.save" display="secondary" title={t('common.save')} disabled onPress={() => {}} /> } : {})}
                    primaryAction={next ?? { title: t('common.save'), testID: 'visitor-draft.save', disabled: edit === null, loading: busy === 'save', onPress: () => void save() }} />
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.page}>
                    <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                    <TestNextStepLine step={making.nextStep} />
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
                                <VersionDesignLink links={making.links} versionId={choice.id} />
                            </View>
                        ))}
                    </View>
                    <TestLinks links={making.links} />
                </View></BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { gap: theme.space.s24, paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    about: { gap: theme.space.s16, maxWidth: 560 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    choicesPhone: { flexDirection: 'column', flexWrap: 'nowrap' },
    choice: { flexGrow: 1, flexShrink: 1, flexBasis: 280, maxWidth: 520, gap: theme.space.s14, padding: theme.space.s16, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    choicePhone: { flexBasis: 'auto', maxWidth: undefined },
    badge: { flexDirection: 'row' },
}));
