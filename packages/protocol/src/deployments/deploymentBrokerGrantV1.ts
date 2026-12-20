import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { encodeBase64, decodeBase64 } from '../crypto/base64.js';
import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, deriveAccountMlDsa65PublicKey,
    signAccountMlDsa65, verifyAccountMlDsa65,
} from '../crypto/accountMlDsa65.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import {
    openXWingBoxV1WithPortableKem, sealXWingBoxV1,
    type PrivateBrokerCredentialBindingV1, type PrivateBrokerCredentialEnvelopeV1, type PrivateBrokerPublicKeyV1,
} from '../crypto/xWingBoxV1.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { ScmBranchSourceRefSchema } from '../scm/remoteNormalization.js';
import {
    DeploymentTargetPreparedNativeV1Schema, DeploymentTargetProviderEnvironmentV1Schema, DeploymentTargetProviderIdentityV1Schema,
} from '../plugins/contributions/deploymentTargetRolesV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { PrivateBrokerCredentialBindingV1Schema } from './deploymentBrokerScopeV1.js';

const grantResourceIdPrefix = 'broker:grant:';

export function createDeploymentBrokerGrantResourceIdV1(id: string): string {
    return DeploymentIdentifierV1Schema.parse(`${grantResourceIdPrefix}${id}`);
}

export function isDeploymentBrokerGrantResourceIdV1(resourceId: string): boolean {
    return resourceId.startsWith(grantResourceIdPrefix);
}

const id = DeploymentIdentifierV1Schema;
const grantResourceId = id.check(z.refine(isDeploymentBrokerGrantResourceIdV1));
const base64url = z.regex(/^[A-Za-z0-9_-]+$/u);
const address = {
    projectSourceId: id, environmentId: id, targetLinkId: id,
};

export const DeploymentBrokerGrantRoleV1Schema = lazyZodSchema(() => z.enum([
    'deploy', 'redeploy', 'rollback', 'promote', 'cancel', 'inspect', 'observe', 'health', 'logs.build', 'logs.runtime',
]));

export const DeploymentBrokerGrantV1Schema = lazyZodSchema(() => z.strictObject({
    ...address, targetKey: id, providerIdentity: DeploymentTargetProviderIdentityV1Schema,
    providerEnvironment: DeploymentTargetProviderEnvironmentV1Schema, repository: ScmHostingRepositoryIdentityV1Schema,
    gitSource: DeploymentTargetPreparedNativeV1Schema.shape.gitSource,
    branch: ScmBranchSourceRefSchema, operations: z.array(DeploymentBrokerGrantRoleV1Schema).check(z.minLength(1)),
}));
/** Reviewed scope before Home assigns the stable Environment and Link IDs. */
export const DeploymentBrokerGrantPreparedScopeV1Schema = lazyZodSchema(() =>
    z.omit(DeploymentBrokerGrantV1Schema, { environmentId: true, targetLinkId: true }));

export type DeploymentBrokerGrantV1 = z.output<typeof DeploymentBrokerGrantV1Schema>;

const bindingFields = () => ({ ...PrivateBrokerCredentialBindingV1Schema.shape, resourceId: grantResourceId });
const credential = z.strictObject({ keyId: id, ciphertext: z.string().check(base64url) });
const signingPublicKey = z.string().check(z.refine(value =>
    decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null));
const signedMutation = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({ ...bindingFields(), operation: z.literal('grant.enroll'), grant: DeploymentBrokerGrantV1Schema, signingPublicKey, envelope: credential }),
    z.strictObject({ ...bindingFields(), operation: z.literal('grant.rotate'), grant: DeploymentBrokerGrantV1Schema, signingPublicKey, envelope: credential }),
    z.strictObject({ ...bindingFields(), ...address, operation: z.literal('grant.withdraw') }),
]));
export const SignedDeploymentBrokerGrantMutationV1Schema = lazyZodSchema(() => z.strictObject({
    request: signedMutation, signature: z.string().check(base64url),
}));
/** Home or any signed-in device of the Account closes a grant by its reference; the Broker matches its stored scope. */
export const DeploymentBrokerGrantCloseV1Schema = lazyZodSchema(() => z.strictObject({
    homeId: id, accountId: id, resourceId: grantResourceId, ...address, operation: z.literal('grant.close'),
}));
/** Account erasure: Home asks its Broker to withdraw every credential, grant and Data View arm it holds for the Account. */
export const DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 = '/v1/private/deployments/account/close';
export const DeploymentBrokerAccountCloseV1Schema = lazyZodSchema(() => z.strictObject({
    operation: z.literal('account.close'), homeId: id, accountId: id,
}));
export const DeploymentBrokerAccountCloseResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export type DeploymentBrokerAccountCloseV1 = z.output<typeof DeploymentBrokerAccountCloseV1Schema>;
export type DeploymentBrokerGrantMutationV1 = z.output<typeof SignedDeploymentBrokerGrantMutationV1Schema>;
export type DeploymentBrokerGrantCloseV1 = z.output<typeof DeploymentBrokerGrantCloseV1Schema>;

export const DeploymentBrokerGrantEffectV1Schema = lazyZodSchema(() => z.strictObject({
    ...address, homeId: id, accountId: id, resourceId: grantResourceId, resourceRevision: DeploymentRevisionV1Schema,
    operationId: z.uuid(), role: z.literal('deploy'),
}));
export type DeploymentBrokerGrantEffectV1 = z.output<typeof DeploymentBrokerGrantEffectV1Schema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const purpose = 'private-deployment-broker';

export function readDeploymentBrokerGrantBindingV1(input: PrivateBrokerCredentialBindingV1): PrivateBrokerCredentialBindingV1 {
    const { brokerId, homeId, accountId, tenantId, projectId, resourceId, resourceRevision } = input;
    return { brokerId, homeId, accountId, tenantId, projectId, resourceId, resourceRevision };
}

function signatureInput(request: DeploymentBrokerGrantMutationV1['request']) {
    return encoder.encode(`happier:private-deployment-broker:grant:v1\0${createCanonicalJsonSigningInput(request)}`);
}

function sealContext(keyId: string, value: PrivateBrokerCredentialBindingV1, grant: DeploymentBrokerGrantV1, signingPublicKey: string) {
    return encoder.encode(`happier:private-deployment-broker:grant-seal:v1\0${createCanonicalJsonSigningInput({
        keyId, binding: readDeploymentBrokerGrantBindingV1(value), grant, signingPublicKey,
    })}`);
}

export async function sealDeploymentBrokerGrantMutationV1(input: Readonly<{
    operation: 'grant.enroll' | 'grant.rotate'; binding: PrivateBrokerCredentialBindingV1;
    grant: DeploymentBrokerGrantV1; key: PrivateBrokerPublicKeyV1; credential: string;
    signingSeed: Uint8Array; randomBytes(length: number): Uint8Array;
}>): Promise<DeploymentBrokerGrantMutationV1> {
    const signingPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(input.signingSeed), 'base64url');
    const { loadXWingDraft11 } = await import('../crypto/xWingDraft11.js');
    const kem = await loadXWingDraft11();
    const plaintext = encoder.encode(input.credential);
    try {
        const { keyId, publicKey } = input.key;
        const ciphertext = encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey: publicKey, purpose,
            context: sealContext(keyId, input.binding, input.grant, signingPublicKey), kem, randomBytes: input.randomBytes,
        }), 'base64url');
        const request = signedMutation.parse({ ...input.binding, operation: input.operation, grant: input.grant,
            signingPublicKey, envelope: { keyId, ciphertext } });
        return { request, signature: encodeBase64(await signAccountMlDsa65(signatureInput(request), input.signingSeed, input.randomBytes), 'base64url') };
    } finally {
        plaintext.fill(0);
    }
}

export async function verifyDeploymentBrokerGrantMutationV1(input: DeploymentBrokerGrantMutationV1, publicKey: string) {
    const key = decodeCanonicalBase64UrlFixedLength(publicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(input.signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return key !== null && signature !== null && await verifyAccountMlDsa65(signatureInput(input.request), signature, key);
}

export async function openDeploymentBrokerGrantCredentialV1(key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>,
    binding: PrivateBrokerCredentialBindingV1, grant: DeploymentBrokerGrantV1, signingPublicKey: string,
    envelope: PrivateBrokerCredentialEnvelopeV1) {
    if (key.keyId !== envelope.keyId) return null;
    try {
        const bytes = decodeBase64(envelope.ciphertext, 'base64url');
        if (encodeBase64(bytes, 'base64url') !== envelope.ciphertext) return null;
        const plaintext = await openXWingBoxV1WithPortableKem({ envelope: bytes,
            recipient: { publicKey: key.publicKey, secretKey: key.privateKey }, purpose,
            context: sealContext(key.keyId, binding, grant, signingPublicKey),
        });
        if (!plaintext) return null;
        try {
            return decoder.decode(plaintext) || null;
        } finally {
            plaintext.fill(0);
        }
    } catch {
        return null;
    }
}

export function isSameDeploymentBrokerGrantAddressV1(expected: Pick<DeploymentBrokerGrantV1, keyof typeof address>,
    actual: Pick<DeploymentBrokerGrantV1, keyof typeof address>): boolean {
    return expected.projectSourceId === actual.projectSourceId && expected.environmentId === actual.environmentId
        && expected.targetLinkId === actual.targetLinkId;
}

export function sameDeploymentBrokerGrantNativeSourceV1(expected: DeploymentBrokerGrantV1, actual: Partial<DeploymentTargetNativeFacts>) {
    return actual.branch === expected.branch && sameStrictJsonValue(expected.gitSource ?? null, actual.gitSource ?? null);
}

type DeploymentTargetNativeFacts = Pick<DeploymentBrokerGrantV1, 'branch' | 'gitSource'>;
