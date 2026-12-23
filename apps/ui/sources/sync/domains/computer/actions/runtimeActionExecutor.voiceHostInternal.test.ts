import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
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
        // A person who set this lookup to Ask for Agents is still asked.
        const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'computer.target.get': { approvalRequiredSurfaces: ['agent'] } } });
        const forwarded = (executeAgentAction.mock.calls as unknown as [{ context: ActionExecutorContext }][])[0]![0].context;
        expect(resolveActionApprovalRouting({ actionId: 'computer.target.get', spec: getActionSpec('computer.target.get'),
            input: { machineId: 'machine-1' }, context: forwarded, settings }).required).toBe(true);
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
