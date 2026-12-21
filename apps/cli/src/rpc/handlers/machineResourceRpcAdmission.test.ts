import { describe, expect, it, vi } from 'vitest';
import type { RpcHandlerContext, RpcHandlerMap, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { emptyVitalsHistoryStore } from '@/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import {
    MachineProcessesAnswerV1Schema,
    MachineProcessesWatchResultV1Schema,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { MachineGuardViewV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { MachineGuardKeepRunningResultV1Schema } from '@happier-dev/protocol/actions/specs/machineGuard';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { registerDaemonProcessesRpcHandlers } from './daemonProcesses';
import { registerDaemonMachineGuardRpcHandlers } from './daemonMachineGuard';
import { registerDaemonMachineVitalsRpcHandlers } from './daemonMachineVitals';
import {
    bindMachineResourceRpcAdmission,
    sameMachineResourceRpcTarget,
    type MachineResourceRpcTarget,
} from './machineResourceRpcAdmission';

const baseTarget: MachineResourceRpcTarget = {
    serverId: 'home-1',
    machineId: 'machine-1',
    installationId: 'install-1',
    custodianAccountId: 'custodian-1',
};

function makeContext(overrides?: Partial<{
    actorAccountId: string;
    role: 'use' | 'manage';
    machineId: string;
    installationId: string;
    custodianAccountId: string;
    signal: AbortSignal;
    reportAdmissionDenial: RpcHandlerContext['reportAdmissionDenial'];
}>): RpcHandlerContext {
    return {
        signal: overrides?.signal ?? new AbortController().signal,
        reportAdmissionDenial: overrides?.reportAdmissionDenial,
        machineAdmission: {
            v: 1,
            actorAccountId: overrides?.actorAccountId ?? 'custodian-1',
            custodianAccountId: overrides?.custodianAccountId ?? baseTarget.custodianAccountId,
            machineId: overrides?.machineId ?? baseTarget.machineId,
            installationId: overrides?.installationId ?? baseTarget.installationId,
            role: overrides?.role ?? 'manage',
            issuedAt: 1,
            expiresAt: 10_000,
        },
    } as unknown as RpcHandlerContext;
}

describe('bindMachineResourceRpcAdmission', () => {
    it('binds admitted identity once at ingress and distinguishes manage vs use', () => {
        const readTarget = vi.fn(() => baseTarget);
        const admitted = bindMachineResourceRpcAdmission({
            request: { machineId: baseTarget.machineId },
            context: makeContext({ actorAccountId: 'guest-1', role: 'use' }),
            readTarget,
        });
        expect(readTarget).toHaveBeenCalledTimes(1);
        expect(admitted.accountId).toBe('guest-1');
        expect(admitted.canManage).toBe(false);
        expect(admitted.isCustodian).toBe(false);
        expect(sameMachineResourceRpcTarget(admitted.target, baseTarget)).toBe(true);
    });

    it('rejects missing context or missing machineAdmission with RPC_FORBIDDEN', () => {
        let missingContextErr: unknown;
        try {
            bindMachineResourceRpcAdmission({
                request: { machineId: baseTarget.machineId },
                context: undefined,
                readTarget: () => baseTarget,
            });
        } catch (err) {
            missingContextErr = err;
        }
        expect(missingContextErr).toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });

        const reportAdmissionDenial = vi.fn();
        let missingAdmissionErr: unknown;
        try {
            bindMachineResourceRpcAdmission({
                request: { machineId: baseTarget.machineId },
                context: {
                    signal: new AbortController().signal,
                    reportAdmissionDenial,
                } as unknown as RpcHandlerContext,
                readTarget: () => baseTarget,
            });
        } catch (err) {
            missingAdmissionErr = err;
        }
        expect(missingAdmissionErr).toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        expect(reportAdmissionDenial).toHaveBeenCalledWith('machine_admission');
    });

    it('rejects manageOnly requests from use-role callers with machine_role predicate', () => {
        const reportAdmissionDenial = vi.fn();
        expect(() => bindMachineResourceRpcAdmission({
            request: { machineId: baseTarget.machineId },
            context: makeContext({ actorAccountId: 'guest-1', role: 'use', reportAdmissionDenial }),
            readTarget: () => baseTarget,
            manageOnly: true,
        })).toThrow(/Machine access denied/);
        expect(reportAdmissionDenial).toHaveBeenCalledWith('machine_role');
    });

    it('detects target retirement and cancellation on assertTarget / assertCurrent', async () => {
        let currentTarget: MachineResourceRpcTarget | null = baseTarget;
        const controller = new AbortController();
        const reportAdmissionDenial = vi.fn();
        const admitted = bindMachineResourceRpcAdmission({
            request: { machineId: baseTarget.machineId },
            context: makeContext({ signal: controller.signal, reportAdmissionDenial }),
            readTarget: () => currentTarget,
        });
        await admitted.assertCurrent();

        controller.abort();
        await admitted.assertTarget();
        await expect(admitted.assertCurrent()).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        expect(reportAdmissionDenial).toHaveBeenCalledWith('request_cancelled');

        currentTarget = { ...baseTarget, installationId: 'install-2' };
        await expect(admitted.assertTarget()).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        expect(reportAdmissionDenial).toHaveBeenCalledWith('machine_installation');
    });

    it('skips redundant self-Zod reply parsing on processes and guard RPCs while validating ingress', async () => {
        const handlers: RpcHandlerMap = new Map();
        const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler); } };
        const fakeAnswer = { v: 1, state: 'ok', scope: 'happier', view: 'owners', owners: [], totals: { processCount: 0, memoryBytes: 0 } };
        const fakeWatch = { changed: false };
        registerDaemonProcessesRpcHandlers(registrar, {
            target: () => baseTarget,
            view: {
                list: async () => fakeAnswer,
                get: async () => ({ v: 1, state: 'not_found' }),
                check: async () => ({ v: 1, status: 'unavailable' }),
                watch: async () => fakeWatch,
            } as unknown as Parameters<typeof registerDaemonProcessesRpcHandlers>[1]['view'],
        });
        const fakeGuardView = { v: 1, state: { v: 1, capabilities: { memoryPressure: { status: 'available' }, ceiling: { status: 'unavailable', reason: 'not_linux' }, keepAwake: { modes: ['off'] } }, keepAwakeHolding: false }, ladder: [], pendingIdleStops: [] };
        registerDaemonMachineGuardRpcHandlers(registrar, {
            target: () => baseTarget,
            guard: {
                readView: async () => fakeGuardView,
                watch: async () => ({ changed: false }),
            } as unknown as Parameters<typeof registerDaemonMachineGuardRpcHandlers>[1]['guard'],
            activity: {} as Parameters<typeof registerDaemonMachineGuardRpcHandlers>[1]['activity'],
            keepRunning: async () => ({ status: 'kept' }),
        });

        const processAnswerParse = vi.spyOn(MachineProcessesAnswerV1Schema, 'parse');
        const processWatchParse = vi.spyOn(MachineProcessesWatchResultV1Schema, 'parse');
        const guardViewParse = vi.spyOn(MachineGuardViewV1Schema, 'parse');
        const guardKeepParse = vi.spyOn(MachineGuardKeepRunningResultV1Schema, 'parse');
        const ctx = makeContext();
        try {
            expect(await handlers.get(RPC_METHODS.MACHINES_PROCESSES_LIST)!({ machineId: baseTarget.machineId }, ctx)).toBe(fakeAnswer);
            expect(await handlers.get(RPC_METHODS.DAEMON_PROCESSES_WATCH)!({ machineId: baseTarget.machineId, scope: 'happier', view: 'owners' }, ctx)).toBe(fakeWatch);
            expect(await handlers.get(RPC_METHODS.MACHINES_GUARD_GET)!({ machineId: baseTarget.machineId }, ctx)).toBe(fakeGuardView);
            expect(await handlers.get(RPC_METHODS.MACHINES_GUARD_IDLE_STOP_KEEP_RUNNING)!({ machineId: baseTarget.machineId, sessionId: 's1' }, ctx)).toEqual({ status: 'kept' });
            expect(processAnswerParse).not.toHaveBeenCalled();
            expect(processWatchParse).not.toHaveBeenCalled();
            expect(guardViewParse).not.toHaveBeenCalled();
            expect(guardKeepParse).not.toHaveBeenCalled();
            // Request ingress validation remains strict.
            await expect(handlers.get(RPC_METHODS.MACHINES_PROCESSES_LIST)!({ machineId: baseTarget.machineId, extra: true }, ctx)).rejects.toThrow();
            await expect(handlers.get(RPC_METHODS.MACHINES_GUARD_GET)!({ machineId: baseTarget.machineId, extra: true }, ctx)).rejects.toThrow();
        } finally {
            processAnswerParse.mockRestore();
            processWatchParse.mockRestore();
            guardViewParse.mockRestore();
            guardKeepParse.mockRestore();
        }
    });

    it('checks target admission once on synchronous vitals get without post-read re-check', async () => {
        const handlers: RpcHandlerMap = new Map();
        const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler); } };
        const readTarget = vi.fn(() => baseTarget);
        registerDaemonMachineVitalsRpcHandlers(registrar, {
            machineId: baseTarget.machineId,
            target: readTarget,
            sampler: createMachineVitalsSampler({
                readers: { async read() { throw new Error('Unexpected native metrics read during a cold snapshot'); } },
                historyStore: emptyVitalsHistoryStore,
            }),
        });
        await handlers.get(RPC_METHODS.MACHINES_VITALS_GET)!({ machineId: baseTarget.machineId }, makeContext());
        expect(readTarget).toHaveBeenCalledTimes(1);
    });
});
