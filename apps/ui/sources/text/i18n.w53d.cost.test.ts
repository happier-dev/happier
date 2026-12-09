import { describe, expect, it, vi } from 'vitest';
import { en } from './translations/en';
import { getTranslationValue, hasTranslation, t, tLoose } from './i18n';

describe('W53-D text/i18n lookup cost contract', () => {
    it('4A: resolves static, plugin, and parametric translations with 0 String.prototype.split calls and full parity', () => {
        // Prime one-time device locale resolution before measuring t() lookups.
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
        const splitSpy = vi.spyOn(String.prototype, 'split');
        let lastStatic = '';
        let lastPlugin = '';
        let lastParam = '';
        try {
            for (let i = 0; i < 1_000; i += 1) {
                lastStatic = t('tabs.inbox');
                lastPlugin = t('plugins.inspector.title');
            }
            for (let i = 0; i < 500; i += 1) {
                lastParam = t('reviewWalkthrough.enginesFinished', { count: 2 });
            }
        } finally {
            // capture before restore
        }
        const splitCalls = splitSpy.mock.calls.length;
        splitSpy.mockRestore();

        console.info(`W53D_4A_METRICS splitCalls=${splitCalls}`);
        // Before fix: t(static) walks twice (2,000 splits), t(plugin) walks host twice x 2 (4,000 splits),
        // t(param) splits once (500 splits) -> 6,500+ String.prototype.split calls!
        expect(splitCalls).toBe(0);

        // Full behavior parity checks
        expect(lastStatic).toBe(en.tabs.inbox);
        expect(lastPlugin).toBe('Plugin Inspector');
        expect(lastParam).toBe('engines finished');
        expect(t('reviewWalkthrough.enginesFinished', { count: 1 })).toBe('engine finished');
        expect(t('machineAttention.phrases.memoryCritical', { machine: t('machine.thisMachineInSentence') }))
            .toBe('This machine is short on memory');
        expect(hasTranslation('tabs.inbox')).toBe(true);
        expect(hasTranslation('plugins.inspector.title')).toBe(true);
        expect(hasTranslation('not.a.real.key')).toBe(false);
        expect(tLoose('not.a.real.key')).toBe('not.a.real.key');
        expect(getTranslationValue('tabs.inbox', 'en')).toBe(en.tabs.inbox);
    });
});
