import * as React from 'react';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import { BotTemplateFinishSetup, type BotFinishSetupItem, type BotFinishSetupState } from './BotTemplateFinishSetup';
import { automationWords } from './BotTemplatePreview';
import { isBotSetupStep, isDeferredSetupItem, nameSetupStep, setupStepAction, setupStepKey } from './botSetupStepWords';

/**
 * What the person said Later to, at the top of the Bot's page (lab agents-at-work-1227, story 5), with what each one
 * makes possible. A step that couldn't be checked, or that this person can't do, is only named here.
 */
export function BotForLaterSection(props: Readonly<{
    session: Session;
    serverId: string;
    onRevealComposer?: () => void;
    onOpenAutomations?: () => void;
}>) {
    return <BotTemplateFinishSetup {...props} renderSetup={state => <ForLaterRows state={state} />} />;
}

/** Software nobody could look up stays unsaid: only the computer knows, and it wasn't asked for. */
const isNamedOnlyHere = (item: BotFinishSetupItem) => isBotSetupStep(item)
    && (item.status === 'unavailable' ? item.kind !== 'software' : item.status === 'open' && !item.open);

function ForLaterRows({ state }: Readonly<{ state: BotFinishSetupState }>) {
    const [answering, setAnswering] = React.useState<string | null>(null);
    const items = state.open.filter(item => isDeferredSetupItem(item) || isNamedOnlyHere(item));
    if (items.length === 0) return null;
    return (
        <ItemGroup testID="bot-for-later" title={t('tools.askUserQuestion.forLater')}>
            {items.map(item => {
                if (item.kind === 'request') {
                    const [question] = normalizeAskUserQuestionInput(item.request.arguments)?.questions ?? [];
                    if (answering === item.key) {
                        return (
                            <SectionContentRow key={item.key} showDivider={false}>
                                <AppSessionTranscriptSourceProvider {...state.address}>{item.renderCard()}</AppSessionTranscriptSourceProvider>
                            </SectionContentRow>
                        );
                    }
                    return <LaterRow key={item.key} testID={`bot-for-later-question:${item.request.id}`}
                        title={question?.header ?? question?.question ?? item.request.tool} subtitle={question?.header ? question.question : undefined}
                        action={{ title: t('notifications.actions.answer'), onPress: () => setAnswering(item.key) }} />;
                }
                if (!isBotSetupStep(item)) return null;
                const gain = item.kind === 'starterAutomation' ? automationWords(item.need, item.schedule).when : item.need.purpose;
                const unknown = item.status === 'unavailable';
                const retry = item.status === 'unavailable' ? item.retry : undefined;
                return <LaterRow key={setupStepKey(item)} testID={`bot-for-later:${setupStepKey(item)}`}
                    title={nameSetupStep(item)} subtitle={unknown ? [gain, t('botTemplates.setupNotChecked')].filter(Boolean).join('\n') : gain}
                    action={retry ? { title: t('common.retry'), onPress: () => { void retry(); } }
                        : item.open ? { title: setupStepAction(item, 'list'), onPress: item.open } : undefined} />;
            })}
        </ItemGroup>
    );
}

function LaterRow(props: Readonly<{
    testID: string;
    title: string;
    subtitle?: string;
    action?: Readonly<{ title: string; onPress: () => void }>;
}>) {
    return (
        <Item testID={props.testID} title={props.title} titleLines={0} subtitle={props.subtitle} subtitleLines={0} mode="info" showChevron={false}
            rightElement={props.action ? <RoundButton testID={`${props.testID}:do`} size="small" display="secondary" title={props.action.title}
                accessibilityLabel={`${props.action.title}: ${props.title}`} onPress={props.action.onPress} /> : undefined} />
    );
}
