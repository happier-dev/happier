import { describe, expect, it } from 'vitest';
import { listBundledBotTemplates, readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';

import { askForSetupStep, describeStarter, starterFirstDate, type BotSetupStep } from './botSetupStepWords';

type Starter = Extract<BotSetupStep, { kind: 'starterAutomation' }>;

function starterOf(contributionId: string, everyday = true): Starter {
    const { source } = listBundledBotTemplates().find(entry => entry.source.contributionId === contributionId)!;
    const need = readBundledBotTemplate(source)!.release.content.pausedWorkflows!.find(workflow => workflow.kind === 'inline')!;
    if (need.kind !== 'inline' || need.trigger.kind !== 'schedule') throw new Error('Expected a scheduled starter');
    return { kind: 'starterAutomation', key: need.key, need, status: 'open', schedule: need.trigger.schedule, ...(everyday ? { templateId: contributionId } : {}) };
}

describe('what a new Bot asks about its first Automation', () => {
    it.each(['customer-help', 'morning-summary', 'shop-watch'])('asks %s for its moment, as a person would', id => {
        expect(askForSetupStep(starterOf(id))).toMatch(/every morning at 8\?$/);
        expect(describeStarter(starterOf(id))).not.toContain(starterOf(id).need.key);
    });

    it('says any other moment in the schedule words, and names an Automation it has no words for', () => {
        expect(askForSetupStep(starterOf('notes'))).toMatch(/^Tidy up every Friday at 4:00\sPM\?$/);
        expect(askForSetupStep(starterOf('dependency-gardener'))).toMatch(/^Do this every Monday at 9:00\sAM\?$/);
        expect(describeStarter(starterOf('dependency-gardener'))).toBe('Check dependencies');
        // Somebody's own template may keep the bundled key while its work differs.
        expect(askForSetupStep(starterOf('customer-help', false))).toBe('Do this every morning at 8?');
        expect(describeStarter(starterOf('customer-help', false))).toBe('Writes the answers, you send them');
    });

    it('says tomorrow for tomorrow and only the date for a later day', () => {
        const first = (days: number) => starterFirstDate({ ...starterOf('notes'), nextRunAt: Date.now() + days * 86_400_000 });
        expect(first(1)).toMatch(/^tomorrow, /);
        expect(first(4)).not.toMatch(/tomorrow/);
    });

    it('still asks by name when nothing can say its schedule', () => {
        const starter = starterOf('customer-help', false);
        expect(askForSetupStep({ ...starter, schedule: { kind: 'cron', scheduleExpr: '*/7 3-5 * 2 1', timezone: 'UTC' } } as Starter)).toContain('Writes the answers, you send them');
    });
});
