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

/** What the person can do about it. */
export function setupStepAction(step: BotSetupStep, place: 'card' | 'list'): string {
    if (step.kind === 'starterAutomation') return t('common.open');
    const install = step.kind === 'software';
    if (place === 'list') return t(install ? 'common.install' : 'settingsAccount.connect');
    return t(install ? 'botTemplates.setupInstall' : 'botTemplates.setupConnect', { name: step.need.name });
}

/** A step or a question the person said Later to. */
export const isDeferredSetupItem = (item: BotFinishSetupItem) =>
    item.kind === 'request' ? item.request.deferred === true : isBotSetupStep(item) && item.deferred === true;
