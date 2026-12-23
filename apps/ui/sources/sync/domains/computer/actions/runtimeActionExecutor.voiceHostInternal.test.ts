import { describe, expect, it, vi } from 'vitest';
import { createComputerRuntimeActionExecutor } from './runtimeActionExecutor';

describe('createComputerRuntimeActionExecutor hostInternal voice selection read', () => {
    it('crosses the Machine RPC boundary on the ui surface for hostInternal computer.target.get from voice', async () => {
        const executeAgentAction = vi.fn(async () => ({ ok: true, selected: null }));
        const execute = createComputerRuntimeActionExecutor({
            executeAgentAction,
            fallback: vi.fn(async () => ({ ok: false })),
        });

        await execute({
            actionId: 'computer.target.get',
            input: { machineId: 'machine-1' },
            context: { surface: 'voice', authority: 'account_automation', serverId: 'home-1' },
            hostInternal: true,
        });

        expect(executeAgentAction).toHaveBeenCalledTimes(1);
        expect(executeAgentAction).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'computer.target.get',
            hostInternal: true,
            context: expect.objectContaining({
                surface: 'ui',
                authority: 'account_automation',
                externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            }),
        }));
    });

    it('keeps an Agent as the origin of its own computer.target.get read', async () => {
        const executeAgentAction = vi.fn(async () => ({ ok: true, selected: null }));
        const execute = createComputerRuntimeActionExecutor({ executeAgentAction, fallback: vi.fn(async () => ({ ok: false })) });
        await execute({ actionId: 'computer.target.get', input: { machineId: 'machine-1' }, hostInternal: true,
            context: { surface: 'agent', authority: 'account_automation', serverId: 'home-1' } });
        expect(executeAgentAction).toHaveBeenCalledWith(expect.objectContaining({
            context: expect.objectContaining({ surface: 'agent', authority: 'account_automation' }) }));
    });

    it('preserves the voice surface for non-hostInternal computer.capture calls', async () => {
        const executeAgentAction = vi.fn(async () => ({ ok: true }));
        const execute = createComputerRuntimeActionExecutor({
            executeAgentAction,
            fallback: vi.fn(async () => ({ ok: false })),
        });

        await execute({
            actionId: 'computer.capture',
            input: { machineId: 'machine-1' },
            context: { surface: 'voice', authority: 'account_automation', serverId: 'home-1' },
        });

        expect(executeAgentAction).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'computer.capture',
            context: expect.objectContaining({ surface: 'voice' }),
        }));
    });
});
