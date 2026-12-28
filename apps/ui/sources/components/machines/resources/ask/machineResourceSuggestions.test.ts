import { describe, expect, it } from 'vitest';

import { WEEKLY_STORAGE_REVIEW_PROMPT } from '@/components/automations/storage/weeklyStorageReviewTemplate';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { deriveMachineResourceSuggestions, type MachineResourceSuggestionFacts } from './machineResourceSuggestions';

const machine = { serverId: 'home-1', machineId: 'machine-1', name: 'Studio', directory: '/Users/studio' };
const calm: MachineResourceSuggestionFacts = { machine, online: true, memoryPressure: 'calm', calm: true };

const retained: Pick<MachineResourceSuggestionFacts, 'lastReport' | 'lastStorageReportAt' | 'happierStorageBytes'> = {
    lastReport: { sampledAt: 2, cpu: { busyPct: 20, tone: 'calm', series: [] },
        memory: { availableBytes: null, totalBytes: null, tone: 'calm', pressure: 'not_reported', series: [] },
        disk: { volumeId: null, volumeLabel: null, availableBytes: null, totalBytes: null, tone: 'calm', series: [] } },
    lastStorageReportAt: 1, happierStorageBytes: 0,
};

describe('machine resource suggestions', () => {
    it('uses current pressure, disk severity and left-behind facts for the three slots', () => {
        const suggestions = deriveMachineResourceSuggestions({ ...calm, calm: false, memoryPressure: 'critical',
            disk: { availableBytes: 0, totalBytes: 100_000_000_000, tone: 'crit' }, leftBehindCount: 7,
            guardOn: false, happierStorageBytes: 10_000_000_000, automationsEnabled: true });
        expect(suggestions.map((suggestion) => suggestion.kind)).toEqual(['memory', 'disk', 'leftBehind']);
        expect(suggestions.every((suggestion) => suggestion.machine === machine)).toBe(true);
        expect(suggestions.every((suggestion) => suggestion.fill.placement?.machineId === machine.machineId)).toBe(true);
        expect(suggestions[1]!.reason).toContain('0');
        expect(suggestions[2]!.reason).toContain('7');
    });

    it('gives the compact chips short titles without the machine, and still asks about the machine by name', () => {
        const facts = { ...calm, calm: false, memoryPressure: 'critical' as const, leftBehindCount: 2, guardOn: false };
        const full = deriveMachineResourceSuggestions(facts);
        const compact = deriveMachineResourceSuggestions({ ...facts, compact: true });
        expect(compact.map((suggestion) => suggestion.kind)).toEqual(full.map((suggestion) => suggestion.kind));
        expect(compact.map((suggestion) => suggestion.title)).toEqual([
            t('machineResources.askSuggestions.short.memory'),
            t('machineResources.askSuggestions.short.leftBehind'),
            t('machineResources.askSuggestions.short.guard'),
        ]);
        expect(compact.every((suggestion) => !suggestion.title.includes(machine.name))).toBe(true);
        expect(compact.map((suggestion) => suggestion.fill)).toEqual(full.map((suggestion) => suggestion.fill));
        expect(compact.every((suggestion) => suggestion.fill.text.includes(machine.name))).toBe(true);
    });

    // C89 visual acceptance P2: on the Machine's own page the tiles say "this machine"; the prompt each fills still
    // names the Machine, so the agent (or another Machine's draft, offline) knows which one is meant.
    it('says "this machine" in every tile on its own page and names the machine only in the prompt it fills', () => {
        const here = t('machine.thisMachineInSentence');
        const online = deriveMachineResourceSuggestions({ ...calm, calm: false, memoryPressure: 'critical', leftBehindCount: 2, guardOn: false });
        const setup = deriveMachineResourceSuggestions({ ...calm, subject: 'setup' });
        const offline = deriveMachineResourceSuggestions({ ...calm, online: false, ...retained });
        for (const suggestion of [...online, ...setup, ...offline]) {
            expect(suggestion.title.includes(machine.name)).toBe(false);
            expect(suggestion.fill.text).toContain(machine.name);
        }
        expect(online[0]!.title).toBe(t('machineResources.askSuggestions.prompts.memory', { machine: here }));
        expect(online[0]!.fill.text).toBe(t('machineResources.askSuggestions.prompts.memory', { machine: machine.name }));
    });

    it.each([['de', 'dieser Rechner'], ['pl', 'tej maszynie'], ['pt', 'esta máquina'], ['ru', 'этой машины']] as const)(
        'says "this machine" in %s too, where the noun has to agree with the sentence', async (language, words) => {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            try {
                const [memory] = deriveMachineResourceSuggestions({ ...calm, calm: false, memoryPressure: 'critical' });
                expect(memory!.title).toContain(words);
                expect(memory!.title).not.toContain(t('machine.thisMachineInSentence'));
                expect(memory!.fill.text).toContain(machine.name);
            } finally { setPreferredLanguageFromSettings('en'); }
        });

    it('uses owner severity rather than inventing a low-disk threshold, and keeps unknowns unknown', () => {
        const suggestions = deriveMachineResourceSuggestions({ machine, online: true,
            memoryPressure: 'not_reported', disk: { availableBytes: 0, totalBytes: 100, tone: 'calm' } });
        expect(suggestions.map((suggestion) => suggestion.kind)).toEqual(['overview', 'storage', 'processes']);
        expect(suggestions.every((suggestion) => suggestion.reason.includes('calm'))).toBe(false);
        expect(deriveMachineResourceSuggestions({ ...calm, disk: { availableBytes: 90, totalBytes: 100, tone: 'warn' } })[0]!.kind).toBe('disk');
    });

    it('offers Guard and Happier’s measured share with a weekly Automation intent only when supported', () => {
        const facts = { ...calm, guardOn: false, happierStorageBytes: 12_000_000_000, automationsEnabled: true };
        const suggestions = deriveMachineResourceSuggestions(facts);
        expect(suggestions.map((suggestion) => suggestion.kind)).toEqual(['guard', 'storage', 'weeklyReview']);
        expect(suggestions[1]!.reason).toContain('12');
        expect(suggestions[2]).toMatchObject({ intent: 'automation', fill: { text: WEEKLY_STORAGE_REVIEW_PROMPT, placement: null } });
        expect(deriveMachineResourceSuggestions({ ...facts, automationsEnabled: false }).some((suggestion) => suggestion.intent === 'automation')).toBe(false);
    });

    it('offers three last-report prompts offline without targeting the unreachable machine', () => {
        const suggestions = deriveMachineResourceSuggestions({ ...calm, online: false,
            ...retained, canOfferOfflineAlert: true,
            memoryPressure: 'critical', leftBehindCount: 3, guardOn: false, automationsEnabled: true });
        expect(suggestions.map((suggestion) => suggestion.kind)).toEqual(['lastReport', 'lastStorageReport', 'notifyWhenBack']);
        expect(suggestions.every((suggestion) => suggestion.fill.placement === null && !suggestion.intent)).toBe(true);
        expect(suggestions.every((suggestion) => suggestion.fill.text.includes(machine.name))).toBe(true);
        expect(suggestions.find(suggestion => suggestion.kind === 'notifyWhenBack')!.fill.text)
            .toContain(t('machineResources.askSuggestions.prompts.notifyWhenBackConsent', { machine: machine.name }));
        // The block says once that the machine is offline; its tiles do not repeat that cause three times.
        expect(suggestions.map((suggestion) => suggestion.reason)).toEqual(['', '', '']);
    });

    it('keeps retained reports but offers no back-online notification for an unreachable Home path', () => {
        expect(deriveMachineResourceSuggestions({ ...calm, online: false, ...retained }).map(entry => entry.kind))
            .toEqual(['lastReport', 'lastStorageReport']);
    });

    it('asks to be told when an asleep machine wakes, not when it is back', () => {
        const [notify] = deriveMachineResourceSuggestions({ ...calm, online: false, asleep: true, canOfferOfflineAlert: true });
        expect(notify.kind).toBe('notifyWhenBack');
        expect(notify.title).toBe(t('machineResources.askSuggestions.prompts.notifyWhenWakes'));
        // The prompt still names the machine for the agent, through its consent sentence.
        expect(notify.fill.text).toContain(t('machineResources.askSuggestions.prompts.notifyWhenBackConsent', { machine: machine.name }));
    });

    it('keeps suggestion identity machine-qualified and fills only text and placement', () => {
        const first = deriveMachineResourceSuggestions(calm);
        expect(deriveMachineResourceSuggestions({ ...calm, machine: { ...machine } }, first)).toBe(first);
        const second = deriveMachineResourceSuggestions({ ...calm, machine: { ...machine, serverId: 'other-home' } });
        expect(first.map((suggestion) => suggestion.id)).not.toEqual(second.map((suggestion) => suggestion.id));
        expect(first.every((suggestion) => Object.keys(suggestion.fill).sort().join(',') === 'placement,text')).toBe(true);
        for (const patch of [{ serverId: 'other-home' }, { machineId: 'other-machine' }, { name: 'Laptop' }, { directory: '/other' }]) {
            const facts = { ...calm, machine: { ...machine, ...patch } };
            const current = deriveMachineResourceSuggestions(facts);
            expect(deriveMachineResourceSuggestions(facts, first)).toEqual(current);
            expect(deriveMachineResourceSuggestions(facts, first)).not.toBe(first);
        }
        expect(deriveMachineResourceSuggestions({ ...calm, online: false }, first).every(suggestion => suggestion.fill.placement === null)).toBe(true);
    });

    it('offers no last-report prompt offline until that report has actually been observed', () => {
        expect(deriveMachineResourceSuggestions({ ...calm, online: false, canOfferOfflineAlert: true })
            .map(suggestion => suggestion.kind)).toEqual(['notifyWhenBack']);
    });

    it('asks about the tab’s own subject on Setup and Security, never about resources there', () => {
        const pressed = { ...calm, calm: false, memoryPressure: 'critical' as const, guardOn: false, happierStorageBytes: 10_000_000_000 };
        const setup = deriveMachineResourceSuggestions({ ...pressed, subject: 'setup' });
        expect(setup.map(suggestion => suggestion.kind)).toEqual(['setupDocker', 'setupReview', 'setupHarden']);
        const security = deriveMachineResourceSuggestions({ ...pressed, subject: 'security' });
        expect(security.map(suggestion => suggestion.kind)).toEqual(['securityAccess', 'securityNetwork', 'securityUpdates']);
        expect([...setup, ...security].every(suggestion => suggestion.fill.placement?.machineId === machine.machineId)).toBe(true);
        // Resource tabs keep resource prompts.
        expect(deriveMachineResourceSuggestions({ ...pressed, subject: 'resources' })[0]!.kind).toBe('memory');
    });
});
