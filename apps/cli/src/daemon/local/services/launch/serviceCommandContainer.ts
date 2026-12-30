import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentExecEnvAttachmentV1, ExecService } from '@happier-dev/plugin-sdk/exec';
import { authorizePluginExecLaunchForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { admitNativeServiceCommandForHost, type AdmittedServiceExecContextV1 } from './serviceCommand';
import { machineNativeEffectAdmission, type MachineNativeEffectContext } from './machineNativeEffectAdmission';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuse = (): never => { throw new PluginError({ code: 'service_admission_unavailable',
    message: 'The admitted native container command is unavailable' }); };

/** Retain the exact Engine container before starting a finite command or opening its pipes. */
export async function admitServiceCommandContainerForHost(input: Readonly<{
    context: MachineNativeEffectContext;
    signal?: AbortSignal;
    cwd: string;
    name: string;
    createArgs: readonly string[];
    env?: Readonly<Record<string, string>>;
    deploymentEnv?: DeploymentExecEnvAttachmentV1;
    stdin?: Uint8Array;
    stdinPreamble?: Uint8Array;
    secretValues?: readonly string[];
    redactNativeOutput?: true;
    rawStdout?: boolean;
    assertCurrent(): Promise<void>;
}>, owner: Readonly<{ exec: ExecService; io: ProjectNativeToolchainIo }>): Promise<AdmittedServiceExecContextV1> {
    const { name, createArgs, signal } = input;
    const tool = await owner.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
        cwd: input.cwd, ...(signal ? { signal } : {}) });
    let createLaunch: HostAuthorizedPluginExecLaunch | undefined;
    let startLaunch: HostAuthorizedPluginExecLaunch | undefined;
    let nativeId: string | undefined;
    let constructorDispatched = false;
    let construction: Promise<string> | undefined;
    let releasing: Promise<void> | undefined;
    let released = false;
    const native = (args: readonly string[], signal?: AbortSignal) => {
        const launch = createLaunch ?? refuse();
        const prefix = launch.nativeExecutablePrefix ?? launch.args.slice(0, launch.args.length - createArgs.length);
        return owner.io.run({ command: launch.command, args: [...prefix, ...args], cwd: launch.cwd!,
            env: launch.env, ...(signal ? { signal } : {}) });
    };
    const construct = () => construction ??= (async () => {
        signal?.throwIfAborted();
        const authorized = await authorizePluginExecLaunchForHost(owner.exec, { executable: tool.executable, args: createArgs, env: input.env,
            cwd: input.cwd, deploymentEnv: input.deploymentEnv }, { agentIsolation: null, signal });
        if (input.secretValues || (input.redactNativeOutput && !authorized.secretRedactionLease)) {
            // These values go through the attached stdin, outside the exec environment.
            const redaction = createProviderRedactionLease({ values: input.secretValues ?? [] });
            if (authorized.secretRedactionLease) redaction.add(authorized.secretRedactionLease.values());
            createLaunch = { ...authorized, secretRedactionLease: redaction,
                async release() {
                    try { await authorized.release(); } finally { redaction.close(); }
                } };
        } else createLaunch = authorized;
        await createLaunch.recheckInputs?.();
        signal?.throwIfAborted();
        constructorDispatched = true;
        // O-DEPLOY R2-F1: cancellation joins this finite constructor. Killing
        // its client before the Engine returns an id cannot prove absence.
        const result = await owner.io.run({ command: createLaunch.command, args: createLaunch.args,
            cwd: createLaunch.cwd!, env: createLaunch.env, ...(createLaunch.stdin ? { stdin: createLaunch.stdin } : {}) });
        if (result.exitCode !== 0 || !/^[a-f0-9]{64}$/u.test(result.stdout.trim())) return refuse();
        nativeId = result.stdout.trim();
        return nativeId;
    })();
    const read = async (signal?: AbortSignal) => {
        if (!nativeId) return refuse(); // Never infer absence from an outstanding/unknown constructor.
        const listed = await native(['ps', '--all', '--no-trunc', '--filter', `id=${nativeId}`, '--format', '{{.ID}}'], signal);
        if (listed.exitCode !== 0) return refuse();
        const ids = listed.stdout.trim().split('\n').filter(Boolean);
        if (!ids.length) return [];
        if (ids.length !== 1 || ids[0] !== nativeId) return refuse();
        const inspected = await native(['inspect', '--type', 'container', ...ids], signal);
        if (inspected.exitCode !== 0) return refuse();
        const rows: unknown = JSON.parse(inspected.stdout);
        if (!Array.isArray(rows) || rows.length !== ids.length || rows.some(row => !record(row)
            || !ids.includes(String(row.Id)) || row.Name !== `/${name}` || !record(row.State))) return refuse();
        return rows as (Record<string, unknown> & { Id: string; State: Record<string, unknown> })[];
    };
    const remove = async () => {
        const rows = await read();
        if (rows.some(row => !['created', 'exited', 'dead'].includes(String(row.State.Status)))) return refuse();
        if (rows.length && (await native(['container', 'rm', '--volumes', nativeId!])).exitCode !== 0) return refuse();
    };
    const stopNative = async () => {
        if (!construction) return;
        await construction;
        const rows = await read();
        if (rows.some(row => !['created', 'exited', 'dead'].includes(String(row.State.Status)))
            && (await native(['container', 'stop', nativeId!])).exitCode !== 0) return refuse();
        await remove();
    };
    const release = (): Promise<void> => {
        if (released) return Promise.resolve();
        if (releasing) return releasing;
        const work = (async () => {
            if (construction) { await construction; await remove(); }
            try { await startLaunch?.release(); } finally { await createLaunch?.release(); }
            released = true;
        })();
        releasing = work;
        // A fresh native reconciliation may join cleanup after a failed
        // removal; this is not a retry loop or replay of create/start.
        void work.catch(() => { if (releasing === work) releasing = undefined; });
        return work;
    };
    const observeNativeSettlement = async (signal?: AbortSignal) => {
        if (!construction) return true;
        if (!nativeId) return false;
        try { return (await read(signal)).every(row => ['created', 'exited', 'dead'].includes(String(row.State.Status))); }
        catch (error) { recordFailureCause(error, 'service.container.settlement'); return false; }
    };
    return admitNativeServiceCommandForHost({ context: input.context, ...(signal ? { signal } : {}),
        ...(input.rawStdout ? { rawStdout: true } : {}),
        assertCurrent: input.assertCurrent, stopNative, observeNativeSettlement,
        async launch() {
            try {
                const id = await construct();
                signal?.throwIfAborted();
                startLaunch = await authorizePluginExecLaunchForHost(owner.exec, { executable: tool.executable,
                    args: ['start', '--attach', '--interactive', id], cwd: input.cwd }, { agentIsolation: null, signal });
                const created = createLaunch!;
                if (startLaunch.secretRedactionLease) created.secretRedactionLease?.add(startLaunch.secretRedactionLease.values());
                return { ...startLaunch, ...(input.stdin ? { stdin: input.stdin } : {}),
                    ...(input.stdinPreamble ? { stdinPreamble: input.stdinPreamble } : {}), secretRedactionLease: created.secretRedactionLease,
                    async recheckInputs() { await startLaunch!.recheckInputs?.(); await created.recheckInputs?.(); }, release };
            } catch (error) {
                if (nativeId) {
                    try { await stopNative(); await release(); }
                    catch (cleanupError) {
                        recordFailureCause(cleanupError, 'service.container.cleanup');
                        machineNativeEffectAdmission.markUnsettled(input.context, { releaseAfterNativeSettlement: release, observeNativeSettlement });
                    }
                } else if (constructorDispatched) {
                    // A failed constructor ACK has no settled id. Retain the
                    // original custody, never a successful absent-name probe.
                    machineNativeEffectAdmission.markUnsettled(input.context, { releaseAfterNativeSettlement: release, observeNativeSettlement });
                } else {
                    await createLaunch?.release();
                    // The parent owns any retained preparation.
                }
                throw error;
            }
        },
    });
}
