import { describe, expect, it } from 'vitest';

import type { SystemTaskRunState } from '../types';

import { mapThisComputerSetupExecutionToStages } from './mapThisComputerSetupExecutionToStages';

describe('mapThisComputerSetupExecutionToStages', () => {
    it('maps low-level setup steps into high-level running stages', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'running',
            currentStepId: 'setup.thisComputer.configureRelay',
            latestMessage: 'Connecting this computer',
            awaitingInput: false,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 5,
                    type: 'progress',
                    stepId: 'setup.thisComputer.ensureCli',
                    message: 'Installing Happier tools',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 10,
                    type: 'step',
                    stepId: 'setup.thisComputer.resolveRelay',
                    message: 'Resolving server configuration',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 20,
                    type: 'progress',
                    stepId: 'setup.thisComputer.checkAuth',
                    message: 'Checking authentication',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 30,
                    type: 'progress',
                    stepId: 'setup.thisComputer.configureRelay',
                    message: 'Connecting this computer',
                },
            ],
            result: null,
        }, [
            'setup.thisComputer.ensureCli',
            'setup.thisComputer.resolveRelay',
            'setup.thisComputer.checkAuth',
            'setup.thisComputer.configureRelay',
            'setup.thisComputer.auth.request',
            'setup.thisComputer.auth.wait',
            'setup.thisComputer.installService',
            'setup.thisComputer.startService',
            'setup.thisComputer.verifyService',
        ]);

        expect(execution['setup.thisComputer.stage.installTools']?.status).toBe('done');
        expect(execution['setup.thisComputer.stage.installTools']?.logs).toEqual([
            { ts: 5, level: 'info', message: 'Installing Happier tools' },
        ]);
        expect(execution['setup.thisComputer.stage.useRelay']?.status).toBe('running');
        expect(execution['setup.thisComputer.stage.useRelay']?.logs).toEqual([
            { ts: 10, level: 'info', message: 'Resolving server configuration' },
            { ts: 20, level: 'info', message: 'Checking authentication' },
            { ts: 30, level: 'info', message: 'Connecting this computer' },
        ]);
        expect(execution['setup.thisComputer.resolveRelay']?.status).toBe('done');
        expect(execution['setup.thisComputer.checkAuth']?.status).toBe('done');
        expect(execution['setup.thisComputer.configureRelay']?.status).toBe('running');
        expect(execution['setup.thisComputer.configureRelay']?.logs).toEqual([
            { ts: 30, level: 'info', message: 'Connecting this computer' },
        ]);
        expect(execution['setup.thisComputer.stage.registerComputer']?.status).toBe('queued');
        expect(execution['setup.thisComputer.stage.backgroundService']?.status).toBe('queued');
    });

    it('maps background-service prompts into the service-ownership stage', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'running',
            currentStepId: 'setup.thisComputer.preflight.serviceConflict',
            latestMessage: 'Replace background services?',
            awaitingInput: true,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 10,
                    type: 'progress',
                    stepId: 'setup.thisComputer.resolveRelay',
                    message: 'Resolving server configuration',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 20,
                    type: 'progress',
                    stepId: 'setup.thisComputer.preflight.serviceConflict',
                    message: 'Replace background services?',
                },
            ],
            result: null,
        });

        expect(execution['setup.thisComputer.stage.backgroundService']?.status).toBe('running');
        expect(execution['setup.thisComputer.stage.registerComputer']?.status).toBe('queued');
        expect(execution['setup.thisComputer.stage.backgroundService']?.logs).toEqual([
            { ts: 20, level: 'info', message: 'Replace background services?' },
        ]);
    });

    it('maps manual relay takeover prompts into the service-ownership stage', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'running',
            currentStepId: 'setup.thisComputer.preflight.manualRelayTakeover',
            latestMessage: 'Take over the current manual relay runtime?',
            awaitingInput: true,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 20,
                    type: 'prompt',
                    stepId: 'setup.thisComputer.preflight.manualRelayTakeover',
                    message: 'Take over the current manual relay runtime?',
                },
            ],
            result: null,
        });

        expect(execution['setup.thisComputer.stage.backgroundService']?.status).toBe('running');
        expect(execution['setup.thisComputer.stage.registerComputer']?.status).toBe('queued');
        expect(execution['setup.thisComputer.stage.backgroundService']?.logs).toEqual([
            { ts: 20, level: 'warn', message: 'Take over the current manual relay runtime?' },
        ]);
    });

    it('does not mark the optional background-service stage done after success when installService was not selected', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'succeeded',
            currentStepId: null,
            latestMessage: 'Setup complete',
            awaitingInput: false,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 5,
                    type: 'progress',
                    stepId: 'setup.thisComputer.ensureCli',
                    message: 'Installing Happier tools',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 10,
                    type: 'progress',
                    stepId: 'setup.thisComputer.configureRelay',
                    message: 'Connecting this computer',
                },
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 15,
                    type: 'progress',
                    stepId: 'setup.thisComputer.auth.wait',
                    message: 'Waiting for this computer',
                },
            ],
            result: {
                ok: true,
                protocolVersion: 1,
                taskId: 'task-1',
                data: { machineId: 'machine-local-1' },
            },
        }, ['setup.thisComputer.ensureCli', 'setup.thisComputer.resolveRelay', 'setup.thisComputer.checkAuth', 'setup.thisComputer.configureRelay', 'setup.thisComputer.auth.request', 'setup.thisComputer.auth.wait']);

        expect(execution['setup.thisComputer.stage.installTools']?.status).toBe('done');
        expect(execution['setup.thisComputer.stage.useRelay']?.status).toBe('done');
        expect(execution['setup.thisComputer.stage.registerComputer']?.status).toBe('done');
        expect(execution['setup.thisComputer.stage.backgroundService']?.status).toBe('idle');
    });

    it('marks the optional background-service stage done after success when installService was selected', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'succeeded',
            currentStepId: null,
            latestMessage: 'Setup complete',
            awaitingInput: false,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 20,
                    type: 'progress',
                    stepId: 'setup.thisComputer.installService',
                    message: 'Installing background service',
                },
            ],
            result: {
                ok: true,
                protocolVersion: 1,
                taskId: 'task-1',
                data: { machineId: 'machine-local-1' },
            },
        }, ['setup.thisComputer.installService', 'setup.thisComputer.startService', 'setup.thisComputer.verifyService']);

        expect(execution['setup.thisComputer.stage.backgroundService']?.status).toBe('done');
    });

    it('keeps Background Service running during restart and reports a failed restart on that stage', () => {
        const restart: SystemTaskRunState = {
            taskId: 'task-1',
            status: 'running',
            currentStepId: 'setup.thisComputer.restartService',
            latestMessage: 'Restarting background service',
            awaitingInput: false,
            cancelRequested: false,
            events: [
                { protocolVersion: 1, taskId: 'task-1', tsMs: 20, type: 'progress',
                    stepId: 'setup.thisComputer.installService', message: 'Installing background service' },
                { protocolVersion: 1, taskId: 'task-1', tsMs: 30, type: 'progress',
                    stepId: 'setup.thisComputer.restartService', message: 'Restarting background service' },
            ],
            result: null,
        };
        const selected = ['setup.thisComputer.installService', 'setup.thisComputer.startService', 'setup.thisComputer.verifyService'];
        const stage = 'setup.thisComputer.stage.backgroundService';
        const failure = { code: 'cli_command_failed', message: 'The service could not be restarted.' };

        expect(mapThisComputerSetupExecutionToStages({
            ...restart, status: 'failed',
            result: { ok: false, protocolVersion: 1, taskId: restart.taskId, error: failure },
        }, selected)[stage]).toMatchObject({
            status: 'error',
            error: { message: failure.message },
        });
        expect(mapThisComputerSetupExecutionToStages(restart, selected)[stage]).toMatchObject({ status: 'running' });
    });

    it('surfaces child-step failure details and aggregates them back to the parent stage', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-1',
            status: 'failed',
            currentStepId: 'setup.thisComputer.installService',
            latestMessage: 'Installing background service',
            awaitingInput: false,
            cancelRequested: false,
            events: [
                {
                    protocolVersion: 1,
                    taskId: 'task-1',
                    tsMs: 20,
                    type: 'progress',
                    stepId: 'setup.thisComputer.installService',
                    message: 'Installing background service',
                },
            ],
            result: {
                ok: false,
                protocolVersion: 1,
                taskId: 'task-1',
                error: {
                    code: 'cli_command_failed',
                    message: '',
                },
            },
        }, ['setup.thisComputer.installService', 'setup.thisComputer.startService', 'setup.thisComputer.verifyService']);

        expect(execution['setup.thisComputer.installService']).toMatchObject({
            status: 'error',
            logs: [{ ts: 20, level: 'info', message: 'Installing background service' }],
            error: {
                title: 'cli_command_failed',
                message: 'Installing background service',
            },
        });
        expect(execution['setup.thisComputer.stage.backgroundService']).toMatchObject({
            status: 'error',
            logs: [{ ts: 20, level: 'info', message: 'Installing background service' }],
            error: {
                title: 'cli_command_failed',
                message: 'Installing background service',
            },
        });
    });
    it('lands an unanswered one-CLI question (R12) on the install-tools stage', () => {
        const execution = mapThisComputerSetupExecutionToStages({
            taskId: 'task-cli',
            status: 'failed',
            currentStepId: 'setup.thisComputer.cliChoice',
            latestMessage: null,
            awaitingInput: false,
            cancelRequested: false,
            events: [{
                protocolVersion: 1,
                taskId: 'task-cli',
                tsMs: 5,
                type: 'prompt',
                stepId: 'setup.thisComputer.cliChoice',
                message: 'Happier CLI 0.2.13 is already installed at /usr/local/bin/happier.',
                data: { kind: 'setup.cliChoice', command: '/usr/local/bin/happier' },
            }],
            result: {
                protocolVersion: 1,
                taskId: 'task-cli',
                ok: false,
                error: {
                    code: 'cli_choice_unanswered',
                    message: 'Setup stopped before changing anything: choose who manages the Happier command line to continue.',
                },
            },
        }, []);

        expect(execution['setup.thisComputer.stage.installTools']?.status).toBe('error');
    });
});
