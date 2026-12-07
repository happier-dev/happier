import tweetnacl from 'tweetnacl';
import { HostedPresetRecoveryExhausted, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { randomBytes } from 'node:crypto';
import { reportManagedAcquire, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { mintManagedMachineSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readRuntimeWorkerWakeSecretInTx } from './hostedWorkerExecution';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets,
    readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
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
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';

export type HostedPresetSandboxProvisioner = (input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managed: Awaited<ReturnType<typeof admitHostedPresetSandbox>>['machine'];
    presetContent?: Extract<Awaited<ReturnType<typeof admitHostedPresetSandbox>>, { presetContent: unknown }>['presetContent'];
    signal: AbortSignal;
}>) => Promise<Omit<Parameters<typeof enrollHostedPresetSandboxInTx>[1], 'job' | 'managedId'>>;

export function createHostedPresetSandboxProvisioner(options: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
}> = {}): HostedPresetSandboxProvisioner {
    const env = options.env ?? process.env;
    const request = options.fetch ?? fetch;
    return async ({ job, managed, presetContent, signal }) => {
        const baseUrl = env.HAPPIER_HOSTED_PRESET_PROVISIONER_URL?.trim();
        if (!baseUrl) {
            const content = ManagedMachinePresetStoredContentV1Schema.safeParse(presetContent?.content);
            const launch = content.success && content.data.t === 'plain' ? content.data.v.launch : undefined;
            const ref = 'bootstrapCredentialRef' in managed ? managed.bootstrapCredentialRef : undefined;
            if (!isManagedOpaquePresetMachineV1(managed) || !presetContent || content.data?.t !== 'plain'
                || !launch || !isJsonObject(launch.choices) || ref?.resourceRevision === undefined) {
                throw new ManagedMachineError('provider_unavailable');
            }
            const { resourceId } = ref;
            const resourceRevision = ref.resourceRevision;
            const targetKey = readHostedMachineProvisionerTargetKey(launch.provider.pluginId, launch.provider.localId);
            if (!targetKey) throw new ManagedMachineError('provider_unavailable');
            const credential = await inReadSnapshot(async tx => {
                const minted = await mintManagedMachineSecretUseInTx(tx, {
                    managedMachineId: managed.id, requesterAccountId: job.requesterAccountId,
                    resourceId, expectedRevision: resourceRevision,
                    jobId: job.requestId, workerIdentity: 'runtime_worker', hostedPreset: true,
                    expiresAt: new Date(Date.now() + 60_000),
                });
                if (!minted.ok) return null;
                const grant = await readRuntimeWorkerWakeSecretInTx(tx, minted.value);
                if (!grant.ok) return null;
                return grant.value.secretValue;
            });
            if (credential === null) throw new ManagedMachineError('provider_unavailable');
            const target = hostedMachineProvisionerTargets[targetKey];
            const provider = await target.load();
            const { PLUGIN: plugin } = provider;
            const policy = readHostedMachineNetworkPolicy(target, plugin);
            // Legacy hosted aliases resolve through the bundled target. Retain its
            // canonical identity with the provider's qualified native result.
            const opened = { ...content.data.v, launch: { ...launch, provider: {
                pluginId: plugin.manifest.id, localId: target.localId,
            } } };
            const normalizedContent = ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: opened });
            const correlation = { homeId: job.homeId, requestId: job.requestId, managedId: managed.id,
                expectedIntentRevision: managed.intentRevision };
            signal.throwIfAborted();
            if (managed.allocation === 'unsubmitted' && !(await submitManagedAcquire(correlation)).submitted) {
                throw new ManagedMachineError('intent_changed');
            }
            let expectedPresetContentDigest = digestManagedControllerPresetContentV1(presetContent.content);
            return await runManagedMachineProviderSandboxProvision({
                plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: managed.id,
                choices: launch.choices, signal, fetch: request, requestId: job.requestId,
                ...policy,
                retainedResult: opened.nativeResult,
                recoverUnreportedSubmission: managed.allocation === 'may-exist' && opened.nativeResult === undefined,
                async reportResult(nativeResult) {
                    const prepared = prepareManagedOpaquePresetReportV1({
                        machine: managed, content: normalizedContent, recipients: presetContent.recipients,
                        opened, accountId: job.requesterAccountId, randomBytes, nativeResult,
                    });
                    if (!prepared) throw new ManagedMachineError('invalid_request');
                    await reportManagedAcquire({ ...correlation, presetContent: prepared.content,
                        result: projectManagedOpaquePresetAcquireResultV1(nativeResult) }, { expectedPresetContentDigest });
                    expectedPresetContentDigest = digestManagedControllerPresetContentV1(prepared.content);
                },
                bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, { resourceId, resourceRevision }),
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
    let active: Promise<void> | null = null;
    let dirty = false;
    let redisAvailable = false;
    let retryPending = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const recoveryDelayMs = options.fallbackPollMs ?? 5_000;
    const onError = options.onError ?? ((error: unknown) => warn(
        { module: 'hosted-preset-worker', errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: readActionErrorCodeV1(error) }, 'Could not process hosted preset Run',
    ));

    type Candidate = Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['jobs'][number];
    const jobs = new Map<string, Promise<void>>();

    function scheduleRecovery(): void {
        const needsRecovery = options.serverRole === 'worker' && !controller.signal.aborted
            && (!redisAvailable || retryPending);
        if (!needsRecovery) {
            clearTimeout(deadline);
            deadline = undefined;
        } else if (!deadline) {
            deadline = setTimeout(() => {
                deadline = undefined;
                retryPending = false;
                wake();
            }, recoveryDelayMs);
            deadline.unref();
        }
    }

    async function processJob(homeId: string, candidate: Candidate): Promise<void> {
        try {
            const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
                homeId, requesterAccountId: candidate.requesterAccountId,
                requestId: candidate.runId, presetId: candidate.presetId,
            }));
            if (controller.signal.aborted) return;
            const admitted = await admitHostedPresetSandbox({ job }).catch(async error => {
                // A missing Preset at admission has no native work to recover.
                if (error instanceof ManagedMachineError && error.code === 'preset_not_found') {
                    await inTx(tx => failAutomationRunWithoutContentInTx({
                        tx, runId: candidate.runId, accountId: candidate.requesterAccountId,
                        previousState: 'queued', errorCode: error.code, settleWorkflowCustody: true,
                        where: { revision: candidate.revision, claimedByMachineId: null, assignments: { none: {} } },
                        now: new Date(),
                    })).catch(onError);
                }
                throw error;
            });
            if (controller.signal.aborted) return;
            const provisioned = await provisionSandbox({ job, managed: admitted.machine,
                ...('presetContent' in admitted ? { presetContent: admitted.presetContent } : {}),
                signal: controller.signal });
            if (controller.signal.aborted) return;
            await inTx(async tx => {
                const enrolled = await enrollHostedPresetSandboxInTx(tx, {
                    job, managedId: admitted.machine.id, ...provisioned,
                });
                const binding = await bindHostedPresetSandboxToAutomationRunInTx(tx, {
                    job, managedId: admitted.machine.id, enrolledMachineId: enrolled.enrolledMachineId,
                });
                if (!binding.bound) throw new ManagedMachineError('admission_unavailable');
            });
        } catch (error) {
            if (error instanceof HostedPresetRecoveryExhausted) {
                onError(error);
                try {
                    // The resource may exist, so leave its managed recovery
                    // record intact while settling the Run's visible failure.
                    await inTx(tx => failAutomationRunWithoutContentInTx({
                        tx, runId: candidate.runId, accountId: candidate.requesterAccountId,
                        previousState: 'queued', errorCode: error.code, settleWorkflowCustody: true,
                        where: { revision: candidate.revision, claimedByMachineId: null, assignments: { none: {} } },
                        now: new Date(),
                    }));
                    return;
                } catch (settlementError) { onError(settlementError); }
                retryPending = true;
                scheduleRecovery();
                return;
            }
            onError(error);
            retryPending = true;
            scheduleRecovery();
        }
    }

    async function drain(): Promise<void> {
        const homeId = await readCurrentServerIdentityId(process.env);
        if (!homeId || controller.signal.aborted) return;
        for (const legacy of [false, true]) {
            let after: Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['next'];
            do {
                const page = await inReadSnapshot(tx => readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy, after }));
                for (const candidate of page.jobs) {
                    if (controller.signal.aborted) return;
                    if (jobs.has(candidate.runId)) continue;
                    const job = processJob(homeId, candidate).finally(() => { jobs.delete(candidate.runId); });
                    jobs.set(candidate.runId, job);
                }
                after = page.next;
            } while (after && !controller.signal.aborted);
        }
    }

    function wake(): void {
        if (controller.signal.aborted) return;
        dirty = true;
        if (active) return;
        active = (async () => {
            do {
                dirty = false;
                try { await drain(); } catch (error) {
                    onError(error);
                    retryPending = true;
                }
            } while (dirty && !controller.signal.aborted);
        })().finally(() => {
            active = null;
            scheduleRecovery();
            if (dirty) wake();
        });
    }

    async function settled(): Promise<void> {
        while (active || jobs.size > 0) {
            await Promise.all([active, ...jobs.values()]);
        }
    }

    const unsubscribe = subscribeHostedPresetWake(wake, { redisEnabled: options.redisEnabled ?? false,
        redisClient: options.redisClient, onRedisAvailabilityChange(available) {
            redisAvailable = available;
            scheduleRecovery();
        } });
    wake();
    return {
        wake,
        settled,
        stop: async () => {
            controller.abort();
            scheduleRecovery();
            unsubscribe();
            await settled();
        },
    };
}
