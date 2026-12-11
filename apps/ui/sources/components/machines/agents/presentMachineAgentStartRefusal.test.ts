import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { Modal } from '@/modal';
import { presentMachineAgentStartRefusal } from './presentMachineAgentStartRefusal';

beforeEach(() => vi.clearAllMocks());

describe('presentMachineAgentStartRefusal', () => {
    const names = { agentTitle: 'Claude', machineName: 'Guest' };

    it('stays informational when the person cannot open the Machine, and leaves any other code to the caller', () => {
        const openSetup = vi.fn();
        expect(presentMachineAgentStartRefusal({ code: 'agent_signed_out', ...names, setupTarget: null, openSetup })).toBe(true);
        const buttons = vi.mocked(Modal.alert).mock.calls[0]?.[2] ?? [];
        expect(buttons.some(button => typeof button.onPress === 'function')).toBe(false);
        expect(presentMachineAgentStartRefusal({ code: 'not_authenticated', ...names, setupTarget: null, openSetup })).toBe(false);
        expect(Modal.alert).toHaveBeenCalledTimes(1);
    });
});
