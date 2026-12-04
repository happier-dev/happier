import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import {
    admitHostedPresetSandbox,
    bindHostedPresetSandboxToAutomationRunInTx,
    enrollHostedPresetSandboxInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    readHostedPresetAutomationRunJobsInTx,
    type HostedPresetControllerJobCapability,
} from '@/app/machines/managed/hostedPresetController';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';

export type HostedPresetSandboxProvisioner = (input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managed: Awaited<ReturnType<typeof admitHostedPresetSandbox>>['machine'];
    signal: AbortSignal;
}>) => Promise<Omit<Parameters<typeof enrollHostedPresetSandboxInTx>[1], 'job' | 'managedId'>>;

/** Drains committed Home-owned preset Runs on startup and on durable-change wakes. */
export function startHostedPresetWorker(options: Readonly<{
    redisEnabled?: boolean;
    provisionSandbox?: HostedPresetSandboxProvisioner;
    onError?: (error: unknown) => void;
}> = {}) {
    const controller = new AbortController();
    const inFlight = new Set<string>();
    let active: Promise<void> | null = null;
    let dirty = false;
    const onError = options.onError ?? ((error: unknown) => warn(
        { module: 'hosted-preset-worker', errorName: error instanceof Error ? error.name : 'unknown' }, 'Could not process hosted preset Run',
    ));

    async function drain(): Promise<void> {
        const homeId = await readCurrentServerIdentityId(process.env);
        if (!homeId || controller.signal.aborted) return;
        const jobs = await inReadSnapshot(tx => readHostedPresetAutomationRunJobsInTx(tx, { homeId }));
        for (const candidate of jobs) {
            if (controller.signal.aborted) return;
            if (inFlight.has(candidate.runId)) continue;
            inFlight.add(candidate.runId);
            try {
                const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
                    homeId, requesterAccountId: candidate.requesterAccountId,
                    requestId: candidate.runId, presetId: candidate.presetId,
                }));
                if (controller.signal.aborted) return;
                const admitted = await admitHostedPresetSandbox({ job });
                if (!options.provisionSandbox || controller.signal.aborted) continue;
                const provisioned = await options.provisionSandbox({ job, managed: admitted.machine,
                    signal: controller.signal });
                if (controller.signal.aborted) return;
                const enrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
                    job, managedId: admitted.machine.id, ...provisioned,
                }));
                await inTx(tx => bindHostedPresetSandboxToAutomationRunInTx(tx, {
                    job, managedId: admitted.machine.id, enrolledMachineId: enrolled.enrolledMachineId,
                }));
            } catch (error) {
                onError(error);
            } finally {
                inFlight.delete(candidate.runId);
            }
        }
    }

    function wake(): void {
        if (controller.signal.aborted) return;
        dirty = true;
        if (active) return;
        active = (async () => {
            do {
                dirty = false;
                try { await drain(); } catch (error) { onError(error); }
            } while (dirty && !controller.signal.aborted);
        })().finally(() => {
            active = null;
            if (dirty) wake();
        });
    }

    const unsubscribe = subscribeHostedPresetWake(wake);
    wake();
    return {
        wake,
        settled: async () => { while (active) await active; },
        stop: async () => {
            controller.abort();
            unsubscribe();
            await active;
        },
    };
}
