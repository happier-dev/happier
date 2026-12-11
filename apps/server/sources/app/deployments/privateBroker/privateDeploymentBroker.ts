import { createHash, timingSafeEqual } from 'node:crypto';
import fastify from 'fastify';
import { z } from 'zod/mini';

import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { verifyAccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    createBrokerOperationSigningInputV1, DeploymentTargetCheckResultV1Schema, PrivateBrokerCredentialBindingV1Schema,
    DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    PrivateBrokerTargetPinV1Schema, PRIVATE_VERCEL_BROKER_PLUGIN_ID, SignedPrivateBrokerOperationV1Schema, type PrivateBrokerInspectionRequestV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { log } from '@/utils/logging/log';
import { hostedApiDeploymentTargets } from '@/app/workers/hostedApiDeploymentTargets';
import { prepareHostedDeploymentTargetRead } from '@/app/workers/hostedDeploymentTargetRead';
import { connectPrivateBrokerStore } from './privateBrokerStore';

const vercel = `${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel` as const;
const vercelTarget = hostedApiDeploymentTargets[vercel];
const failure = (errorCode: string) => ({ ok: false as const, error: errorCode, errorCode });
const unavailable = () => failure('broker_operation_unavailable');
const uncertain = () => failure('broker_operation_outcome_uncertain');
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest();
const settlementSchema = z.union([DeploymentTargetCheckResultV1Schema, ActionExecuteFailureSchema]);

type WorkerBrokerSettings = Readonly<{
    databaseUrl: string;
    brokerId: string;
    submissionTokens: readonly string[];
    key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;
    fetchProvider?: typeof fetch;
}>;

/** Operator-only enrollment. The locator comes from operator-verified recovery identity. */
export async function registerPrivateBrokerCredential(databaseUrl: string, input: Readonly<{
    binding: unknown; target: unknown; accountRecoveryPublicKey: string; enrollment: unknown; proofLifetimeMs: number;
}>) {
    const binding = PrivateBrokerCredentialBindingV1Schema.parse(input.binding);
    const proofLifetimeMs = DeploymentRevisionV1Schema.parse(input.proofLifetimeMs);
    const target = PrivateBrokerTargetPinV1Schema.parse(input.target);
    const repository = normalizeScmHostingRepositoryIdentity(target.repository);
    if (!repository) throw new Error('Invalid broker repository pin');
    const proof = await verifyAccountPqCurrentBinding(input.enrollment, {
        homeId: binding.homeId, accountId: binding.accountId, ed25519Pk: input.accountRecoveryPublicKey,
    });
    if (!proof) throw new Error('Invalid broker Account enrollment proof');
    const targetPin = { ...target, repository };
    const accountSigningPublicKey = proof.binding.mlDsa65Pk;
    const store = await connectPrivateBrokerStore(databaseUrl);
    try {
        await store.pin(binding, targetPin, accountSigningPublicKey, proofLifetimeMs);
    } finally {
        await store.close();
    }
    return { binding, target: targetPin, accountSigningPublicKey, proofLifetimeMs };
}

export async function createPrivateDeploymentBroker(settings: WorkerBrokerSettings) {
    const tokens = settings.submissionTokens.map(hash);
    const store = await connectPrivateBrokerStore(settings.databaseUrl);
    const app = fastify({ logger: false });
    app.addHook('onClose', () => store.close());
    app.addHook('onRequest', (request, reply, done) => {
        const auth = request.headers.authorization;
        const submitted = auth?.startsWith('Bearer ') ? hash(auth.slice(7)) : null;
        if (!submitted || !tokens.some(token => timingSafeEqual(token, submitted))) {
            void reply.code(403).send(unavailable());
            return;
        }
        done();
    });
    app.setErrorHandler((_error, _request, reply) => reply.code(503).send(unavailable()));

    async function runInspection(input: PrivateBrokerInspectionRequestV1, digest: string, signal: AbortSignal) {
        if (signal.aborted) return unavailable();
        let envelope;
        try {
            envelope = await store.consume(input, digest);
            if (!envelope) {
                const previous = await store.readOutcome(input.operationId);
                if (previous?.digest !== digest) return unavailable();
                const result = settlementSchema.safeParse(previous.result);
                return result.success ? result.data : uncertain();
            }
        } catch {
            // Neither a failed consume acknowledgement nor a failed lookup rules out consumption.
            return uncertain();
        }
        let result: ReturnType<typeof readDeploymentTargetInspectionV1>;
        const credential = await openPrivateBrokerCredentialV1(settings.key, input, envelope);
        if (!credential) {
            result = unavailable();
        } else {
            let responseLost = false;
            const read = prepareHostedDeploymentTargetRead(vercel, credential, { kind: 'inspect', input: {
                v: 1, serverId: input.homeId, repository: input.repository, sourceMethod: 'gitIntegration',
                providerAccountId: input.providerAccountId, projectId: input.providerProjectId,
                providerEnvironment: input.providerEnvironment,
                credentialPrincipal: { kind: 'account', accountId: input.accountId, purpose: {
                    consumer: { pluginId: PRIVATE_VERCEL_BROKER_PLUGIN_ID, localId: vercelTarget.inspectActionId }, purpose: vercelTarget.purpose,
                }, target: { kind: 'hosted', hostedCredential: { resourceId: input.resourceId, resourceRevision: input.resourceRevision } } },
            } }, signal, settings.fetchProvider, () => { responseLost = true; });
            try {
                const output = await read();
                result = responseLost ? uncertain() : readDeploymentTargetInspectionV1(output);
            } catch (error) {
                result = responseLost ? uncertain() : isPluginError(error) ? failure(error.code) : unavailable();
            }
        }
        // If settlement storage is unavailable, the durable consumed row still prevents a replay.
        await store.settle(input.operationId, result).catch(() => {
            log({ module: 'private-deployment-broker', level: 'error' }, 'Could not settle a consumed broker inspection');
        });
        return result;
    }

    for (const [path, inspection] of [[DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, true], [DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, false]] as const) {
        app.post(path, async (request, reply) => {
            const parsed = SignedPrivateBrokerOperationV1Schema.safeParse(request.body);
            if (!parsed.success) return reply.code(400).send(unavailable());
            const { request: input, signature } = parsed.data;
            if ((input.operation === 'vercel.inspect') !== inspection || input.brokerId !== settings.brokerId) {
                return reply.code(400).send(unavailable());
            }
            const binding = await store.read(input.resourceId).catch(() => null);
            if (binding === null) return reply.code(503).send(uncertain());
            if (!binding || input.accountId !== binding.scope.accountId) {
                return reply.code(403).send(failure('broker_signer_unavailable'));
            }
            if (input.expiresAt - input.issuedAt !== Number(binding.proof_lifetime_ms)) {
                return reply.code(403).send(unavailable());
            }
            const { brokerId, homeId, accountId, tenantId, projectId, resourceId } = input;
            const target = { projectSourceId: input.projectSourceId, sourceRevision: input.sourceRevision,
                providerAccountId: input.providerAccountId, providerProjectId: input.providerProjectId, repository: input.repository,
                providerEnvironment: input.providerEnvironment };
            if (createCanonicalJsonSigningInput({ brokerId, homeId, accountId, tenantId, projectId, resourceId })
                    !== createCanonicalJsonSigningInput(binding.scope)
                || createCanonicalJsonSigningInput(target) !== createCanonicalJsonSigningInput(binding.target)) {
                return reply.code(403).send(unavailable());
            }
            const message = createBrokerOperationSigningInputV1(input);
            const signatureBytes = decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
            const signingKey = decodeCanonicalBase64UrlFixedLength(binding.signing_public_key, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
            if (!signatureBytes || !signingKey || !await verifyAccountMlDsa65(message, signatureBytes, signingKey)) {
                return reply.code(403).send(failure('broker_signer_unavailable'));
            }
            const now = Date.now();
            if (input.issuedAt > now || input.expiresAt <= now) return reply.code(400).send(unavailable());
            if (input.operation !== 'vercel.inspect') {
                if (input.operation !== 'withdraw' && !await openPrivateBrokerCredentialV1(settings.key, input, input.envelope)) {
                    return reply.code(400).send(unavailable());
                }
                const committed = await store.mutate(input).catch(() => null);
                if (committed === null) return reply.code(503).send(uncertain());
                return committed ? { ok: true, resourceRevision: input.resourceRevision }
                    : reply.code(409).send(unavailable());
            }
            const controller = new AbortController();
            const abort = () => controller.abort();
            reply.raw.once('close', abort);
            if (reply.raw.destroyed) controller.abort();
            try {
                const result = await runInspection(input, hash(message).toString('base64url'), controller.signal);
                return 'errorCode' in result ? reply.code(409).send(result) : result;
            } finally {
                reply.raw.off('close', abort);
            }
        });
    }
    return { app, close: () => app.close() };
}
