import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import type { BrowserReviewedFormV1 } from '@happier-dev/protocol/browser/automation/v1';

import { ApprovalDecisionBar } from '@/components/approvals/ApprovalDecisionBar';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { describeBrowserAction } from '@/components/sessions/transcript/references/browserActionPhrase';
import { resolveTranscriptBrowserActionReference } from '@/components/sessions/transcript/references/transcriptBrowserActionReference';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import { useStorage } from '@/sync/domains/state/storage';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';
import type { VoiceBrowserStep, VoiceBrowserWork, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';

import { VoiceBrowserStepApproval } from './VoiceBrowserStepApproval';
import { useVoiceBrowserWork } from './useVoiceBrowserWork';

/** The latest steps that fit beside the call; the page itself shows everything that was filled. */
const SHOWN_STEPS = 4;
const TESTID = 'voice-browser-work';

const isOpen = (step: VoiceBrowserStep): boolean => step.status === 'running' || step.status === 'asked';
const findAsked = (state: VoiceBrowserWorkState) => state.phase === 'working' ? state.steps.find(step => step.status === 'asked') : undefined;

export function describeVoiceBrowserStep(step: VoiceBrowserStep): string {
    // Asked: the shared approval title, which also says what it would enter.
    const asked = step.status === 'asked' ? presentActionApproval({ actionId: step.actionId, actionArgs: step.input }).title : null;
    if (asked) return asked;
    const reference = resolveTranscriptBrowserActionReference({
        toolName: step.actionId, state: isOpen(step) ? 'running' : step.status === 'done' ? 'completed' : 'error',
        input: step.input, result: null,
    });
    return reference
        ? describeBrowserAction(reference, isOpen(step) ? 'pending' : step.status === 'done' ? 'completed' : 'failed')
        : t('voicePresence.browserWork.working');
}

/** The state in words, for the card's title and for the one Voice live region. */
export function resolveVoiceBrowserWorkTitle(state: VoiceBrowserWorkState): string {
    if (state.hold === 'taken') return t('browserPresence.youHaveControl');
    if (findAsked(state)) return t('voicePresence.captions.needsYou');
    if (state.hold === 'paused') return t('voicePresence.browserWork.paused');
    switch (state.phase) {
        case 'working': return t('voicePresence.browserWork.working');
        case 'review': return t('voicePresence.browserWork.ready');
        case 'sending': return t('voicePresence.browserWork.sending');
        case 'accepted': return t('voicePresence.browserWork.sent');
        case 'refused': return t('voicePresence.browserWork.notSent');
        case 'unconfirmed': return t('voicePresence.browserWork.unconfirmed');
        case 'cancelled': return t('voicePresence.browserWork.cancelled');
    }
}

/** Said once per state, not per step: the filled fields are on the page and in the card. */
export function resolveVoiceBrowserWorkAnnouncement(state: VoiceBrowserWorkState | null): string | null {
    if (!state) return null;
    const { review } = state;
    const asked = findAsked(state);
    const lines = asked ? [describeVoiceBrowserStep(asked)] : review ? [...(review.changed ? [t('voicePresence.browserWork.changed')] : []),
        ...reviewFacts(review.form).map(({ label, value }) => `${label}: ${value}`)] : state.messages;
    return [resolveVoiceBrowserWorkTitle(state), ...lines].join('. ');
}

function resolveMark(state: VoiceBrowserWorkState): IconName {
    if (state.hold === 'taken') return 'hand';
    if (state.hold === 'paused') return 'pause';
    if (state.phase === 'accepted') return 'check';
    return state.phase === 'refused' || state.phase === 'unconfirmed' ? 'warning' : 'globe';
}

/** What the page says it would send: where it goes, the button that sends it and every value. */
function reviewFacts(form: BrowserReviewedFormV1) {
    return [
        { label: t('voicePresence.browserWork.destination'), value: formatBrowserDisplayUrl(form.destination) },
        { label: t('voicePresence.browserWork.button'), value: form.control },
        ...form.fields.map(({ label, value }) => ({ label, value: value === null ? t('voicePresence.browserWork.hidden')
            : typeof value === 'boolean' ? t(value ? 'common.yes' : 'common.no') : value || t('voicePresence.browserWork.empty') })),
    ];
}

/**
 * Voice working in the tab it was given: its steps, the review before a form is sent, and what the page showed afterwards.
 * It decides nothing: every button is the running attempt's own function.
 */
export const VoiceBrowserWorkCard = React.memo(function VoiceBrowserWorkCard({ onStop }: Readonly<{ onStop: () => void }>) {
    const scope = useStorage(state => state.profileScope);
    const current = useVoiceBrowserWork(scope ?? null);
    const canApproveBySpeech = useSettingsSelector(selectVoiceCanApproveRequests, ['voice']);
    return current ? <VoiceBrowserWorkView {...current} canApproveBySpeech={canApproveBySpeech} onStop={onStop} /> : null;
});

export function VoiceBrowserWorkView({ work, state, canApproveBySpeech, onStop }: Readonly<{
    work: Pick<VoiceBrowserWork, 'pause' | 'resume' | 'takeOver' | 'handBack' | 'decide'>;
    state: VoiceBrowserWorkState;
    canApproveBySpeech: boolean;
    onStop(): void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const run = (operation: Promise<unknown>) => fireAndForget(operation, { tag: 'VoiceBrowserWork.press' });
    const takeOver = () => run(work.takeOver());
    const { review, phase, hold } = state;
    const asked = findAsked(state);
    const steps = (phase === 'working' || phase === 'cancelled') && hold !== 'taken' ? state.steps.slice(-SHOWN_STEPS) : [];
    const lines = [
        ...(phase === 'review' && review?.changed ? [t('voicePresence.browserWork.changed')] : []),
        ...state.messages,
        ...(phase === 'refused' ? [t('voicePresence.browserWork.draftKept')] : []),
        ...(phase === 'unconfirmed' ? [t('voicePresence.browserWork.checkPage')] : []),
    ];
    return <View testID={TESTID} style={styles.card}>
        <View style={styles.head}>
            <Icon name={resolveMark(state)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text variant="label" style={styles.title}>{resolveVoiceBrowserWorkTitle(state)}</Text>
        </View>
        {lines.map((line, index) => <Text key={index} variant="meta" style={styles.quiet} selectable>{line}</Text>)}
        {steps.length > 0 ? <View style={styles.steps}>
            {steps.map(step => <React.Fragment key={step.id}>
                <View style={styles.head} testID={`${TESTID}-step-${step.status}`}>
                    <Icon name={step.status === 'done' ? 'check' : step.status === 'failed' ? 'x-circle' : 'circle'} size={ICON_SIZE.sm}
                        color={isOpen(step) ? theme.colors.text.primary : theme.colors.text.secondary} />
                    <Text variant="meta" style={isOpen(step) ? styles.title : styles.stepText}>{describeVoiceBrowserStep(step)}</Text>
                </View>
                {step.approval ? <VoiceBrowserStepApproval approval={step.approval} /> : null}
            </React.Fragment>)}
            {phase === 'working' && !asked ? <View style={styles.head} testID={`${TESTID}-step-next`}>
                <Icon name="circle" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />
                <Text variant="meta" style={styles.next}>{t('voicePresence.browserWork.next')}</Text>
            </View> : null}
        </View> : null}
        {review ? <CorePluginUiPresentationScope inherit>
            <HappierMetadata entries={reviewFacts(review.form)} theme={pluginTheme} testID={`${TESTID}-facts`} />
        </CorePluginUiPresentationScope> : null}
        {phase === 'review' && review ? <ApprovalDecisionBar
            testID={`${TESTID}-review`}
            size="small"
            note={t(review.spoken && canApproveBySpeech ? 'voicePresence.browserWork.sayOrTap' : 'voicePresence.browserWork.tap')}
            approve={{ label: t('common.send'), testID: `${TESTID}-send`, onPress: () => run(work.decide(review.id, 'approve', 'tap')) }}
            reject={{ label: t('common.edit'), testID: `${TESTID}-edit`, onPress: takeOver }}
            dismiss={{ label: t('common.cancel'), testID: `${TESTID}-cancel`, onPress: onStop }}
        /> : null}
        {phase !== 'review' ? <View style={styles.actions}>
            {hold === 'taken'
                ? <RoundButton size="small" testID={`${TESTID}-hand-back`} title={t('browserPresence.handBack')} onPress={() => run(work.resume())} />
                : null}
            {hold === 'paused' ? <>
                <RoundButton size="small" testID={`${TESTID}-continue`} title={t('common.continue')} onPress={() => run(work.resume())} />
                <RoundButton size="small" display="secondary" testID={`${TESTID}-take`} title={t('browserPresence.takeControl')} onPress={takeOver} />
            </> : null}
            {phase === 'working' && !hold ? <>
                {asked ? null : <RoundButton size="small" display="secondary" testID={`${TESTID}-pause`} title={t('voicePresence.browserWork.pause')} onPress={work.pause} />}
                <RoundButton size="small" display="inverted" testID={`${TESTID}-take`} title={t('browserPresence.takeControl')} onPress={takeOver} />
            </> : null}
            {phase === 'working' || phase === 'sending'
                ? <RoundButton size="small" display="inverted" testID={`${TESTID}-cancel`} title={t('common.stop')} onPress={onStop} /> : null}
            {phase === 'refused' || phase === 'unconfirmed'
                ? <RoundButton size="small" display="secondary" testID={`${TESTID}-edit`}
                    title={t(phase === 'refused' ? 'common.edit' : 'browserPresence.takeControl')} onPress={takeOver} /> : null}
            {phase === 'refused'
                ? <RoundButton size="small" display="inverted" testID={`${TESTID}-cancel`} title={t('common.cancel')} onPress={onStop} /> : null}
        </View> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    card: { gap: theme.space.s8 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { flexShrink: 1, color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    steps: { gap: theme.space.s6 },
    stepText: { flexShrink: 1, color: theme.colors.text.secondary },
    next: { flexShrink: 1, color: theme.colors.text.tertiary },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
