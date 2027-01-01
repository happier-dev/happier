import { describeRepeatEdition } from '@/components/workflows/repeat/repeatDates';
import { formatCronSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { parseCalendarSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { t } from '@/text';

import type { BotFinishSetupItem } from './BotTemplateFinishSetup';
import { automationWords } from './BotTemplatePreview';

/**
 * What the screens ask for or keep for later. An Automation that waits for its source isn't one of them: nothing says
 * when it is set up, and the Bot's Triggers already list it.
 */
export type BotSetupStep = Exclude<BotFinishSetupItem, { kind: 'request' | 'approval' | 'sourceAutomation' }>;

type StarterStep = Extract<BotSetupStep, { kind: 'starterAutomation' }>;

export const isBotSetupStep = (item: BotFinishSetupItem): item is BotSetupStep =>
    item.kind !== 'request' && item.kind !== 'approval' && item.kind !== 'sourceAutomation';

export const setupStepKey = (step: BotSetupStep) => `${step.kind}:${step.key}`;

export const nameSetupStep = (step: BotSetupStep) => step.kind === 'starterAutomation' ? automationWords(step.need).title : step.need.name;

/** The everyday templates' Automations, which the App can say in the person's language; the key is the template's and its Automation's. */
const EVERYDAY = {
    'customer-help': { ask: 'botTemplates.setupStarter.customerHelp.ask', does: 'botTemplates.setupStarter.customerHelp.does' },
    'morning-summary': { ask: 'botTemplates.setupStarter.morningSummary.ask', does: 'botTemplates.setupStarter.morningSummary.does' },
    'shop-watch': { ask: 'botTemplates.setupStarter.shopWatch.ask', does: 'botTemplates.setupStarter.shopWatch.does' },
    notes: { ask: 'botTemplates.setupStarter.notes.ask', does: 'botTemplates.setupStarter.notes.does' },
} as const;
const everydayWords = (step: StarterStep) => step.templateId === step.need.key && Object.hasOwn(EVERYDAY, step.need.key)
    ? EVERYDAY[step.need.key as keyof typeof EVERYDAY] : undefined;

/** Its moment inside a question: "every morning at 8", "every Friday at 4:00 PM". */
function starterMoment({ schedule }: StarterStep): string | null {
    const expression = schedule?.kind === 'cron' ? schedule.scheduleExpr : null;
    if (!expression) return null;
    const calendar = parseCalendarSchedule(expression);
    const [time, ...more] = calendar?.repeat === 'daily' ? calendar.times : [];
    if (time && more.length === 0 && time.minute === 0 && time.hour >= 5 && time.hour < 12) return t('botTemplates.setupStarter.everyMorning', { hour: time.hour });
    const sentence = formatCronSentence(expression);
    return sentence && sentence.charAt(0).toLocaleLowerCase() + sentence.slice(1);
}

/** The day it would run first, as the words "First time …" take it. */
export function starterFirstDate(step: StarterStep): string | null {
    if (typeof step.nextRunAt !== 'number') return null;
    const { schedule } = step;
    const timezone = (schedule && schedule.kind !== 'once' ? schedule.timezone : null) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const dateOf = (at: number) => describeRepeatEdition(at, timezone, false).fullDate;
    const date = dateOf(step.nextRunAt);
    return date === dateOf(Date.now() + 86_400_000) ? t('botTemplates.setupStarter.tomorrow', { date }) : date;
}

function askForStarter(step: StarterStep): string {
    const when = starterMoment(step);
    return when ? t(everydayWords(step)?.ask ?? 'botTemplates.setupStarter.own', { when }) : t('botTemplates.setupTurnOnNamed', { name: nameSetupStep(step) });
}

/** What it does then and where that is found; an Automation the App has no words for is named. */
export function describeStarter(step: StarterStep): string {
    const everyday = everydayWords(step);
    if (everyday) return t(everyday.does);
    return step.need.kind === 'memoryUpkeep' ? t('botTemplates.upkeepTidies') : nameSetupStep(step);
}

/** What the card asks. A product is asked for by its name; "Messaging channel" or "Your package manager" describes one, so it leads. */
export function askForSetupStep(step: BotSetupStep): string {
    if (step.kind === 'starterAutomation') return askForStarter(step);
    const name = nameSetupStep(step);
    return t(step.kind === 'software' || step.kind === 'channel' ? 'botTemplates.setupCanUseDescribed' : 'botTemplates.setupCanUse', { name });
}

/** What the person can do about it. */
export function setupStepAction(step: BotSetupStep, place: 'card' | 'list'): string {
    if (step.kind === 'starterAutomation') return t('common.open');
    const install = step.kind === 'software';
    // Several kinds to choose from have no one name to connect.
    const described = step.kind === 'channel' && step.need.providerKinds.length > 1;
    if (place === 'list' || described) return t(install ? 'common.install' : 'settingsAccount.connect');
    return t(install ? 'botTemplates.setupInstall' : 'botTemplates.setupConnect', { name: step.need.name });
}

/** A step or a question the person said Later to. */
export const isDeferredSetupItem = (item: BotFinishSetupItem) =>
    item.kind === 'request' ? item.request.deferred === true : isBotSetupStep(item) && item.deferred === true;
