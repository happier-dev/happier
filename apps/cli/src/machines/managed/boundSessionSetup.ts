import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import type { ManagedNativeBootstrapIO } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { findBuiltinNativeToolchainAdapterV1 } from '@happier-dev/protocol/plugins/contributions/projectNativeAdapters';
import { machineSetupSourceOriginKeyV1, projectMachineSetupSourceChangeExecutionV1,
    selectMachineSetupRecipeItemsV1,
    type MachineSetupSourceV1, type MachineSetupSourceFactsMapV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { PluginProjectedMachineRecipeEntryV1 } from '@happier-dev/protocol/daemon/machineSetupProjection';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { applyBoundMachineSetup, createBoundMachineSetupTarget, prepareBoundMachineSetupRecipePlans } from '../setup/boundMachineSetup';
import type { ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import { logger } from '@/ui/logger';
import { ManagedMachineControllerError } from './controllerErrors';
import { observeMachineSetupInitialPresence } from '../setup/initialPresence';
import { prepareMachineSetupSecretEnvironment, type MachineSetupSecretCustody } from '../setup/secretEnvironment';
import { isMachineSetupResultUnsettled } from '../setup/applyMachineSetup';

/** The Session's admitted transport owns every observation and effect. No
 * controller filesystem, environment, tool resolution or guest enrollment. */
export async function runBoundSessionSetup(input: Readonly<{
    machine: ManagedMachineFullV1; setup: MachineSetupV1; sessionId: string; requesterAccountId: string;
    transport: ManagedNativeBootstrapIO; binaryPath: string;
    ensureRecipeInterpreter?(): Promise<string>;
    platform: Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64'; home: string }>;
    recipes: readonly Pick<PluginProjectedMachineRecipeEntryV1, 'pluginId' | 'definition'>[];
    sourceFacts?: MachineSetupSourceFactsMapV1;
    savedSecrets?: MachineSetupSecretCustody;
    operation: ProjectSetupOperationContext; signal: AbortSignal;
    report(state: 'running' | 'succeeded' | 'failed', sourceFacts: MachineSetupSourceFactsMapV1, errorCode?: string): Promise<void>;
}>) {
    const { machine, signal, operation, platform } = input;
    if (!machine.preset || !machine.controller) throw new ManagedMachineControllerError('admission_unavailable');
    const operationId = operation.operationAcceptance?.operationId ?? operation.actionRequestId;
    if (!operationId) throw new ManagedMachineControllerError('admission_unavailable');
    const basis = { kind: 'boundSetup' as const, managedId: machine.id, sessionId: input.sessionId, operationId };
    const sources: MachineSetupSourceV1 = [{ kind: 'accountPreset', presetId: machine.preset.id,
        ...(machine.preset.setupRevision === undefined ? {} : { setupRevision: machine.preset.setupRevision }),
        presetRevision: machine.preset.revision, contentEncryptionMode: machine.preset.contentEncryptionMode, setup: input.setup }];
    const execution = projectMachineSetupSourceChangeExecutionV1(sources, sources, input.setup, [],
        { currentSourceFacts: input.sourceFacts, mode: 'recovery' });
    if (!execution.ok) throw new ManagedMachineControllerError(execution.errorCode);
    const sourceFacts = { ...input.sourceFacts };
    const completedScripts = new Set<number>();
    const origin = machineSetupSourceOriginKeyV1(sources[0]!);
    await input.report('running', sourceFacts);
    let outcomeUnconfirmed = false;
    let secrets: Awaited<ReturnType<typeof prepareMachineSetupSecretEnvironment>> | undefined;
    try {
        // App Setup currently requires accepted deployment children at the
        // enrolled Machine owner. A Session binding cannot supply those facts.
        if (execution.sources.some(setup => setup.items?.some(item => item.kind === 'app'))) {
            throw new ManagedMachineControllerError('machine_setup_app_preparation_unavailable');
        }
        const needsInterpreter = selectMachineSetupRecipeItemsV1([input.setup], [], execution.sources).some(entry => entry.execute);
        const secretsSettled = (input.savedSecrets
            ? prepareMachineSetupSecretEnvironment({ ...input.savedSecrets,
                sources: execution.sources, signal, isCurrent: async () => !signal.aborted })
            : Promise.resolve(undefined)).then(
            value => ({ status: 'fulfilled' as const, value }),
            reason => ({ status: 'rejected' as const, reason }),
        );
        let binaryPath: string;
        try {
            binaryPath = needsInterpreter && input.ensureRecipeInterpreter ? await input.ensureRecipeInterpreter() : input.binaryPath;
        } catch (error) {
            const settled = await secretsSettled;
            if (settled.status === 'fulfilled') secrets = settled.value;
            throw error;
        }
        const target = createBoundMachineSetupTarget({ transport: input.transport, administrator: true,
            effectCli: { binaryPath, operationId } });
        const [recipePlansResult, secretsResult] = await Promise.all([
            prepareBoundMachineSetupRecipePlans({ transport: input.transport, binaryPath,
                basis, sources: [input.setup], executionSources: execution.sources, recipes: input.recipes, signal })
                .then(value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason })),
            secretsSettled,
        ]);
        if (secretsResult.status === 'fulfilled') secrets = secretsResult.value;
        if (recipePlansResult.status === 'rejected') throw recipePlansResult.reason;
        if (secretsResult.status === 'rejected') throw secretsResult.reason;
        const recipePlans = recipePlansResult.value;
        const observed = observeMachineSetupInitialPresence(sources, recipePlans);
        sourceFacts[origin] = { ...observed[origin], ...sourceFacts[origin] };
        operation.operationOwnerUpdate.update({ progress: { phase: 'setup', label: 'Running setup' } });
        const result = await applyBoundMachineSetup({ homeId: machine.homeId, controllerMachineId: machine.controller.machineId,
            requesterAccountId: input.requesterAccountId, userHomeDirectory: platform.home, setup: input.setup, recipePlans,
            sourceChange: { currentSources: sources, sources, currentExclusions: [], currentSourceFacts: input.sourceFacts, mode: 'recovery' },
            target, basis, operation, signal, hostEnvironment: { HOME: platform.home }, platform: platform.os,
            ...(secrets?.environment ? { secretEnvironment: secrets.environment } : {}),
            environmentIo: (() => {
                const resolvedTools = new Map<string, Promise<Readonly<{ executablePath: string; args: readonly string[]; version: string }> | null>>();
                return { run: target.run, resolveTool: (tool: string, toolSignal?: AbortSignal) => {
                    const adapter = findBuiltinNativeToolchainAdapterV1(tool, platform.os);
                    if (!adapter || adapter.architecture !== platform.arch) return Promise.resolve(null);
                    const cached = resolvedTools.get(tool);
                    if (cached) return cached;
                    const probe = (async () => {
                        const exe = safeBashSingleQuote(adapter.executable);
                        const versionArgs = adapter.versionArgs.map(safeBashSingleQuote).join(' ');
                        const command = `p=$(command -v ${exe}) || exit 1; printf '%s\n' "$p"; cd ${safeBashSingleQuote(platform.home)} && HOME=${safeBashSingleQuote(platform.home)} "$p"${versionArgs ? ` ${versionArgs}` : ''} </dev/null`;
                        const probed = await input.transport.exec({ command, signal: toolSignal });
                        if (probed.status !== 0) return null;
                        const newlineIndex = probed.stdout.indexOf('\n');
                        const executablePath = (newlineIndex >= 0 ? probed.stdout.slice(0, newlineIndex) : probed.stdout).trim();
                        if (!executablePath.startsWith('/') || executablePath.includes('\n')) return null;
                        const versionStdout = newlineIndex >= 0 ? probed.stdout.slice(newlineIndex + 1) : '';
                        const value = new RegExp(adapter.versionPattern).exec(versionStdout)?.[1];
                        return value ? { executablePath, args: [] as readonly string[], version: value } : null;
                    })();
                    resolvedTools.set(tool, probe);
                    void probe.catch(() => { if (resolvedTools.get(tool) === probe) resolvedTools.delete(tool); });
                    return probe;
                } };
            })(),
            onScriptCompleted: index => { completedScripts.add(index); },
            onSetupApplied: (plans, result) => {
                if (!result.initialPresence) return;
                const actual = observeMachineSetupInitialPresence(sources, recipePlans.map(entry => ({ ...entry,
                    initialPresence: result.initialPresence![plans.indexOf(entry.plan)] ?? 'unknown' })));
                sourceFacts[origin] = { ...sourceFacts[origin], firstPresence: {
                    ...actual[origin]?.firstPresence, ...sourceFacts[origin]?.firstPresence,
                } };
            },
            isCurrent: async () => !signal.aborted,
        });
        if (!result.ok && isMachineSetupResultUnsettled(result)) {
            outcomeUnconfirmed = true;
            throw new ManagedMachineControllerError(result.errorCode, undefined, undefined, result.failureCause, result);
        }
        if (result.ok || completedScripts.size || result.errorCode === 'machine_setup_setup_failed') {
            sourceFacts[origin] = { ...sourceFacts[origin], pendingScripts: execution.sources[0]?.scripts?.flatMap((script, index) =>
                script.body && !completedScripts.has(index) ? [index] : []) ?? [] };
        }
        signal.throwIfAborted();
        if (!result.ok) throw new ManagedMachineControllerError(result.errorCode, undefined, undefined, result.failureCause, result);
        await input.report('succeeded', sourceFacts, undefined);
    } catch (error) {
        if (!outcomeUnconfirmed && !signal.aborted) {
            try {
                await input.report('failed', sourceFacts,
                    error instanceof ManagedMachineControllerError ? error.code : 'machine_setup_apply_failed');
            } catch (reportError) {
                logger.warn('[Machine setup] Bound outcome report failed', projectActionFailureCauseV1(reportError, 'machines.setup.apply'));
            }
        }
        throw error;
    } finally {
        secrets?.dispose();
    }
}
