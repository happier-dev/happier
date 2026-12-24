import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExecutionRunChildChoiceV1 } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { listActionSpecRpcRegistrations } from '@happier-dev/protocol/actions/actionSpecs';
import { SETUP_RPC_REGISTRATION_ACTION_IDS, withSetupRpcRegistrations } from '@/testkit/setupRpcRegistrations';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExternalActionMachineRpcExecution } from '@/api/externalActionExecutionAuthorization';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from '@/machines/transfer/createPreparedFilesystemTransferActionExecutor';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';

import { handoffTargetImportDetailsCases } from '@/daemon/actionOperations/testFixtures/handoffTargetImportDetails';

import type { RpcActionExecutor } from './_actionDispatchAdapter';
import {
    REQUIRED_GENERIC_ACTION_SPEC_RPC_SCOPES,
    SUBAGENT_RPC_SCOPES,
} from './actionSpecRpcRegistration';
import * as registrarModule from './registerActionSpecRpcHandlers';

const REVIEW_COMMENT_ACTION_IDS = Object.freeze([
    'reviews.comments.create',
    'reviews.comments.list',
    'reviews.comments.get',
    'reviews.comments.transition',
    'reviews.comments.edit',
    'reviews.comments.reply',
    'reviews.comments.redact',
    'reviews.comments.setDisposition',
    'reviews.comments.attachEvidence',
    'reviews.comments.bulkTransition',
] as const);

function createRpcHarness() {
    const handlers = new Map<string, (
        input: unknown,
        context?: Readonly<{ signal: AbortSignal }>,
    ) => Promise<unknown>>();
    return {
        handlers,
        rpcHandlerManager: {
            hasHandler(method: string) {
                return handlers.has(method);
            },
            registerHandler(method: string, handler: (
                input: unknown,
                context?: Readonly<{ signal: AbortSignal }>,
            ) => Promise<unknown>) {
                handlers.set(method, handler);
            },
        },
    };
}

describe('ActionSpec-derived RPC registrar', () => {
    const module = registrarModule;

    it('returns the closed target refusal and receiving Machine on a filesystem copy RPC', async () => {
        const { handlers, rpcHandlerManager } = createRpcHarness();
        const machineId = 'archive-receiver';
        const method = RPC_METHODS.DAEMON_FILESYSTEM_COPY;
        const input = { kind: 'prepared_transfer', source: { kind: 'entry_tree', serverId: 'home', machineId: 'holder',
            rootPath: '/archives', path: 'archive.tar', sourceId: 'archive-entry', sizeBytes: 1, sha256: '0'.repeat(64),
            entryTree: { operationId: 'export', expectation: { kind: 'file', digest: '0'.repeat(40), executable: false, size: 1 }, blobs: [] } },
        destination: { serverId: 'home', machineId, rootPath: '/archives', path: 'archive.tar' }, overwrite: false, recursive: false };
        module.registerActionSpecRpcHandlers({ rpcHandlerManager, targetMachineId: machineId, actionIds: ['daemon.filesystem.copy'],
            actionExecutor: { execute: async () => ({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                effectAttempted: false, details: { code: 'target_unavailable', reason: 'target_binding_mismatch',
                    machineId: 'untrusted-detail', privateDetail: 'private' } }) } });
        const result = await handlers.get(method)?.({ v: 1, kind: 'targeted_action_rpc', target: { kind: 'machine', machineId }, input });
        expect(ActionExecuteFailureSchema.parse(result)).toEqual({ ok: false, errorCode: 'target_unavailable',
            error: 'target_unavailable', effectAttempted: false,
            details: { code: 'target_unavailable', reason: 'target_binding_mismatch', machineId } });
    });

    it('accepts archive copy custody using the reviewed Home with no device-local profile in the effect context', async () => {
        const h = await createDeploymentChildRequesterHarness({ encryptionMode: 'plain' });
        const homeId = h.root.binding.serverIdentityId;
        const machineId = h.job.machineId;
        const rootPath = await mkdtemp(join(tmpdir(), 'archive-copy-rpc-home-'));
        const controller = new AbortController();
        const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
        try {
            const actionId = 'daemon.filesystem.copy';
            const method = `${machineId}:${RPC_METHODS.DAEMON_FILESYSTEM_COPY}`;
            const requestId = 'archive-copy';
            const input = { kind: 'prepared_transfer', source: { kind: 'entry_tree', serverId: homeId, machineId: 'holder', rootPath,
                path: 'archive.tar', sourceId: 'archive-entry', sizeBytes: 1, sha256: '0'.repeat(64),
                entryTree: { operationId: 'export', expectation: { kind: 'file', digest: '0'.repeat(40), executable: false, size: 1 }, blobs: [] } },
                destination: { serverId: homeId, machineId, rootPath, path: 'archive.tar' }, overwrite: false, recursive: false };
            const params = { v: 1, kind: 'targeted_action_rpc', input, target: { kind: 'machine', machineId } };
            const proof = createExternalActionMachineRpcExecution({ context: {
                externalActionExecutionAuthorization: h.sealed, externalActionTarget: h.root.binding.target },
                effectActionId: actionId, installationId: h.installed.installationId, method, requestId, params,
                deploymentChildExecution: h.packet, deploymentArchiveOrigin: { environmentId: h.job.input.environmentId,
                    deploymentId: 'deployment', holderMachineId: 'holder', holderInstallationId: 'holder-install' }, privateKey: h.receiver.secretKey });
            if (!proof) throw new Error('Missing reviewed archive fixture proof');
            const ingress = { signal: controller.signal, callerInputAuthorization: h.sealed,
                workspaceSyncSourceExecution: { method, requestId, params, externalActionExecution: proof },
                machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'ann', machineId,
                    installationId: h.installed.installationId, role: 'use' as const, encryptionMode: 'plain' as const },
                verifyMachineAdmissionCurrent: async () => true };
            const transfer = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: rootPath,
                accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
            const accept = vi.fn(() => controller.abort());
            const { handlers, rpcHandlerManager } = createRpcHarness();
            module.registerActionSpecRpcHandlers({ rpcHandlerManager, targetMachineId: machineId, actionIds: [actionId],
                actionExecutor: { execute: async (_actionId, input, context) => projectPreparedFilesystemActionResult(await transfer({
                    actionId, input, context: { ...context,
                        operationAcceptance: { operationId: 'copy-operation', actionId, accept } },
                })) } });
            const result = await handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_COPY)?.(params, ingress);
            expect(accept, JSON.stringify(result)).toHaveBeenCalledWith(expect.objectContaining({
                status: 'accepted', operationId: 'copy-operation', sourceId: 'archive-entry',
            }));
        } finally {
            controller.abort();
            await lifecycle.stop();
            await rm(rootPath, { recursive: true, force: true });
            vi.restoreAllMocks();
        }
    });

    it('publishes the setup families through their production Machine registrars', async () => {
        // Account-only preset CRUD and Project/Team rows have no daemon binding.
        // This census covers the concrete Machine families consumed by setup.
        const actionIds = new Set<string>(SETUP_RPC_REGISTRATION_ACTION_IDS);
        // An RPC-enabled Action may use the generic receiver without declaring a
        // dedicated method. The catalog owner defines the direct registrations.
        const specs = listActionSpecRpcRegistrations().filter(spec => actionIds.has(spec.id));
        await withSetupRpcRegistrations(manager => {
            const missing = specs.flatMap(spec => [spec.bindings.rpcMethod, ...(spec.bindings.rpcMethodAliases ?? [])]
                .filter(method => !manager.hasHandler(method))
                .map(method => ({ actionId: spec.id, method })));
            expect(missing).toEqual([]);
        });
    });

    it.each([false, true, undefined])('retains the Run-start producer cause and effect evidence (%s) without private details', effectAttempted => {
        const failureCause = { phase: 'action.automations.admission', errorClass: 'Error',
            errorCode: 'target_unavailable', httpStatus: null, nativeErrorReason: 'action_automation_owner_unavailable' } as const;
        const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' } };
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'target_unavailable',
            error: 'target_unavailable', failureCause, ...(effectAttempted === undefined ? {} : { effectAttempted }),
            details: { ...details, credential: 'PRIVATE_CREDENTIAL' } });
        expect(module.unwrapActionResultForRpc('execution.run.start', failure)).toEqual({
            ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', failureCause,
            ...(effectAttempted === undefined ? {} : { effectAttempted }), details,
        });
    });

    it.each([
        { label: 'typed diagnostic', details: { diagnostics: [{ code: 'transcript_missing', details: { pathKind: 'transcript_file' } }] }, public: true },
        { label: 'typed diagnostic with existing recovery', details: {
            diagnostics: [{ code: 'transcript_missing', details: { pathKind: 'transcript_file' } }],
            handoffRecovery: { kind: 'session_handoff_source_stopped' },
        }, public: true },
        { label: 'extra private field', details: { diagnostics: [{ code: 'transcript_missing', details: { pathKind: 'transcript_file', credential: 'private' } }] }, public: false },
        { label: 'unknown path kind', details: { diagnostics: [{ code: 'transcript_missing', details: { pathKind: '/private/root' } }] }, public: false },
        { label: 'unknown lookup code', details: { diagnostics: [{ code: 'ENOENT', details: { pathKind: 'transcript_file' } }] }, public: false },
        { label: 'raw vendor details', details: { vendorCode: 'UNAUTHORED_VENDOR_CODE', credential: 'private' }, public: false },
    ])('projects a handoff refusal with $label', ({ details, public: isPublic }) => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'source_export_failed',
            error: 'Source export failed', details,
            failureCause: { phase: 'session_handoff.source_export', errorClass: 'Error', errorCode: 'handoff_failed', httpStatus: null } });
        const { details: _privateDetails, ...envelope } = failure;
        expect(module.unwrapActionResultForRpc('session.handoff', failure)).toEqual(isPublic ? failure : envelope);
        expect(module.unwrapActionResultForRpc('projects.script.run', failure)).toEqual(envelope);
        const wrongCode = { ...envelope, errorCode: 'handoff_failed' };
        expect(module.unwrapActionResultForRpc('session.handoff', { ...failure, errorCode: wrongCode.errorCode })).toEqual(wrongCode);
    });

    it.each(handoffTargetImportDetailsCases)('projects a target import refusal with $label', ({ details, public: isPublic }) => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'target_identity_conflict',
            error: 'Target import refused', details,
            failureCause: { phase: 'session_handoff.target_import', errorClass: 'Error',
                errorCode: 'target_identity_conflict', httpStatus: null } });
        const { details: _privateDetails, ...envelope } = failure;
        expect(module.unwrapActionResultForRpc('session.handoff', failure)).toEqual(isPublic ? failure : envelope);
        expect(module.unwrapActionResultForRpc('projects.script.run', failure)).toEqual(envelope);
        const wrongCode = { ...envelope, errorCode: 'source_export_failed' };
        expect(module.unwrapActionResultForRpc('session.handoff', { ...failure, errorCode: wrongCode.errorCode })).toEqual(wrongCode);
        if (isPublic) {
            const replay = { ...failure, details: { ...details, handoffRecovery: { kind: 'session_handoff_source_stopped' } } };
            expect(module.unwrapActionResultForRpc('session.handoff', replay)).toEqual(replay);
        }
    });

    it('preserves public Run Action quota details through RPC projection', () => {
        const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'usage_limit', source: 'usage_limit', usageLimit: { v: 1, quotaScope: 'account',
                recoverability: 'wait', limitCategory: 'usage_limit', resetAtMs: 1_794_340_800_000, retryAfterMs: null } };
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'usage_limit', error: 'Quota exhausted',
            details: { runtimeIssueV1, providerBody: 'private body' } });
        expect(module.unwrapActionResultForRpc('execution.run.action', failure)).toEqual({
            ok: false, errorCode: 'usage_limit', error: 'Quota exhausted',
            details: { runtimeIssueV1 },
        });
    });

    it.each(['execution.run.send', 'execution.run.ensure'] as const)('says why the shared account refused a stopped Run (%s)', actionId => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'session_team_credential_binding_rejected',
            error: 'Team credential binding refused', details: { reason: 'access_removed', credential: 'private' } });
        expect(module.unwrapActionResultForRpc(actionId, failure)).toEqual({ ok: false,
            errorCode: 'session_team_credential_binding_rejected', error: 'Team credential binding refused', details: { reason: 'access_removed' } });
        expect(module.unwrapActionResultForRpc(actionId, { ...failure, details: { reason: 'private reason' } })).not.toHaveProperty('details');
    });

    it('keeps only the declared reachability facts at the Action RPC failure sink', () => {
        const busy = { ok: false as const, errorCode: 'effect_in_progress', error: 'effect_in_progress',
            effectAttempted: false, details: { actionOperationId: 'held-owner-compose' } };
        const setup = { ok: false as const, errorCode: 'plan_changed', error: 'plan_changed',
            effectAttempted: true, details: { setupOutcome: 'applied' } };
        for (const failure of [busy, setup]) {
            for (const effectAttempted of [false, true, undefined]) {
                const parsed = ActionExecuteFailureSchema.parse({ ...failure, effectAttempted });
                expect(module.unwrapActionResultForRpc('machines.reachability.configure', parsed)).toEqual(parsed);
            }
            const parsed = ActionExecuteFailureSchema.parse(failure);
            expect(module.unwrapActionResultForRpc('machines.reachability.inspect', parsed)).not.toHaveProperty('details');
            expect(module.unwrapActionResultForRpc('machines.reachability.configure', { ...parsed,
                details: { ...failure.details, credential: 'must-not-cross' } })).not.toHaveProperty('details');
        }
        for (const refused of [
            { ...busy, errorCode: 'plan_changed' },
            { ...busy, details: { actionOperationId: '' } },
            { ...setup, errorCode: 'effect_in_progress' },
            { ...setup, details: { setupOutcome: 'not-applied' } },
        ]) {
            expect(module.unwrapActionResultForRpc('machines.reachability.configure', refused)).not.toHaveProperty('details');
        }
    });

    it('retains closed native observation failures for reachability review and configure', () => {
        const failure = { ok: false as const, errorCode: 'required_fact_unavailable', error: 'required_fact_unavailable',
            effectAttempted: false, details: { requiredFact: 'caddyContainer',
                failure: { kind: 'native_observation_unavailable', reason: 'required_fact_unavailable',
                    requiredFact: 'caddyContainer', errorCode: 'ENOENT' },
                remedy: 'Restore the selected Docker engine observation.' } };
        for (const actionId of ['machines.reachability.inspect', 'machines.reachability.configure'] as const) {
            expect(module.unwrapActionResultForRpc(actionId, failure)).toEqual(failure);
            expect(module.unwrapActionResultForRpc(actionId, { ...failure,
                details: { ...failure.details, stderr: 'private native output' } })).not.toHaveProperty('details');
            expect(module.unwrapActionResultForRpc(actionId, { ...failure,
                details: { ...failure.details, failure: { ...failure.details.failure, errorCode: 'private native output' } } }))
                .not.toHaveProperty('details');
        }
    });

    it('keeps only closed filesystem custody details at the Action RPC failure sink', () => {
        const failure = { ok: false as const, errorCode: 'filesystem_identity_custody_unavailable',
            error: 'Filesystem admission refused', details: { reason: 'requester_identity_unavailable' } };
        expect(module.unwrapActionResultForRpc('daemon.filesystem.readFile', failure)).toEqual(failure);
        expect(module.unwrapActionResultForRpc('daemon.filesystem.readFile', { ...failure,
            details: { ...failure.details, path: '/private' } })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('daemon.filesystem.readFile', { ...failure,
            errorCode: 'request_failed' })).not.toHaveProperty('details');
    });

    it('retains only strict declared machine-skill acknowledgements in RPC failures', () => {
        for (const [actionId, details] of [
            ['skills.machine.install', { receipts: [{ root: '/native/skills', path: '/native/skills/lint', digest: 'digest' }] }],
            ['skills.machine.uninstall', { removed: ['/native/skills/lint'] }],
        ] as const) {
            const failure = { ok: false as const, errorCode: 'conflict', error: 'conflict', details };
            expect(ActionExecuteFailureSchema.parse(module.unwrapActionResultForRpc(actionId, failure))).toEqual(failure);
            expect(module.unwrapActionResultForRpc(actionId, { ...failure, details: { ...details, secret: 'private' } }))
                .not.toHaveProperty('details');
            expect(module.unwrapActionResultForRpc(actionId, { ...failure, details: { receipts: 'malformed' } }))
                .not.toHaveProperty('details');
        }
        expect(module.unwrapActionResultForRpc('memory.search', {
            ok: false, errorCode: 'conflict', error: 'conflict', details: { removed: ['/native/skills/lint'] },
        })).not.toHaveProperty('details');
    });

    it('projects only code-bound worker refusal facts for finite Project Actions', async () => {
        const failure = { ok: false as const, errorCode: 'not_accepting', error: 'not_accepting',
            details: { kind: 'no_worker_can_accept', unavailable: 'ask', reason: 'not_accepting' } };
        expect(module.unwrapActionResultForRpc('projects.script.run', failure)).toEqual(failure);
        expect(module.unwrapActionResultForRpc('session.spawn_new', failure)).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('projects.script.run', { ...failure,
            errorCode: 'process_exit_nonzero' })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('projects.script.run', { ...failure,
            details: { ...failure.details, credential: 'private' } })).not.toHaveProperty('details');
        const scriptReview = { ok: false as const, errorCode: 'project_script_effect_changed', error: 'project_script_effect_changed',
            details: { kind: 'pendingApproval', code: 'project_script_effect_changed', reviewedEffectDigest: 'script',
                reviewedEffect: { command: { kind: 'command', command: 'echo changed' } } } };
        expect(module.unwrapActionResultForRpc('projects.script.run', scriptReview)).toEqual(scriptReview);
        expect(module.unwrapActionResultForRpc('projects.script.run', { ...scriptReview,
            errorCode: 'project_setup_effect_changed' })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('projects.script.run', { ...scriptReview,
            details: { ...scriptReview.details, consentScope: 'untilChanged' } })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('session.spawn_new', scriptReview)).not.toHaveProperty('details');
    });
    it('keeps only the validated committed spawn outcome in source-key waiting failures', async () => {
        const source = { type: 'success', disposition: 'created', sessionId: 'c111111111111111111111111',
            executionTarget: { serverId: 'home', machineId: 'machine' },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        const failure = { ok: false as const, errorCode: 'session_follow_source_key_preparation_waiting',
            error: 'session_follow_source_key_preparation_waiting', details: {
                status: 'waiting', reason: 'source_key_unavailable', edgeCommitted: true, source,
                secret: 'must-not-cross-the-boundary',
            } };
        expect(module.unwrapActionResultForRpc('session.spawn_new', failure)).toEqual({
            ...failure, details: { status: 'waiting', reason: 'source_key_unavailable', edgeCommitted: true, source },
        });
        expect(module.unwrapActionResultForRpc('session.spawn_new', { ...failure,
            details: { ...failure.details, source: { ...source, secret: 'invalid-spawn-dto' } },
        })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('memory.search', failure)).not.toHaveProperty('details');
    });

    it('lets one compatibility seam reject an alias request before canonical Action dispatch', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: null }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            actionSpecs: [{
                id: 'session.handoff',
                surfaces: { rpc: true },
                bindings: {
                    rpcMethod: 'daemon.sessionHandoff.start.v3',
                    rpcMethodAliases: ['daemon.sessionHandoff.start'],
                },
            }],
            mapRequestForMethod: ({ method, input }) => method.endsWith('.v3')
                ? { accepted: true, input }
                : { accepted: false, response: { ok: false, errorCode: 'invalid_request' } },
        });

        await expect(handlers.get('daemon.sessionHandoff.start')?.({ currentOnly: true }))
            .resolves.toEqual({ ok: false, errorCode: 'invalid_request' });
        expect(execute).not.toHaveBeenCalled();

        await expect(handlers.get('daemon.sessionHandoff.start.v3')?.({ currentOnly: true }))
            .resolves.toBeNull();
        expect(execute).toHaveBeenCalledOnce();
    });

    it('projects only strict execution-run start certainty across the generated RPC seam', async () => {
        const childChoice = projectExecutionRunChildChoiceV1({ agentTargetKey: 'agent:happier.agent.claude/claude' });
        const choiceFailure = { ok: false as const, errorCode: 'execution_run_child_choice_required',
            error: 'execution_run_child_choice_required', details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' },
                childChoice, secret: 'must-not-cross-the-rpc-boundary' } };
        expect(module.unwrapActionResultForRpc('execution.run.start', choiceFailure)).toEqual({ ...choiceFailure,
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, childChoice } });
        expect(module.unwrapActionResultForRpc('execution.run.ensure_or_start', choiceFailure)).toEqual({ ...choiceFailure,
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, childChoice } });
        expect(module.unwrapActionResultForRpc('execution.run.ensure_or_start', { ...choiceFailure,
            details: { ...choiceFailure.details, executionRunStart: { v: 2, runCreation: 'noRunCreated' } } }))
            .toEqual({ ...choiceFailure, details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' }, childChoice } });
        expect(module.unwrapActionResultForRpc('execution.run.ensure_or_start', {
            ok: false, errorCode: 'execution_run_not_found', error: 'Run not found',
        })).not.toHaveProperty('details');
        expect(module.unwrapActionResultForRpc('execution.run.start', { ...choiceFailure,
            details: { ...choiceFailure.details, childChoice: { ...childChoice, secret: 'private' } } }))
            .toEqual({ ...choiceFailure, details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } });
        expect(module.unwrapActionResultForRpc('execution.run.start', {
            ok: false,
            errorCode: 'execution_run_target_unavailable',
            error: 'execution_run_target_unavailable',
            details: {
                executionRunStart: { v: 1, runCreation: 'noRunCreated' },
                secret: 'must-not-cross-the-rpc-boundary',
            },
        })).toEqual({
            ok: false,
            errorCode: 'execution_run_target_unavailable',
            error: 'execution_run_target_unavailable',
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
        });
        expect(module.unwrapActionResultForRpc('execution.run.start', {
            ok: false,
            errorCode: 'execution_run_target_unavailable',
            error: 'execution_run_target_unavailable',
            details: { executionRunStart: { v: 2, runCreation: 'noRunCreated' } },
        })).toEqual({
            ok: false,
            errorCode: 'execution_run_target_unavailable',
            error: 'execution_run_target_unavailable',
            details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
        });
        expect(module.unwrapActionResultForRpc('memory.search', {
            ok: false,
            errorCode: 'action_failed',
            error: 'action_failed',
            details: { secret: 'must-not-cross-the-rpc-boundary' },
        })).toEqual({
            ok: false,
            errorCode: 'action_failed',
            error: 'action_failed',
        });
    });

    it('classifies generated start-RPC input rejection before Action execution as no-run-created', async () => {
        const execute = vi.fn();
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            actionSpecs: [{
                id: 'execution.run.start',
                surfaces: { rpc: true },
                bindings: { rpcMethod: 'execution.run.start.test' },
                surfaceBindings: {
                    rpc: {
                        inputSchema: z.strictObject({ instructions: z.string().check(z.minLength(1)) }),
                        decodeInput: (input) => input,
                        outputSchema: z.unknown(),
                        encodeOutput: (result) => result,
                    },
                },
            }],
        });

        await expect(handlers.get('execution.run.start.test')?.({ instructions: '' })).resolves.toEqual({
            ok: false,
            errorCode: 'invalid_action_transport_input',
            error: 'invalid_action_transport_input',
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('decodes released RPC input to semantic Action input and encodes the transport result', async () => {
        const execute = vi.fn(async () => ({
            ok: true as const,
            result: { operationId: 'operation-1', presentation: { state: 'running' } },
        }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            actionSpecs: [{
                id: 'sessions.external.operation.status.get',
                surfaces: { rpc: true },
                bindings: { rpcMethod: 'daemon.externalSessions.operation.status' },
                surfaceBindings: {
                    rpc: {
                        inputSchema: z.strictObject({ privateOperationId: z.string().check(z.minLength(1)) }),
                        decodeInput: (input) => ({
                            operationId: (input as { privateOperationId: string }).privateOperationId,
                        }),
                        outputSchema: z.strictObject({ privateOperationId: z.string(), state: z.string() }),
                        encodeOutput: (result) => ({
                            privateOperationId: (result as { operationId: string }).operationId,
                            state: (result as { presentation: { state: string } }).presentation.state,
                        }),
                    },
                },
            }],
        });

        await expect(handlers.get('daemon.externalSessions.operation.status')?.({
            privateOperationId: 'operation-1',
        })).resolves.toEqual({
            privateOperationId: 'operation-1',
            state: 'running',
        });
        expect(execute).toHaveBeenCalledWith(
            'sessions.external.operation.status.get',
            { operationId: 'operation-1' },
            { surface: 'rpc', authority: 'account_automation' },
        );
    });

    it('rejects invalid released input and invalid encoded output at the RPC binding seam', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { semantic: true } }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            actionSpecs: [{
                id: 'sessions.external.operation.status.get',
                surfaces: { rpc: true },
                bindings: { rpcMethod: 'daemon.externalSessions.operation.status' },
                surfaceBindings: {
                    rpc: {
                        inputSchema: z.strictObject({ transportId: z.string().check(z.minLength(1)) }),
                        decodeInput: (input) => input,
                        outputSchema: z.strictObject({ transportResult: z.string() }),
                        encodeOutput: () => ({ leakedPrivateState: true }),
                    },
                },
            }],
        });
        const handler = handlers.get('daemon.externalSessions.operation.status');

        await expect(handler?.({ transportId: '' })).resolves.toEqual({
            ok: false,
            errorCode: 'invalid_action_transport_input',
            error: 'invalid_action_transport_input',
        });
        expect(execute).not.toHaveBeenCalled();

        await expect(handler?.({ transportId: 'operation-1' })).resolves.toEqual({
            ok: false,
            errorCode: 'invalid_action_transport_output',
            error: 'invalid_action_transport_output',
        });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('threads the canonical RPC cancellation signal into Action execution', async () => {
        const execute = vi.fn(async () => ({
            ok: true as const,
            result: { ok: true },
        }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            actionSpecs: [{
                id: 'sessions.external.takeover.start',
                surfaces: { rpc: true },
                bindings: { rpcMethod: 'daemon.externalSessions.takeover.start' },
            }],
        });
        const controller = new AbortController();

        await handlers.get('daemon.externalSessions.takeover.start')?.(
            { request: { idempotencyKey: 'takeover-1' } },
            { signal: controller.signal },
        );

        expect(execute).toHaveBeenCalledWith(
            'sessions.external.takeover.start',
            { request: { idempotencyKey: 'takeover-1' } },
            {
                surface: 'rpc',
                authority: 'account_automation',
                signal: controller.signal,
            },
        );
    });

    it('registers scoped ActionSpec RPC rows through the shared dispatch adapter', async () => {

        const calls: unknown[] = [];
        const actionExecutor: RpcActionExecutor = {
            execute: async (actionId, input, context) => {
                calls.push({ actionId, input, context });
                return { ok: true, result: { actionId, input } };
            },
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            actionSpecs: [
                {
                    id: 'sessions.subagents.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.list' },
                },
                {
                    id: 'approval.request.decide',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'approval.request.decide' },
                },
                {
                    id: 'session.permission.respond',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'session.permission.respond' },
                },
            ],
            actionIds: ['sessions.subagents.list', 'approval.request.decide'],
        });

        expect([...handlers.keys()]).toEqual([
            'sessions.subagents.list',
            'approval.request.decide',
        ]);

        await expect(handlers.get('sessions.subagents.list')?.({
            parentSessionId: 'parent-session',
            sessionId: 'child-session',
        })).resolves.toEqual({
            actionId: 'sessions.subagents.list',
            input: {
                parentSessionId: 'parent-session',
                sessionId: 'child-session',
            },
        });
        await expect(handlers.get('approval.request.decide')?.({
            serverId: 'server-1',
        })).resolves.toEqual({
            actionId: 'approval.request.decide',
            input: { serverId: 'server-1' },
        });

        expect(calls).toEqual([
            {
                actionId: 'sessions.subagents.list',
                input: {
                    parentSessionId: 'parent-session',
                    sessionId: 'child-session',
                },
                context: {
                    defaultSessionId: 'parent-session',
                    surface: 'rpc',
                    authority: 'account_automation',
                },
            },
            {
                actionId: 'approval.request.decide',
                input: { serverId: 'server-1' },
                context: {
                    serverId: 'server-1',
                    surface: 'rpc',
                    authority: 'account_automation',
                },
            },
        ]);
    });

    it('keeps raw direct Action requests unchanged when targeted requests are enabled', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { state: 'paused' } }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            targetMachineId: 'machine-1',
            actionSpecs: [{
                id: 'workflow.run.pause',
                surfaces: { rpc: true },
                bindings: { rpcMethod: 'workflow.run.pause' },
            }],
        });
        const input = {
            runId: '11111111-1111-4111-8111-111111111111',
            expectedRevision: 2,
        };

        await expect(handlers.get('workflow.run.pause')?.(input)).resolves.toEqual({ state: 'paused' });
        expect(execute).toHaveBeenCalledWith(
            'workflow.run.pause',
            input,
            { surface: 'rpc', authority: 'account_automation' },
        );
    });

    it('opens the targeted envelope origin session into the execution context', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { admission: 'created' } }));
        const { handlers, rpcHandlerManager } = createRpcHarness();
        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute },
            targetMachineId: 'machine-1',
            actionSpecs: [{ id: 'workflow.run.start', surfaces: { rpc: true }, bindings: { rpcMethod: 'workflow.run.start' } }],
        });
        const input = { runId: '11111111-1111-4111-8111-111111111111' };
        const target = { kind: 'machine' as const, machineId: 'machine-1' };

        await handlers.get('workflow.run.start')?.({ v: 1, kind: 'targeted_action_rpc', input, target, defaultSessionId: 'session-a' });
        expect(execute).toHaveBeenCalledWith('workflow.run.start', input,
            expect.objectContaining({ defaultSessionId: 'session-a', externalActionTarget: target }));
    });

    it('registers supplied ActionSpec bindings matched by RPC method scope rather than action ids', async () => {

        const actionExecutor: RpcActionExecutor = {
            execute: async (actionId, input) => ({ ok: true, result: { actionId, input } }),
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            scopes: SUBAGENT_RPC_SCOPES,
            actionSpecs: [
                {
                    id: 'sessions.subagents.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.inspect' },
                },
                {
                    id: 'approval.request.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'approval.request.inspect' },
                },
            ],
        });

        expect([...handlers.keys()]).toEqual(['sessions.subagents.inspect']);
        await expect(handlers.get('sessions.subagents.inspect')?.({
            sessionId: 'session-1',
        })).resolves.toEqual({
            actionId: 'sessions.subagents.list',
            input: { sessionId: 'session-1' },
        });
    });

    it('does not register runtime ActionSpec rows while their rpc surface is disabled', async () => {

        const actionExecutor: RpcActionExecutor = {
            execute: async (actionId, input) => ({ ok: true, result: { actionId, input } }),
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            scopes: [{
                id: 'fixture.runtime',
                methodPrefixes: ['browser.', 'session.'],
            }],
            actionIds: ['browser.navigate', 'session.list'],
            actionSpecs: [
                {
                    id: 'browser.navigate',
                    surfaces: { rpc: false },
                    bindings: { rpcMethod: 'browser.navigate' },
                },
                {
                    id: 'session.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'session.list' },
                },
            ],
        });

        expect([...handlers.keys()]).toEqual(['session.list']);
        expect(handlers.has('browser.navigate')).toBe(false);
    });

    it('registers review-comment ActionSpec rows through required generic scopes', async () => {

        const calls: unknown[] = [];
        const actionExecutor: RpcActionExecutor = {
            execute: async (actionId, input, context) => {
                calls.push({ actionId, input, context });
                return { ok: true, result: { actionId, input } };
            },
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            scopes: REQUIRED_GENERIC_ACTION_SPEC_RPC_SCOPES,
            actionIds: REVIEW_COMMENT_ACTION_IDS,
            actionSpecs: REVIEW_COMMENT_ACTION_IDS.map((actionId) => ({
                id: actionId,
                surfaces: { rpc: true },
                bindings: { rpcMethod: actionId },
            })),
        });

        expect([...handlers.keys()]).toEqual([...REVIEW_COMMENT_ACTION_IDS]);
        await expect(handlers.get('reviews.comments.create')?.({
            projectId: 'project-1',
        })).resolves.toEqual({
            actionId: 'reviews.comments.create',
            input: { projectId: 'project-1' },
        });
        expect(calls).toEqual([
            {
                actionId: 'reviews.comments.create',
                input: { projectId: 'project-1' },
                context: { surface: 'rpc', authority: 'account_automation' },
            },
        ]);
    });

    it('honors scope exclusions for typed ABI exceptions', async () => {

        const actionExecutor: RpcActionExecutor = {
            execute: async () => ({ ok: true, result: null }),
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            scopes: [
                {
                    id: 'fixture.externalSessions',
                    methodPrefixes: ['daemon.externalSessions.'],
                    excludedMethods: ['daemon.externalSessions.takeover'],
                },
            ],
            exceptions: [],
            actionSpecs: [
                {
                    id: 'sessions.external.candidates.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'daemon.externalSessions.candidates.list' },
                },
                {
                    id: 'sessions.external.takeover',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY },
                },
            ],
        });

        expect([...handlers.keys()]).toEqual(['daemon.externalSessions.candidates.list']);
    });

    it('registers ActionSpec RPC aliases through the same action handler', async () => {

        const calls: unknown[] = [];
        const actionExecutor: RpcActionExecutor = {
            execute: async (actionId, input) => {
                calls.push({ actionId, input });
                return { ok: true, result: { actionId, input } };
            },
        };
        const { handlers, rpcHandlerManager } = createRpcHarness();

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            scopes: [
                {
                    id: 'fixture.externalSessions',
                    methodPrefixes: ['daemon.externalSessions.'],
                },
            ],
            exceptions: [],
            actionSpecs: [
                {
                    id: 'sessions.external.candidates.list',
                    surfaces: { rpc: true },
                    bindings: {
                        rpcMethod: 'daemon.externalSessions.candidates.list',
                        rpcMethodAliases: ['daemon.directSessions.candidates.list'],
                    },
                },
            ],
        });

        expect([...handlers.keys()]).toEqual([
            'daemon.externalSessions.candidates.list',
            'daemon.directSessions.candidates.list',
        ]);

        await expect(handlers.get('daemon.externalSessions.candidates.list')?.({
            machineId: 'machine-1',
        })).resolves.toEqual({
            actionId: 'sessions.external.candidates.list',
            input: { machineId: 'machine-1' },
        });
        expect(calls).toEqual([
            {
                actionId: 'sessions.external.candidates.list',
                input: { machineId: 'machine-1' },
            },
        ]);
    });

    it('leaves detached history deletion with its retained Run registrar', () => {
        const { handlers, rpcHandlerManager } = createRpcHarness();
        const retainedRunOwner = async () => ({ success: true });
        rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_DELETE, retainedRunOwner);
        expect(() => module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor: { execute: async () => { throw new Error('Must not recurse through the host Action transport'); } },
            methods: [SESSION_RPC_METHODS.SESSION_DELETE],
        })).not.toThrow();
        expect(handlers.get(SESSION_RPC_METHODS.SESSION_DELETE)).toBe(retainedRunOwner);
    });

    it('skips canonical typed exceptions and rejects duplicate ActionSpec RPC bindings', async () => {

        const { handlers, rpcHandlerManager } = createRpcHarness();
        const actionExecutor: RpcActionExecutor = {
            execute: async () => ({ ok: true, result: null }),
        };

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            actionSpecs: [
                {
                    id: 'sessions.external.takeover',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY },
                },
            ],
        });

        expect([...handlers.keys()]).toEqual([]);

        expect(() => module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            actionSpecs: [
                {
                    id: 'sessions.subagents.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.list' },
                },
                {
                    id: 'sessions.subagents.get',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.list' },
                },
            ],
        })).toThrow(/duplicate_action_spec_rpc_method/);
    });

    it('rejects duplicate registrations across scoped registrar calls', async () => {

        const { rpcHandlerManager } = createRpcHarness();
        const actionExecutor: RpcActionExecutor = {
            execute: async () => ({ ok: true, result: null }),
        };

        module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            actionSpecs: [
                {
                    id: 'sessions.subagents.list',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.list' },
                },
            ],
        });

        expect(() => module.registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionExecutor,
            actionSpecs: [
                {
                    id: 'sessions.subagents.get',
                    surfaces: { rpc: true },
                    bindings: { rpcMethod: 'sessions.subagents.list' },
                },
            ],
        })).toThrow(/duplicate_action_spec_rpc_method/);
    });
});
