import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionComputer } from '@/components/sessions/agents/presentation/useSessionComputer';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { QuestionCard, QuestionLine, QuestionLineLead, QuestionStandsAlone } from '@/components/tools/renderers/workflow/QuestionCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { parseCalendarSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { BotTemplateFinishSetup, type BotFinishSetupState } from './BotTemplateFinishSetup';
import { askForSetupStep, describeStarter, isBotSetupStep, isDeferredSetupItem, nameSetupStep, setupStepAction, setupStepKey, starterFirstDate, type BotSetupStep } from './botSetupStepWords';
import { ClockFace } from './BotTemplatePictures';
import { SetupNeedMark } from './SetupNeedMark';

type Starter = Extract<BotSetupStep, { kind: 'starterAutomation' }>;
type Connection = Exclude<BotSetupStep, Starter>;

type BotSetupProps = Readonly<{ sessionId: string; serverId: string; working: boolean; asked: readonly string[]; onAsked: (key: string) => void }>;

export default function BotSetupInConversationBody(props: BotSetupProps) {
    const session = useSessionViewShellSession(props.sessionId, props.serverId);
    return session ? <BotTemplateFinishSetup session={session} serverId={props.serverId} renderSetup={state => <BotSetupView {...props} state={state} />} /> : null;
}

export function BotSetupView({ state, working, asked, onAsked, sessionId, serverId }: BotSetupProps & Readonly<{ state: BotFinishSetupState }>) {
    const router = useRouter();
    const columnStyle = useLayoutMaxWidthStyle();
    const [takenUp, setTakenUp] = React.useState<string | null>(null);
    const steps = state.steps.filter(isBotSetupStep);
    const mayAsk = (step: BotSetupStep) => step.status === 'open' && Boolean(step.open || ('turnOn' in step && step.turnOn));
    // The Bot's own question comes first: two cards never ask at once.
    const questionWaits = state.open.some(item => (item.kind === 'request' && item.request.deferred !== true) || item.kind === 'approval');
    const card = steps.find(step => setupStepKey(step) === takenUp && mayAsk(step)) ?? (questionWaits ? undefined
        : steps.find(step => !step.deferred && mayAsk(step) && (!working || asked.includes(setupStepKey(step)))));
    const cardKey = card ? setupStepKey(card) : null;
    React.useEffect(() => { if (cardKey) onAsked(cardKey); }, [cardKey, onAsked]);

    const done = steps.filter(step => step.status === 'complete' && asked.includes(setupStepKey(step)));
    const later = steps.filter(step => step.status !== 'complete' && step.deferred && step !== card);
    const laterCount = state.open.filter(isDeferredSetupItem).length;
    if (!card && done.length === 0 && later.length === 0) return null;
    const seeThem = () => router.push(buildScopedSessionRouteHref({ sessionId, serverId, suffix: '/info' }) as never);
    return (
        <View style={styles.frame}>
            <View testID="bot-setup" style={[styles.column, columnStyle]}>
                {done.map(step => <DoneLine key={setupStepKey(step)} step={step} />)}
                {!card && later.length > 0 && laterCount > 1 ? (
                    <QuestionLine testID="bot-setup-later-all" icon="circle"
                        action={{ testID: 'bot-setup-see-them', label: t('botTemplates.setupSeeThem'), onPress: seeThem }}>
                        {t('botTemplates.setupThingsForLater', { count: laterCount })}
                    </QuestionLine>
                ) : later.map(step => (
                    <QuestionLine key={setupStepKey(step)} testID={`bot-setup-later:${setupStepKey(step)}`} icon="circle"
                        action={mayAsk(step) ? { testID: `bot-setup-take-up:${setupStepKey(step)}`, label: t('tools.askUserQuestion.doItNow'),
                            onPress: () => setTakenUp(setupStepKey(step)) } : undefined}>
                        {`${t('tools.askUserQuestion.forLater')}: ${nameSetupStep(step)}`}
                    </QuestionLine>
                ))}
                {card ? <SetupCard key={cardKey} step={card} sessionId={sessionId} serverId={serverId} onPutBack={() => setTakenUp(null)} /> : null}
            </View>
        </View>
    );
}

/** What was done here, folded to one line in the card's place. */
function DoneLine({ step }: Readonly<{ step: BotSetupStep }>) {
    const testID = `bot-setup-done:${setupStepKey(step)}`;
    if (step.kind === 'starterAutomation') {
        return (
            <QuestionLine testID={testID} icon="check-circle"
                action={step.open ? { testID: `bot-setup-open:${setupStepKey(step)}`, label: t('common.open'), onPress: step.open } : undefined}>
                {`${nameSetupStep(step)}: `}
                <QuestionLineLead>{firstTime(step) ?? t('common.on')}</QuestionLineLead>
            </QuestionLine>
        );
    }
    return <QuestionLine testID={testID} icon="check-circle">
        {`${nameSetupStep(step)}: `}<QuestionLineLead>{t('botTemplates.setupCanUseNow')}</QuestionLineLead>
    </QuestionLine>;
}

const firstTime = (step: Starter) => {
    const date = starterFirstDate(step);
    return date ? t('botTemplates.setupFirstTime', { date }) : null;
};

function SetupCard({ step, sessionId, serverId, onPutBack }: Readonly<{ step: BotSetupStep; sessionId: string; serverId: string; onPutBack: () => void }>) {
    const [busy, setBusy] = React.useState<'later' | 'on' | null>(null);
    const [failure, setFailure] = React.useState<Readonly<{ kind: 'later' | 'on'; cause: string }> | null>(null);
    const turnOn = step.kind === 'starterAutomation' ? step.turnOn : undefined;
    const run = (kind: 'later' | 'on', act: () => Promise<string | null>) => {
        setBusy(kind);
        // What went wrong stays readable until the next answer, so the card keeps its height while it tries again.
        void act().catch(() => t('inbox.work.history.didNotGetThrough'))
            .then(cause => setFailure(cause ? { kind, cause } : null)).finally(() => setBusy(null));
    };
    // Taken up again it is already on the list: Later only puts the card away.
    const later = step.deferred ? onPutBack : step.later ? () => run('later', async () => { await step.later!(); return null; }) : undefined;
    const primary = turnOn
        ? { title: t('botTemplates.setupTurnOn'), onPress: () => run('on', async () => {
            const result = await turnOn();
            return result.kind === 'refused' ? formatWorkflowProblemMessage(result.failure, 'schedule') : null;
        }) }
        : { title: setupStepAction(step, 'card'), onPress: step.open };
    return (
        <QuestionStandsAlone.Provider value>
            <QuestionCard>
                <View testID={`bot-setup-card:${setupStepKey(step)}`} style={styles.card}>
                    {step.kind === 'starterAutomation' ? <StarterBody step={step} sessionId={sessionId} serverId={serverId} /> : <ConnectionBody step={step} />}
                    {failure ? <Text testID="bot-setup-failure" accessibilityLiveRegion="polite" style={styles.failure}>
                        {failure.kind === 'on' ? <><QuestionLineLead>{t('botTemplates.setupPartlyOn')}</QuestionLineLead>{'\n'}</> : null}
                        {failure.cause}
                    </Text> : null}
                    <View style={styles.foot}>
                        {later ? <RoundButton testID="bot-setup-later" size="normal" display="ghost" title={t('tools.askUserQuestion.later')}
                            disabled={busy !== null} onPress={later} /> : null}
                        <View style={styles.grow} />
                        <RoundButton testID="bot-setup-do" size="normal" title={primary.title} disabled={busy !== null} loading={busy === 'on'} busyKeepsTitle
                            onPress={primary.onPress} />
                    </View>
                </View>
            </QuestionCard>
        </QuestionStandsAlone.Provider>
    );
}

function Heading(props: Readonly<{ children: React.ReactNode }>) {
    return <Text accessibilityRole="header" style={styles.heading}>{props.children}</Text>;
}

/** Something it asks to use: what for, and how it does without. */
function ConnectionBody({ step }: Readonly<{ step: Connection }>) {
    return (
        <>
            <Heading>{askForSetupStep(step)}</Heading>
            <View style={styles.need}>
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={styles.needMark}>
                    <SetupNeedMark kind={step.kind} serviceId={step.kind === 'account' ? step.need.serviceId : undefined} size="page" />
                </View>
                <Text style={styles.needText}>
                    {step.need.purpose}
                    {step.need.skipConsequence ? <Text style={styles.needQuiet}>{` ${step.need.skipConsequence}`}</Text> : null}
                </Text>
            </View>
        </>
    );
}

/** What it would do on its own, with its hour as a clock and the computer it waits for: nothing runs until the person turns it on. */
function StarterBody({ step, sessionId, serverId }: Readonly<{ step: Starter; sessionId: string; serverId: string }>) {
    const { theme } = useUnistyles();
    const clockPx = useDeviceType() === 'phone' ? 56 : 72;
    const computer = useSessionComputer(sessionId, serverId);
    const calendar = step.schedule?.kind === 'cron' && step.schedule.scheduleExpr ? parseCalendarSchedule(step.schedule.scheduleExpr) : null;
    const time = calendar && calendar.repeat !== 'hourly' ? calendar.times[0] : undefined;
    const date = starterFirstDate(step);
    const does = describeStarter(step);
    return (
        <>
            <Heading>{askForSetupStep(step)}</Heading>
            <View style={styles.starter}>
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                    {time ? <ClockFace time={time} size={clockPx} /> : <Icon name={step.schedule ? 'clock' : 'lightning'} size={clockPx / 2} color={theme.colors.text.primary} />}
                </View>
                <Text style={styles.starterText}>
                    {/[.。]$/.test(does) ? `${does} ` : `${does}\n`}
                    <Text style={styles.starterQuiet}>
                        {date ? t('botTemplates.setupFirstTimeOff', { date }) : t('botTemplates.setupOffUntilOn')}
                    </Text>
                </Text>
            </View>
            {computer.name && computer.waits ? <QuestionLine testID="bot-setup-only-while" icon="laptop">
                {t('repeatResult.onlyWhile', { computer: computer.name })}
            </QuestionLine> : null}
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    frame: { alignItems: 'center', width: '100%' },
    column: { width: '100%', paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8, gap: theme.space.s8 },
    card: { paddingBottom: { xs: theme.space.s12, md: theme.space.s14 } },
    heading: { ...Typography.variant('heading', 'semiBold'), color: theme.colors.text.primary, marginBottom: theme.space.s4 },
    need: { flexDirection: 'row', alignItems: { xs: 'flex-start', md: 'center' }, gap: theme.space.s14, marginTop: theme.space.s8 },
    // The mark's drawing, not its box, starts on the card's text edge.
    needMark: { width: 36, alignItems: 'center' },
    needText: { ...Typography.variant('body'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    needQuiet: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    starter: {
        flexDirection: 'row',
        alignItems: { xs: 'flex-start', md: 'center' },
        gap: { xs: theme.space.s14, md: 18 },
        marginTop: theme.space.s12,
        marginBottom: theme.space.s4,
    },
    starterText: { ...Typography.variant('reading'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    starterQuiet: { ...Typography.variant('reading'), color: theme.colors.text.secondary },
    failure: { ...Typography.variant('body'), color: theme.colors.text.secondary, marginTop: theme.space.s12 },
    // The first button's words stand on the card's text edge.
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s14, marginLeft: -theme.space.s14 },
    grow: { flex: 1 },
}));
