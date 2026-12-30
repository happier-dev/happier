import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSystemTaskRunner } from '@/components/systemTasks/createSystemTaskRunner';
import { disconnectThisComputerBeforeForgettingHome } from './disconnectThisComputerFromHome';

const modal = vi.hoisted(() => ({ confirms: 0, alerts: 0, answer: true, body: '' }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            confirm: async (_title: string, body?: string) => { modal.confirms += 1; modal.body = body ?? ''; return modal.answer; },
            alert: () => { modal.alerts += 1; },
        },
    }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, values?: object) => values ? `${key} ${Object.values(values).join(' | ')}` : key });
});

describe('disconnect permission before forgetting a Home', () => {
    beforeEach(() => { modal.confirms = 0; modal.alerts = 0; modal.answer = true; modal.body = ''; });

    it('keeps the identity-specific disconnect and warning for two Homes sharing an address', async () => {
        const address = 'https://shared.example.test';
        const start = vi.fn(async () => 'disconnect_shared');
        const runner = createSystemTaskRunner({
            mode: 'tauri',
            bridge: {
                start,
                async subscribe(taskId, listeners) {
                    queueMicrotask(() => listeners.onResult({ protocolVersion: 1, taskId, ok: false,
                        error: { code: 'service_uninstall_failed', message: 'ambiguous service' } }));
                    return () => {};
                },
                async cancel() {},
                async respond() {},
            },
        });
        for (const [serverIdentityId, label, answer] of [['first', 'First', false], ['second', 'Second', true]] as const) {
            modal.answer = answer;
            await expect(disconnectThisComputerBeforeForgettingHome({ serverUrl: address, serverIdentityId, label }, runner)).resolves.toBe(answer);
            expect(start).toHaveBeenLastCalledWith(expect.objectContaining({
                params: expect.objectContaining({ relayUrl: address, serverIdentityId }),
            }));
            expect(modal.body).toContain(`machine.thisComputer.removal.uninstallFailedBody ${label}`);
            expect(modal.body).not.toContain('service uninstall');
        }
        expect(modal.confirms).toBe(2);
    });

    it.each([
        { code: 'cancelled', mayForget: false, confirms: 0, alerts: 0 },
        { code: 'execution_failed', mayForget: true, confirms: 1, alerts: 0 },
        { code: 'service_uninstall_failed', mayForget: true, confirms: 1, alerts: 0 },
        { code: 'service_uninstall_failed', answer: false, mayForget: false, confirms: 1, alerts: 0 },
        { code: 'service_inventory_unavailable', mayForget: true, confirms: 1, alerts: 0 },
    ])('preserves the $code result from the task owner', async ({ code, answer = true, mayForget, confirms, alerts }) => {
        modal.answer = answer;
        const taskId = `disconnect_${code}`;
        const runner = createSystemTaskRunner({
            mode: 'tauri',
            bridge: {
                async start() { return taskId; },
                async subscribe(id, listeners) {
                    queueMicrotask(() => listeners.onResult({ protocolVersion: 1, taskId: id, ok: false, error: { code, message: 'disconnect interrupted' } }));
                    return () => {};
                },
                async cancel() {},
                async respond() {},
            },
        });
        await expect(disconnectThisComputerBeforeForgettingHome({ serverUrl: 'https://work.example.test', label: 'Work' }, runner)).resolves.toBe(mayForget);
        expect(modal.confirms).toBe(confirms);
        expect(modal.alerts).toBe(alerts);
        if (code === 'service_uninstall_failed') {
            expect(modal.body).toContain('machine.thisComputer.removal.uninstallFailedBody Work');
        }
    });
});
