import { AutomationEventPositiveSafeIntegerV1Schema } from '../automations/automationColumnBoundsV1.js';
import type { AccountArmedWorkflowGrantV1 } from '../automations/automationApiV3.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
    ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    deriveAccountMlDsa65PublicKey,
    signAccountMlDsa65,
    signPinnedInitialAccountMlDsa65Proof,
    verifyAccountMlDsa65,
} from '../crypto/accountMlDsa65.js';
import { ScopedWorkProofsV1Schema } from '../crypto/accountKeyProofCreationV1.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { EnvironmentSecretMarkV1Schema } from './environmentSecretMarkV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { ED25519_SECRET_KEY_BYTES, ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES,
    signEd25519Message, verifyEd25519Signature } from '../crypto/ed25519.js';
import { deriveKey } from '../crypto/keyDerivation.js';
import { brokerDigestSchemaV1 } from '../broker/brokerEntryV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { MachineInstallationBindingPayloadV1Schema, MachineInstallationBindingV1Schema } from '../machines/identity/installationKeySchemas.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../machines/peer/mediation/strictBase64Url.js';
import { TeamCredentialResourceRefV1Schema } from '../teams/credentials/resourceRefV1.js';
import { z } from '../zodRuntimePolicy.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { openXWingBoxV1, sealXWingBoxV1 } from '../crypto/xWingBoxV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ProjectAccountWorkspaceRefKeyV1Schema } from '../projects/workspaceRefKeyV1.js';
import { AccessProviderRefV1Schema } from '../plugins/contributions/accessProviderSelection.js';

import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { EnvironmentVariableBindingGrantReferenceV1Schema, EnvironmentVariableBindingV1Schema } from './storedAppInputV1.js';

const recipient = { v: z.literal(1), machineId: id, installationId: id };
const secretSubject = z.strictObject({ ...recipient, kind: z.literal('secret'), environmentId: id,
    resourceId: id, resourceRevision: revision });
const valuesSubject = z.strictObject({ ...recipient, kind: z.literal('environmentValues'), environmentId: id,
    binding: z.strictObject({ purpose: z.literal('variable'),
        phase: EnvironmentVariableBindingV1Schema.shape.phase, grantRef: EnvironmentVariableBindingGrantReferenceV1Schema }) });
const legacyValuesSubject = z.strictObject({ ...recipient, kind: z.literal('environmentValues'), environmentId: id,
    binding: z.strictObject({ purpose: z.literal('variable'), phase: EnvironmentVariableBindingV1Schema.shape.phase,
        name: EnvironmentVariableBindingV1Schema.shape.name }) });
const connectorSubject = z.strictObject({ ...recipient, kind: z.literal('connectorToken'),
    provider: AccessProviderRefV1Schema, connectorId: id });
/**
 * One credential selected when a Session starts, delivered to its admitted Machine
 * installation for that Session only: an exact Saved Secret revision, one
 * qualified connected-service account, one Team credential resource revision
 * the member receives by direct delivery, or what the start itself brought, each
 * once per Session: secret values (`startEnvironment`), the files of chosen Skills
 * (`startSkills`) and the person's own Project (`startProject`). `requesterSignIn` is the person's own sign-in for that
 * Machine, brought again after theirs there ended. A second Session gets its own subject.
 */
const followSourceCredential = z.strictObject({
    kind: z.literal('followSource'), sourceSessionId: id,
    relation: z.enum(['follower', 'manager']), attachedAt: z.number().check(z.int(), z.nonnegative()),
});
export const SessionConnectedAccountGrantRefV1Schema = z.strictObject({ kind: z.literal('connectedService'),
        service: z.strictObject({ pluginId: id, localId: id }), accountId: id });
const sessionCredential = z.discriminatedUnion('kind', [
    followSourceCredential,
    z.strictObject({ kind: z.literal('savedSecret'), resourceId: id, resourceRevision: revision }),
    SessionConnectedAccountGrantRefV1Schema,
    z.extend(TeamCredentialResourceRefV1Schema, { kind: z.literal('teamCredential'),
        resourceRevision: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)) }),
    z.strictObject({ kind: z.literal('startEnvironment') }),
    z.strictObject({ kind: z.literal('startSkills') }),
    // A Project chosen after birth names its checkout while keeping the same one-Project storage slot.
    z.strictObject({ kind: z.literal('startProject'), workspaceRef: z.optional(ProjectAccountWorkspaceRefKeyV1Schema) }),
    z.strictObject({ kind: z.literal('requesterSignIn') }),
    /** The key of one encrypted Discussion the person invited this Session to. */
    z.strictObject({ kind: z.literal('discussion'), discussionId: id }),
]);
const sessionSubject = z.strictObject({ ...recipient, kind: z.literal('session'), sessionId: id,
    credential: sessionCredential });

/** The exact authenticated installation subject; Environment revisions are deliberately absent. */
export const MachineSecretGrantSubjectV1Schema = z.discriminatedUnion('kind', [secretSubject, valuesSubject, connectorSubject]);
/** Retained name-addressed subjects are readable only; mutation schemas remain opaque-reference-only. */
export const MachineSecretGrantSubjectStoredReadV1Schema = z.union([MachineSecretGrantSubjectV1Schema, legacyValuesSubject]);
export type MachineSecretGrantSubjectStoredReadV1 = z.infer<typeof MachineSecretGrantSubjectStoredReadV1Schema>;
export type MachineSecretGrantSubjectV1 = z.infer<typeof MachineSecretGrantSubjectV1Schema>;
export type MachineConnectorSecretGrantSubjectV1 = Extract<MachineSecretGrantSubjectV1, { kind: 'connectorToken' }>;
export const MachineConnectorSecretGrantSubjectV1Schema = connectorSubject;
/** Session grants are a separate family: Environment and Machine connector writers never admit them. */
export const MachineSessionSecretGrantSubjectV1Schema = sessionSubject;
export type MachineSessionSecretGrantSubjectV1 = z.infer<typeof sessionSubject>;

export const MachineSessionSecretGrantV1Schema = z.strictObject({ ...sessionSubject.shape,
    sealedContent: z.string().check(z.minLength(1)),
    scopedWorkProofs: z.optional(ScopedWorkProofsV1Schema.check(z.minLength(1))),
});
export type MachineSessionSecretGrantV1 = z.infer<typeof MachineSessionSecretGrantV1Schema>;
export const MachineSessionFollowSourceGrantV1Schema = z.extend(MachineSessionSecretGrantV1Schema, { credential: followSourceCredential });
export type MachineSessionFollowSourceGrantV1 = z.infer<typeof MachineSessionFollowSourceGrantV1Schema>;

const sealedContent = z.string().check(z.minLength(1));
/** One closed installation envelope for Saved Secrets, non-secret definitions and Machine connectors. */
export const MachineSecretGrantV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ ...secretSubject.shape, sealedContent }),
    z.strictObject({ ...valuesSubject.shape, sealedContent }),
    z.strictObject({ ...connectorSubject.shape, sealedContent }),
]);
export const MachineSecretGrantStoredReadV1Schema = z.union([MachineSecretGrantV1Schema,
    z.strictObject({ ...legacyValuesSubject.shape, sealedContent })]);
export type MachineSecretGrantV1 = z.infer<typeof MachineSecretGrantStoredReadV1Schema>;

/** Arm-specific identity, independent of ciphertext, authors and unrelated Environment edits. */
export function machineSecretGrantSubjectKey(subject: MachineSecretGrantSubjectStoredReadV1 | MachineSessionSecretGrantSubjectV1): string {
    const recipientKey = [subject.v, subject.kind, subject.machineId, subject.installationId];
    switch (subject.kind) {
        case 'secret': return JSON.stringify([...recipientKey, subject.environmentId, subject.resourceId, subject.resourceRevision]);
        case 'environmentValues': return JSON.stringify([...recipientKey, subject.environmentId,
            ...('name' in subject.binding
                ? [subject.binding.purpose, subject.binding.phase, subject.binding.name]
                : [subject.binding.purpose, subject.binding.phase, subject.binding.grantRef])]);
        case 'connectorToken': return 'kind' in subject.provider
            ? JSON.stringify([...recipientKey, { kind: subject.provider.kind, id: subject.provider.id }, subject.connectorId])
            : JSON.stringify([...recipientKey, subject.provider.pluginId, subject.provider.localId, subject.connectorId]);
        case 'session': switch (subject.credential.kind) {
            case 'savedSecret': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind,
                subject.credential.resourceId, subject.credential.resourceRevision]);
            case 'connectedService': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind,
                subject.credential.service.pluginId, subject.credential.service.localId, subject.credential.accountId]);
            case 'teamCredential': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind,
                subject.credential.teamId, subject.credential.resourceId, subject.credential.resourceRevision]);
            case 'followSource': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind,
                subject.credential.sourceSessionId, subject.credential.relation, subject.credential.attachedAt]);
            case 'discussion': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind, subject.credential.discussionId]);
            case 'startEnvironment': case 'startSkills': case 'startProject': case 'requesterSignIn': return JSON.stringify([...recipientKey, subject.sessionId, subject.credential.kind]);
        }
    }
}

const environmentMachineSecretGrantIssuer = z.strictObject({ homeId: id, accountId: id });
const environmentMachineSecretGrantEnvelope = z.strictObject({
    v: z.union([z.literal(2), z.literal(3)]), issuer: environmentMachineSecretGrantIssuer, ciphertext: z.string().check(z.minLength(1)),
    /** The encrypted Environment content this was saved with; also part of the sealed context. */
    secretMark: z.optional(EnvironmentSecretMarkV1Schema),
});
export type MachineSecretGrantIssuerV1 = z.infer<typeof environmentMachineSecretGrantIssuer>;

/** Issuer metadata becomes authoritative only when the Home admits it against the authenticated writer. */
export function readEnvironmentMachineSecretGrantEnvelope(sealedContent: string) {
    if (!sealedContent.startsWith('{')) return null;
    try {
        const parsed = environmentMachineSecretGrantEnvelope.safeParse(JSON.parse(sealedContent));
        return parsed.success ? parsed.data : null;
    } catch { return null; }
}

export function encodeEnvironmentMachineSecretGrantEnvelope(input: Readonly<{
    v?: 2 | 3;
    issuer: MachineSecretGrantIssuerV1;
    ciphertext: string;
    secretMark?: string;
}>): string {
    return JSON.stringify(environmentMachineSecretGrantEnvelope.parse({ v: 2, ...input }));
}

/**
 * The X-Wing `machine-secret-grant` context: the exact canonical subject, so a
 * sealed grant opens only under the subject, Home and issuing Account it was sealed for.
 * Subject-only context is retained for predecessor fixtures.
 */
export function machineSecretGrantXWingContextV1(subject: MachineSecretGrantSubjectStoredReadV1): Uint8Array;
export function machineSecretGrantXWingContextV1(subject: MachineSecretGrantSubjectStoredReadV1 | MachineSessionSecretGrantSubjectV1, issuer: MachineSecretGrantIssuerV1, secretMark?: string, envelopeVersion?: 2 | 3): Uint8Array;
export function machineSecretGrantXWingContextV1(
    subject: MachineSecretGrantSubjectStoredReadV1 | MachineSessionSecretGrantSubjectV1,
    issuer?: MachineSecretGrantIssuerV1,
    secretMark?: string,
    envelopeVersion: 2 | 3 = 2,
): Uint8Array {
    const scope = issuer ? `${JSON.stringify([issuer.homeId, issuer.accountId, ...(secretMark === undefined ? [] : [secretMark])])}\0` : '';
    const format = envelopeVersion === 3 ? 'v3' : 'v1';
    return new TextEncoder().encode(`happier:machine-secret-grant:${format}\0${scope}${machineSecretGrantSubjectKey(subject)}`);
}

/** The one `machine-secret-grant` X-Wing box: every grant family and recipient seals and opens here. */
export async function sealMachineSecretGrantBoxV1(input: Readonly<{
    plaintext: Uint8Array;
    recipientXWingPublicKey: Uint8Array;
    context: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
    const { loadXWingDraft11 } = await import('../crypto/xWingDraft11.js');
    return encodeBase64(sealXWingBoxV1({ plaintext: input.plaintext, recipientPublicKey: input.recipientXWingPublicKey,
        purpose: 'machine-secret-grant', context: input.context, kem: await loadXWingDraft11(), randomBytes: input.randomBytes }));
}

/** Returns null for any foreign, classical, truncated or mis-bound envelope. */
export async function openMachineSecretGrantBoxV1(input: Readonly<{
    sealedContent: string;
    recipientXWingSeed: Uint8Array;
    expectedRecipientXWingPk?: string;
    context: Uint8Array;
}>): Promise<Uint8Array | null> {
    const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('../crypto/xWingDraft11.js');
    if (input.recipientXWingSeed.length !== 32) return null;
    const recipient = await createXWingDraft11Recipient(input.recipientXWingSeed);
    try {
        if (input.expectedRecipientXWingPk !== undefined
            && encodeCanonicalBase64Url(recipient.publicKey) !== input.expectedRecipientXWingPk) return null;
        return openXWingBoxV1({ envelope: decodeBase64(input.sealedContent), recipient,
            purpose: 'machine-secret-grant', context: input.context, kem: await loadXWingDraft11() });
    } catch {
        return null;
    } finally {
        recipient.secretKey.fill(0);
    }
}

/** Inverse of the sole grant-reference encoding; noncanonical or unknown subjects fail closed. */
export function parseMachineSecretGrantSubjectKey(key: string): MachineSecretGrantSubjectStoredReadV1 | null {
    try {
        const parts: unknown = JSON.parse(key);
        if (!Array.isArray(parts)) return null;
        const [v, kind, machineId, installationId, ...subject] = parts;
        const common = { v, kind, machineId, installationId };
        const parsed = MachineSecretGrantSubjectStoredReadV1Schema.safeParse(kind === 'secret'
            ? { ...common, environmentId: subject[0], resourceId: subject[1], resourceRevision: subject[2] }
            : kind === 'environmentValues'
                ? { ...common, environmentId: subject[0], binding: { purpose: subject[1], phase: subject[2],
                    ...(EnvironmentVariableBindingGrantReferenceV1Schema.safeParse(subject[3]).success ? { grantRef: subject[3] } : { name: subject[3] }) } }
                : subject.length === 2
                    ? { ...common, provider: subject[0], connectorId: subject[1] }
                    : { ...common, provider: { pluginId: subject[0], localId: subject[1] }, connectorId: subject[2] });
        return parsed.success && machineSecretGrantSubjectKey(parsed.data) === key ? parsed.data : null;
    } catch { return null; }
}

const hostedRunOriginDomain = 'happier:hosted-restricted-run-grant-origin:v1';
const utf8 = new TextEncoder();

export const HostedRestrictedRunGrantOriginScopeV1Schema = lazyZodSchema(() =>
    z.strictObject({
        ...z.omit(MachineInstallationBindingPayloadV1Schema, { v: true }).shape,
        automationId: id,
        templateVersion: AutomationEventPositiveSafeIntegerV1Schema,
        armingGrantId: id,
        runId: id,
        automationRunId: id,
        managedId: id,
    }));
export type HostedRestrictedRunGrantOriginScopeV1 = z.infer<typeof HostedRestrictedRunGrantOriginScopeV1Schema>;

const armingResourceId = () => z.string().check(z.minLength(1));
export const AutomationArmingResourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('savedSecret'),
        ownerAccountId: armingResourceId(),
        resourceId: armingResourceId(),
        /** Absent for a key of a Provider connection a step names: like an account, it is read as it is when the Run is due. */
        resourceRevision: z.optional(AutomationEventPositiveSafeIntegerV1Schema),
    }),
    z.strictObject({
        kind: z.literal('connectedService'),
        ownerAccountId: armingResourceId(),
        ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
        /** Absent for an account a step signs in with: it is read as it is when the Run is due, so a renewed sign-in needs no new save. */
        credentialRevision: z.optional(ConnectedServiceCredentialRevisionV1Schema),
        /** The broker-owned sign-in approved for a scheduled rental, independent of the Account's later selection. */
        brokerPin: z.optional(z.strictObject({
            entryDigest: brokerDigestSchemaV1,
            credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
        })),
        teamCredentialResource: z.optional(z.extend(TeamCredentialResourceRefV1Schema, {
            resourceRevision: z.number().check(z.int(), z.nonnegative()),
        })),
    }).check(z.refine(resource => !resource.brokerPin || (!resource.teamCredentialResource && resource.credentialRevision === undefined))),
]));
export type AutomationArmingResourceV1 = z.infer<typeof AutomationArmingResourceV1Schema>;

const teamControllerSelectorFields = () => ({
    kind: z.literal('teamController'), accountId: id, machineId: id, installationId: id,
});

const armingDelegationFields = () => ({
    v: z.literal(1),
    homeId: z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)),
    accountId: id,
    automationId: id,
    templateVersion: AutomationEventPositiveSafeIntegerV1Schema,
    armingGrantId: z.uuid(),
    resources: z.array(AutomationArmingResourceV1Schema),
});
const homeArmingDelegate = () => z.strictObject({
    kind: z.literal('home'), keyId: id, mlDsa65Pk: restrictedDelegatePublicKey,
});
const restrictedDelegationFields = () => ({
    ...armingDelegationFields(),
    presetId: id,
    capability: z.literal('restrictedEnrollmentAndFirstRun'),
    sealedContentDigest: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
    /** One value for each Action the start holds, made by `commitArmedActionsV1`. Absent when it holds none. */
    actionCommitments: z.optional(z.array(z.string().check(z.regex(/^[a-f0-9]{64}$/)))),
    delegate: z.discriminatedUnion('kind', [
        homeArmingDelegate(),
        z.strictObject({ ...teamControllerSelectorFields(), mlDsa65Pk: restrictedDelegatePublicKey }),
    ]),
});
const restrictedDelegatePublicKey = z.string().check(z.refine(
    value => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
));
export const RestrictedArmingDelegationScopeV1Schema = lazyZodSchema(() => z.strictObject(restrictedDelegationFields()));
export type RestrictedArmingDelegationScopeV1 = z.infer<typeof RestrictedArmingDelegationScopeV1Schema>;

export const RestrictedArmingDelegationV1Schema = lazyZodSchema(() => z.strictObject({
    ...RestrictedArmingDelegationScopeV1Schema.shape,
    accountSignature: MachineInstallationBindingV1Schema.shape.accountSignature,
}));
export type RestrictedArmingDelegationV1 = z.infer<typeof RestrictedArmingDelegationV1Schema>;

export const HostedRestrictedRunGrantOriginV2Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(2),
    delegation: RestrictedArmingDelegationV1Schema,
    delegateSignature: MachineInstallationBindingV1Schema.shape.accountSignature,
}));
export type HostedRestrictedRunGrantOriginV2 = z.infer<typeof HostedRestrictedRunGrantOriginV2Schema>;

type Delegate = RestrictedArmingDelegationScopeV1['delegate'];
type DelegateSelector = Omit<Extract<Delegate, { kind: 'home' }>, 'mlDsa65Pk'>
    | Omit<Extract<Delegate, { kind: 'teamController' }>, 'mlDsa65Pk'>;

/** Callers obtain every field from trusted, current arming and placement state. */
export type RestrictedArmingDelegationContextV1 = Readonly<{
    currentArm: Pick<AccountArmedWorkflowGrantV1,
        'homeId' | 'accountId' | 'automationId' | 'templateVersion' | 'armingGrantId' | 'resources' | 'armingDelegation'>;
    scope: HostedRestrictedRunGrantOriginScopeV1;
    presetId: string;
    delegate: DelegateSelector;
}>;

function restrictedArmingDelegationSigningInput(scope: RestrictedArmingDelegationScopeV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:restricted-arming-delegation:v1', scope }));
}

export const TeamControllerArmingScopeV1Schema = lazyZodSchema(() => z.strictObject({
    ...RestrictedArmingDelegationScopeV1Schema.shape,
    delegate: z.strictObject(teamControllerSelectorFields()),
}));
export type TeamControllerArmingScopeV1 = z.infer<typeof TeamControllerArmingScopeV1Schema>;

export const TEAM_CONTROLLER_ARMING_KEY_METHOD_V1 = 'attestAutomationArmingKey';
export const TeamControllerArmingKeyCapabilityRequestV1Schema = lazyZodSchema(() => z.strictObject({
    id: z.literal('tool.systemTasks'),
    method: z.literal(TEAM_CONTROLLER_ARMING_KEY_METHOD_V1),
    params: TeamControllerArmingScopeV1Schema,
}));
export const TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1 = 'readAutomationArmingInstallation';
export const TeamControllerArmingInstallationReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
    id: z.literal('tool.systemTasks'),
    method: z.literal(TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1),
    params: z.extend(z.pick(TeamControllerArmingScopeV1Schema, { homeId: true, accountId: true, resources: true }), {
        machineId: TeamControllerArmingScopeV1Schema.shape.delegate.shape.machineId,
        installationId: TeamControllerArmingScopeV1Schema.shape.delegate.shape.installationId,
    }),
}));
export type TeamControllerArmingInstallationReadRequestV1 = z.infer<typeof TeamControllerArmingInstallationReadRequestV1Schema>;

export const TeamControllerArmingKeyServerOriginV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('automation.controllerArmingKey.serverOrigin'),
    scope: TeamControllerArmingScopeV1Schema,
}));
export type TeamControllerArmingKeyServerOriginV1 = z.infer<typeof TeamControllerArmingKeyServerOriginV1Schema>;

export const TeamControllerArmingKeyAttestationV1Schema = lazyZodSchema(() => z.strictObject({
    scope: RestrictedArmingDelegationScopeV1Schema,
    installationSignature: z.string().check(z.refine(value =>
        decodeCanonicalBase64UrlFixedLength(value, ED25519_SIGNATURE_BYTES) !== null)),
}));

export type TeamControllerArmingKeyProof = Readonly<{
    installation: Readonly<{
        homeId: string;
        accountId: string;
        machineId: string;
        installationId: string;
        installationEd25519Pk: string;
    }>;
    signature: string;
}>;

function deriveTeamControllerArmingSigningSeed(scope: TeamControllerArmingScopeV1, installationSecretKey: Uint8Array): Uint8Array {
    if (installationSecretKey.length !== ED25519_SECRET_KEY_BYTES) throw new RangeError('Invalid controller installation key length');
    return deriveKey(installationSecretKey, 'Happier Team Controller Arming Delegate', [
        'v1', createCanonicalJsonSigningInput(scope),
    ]);
}

function teamControllerArmingKeySigningInput(scope: RestrictedArmingDelegationScopeV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:team-controller-arming-key:v1', scope }));
}

/** The Full installation proves its exact per-arm public key. The seed remains on that installation. */
export async function attestTeamControllerArmingKeyV1(input: Readonly<{
    scope: TeamControllerArmingScopeV1;
    installationSecretKey: Uint8Array;
}>): Promise<Readonly<{ scope: RestrictedArmingDelegationScopeV1; installationSignature: string }>> {
    const seed = deriveTeamControllerArmingSigningSeed(input.scope, input.installationSecretKey);
    try {
        const mlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(seed));
        const scope = RestrictedArmingDelegationScopeV1Schema.parse({
            ...input.scope, delegate: { ...input.scope.delegate, mlDsa65Pk },
        });
        const signature = signEd25519Message(teamControllerArmingKeySigningInput(scope), input.installationSecretKey);
        return { scope, installationSignature: encodeCanonicalBase64Url(signature) };
    } finally {
        seed.fill(0);
    }
}

/** Recover signing material only on the controller for an arm the caller has already verified. */
export async function readTeamControllerArmingSigningSeedV1(input: Readonly<{
    delegation: unknown;
    installationId: string;
    installationSecretKey: Uint8Array;
}>): Promise<Uint8Array | null> {
    const parsed = RestrictedArmingDelegationV1Schema.safeParse(input.delegation);
    if (!parsed.success || parsed.data.delegate.kind !== 'teamController'
        || parsed.data.delegate.installationId !== input.installationId
        || input.installationSecretKey.length !== ED25519_SECRET_KEY_BYTES) return null;
    const { accountSignature: _accountSignature, delegate: { mlDsa65Pk, ...delegate }, ...scope } = parsed.data;
    const seed = deriveTeamControllerArmingSigningSeed({ ...scope, delegate }, input.installationSecretKey);
    let matches = false;
    try {
        matches = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(seed)) === mlDsa65Pk;
        return matches ? seed : null;
    } finally {
        if (!matches) seed.fill(0);
    }
}

type SignArmingDelegationInput = Readonly<{
    scope: RestrictedArmingDelegationScopeV1;
    accountMlDsa65Pk: string;
    recoverySecret: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
    /** From the current Machine recipient admitted for this exact placement. */
    teamControllerProof?: TeamControllerArmingKeyProof;
}>;

export function verifyControllerArmingKeyProofV1(
    scope: RestrictedArmingDelegationScopeV1, proof: TeamControllerArmingKeyProof | undefined,
): boolean {
    if (scope.delegate.kind !== 'teamController' || !proof || proof.installation.homeId !== scope.homeId
        || proof.installation.accountId !== scope.delegate.accountId
        || proof.installation.machineId !== scope.delegate.machineId
        || proof.installation.installationId !== scope.delegate.installationId) return false;
    const publicKey = decodeCanonicalBase64UrlFixedLength(proof.installation.installationEd25519Pk, ED25519_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(proof.signature, ED25519_SIGNATURE_BYTES);
    return !!publicKey && !!signature && verifyEd25519Signature(teamControllerArmingKeySigningInput(scope), signature, publicKey);
}

/** Sign only after the Account device authenticates the selected delegate's key. */
export async function signRestrictedArmingDelegationV1(
    input: SignArmingDelegationInput,
): Promise<RestrictedArmingDelegationV1 | null> {
    const scope = RestrictedArmingDelegationScopeV1Schema.parse(input.scope);
    if (scope.delegate.kind === 'teamController' && !verifyControllerArmingKeyProofV1(scope, input.teamControllerProof)) return null;
    const accountSignature = await signPinnedInitialAccountMlDsa65Proof({ ...input, message: restrictedArmingDelegationSigningInput(scope) });
    return accountSignature ? { ...scope, accountSignature } : null;
}

/** Authenticate the Account statement at arming, before a Run or installation exists. */
export async function verifyRestrictedArmingDelegationV1(input: Readonly<{
    delegation: unknown;
    accountMlDsa65Pk: string;
}>): Promise<boolean> {
    const parsed = RestrictedArmingDelegationV1Schema.safeParse(input.delegation);
    if (!parsed.success) return false;
    const { accountSignature, ...scope } = parsed.data;
    const accountKey = decodeCanonicalBase64UrlFixedLength(input.accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return !!accountKey && !!signature && await verifyAccountMlDsa65(restrictedArmingDelegationSigningInput(scope), signature, accountKey);
}

/** Use the current Account and frozen placement to admit an installation-sealed Team arm. */
export async function readTeamControllerArmingDelegationV1(input: Readonly<{
    grant: Pick<AccountArmedWorkflowGrantV1, 'issuerMode' | 'armingDelegation' | 'homeId' | 'accountId'
        | 'automationId' | 'templateVersion' | 'armingGrantId' | 'resources' | 'sealedContent'>;
    presetId: string;
    machineId: string;
    installationId?: string;
    accountMlDsa65Pk: string;
}>) {
    const { grant } = input;
    if (grant.issuerMode !== undefined || !grant.sealedContent) return null;
    const delegation = grant.armingDelegation;
    if (delegation?.capability !== 'restrictedEnrollmentAndFirstRun' || delegation.delegate.kind !== 'teamController'
        || delegation.homeId !== grant.homeId || delegation.accountId !== grant.accountId
        || delegation.automationId !== grant.automationId || delegation.templateVersion !== grant.templateVersion
        || delegation.armingGrantId !== grant.armingGrantId || delegation.presetId !== input.presetId
        || delegation.delegate.machineId !== input.machineId
        || (input.installationId !== undefined && delegation.delegate.installationId !== input.installationId)
        || delegation.sealedContentDigest !== computeSha256HexDigest(grant.sealedContent)
        || createCanonicalJsonSigningInput(delegation.resources) !== createCanonicalJsonSigningInput(grant.resources)
        || !await verifyRestrictedArmingDelegationV1({ delegation, accountMlDsa65Pk: input.accountMlDsa65Pk })) return null;
    return { ...delegation, delegate: delegation.delegate };
}

function delegatedProofSigningInput(
    delegation: RestrictedArmingDelegationV1,
    { runId, managedId }: Pick<HostedRestrictedRunGrantOriginScopeV1, 'runId' | 'managedId'>,
    message: Uint8Array,
): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({
        domain: 'happier:restricted-arming-delegate-proof:v2',
        delegationSha256: computeSha256HexDigest(createCanonicalJsonSigningInput(delegation)),
        runId, managedId, message: encodeCanonicalBase64Url(message),
    }));
}

export type RestrictedArmingDelegateSigningInputV2 = Readonly<{
    delegation: RestrictedArmingDelegationV1;
    delegateSigningSeed: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>;

export async function signRestrictedArmingDelegateProofV2(
    input: RestrictedArmingDelegateSigningInputV2,
    scope: HostedRestrictedRunGrantOriginScopeV1,
    message: Uint8Array,
): Promise<HostedRestrictedRunGrantOriginV2 | null> {
    const delegation = RestrictedArmingDelegationV1Schema.parse(input.delegation);
    const publicKey = decodeCanonicalBase64UrlFixedLength(delegation.delegate.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    if (!publicKey || input.delegateSigningSeed.length !== 32 || !matchesDelegationScope(delegation, scope)) return null;
    const signingInput = delegatedProofSigningInput(delegation, scope, message);
    const signature = await signAccountMlDsa65(signingInput, input.delegateSigningSeed, input.randomBytes);
    if (!await verifyAccountMlDsa65(signingInput, signature, publicKey)) return null;
    return { v: 2, delegation, delegateSignature: encodeCanonicalBase64Url(signature) };
}

function matchesDelegationScope(delegation: RestrictedArmingDelegationV1, scope: HostedRestrictedRunGrantOriginScopeV1): boolean {
    return delegation.homeId === scope.homeId && delegation.accountId === scope.accountId
        && delegation.automationId === scope.automationId && delegation.templateVersion === scope.templateVersion
        && delegation.armingGrantId === scope.armingGrantId && scope.runId === scope.automationRunId;
}

export async function verifyRestrictedArmingDelegateProofV2(input: Readonly<{
    proof: HostedRestrictedRunGrantOriginV2;
    context: RestrictedArmingDelegationContextV1;
    accountMlDsa65Pk: string;
    message: Uint8Array;
}>): Promise<boolean> {
    const { proof, context, message } = input;
    const { currentArm, presetId } = context;
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.safeParse(context.scope);
    const retained = RestrictedArmingDelegationV1Schema.safeParse(currentArm.armingDelegation);
    if (!scope.success || !retained.success) return false;
    const delegation = retained.data;
    if (delegation.presetId !== presetId
        || !matchesDelegationScope(delegation, scope.data)
        || currentArm.homeId !== delegation.homeId || currentArm.accountId !== delegation.accountId
        || currentArm.automationId !== delegation.automationId || currentArm.templateVersion !== delegation.templateVersion
        || currentArm.armingGrantId !== delegation.armingGrantId
        || createCanonicalJsonSigningInput(currentArm.resources) !== createCanonicalJsonSigningInput(delegation.resources)
        || createCanonicalJsonSigningInput(proof.delegation) !== createCanonicalJsonSigningInput(delegation)) return false;
    const { mlDsa65Pk: _publicKey, ...selector } = delegation.delegate;
    if (createCanonicalJsonSigningInput(context.delegate) !== createCanonicalJsonSigningInput(selector)) return false;
    return await verifyRestrictedArmingDelegationV1({ delegation, accountMlDsa65Pk: input.accountMlDsa65Pk })
        && await verifyRestrictedDelegateSignature(proof, scope.data, message);
}

async function verifyRestrictedDelegateSignature(proof: HostedRestrictedRunGrantOriginV2,
    scope: HostedRestrictedRunGrantOriginScopeV1, message: Uint8Array): Promise<boolean> {
    const delegateKey = decodeCanonicalBase64UrlFixedLength(proof.delegation.delegate.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(proof.delegateSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return !!delegateKey && !!signature && await verifyAccountMlDsa65(
        delegatedProofSigningInput(proof.delegation, scope, message), signature, delegateKey,
    );
}

/** Detached proof over an exact arm, placement and delivered box. */
export const HostedRestrictedRunGrantOriginV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    accountSignature: MachineInstallationBindingV1Schema.shape.accountSignature,
}));
export type HostedRestrictedRunGrantOriginV1 = z.infer<typeof HostedRestrictedRunGrantOriginV1Schema>;

function hostedRunGrantSigningInput(scope: HostedRestrictedRunGrantOriginScopeV1, sealedContent: string): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({
        domain: hostedRunOriginDomain,
        scope,
        sealedContentSha256: computeSha256HexDigest(sealedContent),
    }));
}

/** The trusted custodian signs only after authenticating the placement and sealing the arm. */
export async function signHostedRestrictedRunGrantOriginV1(input: Readonly<{
    scope: HostedRestrictedRunGrantOriginScopeV1;
    sealedContent: string;
    accountMlDsa65Pk: string;
    recoverySecret: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<HostedRestrictedRunGrantOriginV1 | null> {
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.parse(input.scope);
    const sealedBox = sealedContent.parse(input.sealedContent);
    const accountSignature = await signPinnedInitialAccountMlDsa65Proof({ ...input, message: hostedRunGrantSigningInput(scope, sealedBox) });
    return accountSignature ? { v: 1, accountSignature } : null;
}

export async function signHostedRestrictedRunGrantOriginV2(input: RestrictedArmingDelegateSigningInputV2 & Readonly<{
    scope: HostedRestrictedRunGrantOriginScopeV1;
    sealedContent: string;
}>): Promise<HostedRestrictedRunGrantOriginV2 | null> {
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.parse(input.scope);
    const box = sealedContent.parse(input.sealedContent);
    return await signRestrictedArmingDelegateProofV2(input, scope, hostedRunGrantSigningInput(scope, box));
}

/** An installed recipient verifies the delivered box against its locally pinned delegation and own keys. */
export async function verifyPinnedHostedRestrictedRunGrantOriginV2(input: Readonly<{
    scope: HostedRestrictedRunGrantOriginScopeV1;
    sealedContent: string;
    proof: HostedRestrictedRunGrantOriginV2;
    delegation: RestrictedArmingDelegationV1;
}>): Promise<boolean> {
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.safeParse(input.scope);
    const box = sealedContent.safeParse(input.sealedContent);
    if (!scope.success || !box.success || !matchesDelegationScope(input.delegation, scope.data)
        || createCanonicalJsonSigningInput(input.proof.delegation) !== createCanonicalJsonSigningInput(input.delegation)) return false;
    return await verifyRestrictedDelegateSignature(input.proof, scope.data, hostedRunGrantSigningInput(scope.data, box.data));
}

/** Call with the current arm and verified installation, and the current Account key from trusted state. */
export async function verifyHostedRestrictedRunGrantOriginV1(input: Readonly<{
    scope: HostedRestrictedRunGrantOriginScopeV1;
    sealedContent: string;
    accountMlDsa65Pk: string;
    proof: unknown;
    delegated?: RestrictedArmingDelegationContextV1;
}>): Promise<boolean> {
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.safeParse(input.scope);
    const sealedBox = sealedContent.safeParse(input.sealedContent);
    if (!scope.success || !sealedBox.success) return false;
    const message = hostedRunGrantSigningInput(scope.data, sealedBox.data);
    if (input.delegated) {
        const delegated = HostedRestrictedRunGrantOriginV2Schema.safeParse(input.proof);
        if (delegated.success) {
            if (createCanonicalJsonSigningInput(scope.data) !== createCanonicalJsonSigningInput(input.delegated.scope)) return false;
            return await verifyRestrictedArmingDelegateProofV2({
                proof: delegated.data, context: input.delegated, accountMlDsa65Pk: input.accountMlDsa65Pk, message,
            });
        }
    }
    const proof = HostedRestrictedRunGrantOriginV1Schema.safeParse(input.proof);
    if (!proof.success) return false;
    const accountKey = decodeCanonicalBase64UrlFixedLength(input.accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(proof.data.accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    if (!accountKey || !signature) return false;
    return await verifyAccountMlDsa65(message, signature, accountKey);
}
