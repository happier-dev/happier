import { t } from '@/text';

import type { BotFinishSetupItem } from './BotTemplateFinishSetup';
import { automationWords } from './BotTemplatePreview';

/**
 * What the screens ask for or keep for later. An Automation that waits for its source isn't one of them: nothing says
 * when it is set up, and the Bot's Triggers already list it.
 */
export type BotSetupStep = Exclude<BotFinishSetupItem, { kind: 'request' | 'approval' | 'sourceAutomation' }>;

export const isBotSetupStep = (item: BotFinishSetupItem): item is BotSetupStep =>
    item.kind !== 'request' && item.kind !== 'approval' && item.kind !== 'sourceAutomation';

export const setupStepKey = (step: BotSetupStep) => `${step.kind}:${step.key}`;

export const nameSetupStep = (step: BotSetupStep) => step.kind === 'starterAutomation' ? automationWords(step.need).title : step.need.name;

/** What the card asks. A product is asked for by its name; "Messaging channel" or "Your package manager" describes one, so it leads. */
export function askForSetupStep(step: BotSetupStep): string {
    const name = nameSetupStep(step);
    if (step.kind === 'starterAutomation') return t('botTemplates.setupTurnOnNamed', { name });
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
