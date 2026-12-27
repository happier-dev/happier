import { describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import {
    createPluginAccountDataEraseRecoveryController,
    type PluginAccountDataEraseRecoveryDependencies,
    type PluginAccountDataEraseRecoveryExecute,
} from './pluginAccountDataEraseRecoveryController';

type TestLifetime = ActiveServerAccountScopeLifetime & Readonly<{
    retire(): void;
}>;

function createLifetime(): TestLifetime {
    let current = true;
    const retireCallbacks = new Set<() => void>();
    return {
        scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => current,
        onRetire(callback) {
            if (!current) {
                callback();
                return { dispose() {} };
            }
            retireCallbacks.add(callback);
            return { dispose: () => retireCallbacks.delete(callback) };
        },
        retire() {
            if (!current) return;
            current = false;
            for (const callback of [...retireCallbacks]) callback();
            retireCallbacks.clear();
        },
    };
}

function completedResult(): ActionExecuteResult {
    return {
        ok: true,
        result: {
            status: 'completed',
            settings: { status: 'completed', changed: true },
            data: { status: 'completed', changed: false },
        },
    };
}

function createHarness(params?: Readonly<{
    confirmResults?: readonly boolean[];
    executeResults?: readonly ActionExecuteResult[];
    promptResult?: string | null;
    lifetime?: TestLifetime | null;
}>) {
    const confirms = [...(params?.confirmResults ?? [true])];
    const results = [...(params?.executeResults ?? [completedResult()])];
    const modal = {
        prompt: vi.fn(async () => params?.promptResult ?? null),
        confirm: vi.fn(async () => confirms.shift() ?? false),
        alert: vi.fn<PluginAccountDataEraseRecoveryDependencies['modal']['alert']>(),
    };
    const execute = vi.fn<(...args: Parameters<PluginAccountDataEraseRecoveryExecute>) => ReturnType<PluginAccountDataEraseRecoveryExecute>>(
        async () => results.shift() ?? completedResult(),
    );
    const lifetime = params && Object.hasOwn(params, 'lifetime')
        ? params.lifetime ?? null
        : createLifetime();
    const captureActiveAccountScopeLifetime = vi.fn(() => lifetime);
    const dependencies = {
        execute: createFrontDoorActionExecute({ execute }),
        modal,
        captureActiveAccountScopeLifetime,
    } satisfies PluginAccountDataEraseRecoveryDependencies;
    return {
        controller: createPluginAccountDataEraseRecoveryController(dependencies),
        captureActiveAccountScopeLifetime,
        execute,
        modal,
    };
}

describe('createPluginAccountDataEraseRecoveryController', () => {
    it('fails closed before prompting or dispatching when no current Account lifetime is captured', async () => {
        const harness = createHarness({ lifetime: null });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.modal.prompt).not.toHaveBeenCalled();
        expect(harness.modal.confirm).not.toHaveBeenCalled();
        expect(harness.execute).not.toHaveBeenCalled();
    });

    it('fails closed before prompting or dispatching from an already-retired Account lifetime', async () => {
        const lifetime = createLifetime();
        lifetime.retire();
        const harness = createHarness({ lifetime });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.modal.prompt).not.toHaveBeenCalled();
        expect(harness.modal.confirm).not.toHaveBeenCalled();
        expect(harness.execute).not.toHaveBeenCalled();
    });

    it('stays silent when the erase Action owner returns a declined confirmation', async () => {
        const harness = createHarness({ executeResults: [{ ok: false, error: 'approval_canceled', errorCode: 'approval_canceled' }] });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledOnce();
        expect(harness.modal.confirm).not.toHaveBeenCalled();
        expect(harness.modal.alert).not.toHaveBeenCalled();
    });

    it('preserves the typed erase refusal in the mounted Technical details', async () => {
        const harness = createHarness({ executeResults: [{
            ok: false,
            error: 'approval_context_unavailable',
            errorCode: 'approval_context_unavailable',
            requestId: 'erase-request',
        }] });

        await harness.controller.eraseKnownPlugin('example.plugin');

        const details = harness.modal.alert.mock.calls[0]?.[2]?.find((button) => button.quiet);
        expect(details?.onPress).toBeTypeOf('function');
        details?.onPress?.();
        expect(harness.modal.alert.mock.calls[1]?.[1]).toContain('approval_context_unavailable');
        expect(harness.modal.alert.mock.calls[1]?.[1]).toContain('erase-request');
    });

    it('presents a transition-cleanup pending result without re-executing the Action, then allows a distinct later invocation', async () => {
        const harness = createHarness({
            confirmResults: [true, true],
            executeResults: [{
                ok: true,
                result: {
                    status: 'partial',
                    settings: { status: 'completed', changed: true },
                    data: { status: 'pending', reason: 'transition-cleanup' },
                },
            }, completedResult()],
        });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledTimes(1);
        expect(harness.execute).toHaveBeenNthCalledWith(
            1,
            'account.plugins.data.erase',
            { pluginId: 'example.plugin' },
            expect.objectContaining({
                surface: 'ui',
                actionCaller: { kind: 'host' },
                signal: expect.any(AbortSignal),
            }),
        );
        const firstContext = harness.execute.mock.calls[0]?.[2];
        expect(firstContext).not.toHaveProperty('actionRequestId');
        expect(harness.modal.alert).toHaveBeenCalledTimes(1);
        expect(harness.modal.confirm).not.toHaveBeenCalled();
        expect(harness.controller.isPending()).toBe(false);

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledTimes(2);
        const retryContext = harness.execute.mock.calls[1]?.[2];
        expect(retryContext).not.toHaveProperty('actionRequestId');
    });

    it('dispatches each independent erase intent without a completion nonce', async () => {
        const harness = createHarness({ confirmResults: [true, true] });

        await harness.controller.eraseKnownPlugin('example.plugin');
        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledTimes(2);
        const firstContext = harness.execute.mock.calls[0]?.[2];
        const secondContext = harness.execute.mock.calls[1]?.[2];
        expect(firstContext).not.toHaveProperty('actionRequestId');
        expect(secondContext).not.toHaveProperty('actionRequestId');
    });

    it('says that a saved secret of the erased plugin is still there', async () => {
        const harness = createHarness({ executeResults: [{ ok: true, result: { status: 'completed',
            settings: { status: 'completed', changed: true, cleanup: 'incomplete' },
            data: { status: 'completed', changed: true } } }] });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.modal.alert).toHaveBeenCalledTimes(1);
        expect(harness.modal.alert.mock.calls[0]?.[0]).toBe(t('settingsPlugins.accountDataErase.completedTitle'));
        expect(harness.modal.alert.mock.calls[0]?.[1]).toContain(t('settingsPlugins.accountDataErase.savedSecretKept'));
    });

    it('presents a failed result without re-executing the Action in the same invocation', async () => {
        const harness = createHarness({
            confirmResults: [true, true],
            executeResults: [{
                ok: true,
                result: {
                    status: 'failed',
                    settings: { status: 'failed', reason: 'unexpected' },
                    data: { status: 'failed', reason: 'request-rejected' },
                },
            }, completedResult()],
        });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledTimes(1);
        expect(harness.modal.confirm).not.toHaveBeenCalled();
        expect(harness.modal.alert).toHaveBeenCalledTimes(1);
        expect(harness.controller.isPending()).toBe(false);
    });

    it('accepts an orphaned plugin id from the Settings recovery prompt', async () => {
        const harness = createHarness({
            confirmResults: [true],
            promptResult: 'example.orphaned-plugin',
        });

        await harness.controller.eraseOrphanedPlugin();

        expect(harness.execute).toHaveBeenCalledExactlyOnceWith(
            'account.plugins.data.erase',
            { pluginId: 'example.orphaned-plugin' },
            expect.objectContaining({ actionCaller: { kind: 'host' } }),
        );
    });

    it('retires the presentation without showing a stale result after an Account switch', async () => {
        const lifetime = createLifetime();
        const harness = createHarness({
            confirmResults: [true],
            lifetime,
            executeResults: [completedResult()],
        });
        harness.execute.mockImplementationOnce(async () => {
            lifetime.retire();
            return completedResult();
        });

        await harness.controller.eraseKnownPlugin('example.plugin');

        expect(harness.execute).toHaveBeenCalledTimes(1);
        expect(harness.modal.alert).not.toHaveBeenCalled();
    });
});
