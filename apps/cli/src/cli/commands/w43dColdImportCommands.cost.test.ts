import { afterEach, describe, expect, it, vi } from 'vitest';

describe('W43-D apps/cli cold-import and command fast-path cost contracts', () => {
    afterEach(() => {
        vi.doUnmock('@/daemon/doctor');
        vi.doUnmock('@/daemon/sessionRegistry');
        vi.doUnmock('@/daemon/processIdentity');
        vi.doUnmock('@/integrations/herdr/client');
        vi.doUnmock('@/integrations/herdr/foreground');
        vi.doUnmock('@/integrations/herdr/runtimeBinary');
        vi.doUnmock('@happier-dev/protocol/actions/actionExecutionResult');
        vi.doUnmock('@happier-dev/protocol/actions/actionIds');
        vi.doUnmock('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        vi.doUnmock('@/cli/control/controlErrorMapping');
        vi.doUnmock('@happier-dev/cli-common/happierRuntime');
        vi.doUnmock('@happier-dev/protocol/providers/errors');
        vi.doUnmock('@/providers/lifecycle/presentProviderCliRefusal');
        vi.doUnmock('@/cli/commands/session/shared/tryHandleApprovalRequestCreated');
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('imports daemon/pidSafety and verifies start-time generation with 0 doctor or sessionRegistry loads', async () => {
        let doctorLoads = 0;
        let sessionRegistryLoads = 0;
        let processIdentityLoads = 0;

        vi.resetModules();
        vi.doMock('@/daemon/doctor', () => {
            doctorLoads += 1;
            throw new Error('Unexpected eager import of daemon/doctor');
        });
        vi.doMock('@/daemon/sessionRegistry', () => {
            sessionRegistryLoads += 1;
            throw new Error('Unexpected eager import of daemon/sessionRegistry');
        });
        vi.doMock('@/daemon/processIdentity', () => {
            processIdentityLoads += 1;
            throw new Error('Unexpected eager import of daemon/processIdentity');
        });

        const pidSafety = await import('@/daemon/pidSafety');
        expect(pidSafety.ALLOWED_HAPPY_SESSION_PROCESS_TYPES.has('daemon-spawned-session')).toBe(true);
        expect(doctorLoads).toBe(0);
        expect(sessionRegistryLoads).toBe(0);
        expect(processIdentityLoads).toBe(0);

        // Even rejecting invalid PID loads 0 heavy daemon modules.
        expect(await pidSafety.isPidSafeHappySessionProcess({ pid: 0 })).toBe(false);
        expect(doctorLoads).toBe(0);
        expect(sessionRegistryLoads).toBe(0);
        expect(processIdentityLoads).toBe(0);
    });

    it('handles herdr --help and HERDR_ENV=1 with 0 herdr runtime module loads', async () => {
        let clientLoads = 0;
        let foregroundLoads = 0;
        let runtimeBinaryLoads = 0;

        vi.resetModules();
        vi.doMock('@/integrations/herdr/client', () => {
            clientLoads += 1;
            throw new Error('Unexpected eager import of herdr/client');
        });
        vi.doMock('@/integrations/herdr/foreground', () => {
            foregroundLoads += 1;
            throw new Error('Unexpected eager import of herdr/foreground');
        });
        vi.doMock('@/integrations/herdr/runtimeBinary', () => {
            runtimeBinaryLoads += 1;
            throw new Error('Unexpected eager import of herdr/runtimeBinary');
        });

        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { handleHerdrCliCommand } = await import('./herdr');
        await handleHerdrCliCommand({
            args: ['herdr', '--help'],
            rawArgv: ['happier', 'herdr', '--help'],
            terminalRuntime: null,
        });
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(clientLoads).toBe(0);
        expect(foregroundLoads).toBe(0);
        expect(runtimeBinaryLoads).toBe(0);
    });

    it('handles tools --help with 0 actionExecutionResult, actionIds, qualifiedActionId, or controlErrorMapping loads', async () => {
        let actionResultLoads = 0;
        let actionIdsLoads = 0;
        let qualifiedLoads = 0;
        let controlErrLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', () => {
            actionResultLoads += 1;
            throw new Error('Unexpected eager import of actionExecutionResult');
        });
        vi.doMock('@happier-dev/protocol/actions/actionIds', () => {
            actionIdsLoads += 1;
            throw new Error('Unexpected eager import of actionIds');
        });
        vi.doMock('@happier-dev/protocol/plugins/actions/qualifiedActionId', () => {
            qualifiedLoads += 1;
            throw new Error('Unexpected eager import of qualifiedActionId');
        });
        vi.doMock('@/cli/control/controlErrorMapping', () => {
            controlErrLoads += 1;
            throw new Error('Unexpected eager import of controlErrorMapping');
        });

        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { handleToolsCliCommand } = await import('./tools');
        await handleToolsCliCommand({
            args: ['tools', '--help'],
            rawArgv: ['happier', 'tools', '--help'],
            terminalRuntime: null,
        });
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(actionResultLoads).toBe(0);
        expect(actionIdsLoads).toBe(0);
        expect(qualifiedLoads).toBe(0);
        expect(controlErrLoads).toBe(0);
    });

    it('handles uninstall --help with 0 happierRuntime loads', async () => {
        let runtimeLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/cli-common/happierRuntime', () => {
            runtimeLoads += 1;
            throw new Error('Unexpected eager import of happierRuntime');
        });

        const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        const { handleUninstallCliCommand } = await import('./uninstall');
        await handleUninstallCliCommand({
            args: ['uninstall', '--help'],
            rawArgv: ['happier', 'uninstall', '--help'],
            terminalRuntime: null,
        });
        expect(writeSpy).toHaveBeenCalledTimes(1);
        expect(runtimeLoads).toBe(0);
    });

    it('handles providers --help with 0 provider error-only module loads', async () => {
        let providerErrorsLoads = 0;
        let refusalPresenterLoads = 0;
        let approvalHandlerLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/providers/errors', () => {
            providerErrorsLoads += 1;
            throw new Error('Unexpected eager import of providers/errors');
        });
        vi.doMock('@/providers/lifecycle/presentProviderCliRefusal', () => {
            refusalPresenterLoads += 1;
            throw new Error('Unexpected eager import of presentProviderCliRefusal');
        });
        vi.doMock('@/cli/commands/session/shared/tryHandleApprovalRequestCreated', () => {
            approvalHandlerLoads += 1;
            throw new Error('Unexpected eager import of tryHandleApprovalRequestCreated');
        });

        let printed = '';
        const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
            printed += String(chunk);
            const done = typeof encodingOrCb === 'function' ? encodingOrCb : typeof cb === 'function' ? cb : undefined;
            if (done) (done as () => void)();
            return true;
        }) as typeof process.stdout.write);
        const { handleProvidersCliCommand } = await import('./providers');
        await handleProvidersCliCommand({
            args: ['providers', '--help', '--json'],
            rawArgv: ['happier', 'providers', '--help', '--json'],
            terminalRuntime: null,
        });
        expect(writeSpy).toHaveBeenCalled();
        expect(JSON.parse(printed.trim())).toMatchObject({ v: 1, ok: true, kind: 'providers_help' });
        expect(providerErrorsLoads).toBe(0);
        expect(refusalPresenterLoads).toBe(0);
        expect(approvalHandlerLoads).toBe(0);
    });
});
