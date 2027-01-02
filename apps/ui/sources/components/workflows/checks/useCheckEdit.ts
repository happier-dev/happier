import * as React from 'react';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1 } from '@happier-dev/channels-protocol/v1';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';

import { useDiscussionWorkflowProject } from '@/components/discussions/useDiscussionWorkflowProject';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { createCheckImproveCompanion, deleteUnusedCheckCompanion, readCheckImproveCompanion, type HomeCheckImprove } from './homeCheckLook';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { NotificationSendTo } from '../triggers/sessionTriggerForm';
import { formatCheckNumber } from './checkFormat';
import { readHomeLookSource, type HomeCheckLook, type HomeCheckLookEdit } from './homeCheckLook';
import type { CheckThen } from './CheckLookInto';
import type { CheckPreviewRead } from './useCheckPreview';
import { readHomeCheckChange, useHomeCheckSave } from './useHomeCheck';
import { AT_ONCE, CHECK_LOOK_STEP_ID, buildCheckMessage, buildHomeCheckWrite, buildViewCheckWrite, defaultCheckSchedule, homeCheckSchedule, isCheckOn, readCheckNumberPath, readCheckGranularity, readCheckSourceUnit, readCheckImproveInvestigation, readHomeCheckImproveSetup, renderCheckMessage, suggestCheckLimit, suggestCheckSide,
    type CheckLookStep, type CheckOwnWorkflow, type CheckSavedResponse, type CheckPeriod, type CheckSide, type CheckSource, type CheckStart, type HomeCheckTelegramDelivery, type ViewCheckInvestigation, type ViewCheckMissing, type ViewCheckRecord, type ViewCheckValue } from './viewCheck';

/** The one further place the Home writes to itself. */
export const HOME_CHANNEL = buildQualifiedPluginContributionKey(HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1);

/** Where a check of the Home sends beyond the phone and the Inbox. */
export const readHomeSendTo = (telegram: HomeCheckTelegramDelivery | undefined): NotificationSendTo[] => telegram ? [{ channelId: HOME_CHANNEL, destination: telegram.destination }] : [];

/** A chosen chat of the Home keeps its name while no computer lists the channels. */
export const withHomeChannel = <T extends Readonly<{ value: string; label: string }>>(options: readonly T[], sendTo: readonly NotificationSendTo[]): readonly (T | Readonly<{ value: string; label: string }>)[] =>
    sendTo.some(({ channelId }) => channelId === HOME_CHANNEL) && !options.some(({ value }) => value === HOME_CHANNEL) ? [...options, { value: HOME_CHANNEL, label: 'Telegram' }] : options;

function readHomeChannelDestination(sendTo: readonly NotificationSendTo[]) {
    return sendTo.find(({ channelId }) => channelId === HOME_CHANNEL)?.destination ?? null;
}

export type WindowCheckRecord = Extract<ViewCheckRecord, { kind: 'window' }>;

const MISSING = { agent: 'viewChecks.needsAgent', experiment: 'viewChecks.needsExperiment', limit: 'viewChecks.needsLimit', machine: 'viewChecks.needsMachine', sender: 'viewChecks.needsSender', schedule: 'viewChecks.needsSchedule', second_limit: 'viewChecks.secondLimitCloser' } as const satisfies Record<Exclude<ViewCheckMissing, 'too_often'> | 'agent' | 'experiment' | 'sender', string>;

export function defaultCheckTexts(name: string, side: CheckSide, limit: number | null) {
    const shown = limit === null ? '…' : formatCheckNumber(limit);
    return { title: limit === null ? name : t('viewChecks.defaultTitle', { name, side, limit: shown }), words: t('viewChecks.messageWords', { side, limit: shown }).replace('….', '…') };
}

/** The number leads the message; the words after it are the person's to change. */
export const checkMessageWith = (words: string, source?: CheckSource | null) =>
    buildCheckMessage(value => t('viewChecks.message', { value, words }), t('viewChecks.value'), readCheckNumberPath(source));

/**
 * What an Agent is asked while nobody wrote it: the number the check read, and to say why without changing anything.
 * For the Home the number is read again when the Agent starts and stands below these words, so they hold none.
 */
export function createCheckLookStep(name: string, home = false, source?: CheckSource | null): CheckLookStep {
    const { document, input } = home ? { document: { text: t('viewChecks.lookPromptHome', { name }), references: [] }, input: [] }
        : buildCheckMessage(value => t('viewChecks.lookPrompt', { name, value }), t('viewChecks.value'), readCheckNumberPath(source));
    return { kind: 'step', id: CHECK_LOOK_STEP_ID, execution: { permissionMode: 'read-only' },
        document: { ...document, references: [...document.references], attachments: [] }, input, result: { kind: 'text' } };
}

/** A check's message as it arrives, with the number it was about; its usual words unless somebody wrote others. */
export function checkMessageOf(own: ViewCheckValue['message'] | null, rule: Readonly<{ side: CheckSide; limit: string }>, value: string): string {
    return renderCheckMessage(own ?? checkMessageWith(t('viewChecks.messageWords', rule)), value);
}

/** Only what somebody wrote: words that just repeat the rule follow it. A message of another shape stays as it is until it is replaced. */
function readOwnTexts(name: string, { side, limit, title, message }: ViewCheckValue) {
    const usual = defaultCheckTexts(name, side, limit);
    const { text } = message.document;
    const lead = checkMessageWith('').document.text;
    const words = text.startsWith(lead) ? text.slice(lead.length) : null;
    return { title: title === usual.title ? null : title, words: words === usual.words ? null : words, kept: words === null ? message : null };
}

/**
 * A check while somebody changes it, and the one save behind it: its window and its own page both use this, so what needs
 * an approval, what is refused and what is written is the same wherever it is changed.
 */
export function useCheckEdit(props: Readonly<{
    artifactId?: string;
    name: string;
    /** Null for a check that isn't saved yet. */
    record: WindowCheckRecord | null;
    lifetime: ServerAccountScopeLifetime | null;
    /** The Home the person addressed; without one the active Home's own list is read again after a write. */
    accountLifetime?: ServerAccountScopeLifetime;
    read: Pick<CheckPreviewRead, 'source' | 'machineId' | 'homeCanLook'>;
    /** The numbers a new check's limit is suggested from. */
    periods: readonly CheckPeriod[] | null;
    /** The side of a new check whose numbers only begin with it, so none can suggest one. */
    startSide?: CheckSide;
    /** What a new check begins with instead, where its number has the same unit. */
    start?: CheckStart;
    /** What looks into a check of the Home, null for none; left out where that can't be shown, and then it stays as it is. */
    homeLook?: HomeCheckLook | null;
    /** What the Home does needs an approval that only the desktop and phone apps can give. */
    canApprove: boolean;
}>) {
    const { artifactId, name, record, lifetime, accountLifetime, read, periods, startSide, homeLook, canApprove } = props;
    const stored = record?.value ?? null;
    const [notifyOnMissingUpdates, setNotifyOnMissingUpdates] = React.useState(stored?.notifyOnMissingUpdates === true);
    const storedLook: ViewCheckInvestigation | undefined = record?.looker === 'computer' ? record.value.investigation
        : homeLook?.savedResponse ? { name, savedResponse: homeLook.savedResponse }
        : homeLook?.ownWorkflow ? { name, ...homeLook.ownWorkflow }
            : homeLook?.step ? { name, step: homeLook.step } : undefined;
    const storedWorkflow = readCheckImproveInvestigation(storedLook);
    const storedOwn = storedLook && 'workflowRef' in storedLook && storedLook.crossingInputs ? storedLook : null;
    const [improvement, setImprovement] = React.useState<HomeCheckImprove | null>(null);
    const [ownWorkflow, setOwnWorkflow] = React.useState<CheckOwnWorkflow | null>(storedOwn);
    const [savedResponse, setSavedResponse] = React.useState<CheckSavedResponse | null>(
        storedLook && 'savedResponse' in storedLook ? storedLook.savedResponse : null);
    // null: nobody chose yet, so a new check begins with what the opening place knows.
    const [chosenThen, setThen] = React.useState<CheckThen | null>(storedOwn || savedResponse ? 'run_own'
        : storedWorkflow || homeLook?.improve ? 'improve' : storedLook ? 'look' : record ? 'tell' : null);
    const configureImprove = React.useCallback((setup: HomeCheckImprove) => {
        setImprovement(setup);
        setThen('improve');
        return true;
    }, []);
    // Who looks decides what the words can hold, so what was written for one isn't used for the other.
    const [written, setWritten] = React.useState<Readonly<{ home: boolean; step: CheckLookStep }> | null>(null);
    const [chosenSide, setSide] = React.useState<CheckSide | undefined>(stored?.side ?? startSide);
    const { source } = read;
    const unit = source ? readCheckSourceUnit(source) : undefined;
    const start = record === null && props.start && (props.start.rule?.unit === undefined || props.start.rule.unit === unit) ? props.start : null;
    const side = React.useMemo(() => chosenSide ?? start?.rule?.side ?? suggestCheckSide(periods ?? []), [chosenSide, start, periods]);
    // undefined: nobody chose a limit yet, so the window suggests one from the numbers.
    const [chosenLimit, setLimit] = React.useState<number | null | undefined>(stored?.limit);
    const suggested = React.useMemo(() => start?.rule?.side === side ? start.rule.limit : periods ? suggestCheckLimit(periods, side) : null, [start, periods, side]);
    const limit = chosenLimit === undefined ? suggested : chosenLimit;
    const texts = React.useMemo(() => defaultCheckTexts(name, side, limit), [name, side, limit]);
    const [own, setOwn] = React.useState<ReturnType<typeof readOwnTexts>>(() => record?.looker === 'computer' ? readOwnTexts(name, record.value) : { title: null, words: null, kept: null });
    const homeRecord = record?.looker === 'home' ? record : null;
    const savedTelegram = homeRecord?.value.telegram;
    const [sendTo, setSendToSelection] = React.useState<readonly NotificationSendTo[]>(() => record?.looker === 'computer' ? record.value.sendTo
        : [...readHomeSendTo(savedTelegram), ...(homeLook?.sendTo ?? [])]);
    const [telegram, setTelegram] = React.useState<HomeCheckTelegramDelivery | undefined>(savedTelegram);
    const homeDestination = readHomeChannelDestination(sendTo);
    const setSendTo = React.useCallback((next: readonly NotificationSendTo[]) => {
        setSendToSelection(next);
        setTelegram(current => current && sameStrictJsonValue(current.destination, readHomeChannelDestination(next), { omitUndefinedObjectMembers: true })
            ? current : undefined);
        setStatus(null);
    }, []);
    const setHomeChannelCredential = React.useCallback((credential: HomeCheckTelegramDelivery['credential']) => {
        if (homeDestination) setTelegram({ destination: homeDestination, credential });
        setStatus(null);
    }, [homeDestination]);
    const [care, setCare] = React.useState(stored?.care ?? AT_ONCE);
    const [chosenWhen, setWhen] = React.useState(stored?.when ?? null);
    const granularity = source ? readCheckGranularity(source) : 'day';
    const defaultWhen = React.useMemo(() => defaultCheckSchedule(granularity), [granularity]);
    // The computer that reads the numbers. A View the Home keeps itself has none.
    const machineId = read.machineId ?? (record?.looker === 'computer' ? record.machineId : null);
    const homeCanLook = read.homeCanLook;
    const [computerInstead, setComputerInstead] = React.useState(false);
    // A saved check stays with who looks for it.
    const home = record ? record.looker === 'home' : homeCanLook && !(computerInstead && machineId !== null);
    // What follows a check of the Home, and what it can't send itself, one computer of the person does. It only works, and never looks instead.
    const [chosenComputer, setChosenComputer] = React.useState<string | null>(null);
    const keptComputer = chosenComputer ?? homeLook?.machineId ?? start?.improve?.project.machineId ?? null;
    const { target: usualPlace } = useDiscussionWorkflowProject(accountLifetime ?? lifetime, home && homeLook !== undefined && keptComputer === null && machineId === null);
    const workMachineId = home ? keptComputer ?? machineId ?? usualPlace?.machineId ?? null : machineId;
    // An Agent needs a computer. The Home only reads a saved View.
    const homeSource = React.useMemo(() => home && source && 'viewRef' in source ? readHomeLookSource(source) : null, [home, source]);
    const improveSetup = React.useMemo(() => readHomeCheckImproveSetup({ name, side, limit, unit }), [name, side, limit, unit]);
    const canLookInto = workMachineId !== null && (home ? homeLook !== undefined && homeSource !== null : source !== null);
    const then: CheckThen = chosenThen ?? (start?.improve && canLookInto ? 'improve' : 'tell');
    const keepsExperiment = then === 'improve';
    const savedImprove = homeLook?.improve ?? (storedWorkflow?.project ? { project: storedWorkflow.project, inputs: storedWorkflow.inputs } : start?.improve);
    const selectedImprove = keepsExperiment ? improvement ?? savedImprove : undefined;
    const readImproveForEdit = async () => {
        const owner = accountLifetime ?? lifetime;
        if (improvement || !selectedImprove || !storedWorkflow || !owner) return selectedImprove;
        return readCheckImproveCompanion(selectedImprove, storedWorkflow.workflowRef, owner);
    };
    const canSendFurther = !home || canLookInto;
    const computerSendTo = React.useMemo(() => home ? sendTo.filter(({ channelId }) =>
        channelId !== HOME_CHANNEL && channelId !== BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID && channelId !== BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID)
        : sendTo, [home, sendTo]);
    const canRunOwn = canLookInto;
    const ownWorkflowProblem = then !== 'run_own' ? null : !canRunOwn ? (home ? 'home_unavailable' : 'computer_view_required')
        : ownWorkflow === null && savedResponse === null ? 'workflow_required' : null;
    const configureOwnWorkflow = (choice: CheckOwnWorkflow) => {
        if (!canRunOwn) return false;
        setStatus(null);
        setOwnWorkflow(choice);
        setSavedResponse(null);
        setThen('run_own');
        return true;
    };
    const storedStep = storedLook && 'step' in storedLook ? storedLook.step : undefined;
    const lookStep = React.useMemo(() => written?.home === home ? written.step : storedStep
        ?? { ...createCheckLookStep(name, home, source), ...(written ? { execution: written.step.execution } : {}) }, [written, home, storedStep, name, source]);
    const onLookStepChange = React.useCallback((step: CheckLookStep) => setWritten({ home, step }), [home]);
    const configureSavedResponse = (choice: CheckSavedResponse) => {
        if (!canRunOwn) return false;
        setStatus(null);
        setOwnWorkflow(null);
        setSavedResponse(choice);
        setThen('run_own');
        return true;
    };
    const storedLookName = storedLook?.name;
    const investigation = React.useMemo<ViewCheckInvestigation | undefined>(() => {
        if (then === 'tell' || !canLookInto) return undefined;
        if (then === 'run_own') return savedResponse ? { name, savedResponse } : ownWorkflow ? { ...ownWorkflow, name } : undefined;
        if (keepsExperiment) return home ? undefined : storedWorkflow;
        return { name: storedLookName ?? name, step: lookStep };
    }, [then, canLookInto, ownWorkflow, savedResponse, keepsExperiment, home, storedWorkflow, storedLookName, name, lookStep]);
    const ownWhen = chosenWhen ?? start?.when ?? defaultWhen;
    const when = React.useMemo(() => home ? homeCheckSchedule(ownWhen) : ownWhen, [home, ownWhen]);
    const [enabled, setEnabled] = React.useState(() => record === null
        || (record.looker === 'home' && record.rearm !== undefined) || isCheckOn(record.set));
    const [status, setStatus] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState<'save' | 'stop' | 'undo' | 'improve' | null>(null);

    const value = React.useMemo<ViewCheckValue>(() => ({ side, limit, title: own.title?.trim() ? own.title : texts.title,
        message: own.kept ?? checkMessageWith(own.words?.trim() ? own.words : texts.words, source), sendTo, when, care,
        notifyOnMissingUpdates, investigation }), [side, limit, own, texts, sendTo, when, care, notifyOnMissingUpdates, investigation, source]);
    const byComputer = React.useMemo(() => source ? buildViewCheckWrite(source, value, machineId) : null, [source, value, machineId]);
    const homeViewRef = source && 'viewRef' in source ? source.viewRef : null;
    const homeChannel = home && homeDestination ? { destination: homeDestination, credential: telegram?.credential ?? null,
        onCredentialChange: setHomeChannelCredential } : null;
    const canBuildHome = home && (homeDestination === null || telegram !== undefined);
    const byHome = React.useMemo(() => canBuildHome && homeViewRef !== null
        ? buildHomeCheckWrite({ ...homeRecord?.value, side, limit, when, care, notifyOnMissingUpdates, telegram }, homeViewRef) : null,
    [canBuildHome, homeViewRef, homeRecord, side, limit, when, care, notifyOnMissingUpdates, telegram]);
    const execution = investigation && 'step' in investigation ? investigation.step.execution : undefined;
    const needsAgent = investigation !== undefined && 'step' in investigation && execution?.agentTarget === undefined && execution?.participant === undefined;
    const ready = home ? byHome : byComputer;
    const needsExperiment = then === 'improve' && !selectedImprove;
    const needsChannelComputer = home && computerSendTo.length > 0 && !canSendFurther;
    const incomplete = needsAgent ? 'agent' : needsExperiment ? 'experiment' : needsChannelComputer ? 'sender' : null;
    const built = ready?.ready && incomplete ? { ready: false, missing: incomplete } as const : ready;
    const { add: addHome, change: changeHome } = useHomeCheckSave(artifactId, lifetime);
    const look = React.useMemo((): HomeCheckLookEdit | undefined => {
        if (!canLookInto || !homeSource || homeLook === undefined || workMachineId === null) return undefined;
        const condition = byHome?.ready && byHome.delivery.kind === 'alert' ? byHome.delivery.condition : undefined;
        const runsOwn = then === 'run_own' && (ownWorkflow || savedResponse);
        const sendTo = computerSendTo.length > 0 ? computerSendTo : undefined;
        const homeThreshold = (runsOwn || sendTo) && condition?.kind === 'threshold'
            ? { direction: condition.direction, threshold: condition.threshold,
                ...(condition.severeThreshold === undefined ? {} : { severeThreshold: condition.severeThreshold }) }
            : undefined;
        return { stored: homeLook, step: investigation && 'step' in investigation ? investigation.step : null,
            name, machineId: workMachineId, source: homeSource, improve: selectedImprove, homeThreshold, sendTo,
            ...(runsOwn && homeThreshold ? { ownWorkflow: ownWorkflow ?? undefined, savedResponse: savedResponse ?? undefined } : {}) };
    }, [canLookInto, homeSource, homeLook, workMachineId, byHome, then, ownWorkflow, savedResponse, investigation, name, selectedImprove, computerSendTo]);
    const changes = homeRecord && byHome?.ready && homeViewRef ? readHomeCheckChange(homeRecord, byHome, enabled, look, homeViewRef) : null;
    // What the Home does is what the person approved, and the old rule counts until they approve the new one.
    const asks = !changes?.needsApproval ? null : !changes.rule || !changes.on || !enabled ? t('viewChecks.approve')
        : homeRecord?.value.limit != null && homeRecord.value.limit !== limit ? t('viewChecks.approveLimit', { limit: formatCheckNumber(homeRecord.value.limit) }) : t('viewChecks.approveRule');
    const locked = homeRecord !== null && !canApprove;
    const missing = built && !built.ready && built.missing !== 'too_often' ? t(MISSING[built.missing]) : null;
    // What was last saved, so that a page showing the check in place knows whether there is something to save.
    const [saved, setSaved] = React.useState(() => ({ side, limit, when, care, notifyOnMissingUpdates, investigation, telegram, sendTo, computer: keptComputer, improvement: null as HomeCheckImprove | null, keepsExperiment }));
    const changed = !sameStrictJsonValue(saved, { side, limit, when, care, notifyOnMissingUpdates, investigation, telegram, sendTo, computer: keptComputer, improvement: keepsExperiment ? improvement : null, keepsExperiment }, { omitUndefinedObjectMembers: true });
    const edit = React.useCallback(<Args extends readonly unknown[]>(set: (...args: Args) => void) => (...args: Args) => { setStatus(null); set(...args); }, []);
    const onSideChange = React.useMemo(() => edit(setSide), [edit]);
    const onCareChange = React.useMemo(() => edit(setCare), [edit]);
    const onWorkComputerChange = React.useMemo(() => edit(setChosenComputer), [edit]);
    const onNoNumberChange = React.useMemo(() => edit(setNotifyOnMissingUpdates), [edit]);
    // What was set up stays while the other choices are looked at.
    const onThenChange = React.useMemo(() => edit(setThen), [edit]);
    const onLimitChange = React.useMemo(() => edit((next: number | null) => { setSide(side); setLimit(next); }), [edit, side]);
    const onSecondLimitChange = React.useMemo(() => edit((secondLimit: number) => setCare(current => ({ ...current, secondLimit }))), [edit]);

    const act = React.useCallback(async (kind: 'save' | 'stop' | 'undo' | 'improve', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setStatus(null);
        try {
            // Saying no to the review is no failure: the check stays as it is.
            if (await run() === false) return false;
            // The App's own list holds the checks of the Home it is on, however the window was given its Account.
            if (!accountLifetime || areServerAccountScopesEqual(accountLifetime.scope, getActiveServerAccountScope())) fireAndForget(sync.refreshAutomations());
            return true;
        } catch (error) {
            setStatus(resolveWorkflowProblemPresentation(error).message || fallback);
            return false;
        } finally {
            setPending(null);
        }
    }, [accountLifetime]);
    /** True once it is saved. */
    const save = React.useCallback(async () => {
        const owner = accountLifetime ?? lifetime;
        const run = ownWorkflowProblem || !built?.ready ? null : byHome?.ready ? () => homeRecord ? changeHome(homeRecord, byHome, enabled, look) : addHome(byHome, name, true, look)
            : home || !byComputer?.ready ? null : async () => {
                let created: string | undefined;
                const previous = storedWorkflow?.workflowRef;
                try {
                    const companion = selectedImprove && owner && (improvement || !previous)
                        ? await createCheckImproveCompanion(selectedImprove, owner) : undefined;
                    created = companion?.definitionId;
                    const workflowRef = created ?? previous;
                    const next = selectedImprove && source && workflowRef ? buildViewCheckWrite(source, {
                        ...value, investigation: { name, workflowRef, project: selectedImprove.project, inputs: companion?.inputs ?? selectedImprove.inputs },
                    }, selectedImprove.project.machineId) : byComputer;
                    if (!next.ready) throw new Error(next.missing);
                    const { write } = next;
                    // A saved name can't follow a later limit, so it is the View's alone.
                    if (!record) await addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: name }) }, { accountLifetime });
                    else {
                        const { enabled: _enabled, ...trigger } = write.trigger;
                        await updateWorkflowTrigger({ automationId: record.set.automationId, triggerId: record.triggerId, expectedRevision: record.set.revision,
                            patch: { target: write.target, project: write.project, trigger, enabled, executionTarget: write.executionTarget,
                                inputs: write.inputs } }, { accountLifetime });
                    }
                    if (previous && (!keepsExperiment || created) && owner) {
                        await deleteUnusedCheckCompanion(previous, owner);
                    }
                } catch (error) {
                    if (created && owner) await deleteUnusedCheckCompanion(created, owner);
                    throw error;
                }
            };
        if (!run || !await act('save', run, t('viewChecks.saveFailed'))) return false;
        setSaved({ side, limit, when, care, notifyOnMissingUpdates, investigation, telegram, sendTo, computer: keptComputer, improvement: keepsExperiment ? improvement : null, keepsExperiment });
        return true;
    }, [ownWorkflowProblem, home, byHome, byComputer, built, homeRecord, addHome, changeHome, look, act, record, name, enabled, accountLifetime, lifetime,
        side, limit, when, care, notifyOnMissingUpdates, investigation, telegram, sendTo, keptComputer, improvement, keepsExperiment, storedWorkflow, selectedImprove, source, value]);
    return { side, limit, texts, own, setOwn, sendTo, setSendTo, canSendFurther, computerSendTo, homeChannel, care, when, home, homeCanLook, computerInstead, setComputerInstead, machineId, workMachineId, onWorkComputerChange, enabled, setEnabled,
        value, byComputer, built, asks, locked, missing, changed, status, pending, act, save, onSideChange, onCareChange, onLimitChange, onSecondLimitChange,
        notifyOnMissingUpdates, onNoNumberChange, canLookInto, onThenChange, onLookStepChange, improveSetup, readImproveForEdit, configureImprove, then, selectedImprove: selectedImprove ?? null,
        canRunOwn, ownWorkflow, configureOwnWorkflow, ownWorkflowProblem, savedResponse, configureSavedResponse,
        // The Home keeps its clock times in UTC, but the person's own zone stays theirs.
        onWhenChange: (next: typeof when) => setWhen(home ? { ...next, timezone: ownWhen.timezone } : next) };
}
