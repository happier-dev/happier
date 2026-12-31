import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/bindings/publishField';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { QuestionCard, QuestionLine, QuestionLineLead, QuestionStandsAlone } from '@/components/tools/renderers/workflow/QuestionCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { describeRepeatEdition } from '@/components/workflows/repeat/repeatDates';
import { parseCalendarSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { BotTemplateFinishSetup, type BotFinishSetupState } from './BotTemplateFinishSetup';
import { isBotSetupStep, isDeferredSetupItem, nameSetupStep, setupStepAction, setupStepKey, type BotSetupStep } from './botSetupStepWords';
import { ClockFace } from './BotTemplatePictures';
import { automationWords } from './BotTemplatePreview';
import { SetupNeedMark } from './SetupNeedMark';

type Address = Readonly<{ sessionId: string; serverId: string | null }>;
type Starter = Extract<BotSetupStep, { kind: 'starterAutomation' }>;
type Connection = Exclude<BotSetupStep, Starter>;

/** Only its owner sets a Bot up. */
const readOwnedBotMetadata = (session: Session | null) =>
    session && readSessionBotV1(session.metadata?.bot)?.kind === 'bot' && isSessionAccessOwner(session.access, session.accessLevel)
        ? readSessionOwnerMetadataView(session) : null;

/**
 * What a new Bot still needs, asked for one thing at a time at the end of its conversation (lab agents-at-work-1227,
 * story 5). What was put off stays as one line; the list of it is on the Bot's page (`BotForLaterSection`).
 */
export const BotSetupInConversation = React.memo(function BotSetupInConversation({ sessionId, serverId }: Address) {
    const presented = useLayoutPresentationActive();
    const metadata = useSessionSelector(sessionId, serverId, readOwnedBotMetadata);
    // Only a Bot that began from a template has something to set up.
    const fromTemplate = React.useMemo(() => metadata ? Boolean(readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance')) : false, [metadata]);
    const working = useSessionSelector(sessionId, serverId, session => hasProjectedActiveTurnV1(session?.latestTurnStatus));
    // What was asked in this visit: its card stays while the Bot works again, and it folds to a line once it is done.
    const [asked, setAsked] = React.useState<readonly string[]>([]);
    const onAsked = React.useCallback((key: string) => setAsked(before => before.includes(key) ? before : [...before, key]), []);
    if (!presented || !serverId || !fromTemplate || (working && asked.length === 0)) return null;
    return <BotSetup sessionId={sessionId} serverId={serverId} working={working} asked={asked} onAsked={onAsked} />;
});

type BotSetupProps = Readonly<{ sessionId: string; serverId: string; working: boolean; asked: readonly string[]; onAsked: (key: string) => void }>;

function BotSetup(props: BotSetupProps) {
    const session = useSessionViewShellSession(props.sessionId, props.serverId);
    return session ? <BotTemplateFinishSetup session={session} serverId={props.serverId} renderSetup={state => <BotSetupView {...props} state={state} />} /> : null;
}

function BotSetupView({ state, working, asked, onAsked, sessionId, serverId }: BotSetupProps & Readonly<{ state: BotFinishSetupState }>) {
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
                    <QuestionLine testID="bot-setup-later-all" icon="clock"
                        action={{ testID: 'bot-setup-see-them', label: t('botTemplates.setupSeeThem'), onPress: seeThem }}>
                        {t('botTemplates.setupThingsForLater', { count: laterCount })}
                    </QuestionLine>
                ) : later.map(step => (
                    <QuestionLine key={setupStepKey(step)} testID={`bot-setup-later:${setupStepKey(step)}`} icon="clock"
                        action={mayAsk(step) ? { testID: `bot-setup-take-up:${setupStepKey(step)}`, label: t('tools.askUserQuestion.doItNow'),
                            onPress: () => setTakenUp(setupStepKey(step)) } : undefined}>
                        {`${t('tools.askUserQuestion.forLater')}: ${nameSetupStep(step)}`}
                    </QuestionLine>
                ))}
                {card ? <SetupCard key={cardKey} step={card} onPutBack={() => setTakenUp(null)} /> : null}
            </View>
        </View>
    );
}

/** What was done here, folded to one line in the card's place. */
function DoneLine({ step }: Readonly<{ step: BotSetupStep }>) {
    const testID = `bot-setup-done:${setupStepKey(step)}`;
    if (step.kind === 'starterAutomation') {
        return (
            <QuestionLine testID={testID} icon="clock"
                action={step.open ? { testID: `bot-setup-open:${setupStepKey(step)}`, label: t('common.open'), onPress: step.open } : undefined}>
                {`${nameSetupStep(step)}: `}
                <QuestionLineLead>{firstTime(step) ?? t('common.on')}</QuestionLineLead>
            </QuestionLine>
        );
    }
    const name = nameSetupStep(step);
    const [before = '', after = ''] = t('botTemplates.setupCanUseNow', { name }).split(name);
    return <QuestionLine testID={testID} icon="check">{before}<QuestionLineLead>{name}</QuestionLineLead>{after}</QuestionLine>;
}

const firstDate = (step: Starter) => typeof step.nextRunAt === 'number'
    ? describeRepeatEdition(step.nextRunAt, step.schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, false).fullDate : null;
const firstTime = (step: Starter) => {
    const date = firstDate(step);
    return date ? t('botTemplates.setupFirstTime', { date }) : null;
};

function SetupCard({ step, onPutBack }: Readonly<{ step: BotSetupStep; onPutBack: () => void }>) {
    const [busy, setBusy] = React.useState<'later' | 'on' | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const turnOn = step.kind === 'starterAutomation' ? step.turnOn : undefined;
    const run = (kind: 'later' | 'on', act: () => Promise<string | null>) => {
        setBusy(kind);
        setFailure(null);
        void act().then(setFailure, () => setFailure(t('inbox.work.history.didNotGetThrough'))).finally(() => setBusy(null));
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
                    {step.kind === 'starterAutomation' ? <StarterBody step={step} /> : <ConnectionBody step={step} />}
                    {failure ? <Text testID="bot-setup-failure" accessibilityLiveRegion="polite" style={styles.failure}>{failure}</Text> : null}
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
            <Heading>{t('botTemplates.setupCanUse', { name: step.need.name })}</Heading>
            <Text style={styles.body}>{step.need.purpose}</Text>
            {step.need.skipConsequence ? (
                <View style={styles.without}>
                    <SetupNeedMark kind={step.kind} serviceId={step.kind === 'account' ? step.need.serviceId : undefined} size="column" />
                    <Text style={styles.withoutText}>{step.need.skipConsequence}</Text>
                </View>
            ) : null}
        </>
    );
}

/** What it would do on its own, with its hour as a clock: nothing runs until the person turns it on. */
function StarterBody({ step }: Readonly<{ step: Starter }>) {
    const { theme } = useUnistyles();
    const clockPx = useDeviceType() === 'phone' ? 56 : 72;
    const words = automationWords(step.need, step.schedule);
    const calendar = step.schedule?.kind === 'cron' && step.schedule.scheduleExpr ? parseCalendarSchedule(step.schedule.scheduleExpr) : null;
    const time = calendar && calendar.repeat !== 'hourly' ? calendar.times[0] : undefined;
    const date = firstDate(step);
    return (
        <>
            <Heading>{words.title}</Heading>
            <View style={styles.starter}>
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                    {time ? <ClockFace time={time} size={clockPx} /> : <Icon name={step.schedule ? 'clock' : 'lightning'} size={clockPx / 2} color={theme.colors.text.primary} />}
                </View>
                <Text style={styles.starterText}>
                    {words.when ? `${words.when}\n` : null}
                    <Text style={styles.starterQuiet}>
                        {date ? t('botTemplates.setupFirstTimeOff', { date }) : t('botTemplates.setupOffUntilOn')}
                    </Text>
                </Text>
            </View>
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    frame: { alignItems: 'center', width: '100%', paddingHorizontal: theme.space.s16 },
    column: { width: '100%', paddingVertical: theme.space.s8, gap: theme.space.s8 },
    card: { paddingBottom: { xs: theme.space.s12, md: theme.space.s14 } },
    heading: { ...Typography.variant('heading', 'semiBold'), color: theme.colors.text.primary, marginBottom: theme.space.s4 },
    body: { ...Typography.variant('body'), color: theme.colors.text.primary },
    without: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, marginTop: theme.space.s12 },
    withoutText: { ...Typography.variant('body'), color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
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
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s14, marginLeft: -theme.space.s8 },
    grow: { flex: 1 },
}));
