import { cp, mkdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { resolveMemberReviewWorkRoot } from '@/daemon/agentRuntime/memberReviewWorkPath';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod/mini';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { AgentExecutionRunEvent, AgentExecutionRunOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { loadAdmittedPluginProcessRegistrations } from '@/plugins/runtime/lifecycle/activation/admittedProcessPlugins';
import { createMemberReviewServices, type MemberReviewTool } from '@/plugins/runtime/invocation/services/memberReviewServices';
import { resolveAgentContributionQualifiedId } from '@/plugins/projection/registry/agentRoutingIdentity';
import { projectNestedRunnerExecutable } from '@/packagedRuntime/managedTools/nestedRunnerExecutable';
import type { MemberFiniteReviewWork } from '@/daemon/executionRunRegistry';
import { ensureProtectedLocalStateDirectory, verifyProtectedLocalStatePath } from '@/utils/fs/protectedLocalState';
import { createNativeAgentInvocationContext } from './nativeAgentExecutionRun';

type CreateReview = Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>;
type ReviewRunner = Awaited<ReturnType<NonNullable<CreateReview['resolveRunnerExecutable']>>>;
export type MemberReviewOpenInput = Pick<CreateReview, 'kind' | 'runId' | 'cwd' | 'profile' | 'input'
    | 'runnerAgentTarget' | 'modelSelection' | 'configuration' | 'providerBinding'
    | 'runnerConnectedAccountMaterialization' | 'runnerConnectedAccountPurposes' | 'launchEnvironment'>;

export type MemberReviewRegistration = Readonly<{
    generation: number;
    plugin: AdmittedBackgroundServicePlugin;
    agentId: string;
    localAgentId: string;
}>;

const operationSchema = z.strictObject({
    registration: z.custom<MemberReviewRegistration>(),
    requesterAccountId: z.string(),
    request: z.custom<MemberReviewOpenInput>(),
    managedTool: z.optional(z.custom<MemberReviewTool>()),
    runner: z.optional(z.custom<ReviewRunner>()),
    work: z.optional(z.custom<MemberFiniteReviewWork>()),
    environmentKeys: z.array(z.string()),
});
export type MemberReviewEffectRequest = z.infer<typeof operationSchema>;
const expirySchema = z.strictObject({ expireWorkKey: z.string().check(z.regex(/^[a-f0-9]{64}$/)) });

type ReviewTerminal = Extract<AgentExecutionRunEvent, { kind: 'run-complete' | 'run-failed' | 'run-cancelled' }>;
type ReviewRecord = AgentExecutionRunEvent | Readonly<{ kind: 'review-work-prepared'; runId: string }>;
// The terminal event is published only after the finite body and plugin have settled.
function isTerminal(event: AgentExecutionRunEvent): event is ReviewTerminal {
    return event.kind === 'run-complete' || event.kind === 'run-failed' || event.kind === 'run-cancelled';
}

async function prepareReviewDirectory(work: MemberFiniteReviewWork): Promise<void> {
    const root = dirname(work.directory);
    let created = false;
    try {
        if (work.phase === 'continue') await verifyProtectedLocalStatePath(work.source, 'directory');
        await ensureProtectedLocalStateDirectory(dirname(root));
        await mkdir(root, { mode: 0o700 });
        created = true;
        if (work.phase === 'continue') {
            await cp(work.source, work.directory, { recursive: true, force: false, errorOnExist: true });
        } else {
            await mkdir(work.directory, { mode: 0o700 });
        }
    } catch {
        if (created) await rm(root, { recursive: true, force: true }).catch(() => undefined);
        throw new PluginError({ code: 'review_work_unavailable', message: 'The Review Run could not open its saved work.' });
    }
}

async function executeReview(operation: MemberReviewEffectRequest, signal: AbortSignal,
    write: (event: ReviewRecord) => void): Promise<ReviewTerminal> {
    const { request, requesterAccountId, managedTool, runner, environmentKeys, work } = operation;
    const { registration: { plugin, generation, agentId, localAgentId } } = operation;
    const pluginId = plugin.target.pluginId;
    const loaded = await loadAdmittedPluginProcessRegistrations([plugin], generation,
        () => { throw new Error('Review effects have no host invocation services'); });
    let disposableWork: string | undefined;
    try {
        signal.throwIfAborted();
        const lease = loaded.agentRuntimesByAgentId.get(agentId);
        if (!lease?.hasPrimaryRuntime || lease.pluginId !== pluginId || lease.localAgentId !== localAgentId) {
            throw new PluginError({ code: 'plugin_agent_operation_undeclared' });
        }
        const { services } = createMemberReviewServices({
            plugin, requesterAccountId, managedTool, workspace: request.cwd, signal, correlationId: request.runId,
            contribution: { id: localAgentId, qualifiedId: resolveAgentContributionQualifiedId({ pluginId, localId: localAgentId }) },
        });
        const agent = await lease.createRuntime({ signal });
        const context = createNativeAgentInvocationContext({ lease, runId: request.runId, signal, services, invokedAtMs: Date.now() });
        const values = Object.fromEntries(environmentKeys.flatMap(key => {
            const value = process.env[key];
            return value === undefined ? [] : [[key, value]];
        }));
        const markPrepared = async () => {
            write({ kind: 'review-work-prepared', runId: request.runId });
            disposableWork = undefined;
        };
        if (work) {
            await prepareReviewDirectory(work);
            disposableWork = dirname(work.directory);
            signal.throwIfAborted();
            if (work.phase === 'continue') await markPrepared();
        }
        const runtime = await agent.executionRuns?.open({
            ...request,
            launchEnvironment: { values, unset: request.launchEnvironment?.unset ?? [] },
            ...(runner ? { resolveRunnerExecutable: async (name?: string) =>
                name ? projectNestedRunnerExecutable(runner.command, name, request.cwd, values) : runner } : {}),
            ...(work ? { openReviewWork: async () => ({ directory: work.directory, phase: work.phase, markPrepared }) } : {}),
        }, { ...context, requesterAccount: { accountId: requesterAccountId } });
        if (!runtime) throw new PluginError({ code: 'plugin_agent_operation_undeclared' });
        const terminal = Promise.withResolvers<ReviewTerminal>();
        const watcher = runtime.watch(event => {
            if (isTerminal(event)) terminal.resolve(event);
            else write(event);
        });
        try {
            const event = await terminal.promise;
            await runtime.waitForSettlement?.();
            return event;
        } finally {
            watcher.dispose();
            try { await runtime.dispose(); }
            catch { process.stderr.write('Review runtime cleanup failed.\n'); }
        }
    } finally {
        if (disposableWork) {
            try { await rm(disposableWork, { recursive: true, force: true }); }
            catch { process.stderr.write('Review work cleanup failed.\n'); }
        }
        try { await loaded.dispose(); }
        catch { process.stderr.write('Review handler cleanup failed.\n'); }
    }
}

/** One native operation, with the same request, record and cancel framing as member install. */
export async function runMemberReviewEffect(input: Readable, output: Writable, signal: AbortSignal): Promise<void> {
    const lines = createInterface({ input, crlfDelay: Infinity });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const write = (event: ReviewRecord) => { output.write(JSON.stringify(event) + '\n'); };
    let completion: Promise<void> | undefined;
    signal.addEventListener('abort', cancel, { once: true });
    try {
        signal.throwIfAborted();
        for await (const line of lines) {
            if (completion) {
                if (line !== 'cancel') throw new Error('Invalid member operation');
                cancel();
                continue;
            }
            const request: unknown = JSON.parse(line);
            const expiry = expirySchema.safeParse(request);
            if (expiry.success) {
                controller.signal.throwIfAborted();
                const root = resolveMemberReviewWorkRoot(homedir(), expiry.data.expireWorkKey);
                try { await verifyProtectedLocalStatePath(dirname(root), 'directory'); }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                        output.write(JSON.stringify({ kind: 'review-work-expired' }) + '\n');
                        return;
                    }
                    throw error;
                }
                controller.signal.throwIfAborted();
                await rm(root, { recursive: true, force: true });
                output.write(JSON.stringify({ kind: 'review-work-expired' }) + '\n');
                return;
            }
            const operation = operationSchema.parse(request);
            completion = executeReview(operation, controller.signal, write).then(write, error => {
                const base = { runId: operation.request.runId, sequence: 0, emittedAtMs: Date.now() };
                if (controller.signal.aborted) write({ ...base, kind: 'run-cancelled' });
                else write({ ...base, kind: 'run-failed', diagnostic: isPluginError(error)
                    ? { severity: 'error', code: error.code, message: error.message }
                    : { severity: 'error', code: 'agent_execution_run_failed' } });
            });
        }
    } finally {
        signal.removeEventListener('abort', cancel);
        lines.close();
        cancel();
        await completion;
    }
}
