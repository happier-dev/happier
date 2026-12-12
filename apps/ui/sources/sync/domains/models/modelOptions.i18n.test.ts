import { describe, expect, it, vi } from 'vitest';
import { getModelOptionsForAgentType } from './modelOptions';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => `tx:${key}`,
    });
});

describe('modelOptions i18n', () => {
    it('uses translation lookup for default option labels', () => {
        const options = getModelOptionsForAgentType('gemini');
        const defaultOption = options.find((opt) => opt.value === 'default');

        expect(defaultOption?.label).toBe('tx:agentInput.model.useCliSettings');
    });
});
