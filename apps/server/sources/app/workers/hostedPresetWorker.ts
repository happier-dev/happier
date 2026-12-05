import tweetnacl from 'tweetnacl';
import { runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachineError, readStoredOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { mintManagedMachineSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readRuntimeWorkerWakeSecretInTx } from './hostedWorkerExecution';
import { hostedMachineProvisionerTargets, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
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

function admittedProviderCredential(targetKey: keyof typeof hostedMachineProvisionerTargets, value: string) {
    if (targetKey !== 'happier.machine.vercel/sandbox') return { token: value, environment: {} as Record<string, string> };
    let binding: unknown;
    try { binding = JSON.parse(value); } catch { throw new ManagedMachineError('provider_unavailable'); }
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw new ManagedMachineError('provider_unavailable');
    const record = binding as Record<string, unknown>;
    if (typeof record.token !== 'string' || !record.token.trim() || /[\r\n]/u.test(record.token))
        throw new ManagedMachineError('provider_unavailable');
    const environment: Record<string, string> = {};
    if (typeof record.teamId === 'string') environment.VERCEL_TEAM_ID = record.teamId;
    if (typeof record.projectId === 'string') environment.VERCEL_PROJECT_ID = record.projectId;
    return { token: record.token, environment };
}

export function createHostedPresetSandboxProvisioner(options: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
}> = {}): HostedPresetSandboxProvisioner {
    const env = options.env ?? process.env;
    const request = options.fetch ?? fetch;
    return async ({ job, managed, signal }) => {
        const baseUrl = env.HAPPIER_HOSTED_PRESET_PROVISIONER_URL?.trim();
        if (!baseUrl) {
            const admitted = await inReadSnapshot(async tx => {
                const row = await tx.managedMachine.findUnique({ where: { id: managed.id },
                    select: { bootstrapCredentialRef: true } });
                const preset = await tx.managedMachinePreset.findFirst({ where: { id: job.presetId, homeId: job.homeId },
                    select: { launch: true } });
                const content = preset && ManagedMachinePresetStoredContentV1Schema.safeParse(
                    readStoredOpaquePresetLaunch(preset.launch).content);
                if (!row || !content || !content.success || content.data.t !== 'plain') return null;
                const ref = row.bootstrapCredentialRef as { resourceId?: unknown; resourceRevision?: unknown } | null;
                if (typeof ref?.resourceId !== 'string' || typeof ref.resourceRevision !== 'number') return null;
                const launch = content.data.v.launch;
                if (!launch || !launch.choices || typeof launch.choices !== 'object' || Array.isArray(launch.choices)) return null;
                const targetKey = readHostedMachineProvisionerTargetKey(launch.provider.pluginId, launch.provider.localId);
                if (!targetKey) return null;
                const minted = await mintManagedMachineSecretUseInTx(tx, {
                    managedMachineId: managed.id, requesterAccountId: job.requesterAccountId,
                    resourceId: ref.resourceId, expectedRevision: ref.resourceRevision,
                    jobId: job.requestId, workerIdentity: 'runtime_worker',
                    expiresAt: new Date(Date.now() + 60_000),
                });
                if (!minted.ok) return null;
                const grant = await readRuntimeWorkerWakeSecretInTx(tx, minted.value);
                if (!grant.ok) return null;
                return { targetKey, choices: launch.choices as Record<string, unknown>, credential: grant.value.secretValue };
            });
            if (!admitted) throw new ManagedMachineError('provider_unavailable');
            const target = hostedMachineProvisionerTargets[admitted.targetKey];
            const credential = admittedProviderCredential(admitted.targetKey, admitted.credential);
            const plugin = await target.load();
            return await runManagedMachineProviderSandboxProvision({
                plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: managed.id,
                choices: admitted.choices, signal, fetch: request,
                allowedOrigins: [target.origin], allowedHttpsHostSuffixes: target.httpsHostSuffixes,
                allowedMethods: target.methods,
                materialize: async (purpose, materialization) => {
                    if (purpose !== target.purpose) {
                        throw new ManagedMachineError('provider_unavailable');
                    }
                    if (materialization.kind === 'environment') {
                        if (materialization.keys.some(key => !target.environmentKeys.includes(key as never)
                            || typeof credential.environment[key] !== 'string'
                            || !credential.environment[key].trim() || /[\r\n]/u.test(credential.environment[key]))) {
                            throw new ManagedMachineError('provider_unavailable');
                        }
                        return { kind: 'environment', env: Object.fromEntries(materialization.keys.map(key =>
                            [key, credential.environment[key]])) };
                    }
                    if (materialization.kind !== 'httpHeaders' || materialization.origin !== target.origin
                        || materialization.headerNames.length !== 1
                        || materialization.headerNames[0]?.toLowerCase() !== target.headerName) {
                        throw new ManagedMachineError('provider_unavailable');
                    }
                    return { kind: 'httpHeaders', headers: { [target.headerName]: target.headerPrefix + credential.token } };
                },
            });
        }
        const token = env.HAPPIER_HOSTED_PRESET_PROVISIONER_TOKEN?.trim();
        const response = await request(`${baseUrl.replace(/\/$/, '')}/v1/hosted-presets/provision`, {
            method: 'POST', signal,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify({ homeId: job.homeId, requestId: job.requestId, presetId: job.presetId,
                managedId: managed.id }),
        });
        if (!response.ok) throw new ManagedMachineError('provider_unavailable');
        let body: unknown;
        try { body = await response.json(); } catch { throw new ManagedMachineError('provider_unavailable'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)
            || !('nativeResource' in body)
            || ('metadata' in body && (body.metadata === null || typeof body.metadata !== 'object' || Array.isArray(body.metadata)))) {
            throw new ManagedMachineError('provider_unavailable');
        }
        if ('metadata' in body && Object.getPrototypeOf(body.metadata) !== Object.prototype) {
            throw new ManagedMachineError('provider_unavailable');
        }
        const nativeResource = StrictJsonValueSchema.safeParse(body.nativeResource);
        if (!nativeResource.success || !isJsonObject(nativeResource.data)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        const encodedKey = 'installationPublicKey' in body ? body.installationPublicKey : undefined;
        if (typeof encodedKey !== 'string' || !encodedKey) throw new ManagedMachineError('provider_unavailable');
        const variant = /^[A-Za-z0-9+/]+={0,2}$/.test(encodedKey) && encodedKey.length % 4 === 0
            ? 'base64' : 'base64url';
        if (variant === 'base64url' && !/^[A-Za-z0-9_-]+={0,2}$/.test(encodedKey)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        let installationPublicKey: Uint8Array;
        try { installationPublicKey = decodeBase64(encodedKey, variant); }
        catch { throw new ManagedMachineError('provider_unavailable'); }
        if (installationPublicKey.length !== tweetnacl.sign.publicKeyLength
            || encodeBase64(installationPublicKey, variant) !== (variant === 'base64url' ? encodedKey.replace(/=+$/, '') : encodedKey)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        return { nativeResource: nativeResource.data, installationPublicKey,
            ...('metadata' in body ? { metadata: body.metadata as Record<string, unknown> } : {}) };
    };
}

/** Drains committed Home-owned preset Runs on startup and on durable-change wakes. */
export function startHostedPresetWorker(options: Readonly<{
    fetch?: typeof fetch;
    redisEnabled?: boolean;
    redisClient?: NonNullable<Parameters<typeof subscribeHostedPresetWake>[1]>['redisClient'];
    serverRole?: 'all' | 'api' | 'worker';
    fallbackPollMs?: number;
    provisionSandbox?: HostedPresetSandboxProvisioner;
    onError?: (error: unknown) => void;
}> = {}) {
    const controller = new AbortController();
    const provisionSandbox = options.provisionSandbox ?? createHostedPresetSandboxProvisioner({ env: process.env, fetch: options.fetch });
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
                if (controller.signal.aborted) return;
                const provisioned = await provisionSandbox({ job, managed: admitted.machine,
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

    const unsubscribe = subscribeHostedPresetWake(wake, { redisEnabled: options.redisEnabled ?? false,
        redisClient: options.redisClient });
    const fallbackPoll = options.serverRole === 'worker'
        ? setInterval(wake, options.fallbackPollMs ?? 5_000) : null;
    fallbackPoll?.unref();
    wake();
    return {
        wake,
        settled: async () => { while (active) await active; },
        stop: async () => {
            controller.abort();
            if (fallbackPoll) clearInterval(fallbackPoll);
            unsubscribe();
            await active;
        },
    };
}
