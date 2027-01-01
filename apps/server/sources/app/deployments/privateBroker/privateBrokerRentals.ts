import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { randomBytes } from 'node:crypto';

import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { compareVersions } from '@happier-dev/cli-common/update';
import { readBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { BrokerJobSuccessV1Schema, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { derivePrivateProvisionBrokerIdsV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import type { BrokerScheduledJobV1, BrokerRentalEventJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { BrokerRentalSessionSignInRequestV1Schema, createBrokerRentalReceiptSigningInputV1,
    createBrokerRentalSessionSignInSignatureInputV1, sealBrokerRentalSessionSignInV1, type BrokerRentalSessionSignInRequestV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import { BrokerRentalPresetLaunchV1Schema, deriveHomeBrokerRentalManagedIdV1, digestBrokerRentalPresetLaunchV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { allowsBrokerRentalPresetLaunchV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import { readAllowedNewHomeComputerSize } from '@/app/sandboxes/homeComputeProviders';
import { runManagedMachineProviderSandboxProvision } from '@/app/workers/hostedMachineProviderEffectHost';
import {
    createHostedMachineAccountContext, createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy,
    readHostedMachineProvisionerTargetKey,
} from '@/app/workers/hostedMachineProvisionerTargets';

import { brokerEntrySecret, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { describeBrokerRentalGuest } from './privateBrokerRentalGuest';
import { createBrokerRentalControl } from './privateBrokerRentalControl';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { admitBrokerPress, type MaterializeBrokerPersonalSessionCredential } from './privateBrokerJobs';
import { registerManualRentalCompletion } from './privateBrokerManualRental';
import { readBrokerRentalOperatorKey } from './privateBrokerSignerChange';
import { admitPrivateBrokerRentalEvent, admitPrivateBrokerRentalPerson, admitPrivateBrokerScheduledJob } from './privateBrokerPermissions';
import { signBrokerReceipt } from './privateBrokerReceiptSigning';
import { readAuthorizedRentalWorkflow, registerScheduledRentalCompletion } from './privateBrokerScheduledRental';
import { sealPrivateProvisionWorkflowDelivery } from './privateProvisionBrokerEffect';
import { confirmBrokerRentalGone, consumeBrokerRentalStart, decideBrokerRentalRouting, deriveBrokerRentalAttemptId, readBrokerRentalAttempts, readBrokerRentals, recordBrokerRentalNative, recordManualBrokerRentalInstallation } from './privateBrokerRentalStore';
import { BROKER_RENTAL_START_ACTION, BrokerRentalStartV1Schema, BrokerRentalTermsV1Schema, brokerRentalOperandContext } from './privateBrokerRentalWire';
import type { BrokerEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
export type BrokerRentalSettings = BrokerEntryKeyring & Readonly<{
    brokerId: string; proofLifetimeMs: number; restoredAt?: number; fetchProvider?: OutboundIdentityFetch['fetch'];
    rentalOperatorSigningPublicKey?: string;
    rentalReceiptSeed?: Uint8Array;
    authenticatedHome(request: FastifyRequest): string | undefined;
}>;

const operandSchema = z.strictObject({ answerKey: z.string(), presetLaunch: z.optional(BrokerRentalPresetLaunchV1Schema) });

export async function openRentalProvider(settings: BrokerRentalSettings, entry: BrokerEntryRow, provider: { pluginId: string; localId: string }) {
    const { pluginId, localId } = provider;
    const targetKey = readHostedMachineProvisionerTargetKey(pluginId, localId);
    if (!targetKey) return null;
    const target = hostedMachineProvisionerTargets[targetKey];
    const loaded = await target.load();
    if (!('service' in entry.scope.ref) || entry.scope.ref.service.pluginId !== pluginId || entry.scope.ref.service.localId !== loaded.ACCOUNT_ID
        || entry.scope.authenticationModeId !== 'token') return null;
    const secrets = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerEntrySecret);
    if (!secrets) return null;
    const material = target.credential.kind === 'json'
        ? JSON.stringify({ ...secrets.configurationValues, ...secrets.credentialValues }) : secrets.credentialValues.token;
    if (!material) return null;
    const account = { resourceId: entry.scope.entryId, resourceRevision: entry.scope.entryVersion };
    return {
        ...readHostedMachineNetworkPolicy(target, loaded.PLUGIN), plugin: loaded.PLUGIN, pluginId, localId: target.localId,
        transport: target.transport,
        schemaVersion: loaded.PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === target.localId)?.schemaVersion,
        credentialRef: { kind: 'shared_resource' as const, ...account },
        bindMaterializer: (context: Parameters<typeof createHostedMachineMaterializer>[3]) => createHostedMachineMaterializer(
            target, loaded, material, context, account,
        ),
        openInventory: loaded.openHostedComputeInventory,
        readHealth: (context: Parameters<typeof createHostedMachineMaterializer>[3]) =>
            loaded.connectedAccountRuntime.status(createHostedMachineAccountContext(target, loaded, material, context, account)),
    };
}

export function createPrivateBrokerRentalPress(store: Store, settings: BrokerRentalSettings) {
    const controls = createBrokerRentalControl(store, settings, openRentalProvider);
    return {
        ...controls,
        register(app: FastifyInstance) {
            controls.register(app);
            registerScheduledRentalCompletion(app, store, settings, openRentalProvider);
            registerManualRentalCompletion(app, store, settings, openRentalProvider);
        },
        press(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
            readCredential: MaterializeBrokerPersonalSessionCredential) {
            if (job.press.request.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
                const input = BrokerRentalSessionSignInRequestV1Schema.safeParse(job.input).data;
                if (input) return deliverSessionSignIn(job, input, request, reply, readCredential);
            }
            if (job.press.request.actionId === BROKER_RENTAL_START_ACTION) return start(job, request, reply, fetchProvider);
            return controls.press(job, request, reply);
        },
        event(job: BrokerRentalEventJobV1, request: FastifyRequest, reply: FastifyReply,
            fetchProvider: OutboundIdentityFetch['fetch'], readCredential: MaterializeBrokerPersonalSessionCredential) {
            return start(job, request, reply, fetchProvider, readCredential);
        },
        scheduled(job: BrokerScheduledJobV1, request: FastifyRequest, reply: FastifyReply,
            fetchProvider: OutboundIdentityFetch['fetch'], readCredential: MaterializeBrokerPersonalSessionCredential) {
            if (job.occurrence.actionId === BROKER_RENTAL_START_ACTION) return start(job, request, reply, fetchProvider, readCredential);
        },
    };

    async function deliverSessionSignIn(job: BrokerJobV1, input: BrokerRentalSessionSignInRequestV1, request: FastifyRequest,
        reply: FastifyReply, readCredential: MaterializeBrokerPersonalSessionCredential) {
        reply.header('Cache-Control', 'no-store');
        const { homeId, brokerId, requester, operationId, entries } = job.press.request;
        const entryDigest = entries[0]?.entryDigest;
        if (!entryDigest || entries.length !== 1 || job.press.request.schedulePermission || !settings.rentalReceiptSeed) {
            return reply.code(403).send(brokerUnavailable());
        }
        const admitted = await admitBrokerPress({ job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, allowsSessionRequester: true } });
        if (!admitted.ok) return reply.code(403).send(admitted);
        const { managedId, machineId, installationId, installationMlDsa65Pk, installationXWingPk } = input;
        const [rental] = await readBrokerRentals(store.pool, homeId, [managedId]);
        const installation = rental?.installation;
        if (!rental || !installation || rental.native_result?.kind !== 'bound'
            || rental.gone || rental.abandoned || rental.paused_at !== null || Number(rental.ends_at) <= Date.now()
            || installation.installationId !== installationId || installation.installationMlDsa65Pk !== installationMlDsa65Pk
            || installation.installationXWingPk !== installationXWingPk
            || deriveManagedRestrictedMachineIdV1({ homeId, accountId: rental.account_id, managedId, installationId }) !== machineId) {
            return reply.code(403).send(brokerFailure('machine_identity_mismatch'));
        }
        const signal = createRequestAbortSignal(reply);
        const { digest } = admitted;
        const receiptSeed = settings.rentalReceiptSeed;
        const result = await runConsumedPrivateBrokerOperation({ store, operationId, digest, signal, success: BrokerJobSuccessV1Schema,
            consume: () => store.consumeJobEntries([entryDigest], operationId, digest, { exactEntry: true }),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            async run([row]) {
                if (!row || !('service' in row.scope.ref)) return brokerUnavailable();
                const scope = { ...input, homeId, brokerId, accountId: requester.accountId, operationId, entryDigest,
                    ref: row.scope.ref, authenticationModeId: row.scope.authenticationModeId };
                const opened = await readCredential({ row, placement: 'rented', requester: {
                    accountId: requester.accountId, requestId: operationId,
                    authority: requester.sessionId ? 'account_automation' : 'present_user',
                    ...(requester.sessionId ? { sessionId: requester.sessionId } : {}),
                } }, signal);
                if (!opened.ok) return opened;
                const sealedCredential = await sealBrokerRentalSessionSignInV1({ scope, credential: opened.grant,
                    recipientXWingPublicKey: Buffer.from(installation.installationXWingPk, 'base64url'), randomBytes });
                const signature = await signBrokerReceipt(createBrokerRentalSessionSignInSignatureInputV1(scope, sealedCredential),
                    new Uint8Array(receiptSeed));
                return { ok: true, result: { scope, sealedCredential, signature } };
            },
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function start(job: BrokerJobV1 | BrokerScheduledJobV1 | BrokerRentalEventJobV1, request: FastifyRequest, reply: FastifyReply,
        fetchProvider: OutboundIdentityFetch['fetch'], readCredential?: MaterializeBrokerPersonalSessionCredential) {
        const parsed = BrokerRentalStartV1Schema.safeParse(job.input);
        const scope = 'occurrence' in job ? job.occurrence : job.press.request;
        const { homeId } = scope;
        const routing = job.rentalRouting;
        const authenticatedHome = settings.authenticatedHome(request);
        if (!parsed.success || ('occurrence' in job && !parsed.data.renterEncryptionPublicKey) || !routing || parsed.data.home.homeServerIdentityId !== homeId
            || scope.homeId !== authenticatedHome || scope.brokerId !== settings.brokerId) {
            return reply.code(403).send(brokerUnavailable());
        }
        const body = parsed.data;
        const homeUrl = resolveDescriptorApplicationOrigin(body.home, 'remote');
        const authority = 'occurrence' in job
            ? 'signature' in job
                ? await admitPrivateBrokerRentalEvent(store, job, settings)
                : await admitPrivateBrokerScheduledJob(store, job, settings, { allowsSessionRequester: true, computer: body })
            : await admitBrokerPress({ job, store, settings, authenticatedHome,
                operation: { actionId: BROKER_RENTAL_START_ACTION, allowsSessionRequester: true },
                resolveSigningKey: () => body.renterSigningPublicKey, allowWithdrawn: true,
                verificationTime: Math.min(Date.now(), job.press.request.expiresAt - 1) }).then(admitted => admitted.ok ? {
                    ...admitted, operationId: job.press.request.operationId, requester: job.press.request.requester,
                    operandId: job.press.request.operationId, permissionResourceId: undefined,
                } : admitted);
        if (!authority.ok) return reply.code(403).send(authority);
        const { digest, operationId, requester: { accountId, sessionId }, operandId } = authority;
        const startsAt = 'occurrence' in job
            ? job.occurrence.kind === 'event' ? job.occurrence.verifiedAt : job.occurrence.scheduledFor
            : job.press.request.issuedAt;
        const rentalScope = 'subject' in authority && 'occurrence' in job
            ? { subject: authority.subject, refreshPermission: job.occurrence.permission,
                runId: 'runId' in authority ? authority.runId
                    : derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: operandId }, startsAt).runId,
                receiptPublicKey: authority.receiptPublicKey } : null;
        if (Boolean(rentalScope) !== (body.retention.kind === 'scheduled-run')) return reply.code(403).send(brokerUnavailable());
        const retention = body.retention.kind === 'scheduled-run'
            ? { kind: 'run' as const, endsAt: startsAt + body.retention.durationMs } : body.retention;
        const entryIndex = body.entries.findIndex(pin => pin.entryDigest === routing.entryDigest);
        const entry = authority.entries.find(row => row.pinned_digest === routing.entryDigest);
        if (entryIndex === -1 || !entry || body.entries.length !== authority.digests.length
            || body.entries.some(pin => !authority.digests.includes(pin.entryDigest))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const matchesManagedId = routing.managedId === deriveHomeBrokerRentalManagedIdV1(homeId, accountId, operationId, entryIndex);
        if (rentalScope && !matchesManagedId) return reply.code(403).send(brokerUnavailable());
        const decideRouting = async () => decideBrokerRentalRouting(await readBrokerRentalAttempts(store.pool, operationId),
            { routing, digest, entryIndex });
        const sendRecorded = (decision: Exclude<Awaited<ReturnType<typeof decideRouting>>, { kind: 'new' }>) => {
            reply.header('Cache-Control', 'no-store');
            if (decision.kind === 'different-proof') return reply.code(403).send(brokerUnavailable());
            if (decision.kind === 'routing-mismatch') return reply.code(409).send({
                ...brokerFailure('broker_rental_routing_mismatch'), details: { firstResult: decision.firstResult ?? null },
            });
            const result = decision.result ?? brokerUncertain();
            return reply.code(BrokerJobSuccessV1Schema.safeParse(result).success ? 200 : 409).send(result);
        };
        return await controls.withRentalMutation(routing.managedId, async () => {
            const decision = await decideRouting();
            const recovering = decision.kind === 'replay' && decision.result === null;
            if (decision.kind !== 'new' && !recovering) return sendRecorded(decision);
            if (!matchesManagedId || (!recovering && 'press' in job && job.press.request.expiresAt <= Date.now())) {
                return reply.code(403).send(brokerUnavailable());
            }
            const retained = recovering ? (await readBrokerRentals(store.pool, homeId, [routing.managedId]))[0] : undefined;
            if (recovering && (!retained || retained.gone || retained.abandoned || retained.paused_at !== null)) {
                return reply.code(409).send(brokerUnavailable());
            }
            const [recoveryEntry] = retained
                ? await store.readEntries([retained.entry_digest], { standingRental: true }) : [];
            if (retained && !recoveryEntry) return reply.code(409).send(brokerFailure('credential_unavailable'));
            const receiptSeed = settings.rentalReceiptSeed;
            if (!rentalScope && !receiptSeed) return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            if (!homeUrl || routing.lease.endsAt <= Date.now() || routing.lease.endsAt > startsAt + PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 * 1000
                || (retention.kind === 'run' && (routing.lease.endsAt > retention.endsAt
                    || retention.endsAt > startsAt + PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 * 1000))) {
                return reply.code(403).send(brokerUnavailable());
            }
            if (!recovering && entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
            const terms = BrokerRentalTermsV1Schema.safeParse(entry.scope.settings.rental);
            if (!terms.success) return reply.code(403).send(brokerUnavailable());
            const owner = readBrokerOwnerV1(entry.scope);
            const ownsEntry = owner.kind === 'account' && owner.accountId === accountId
                && entry.scope.ownerSigningPublicKey === body.renterSigningPublicKey;
            let permissionResourceId = authority.permissionResourceId;
            if (!recovering) {
                const teamId = entry.scope.settings.rentalTeamId;
                const operator = terms.data.authority === 'operator' && entry.scope.ownerSigningPublicKey
                    === await readBrokerRentalOperatorKey(store.pool, { brokerId: settings.brokerId, homeId }, settings.rentalOperatorSigningPublicKey);
                if (terms.data.authority === 'team' && (typeof teamId !== 'string' || body.funding.teamId !== teamId)) {
                    return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
                }
                if (!ownsEntry) {
                    if (!operator && (
                        terms.data.authority !== 'team' || typeof teamId !== 'string' || owner.kind !== 'account'
                        || owner.accountId === accountId || Boolean(rentalScope)
                    )) {
                        return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
                    }
                    if (!operator && typeof teamId === 'string' && owner.kind === 'account') {
                        const permission = await admitPrivateBrokerRentalPerson(store.pool, settings, {
                            homeId, brokerId: settings.brokerId, ownerAccountId: owner.accountId, teamId, accountId,
                            signingPublicKey: body.renterSigningPublicKey, entryDigest: entry.entry_digest,
                        });
                        if (!permission.ok) return reply.code(403).send(permission);
                        permissionResourceId = permission.permissionResourceId;
                    }
                }
            }
            const { provider } = terms.data;
            const { providerId, presetLaunchDigest } = body.entries[entryIndex]!;
            const { size } = body.funding;
            const sizeOptions = readAllowedNewHomeComputerSize(provider, size);
            const sizeChoices = sizeOptions === 'policy_excluded' ? undefined : sizeOptions;
            const allowedLaunch = presetLaunchDigest === undefined ? sizeChoices !== undefined
                : allowsBrokerRentalPresetLaunchV1(terms.data, size, { ownsEntry, digest: presetLaunchDigest });
            if (provider.id !== providerId || provider.state !== 'active' || !allowedLaunch
                || (body.region !== undefined && !terms.data.allowedRegions?.includes(body.region))
                || (retention.kind === 'run' && terms.data.maxRunMs !== undefined && retention.endsAt - startsAt > terms.data.maxRunMs)
                || (retention.kind === 'computer' && terms.data.maxStorageMs !== undefined && retention.storageMs > terms.data.maxStorageMs)) {
                return reply.code(403).send(brokerFailure('home_compute_policy_excluded'));
            }
            const attemptId = deriveBrokerRentalAttemptId(homeId, accountId, operationId, entryIndex);
            const wrapping = readBrokerEntryWrappingKey(settings, body.sealedOperand.keyId);
            if (!wrapping) return reply.code(403).send(brokerUnavailable());
            const operandContext = brokerRentalOperandContext(operandId, wrapping.keyId);
            const authorization = rentalScope
                ? await readAuthorizedRentalWorkflow({
                    store, body, wrapping, operandContext, brokerId: settings.brokerId, homeId, accountId, permissionId: operandId, ...rentalScope,
                })
                : receiptSeed && await openManualRentalAnswer(wrapping, operandContext, receiptSeed);
            if (!authorization) return reply.code(403).send(rentalScope ? brokerFailure('broker_signer_unavailable') : brokerUnavailable());
            if ('ok' in authorization) return reply.code(403).send(authorization);
            const signal = createRequestAbortSignal(reply);
            try {
                const presetLaunch = authorization.kind === 'manual' ? authorization.presetLaunch : undefined;
                const currentProvider = readHostedMachineProvisionerTargetKey(provider.provider.pluginId, provider.provider.localId);
                if (presetLaunchDigest !== undefined && (!presetLaunch
                    || digestBrokerRentalPresetLaunchV1(presetLaunch) !== presetLaunchDigest
                    || !currentProvider || hostedMachineProvisionerTargets[currentProvider] !==
                        hostedMachineProvisionerTargets[readHostedMachineProvisionerTargetKey(presetLaunch.provider.pluginId, presetLaunch.provider.localId) ?? '']
                    || (body.region !== undefined && body.region !== presetLaunch.choices.region)
                    || (terms.data.allowedRegions && (typeof presetLaunch.choices.region !== 'string'
                        || !terms.data.allowedRegions.includes(presetLaunch.choices.region))))) {
                    return reply.code(403).send(brokerFailure('home_compute_policy_excluded'));
                }
                const values = presetLaunchDigest !== undefined ? presetLaunch?.choices : sizeChoices;
                const choices = StrictJsonValueSchema.parse(body.region === undefined ? values : { ...values, region: body.region });
                if (!isJsonObject(choices)) return reply.code(403).send(brokerUnavailable());
                const guestCli = readServerGuestCliIdentity();
                // The chosen artifact's release line can establish that it predates the sealed registration arm.
                if (authorization.kind === 'manual' && compareVersions(`${guestCli.line}.0`, '0.3.0') < 0) {
                    return reply.code(409).send({ ...brokerFailure('remote_cli_update_required'), details: { definiteAbsence: true } });
                }
                const { managedId, lease } = routing;
                const result = await runConsumedPrivateBrokerOperation({
                    store, operationId: attemptId, digest, signal, success: BrokerJobSuccessV1Schema,
                    consume: () => retained ? Promise.resolve(recoveryEntry) : consumeBrokerRentalStart(store, { body: { ...body, retention }, choices, provider: provider.provider, entryDigest: entry.entry_digest,
                        homeId, accountId, pressOperationId: operationId, operationId: attemptId, routing, entryIndex, digest,
                        permissionResourceId }),
                    readOutcome: async () => (await decideRouting()).kind === 'replay' ? store.readOutcome(attemptId) : undefined,
                    preInvocationFailure: brokerUnavailable,
                    settle: async settled => {
                        // A replay can still reconcile an interrupted allocation while its funded time remains.
                        if (settled.ok || settled.errorCode !== 'broker_operation_outcome_uncertain') await store.settle(attemptId, settled);
                    },
                    run: async consumed => {
                        const signIns: WorkflowRunSignInsV1['accounts'] = [];
                        if (authorization.kind === 'scheduled') {
                            if (!readCredential) return brokerUnavailable();
                            for (const { row, account, credentialRevision } of authorization.pinnedSignIns) {
                                const admitted = await readCredential({ row, placement: 'rented', requester: {
                                    accountId, requestId: operationId, authority: 'account_automation',
                                    ...(sessionId ? { sessionId } : {}),
                                } }, signal);
                                if (!admitted.ok) return admitted;
                                signIns.push({ account, content: {
                                    kind: 'connectedService', credentialRevision, authenticationModeId: row.scope.authenticationModeId,
                                    payload: admitted.grant,
                                } });
                            }
                        }
                        const opened = await openRentalProvider(settings, consumed, retained?.provider ?? provider.provider);
                        if (!opened) return brokerFailure('credential_unavailable');
                        if (presetLaunchDigest !== undefined && presetLaunch?.schemaVersion !== opened.schemaVersion) {
                            return brokerFailure('provider_unavailable');
                        }
                        const selectedChoices = StrictJsonValueSchema.parse(retained?.choices ?? choices);
                        if (!isJsonObject(selectedChoices)) return brokerFailure('provider_unavailable');
                        const provisioned = await runManagedMachineProviderSandboxProvision({
                            ...opened, choices: selectedChoices, managedId, requestId: attemptId,
                            ...(retained?.native_result ? { retainedResult: retained.native_result } : {}),
                            ...(retained ? { recoverUnreportedSubmission: 'lookup-only' as const } : {}),
                            retention: retention.kind === 'run' ? { kind: 'deadline', at: retention.endsAt, effect: 'stop' } : { kind: 'until-delete' },
                            brokerDeadlineAt: lease.endsAt,
                            fetch: fetchProvider, signal,
                            homeCompute: { homeId, connectionId: provider.id },
                            guest: describeBrokerRentalGuest(settings, opened, {
                                preset: { v: 1, name: opened.localId, funding: body.funding,
                                    ...(opened.schemaVersion !== undefined ? { launch: {
                                        name: opened.localId, provider: { pluginId: opened.pluginId, localId: opened.localId },
                                        schemaVersion: opened.schemaVersion, choices: PluginJsonValueV2Schema.parse(selectedChoices),
                                    } } : {}) },
                                descriptor: body.home, applicationUrl: homeUrl, accountId,
                                correlation: { homeId, managedId, expectedIntentRevision: 1, requestId: operationId },
                            }),
                            reportResult: result => recordBrokerRentalNative(store.pool, managedId, result),
                        }).catch(async (error: unknown) => {
                            if (error instanceof ManagedMachineNativeRefusal || isPluginError(error)) {
                                const [rental] = await readBrokerRentals(store.pool, homeId, [managedId]);
                                if (rental?.native_result?.kind === 'rejected') {
                                    await confirmBrokerRentalGone(store.pool, rental);
                                    return { ...brokerFailure(error.code), details: { canTryNextEntry: true } };
                                }
                                if (error.code === 'ssh_host_key_changed') return brokerFailure(error.code);
                                return retained || error.code === 'outcome_unknown' ? brokerUncertain() : brokerFailure(error.code);
                            }
                            throw error;
                        });
                        if ('ok' in provisioned) return provisioned;
                        try {
                            if (authorization.kind === 'scheduled') {
                                const delivery = await sealPrivateProvisionWorkflowDelivery({
                                    ...authorization, accountSigningPublicKey: body.renterSigningPublicKey, scheduled: true,
                                    installation: provisioned.installation, managedId, signIns,
                                    ...('trigger' in authority ? { trigger: authority.trigger } : {}),
                                    ...(signIns.length && rentalScope ? { brokerRefresh: {
                                        brokerId: settings.brokerId, permission: rentalScope.refreshPermission, receiptPublicKey: rentalScope.receiptPublicKey,
                                    } } : {}),
                                });
                                if (!delivery || retention.kind !== 'run') return brokerUncertain();
                                return { ok: true, result: { managedId, endsAt: retention.endsAt, ...delivery } };
                            }
                            if (!await recordManualBrokerRentalInstallation(store.pool, managedId, attemptId, provisioned.installation)) return brokerUncertain();
                            const receipt = { v: 1 as const, brokerId: settings.brokerId, homeId, operationId,
                                entryDigest: routing.entryDigest, managedId, size: body.funding.size, retention,
                                installation: provisioned.installation };
                            const signature = await signBrokerReceipt(createBrokerRentalReceiptSigningInputV1(receipt), Uint8Array.from(authorization.receiptSeed));
                            return { ok: true, result: { managedId, endsAt: retention.kind === 'run' ? retention.endsAt : null,
                                sealedAnswer: sealBrokerAnswerV1(authorization.answerKey, operationId, body.kind,
                                    { receipt, signature }, randomBytes) } };
                        } finally {
                            await provisioned.close?.().catch(() => request.log.warn('Broker rental SSH cleanup failed'));
                        }
                    },
                });
                if (recovering || (!result.ok && result.errorCode === 'broker_operation_unavailable')) {
                    const recorded = await decideRouting();
                    if (recorded.kind !== 'new' && (recorded.kind !== 'replay' || recorded.result !== null)) return sendRecorded(recorded);
                }
                reply.header('Cache-Control', 'no-store');
                return reply.code(result.ok ? 200 : 409).send(result);
            } finally {
                if (authorization.kind === 'scheduled') authorization.delegateSigningSeed.fill(0);
                else authorization.answerKey.fill(0);
            }
        }) ?? reply.code(409).send(brokerUncertain());

        async function openManualRentalAnswer(wrapping: NonNullable<ReturnType<typeof readBrokerEntryWrappingKey>>, context: Uint8Array, receiptSeed: Uint8Array) {
            const operand = await openBrokerEntrySecret(wrapping, context, body.sealedOperand, operandSchema);
            const answerKey = operand && decodeCanonicalBase64UrlFixedLength(operand.answerKey, 32);
            return answerKey ? { kind: 'manual' as const, answerKey, receiptSeed, presetLaunch: operand?.presetLaunch } : null;
        }
    }
}
