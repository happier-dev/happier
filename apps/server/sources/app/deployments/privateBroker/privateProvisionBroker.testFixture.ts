import { randomBytes, randomUUID } from 'node:crypto';

import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts, type ArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    createPrivateProvisionBrokerArmSigningInputV1, derivePrivateProvisionBrokerIdsV1, digestPrivateProvisionBrokerSetupV1, openPrivateProvisionBrokerArmV1,
    PrivateProvisionBrokerArmV1Schema, sealPrivateProvisionBrokerArmV1, type PrivateProvisionBrokerArmReferenceV1, type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

const random = (length: number) => new Uint8Array(randomBytes(length));

/** An operator's provider list with a key for each entry, in the settings a Home and its Broker both have. */
export function computeProviderSettings(ids: readonly string[], plugin: 'boat' | 'e2b', state: 'active' | 'draining' = 'active') {
    return {
        HAPPIER_COMPUTE_PROVIDERS: JSON.stringify(ids.map(id => ({ id, state, provider: { pluginId: `happier.machine.${plugin}`, localId: plugin } }))),
        HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify(Object.fromEntries(ids.map(id => [id, `key-of-${id}`]))),
    };
}

/** An arm as a person's App makes it, with what the App keeps to turn it off, and the ids of its first due time. `change` alters what they sign next to a setup that stays as it was. */
export async function createSignedArm(input: Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    keyId: string;
    publicKey: Uint8Array;
    privateKey: Uint8Array;
    recoverySecret: Uint8Array;
    invalidEscrow?: boolean;
    /** The due time asked for: the only one, unless `schedule` says more. */
    scheduledAt?: number;
    schedule?: PrivateProvisionBrokerArmV1['trigger']['schedule'];
    /** Defaults to the first due time. */
    startsAt?: number;
    funding?: PrivateProvisionBrokerArmV1['funding'];
    maxLeaseSeconds?: number;
    /** The saved Workflows the person's device put into the start. */
    workflowCopy?: ArmedWorkflowRunMaterialV1['workflowCopy'];
    change?: Partial<Pick<PrivateProvisionBrokerArmV1, 'funding' | 'maxLeaseSeconds' | 'setupDigest'>>;
}>) {
    const signingSeed = deriveAccountSigningSeedV2(input.recoverySecret);
    const armId = randomUUID();
    const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
    const delegateSeed = random(32);
    const withdrawalSeed = random(32);
    const scheduledFor = input.scheduledAt ?? Date.now() + 60_000;
    try {
        const delegation = await signRestrictedArmingDelegationV1({
            scope: {
                v: 1, homeId: input.homeId, accountId: input.accountId, automationId: 'automation-a', templateVersion: 4,
                armingGrantId: armId, presetId: 'preset-a', resources: [], capability: 'restrictedEnrollmentAndFirstRun',
                delegate: { kind: 'home', keyId: armId,
                    mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSeed), 'base64url') },
            },
            accountMlDsa65Pk: accountSigningPublicKey, recoverySecret: input.recoverySecret, randomBytes: random,
        });
        if (!delegation) throw new Error('Expected a signed arm delegation');
        const funding = input.funding ?? { kind: 'home' as const, size: 'standard' as const };
        const scopedPreset = { homeId: input.homeId, id: 'preset-a', revision: 1, setupRevision: 1, copyDataKey: encodeBase64(randomBytes(32)),
            content: { v: 1 as const, name: 'Funded preset', setup: { scripts: [] }, funding } };
        const withdrawalPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(withdrawalSeed), 'base64url');
        const scope = {
            v: 1 as const, brokerId: input.brokerId, homeId: input.homeId, accountId: input.accountId, armId, automationId: 'automation-a', templateVersion: 4,
            presetId: 'preset-a', triggerId: AutomationTriggerIdSchema.parse('once-trigger'),
            trigger: { kind: 'schedule' as const, enabled: true,
                schedule: input.schedule ?? { kind: 'once' as const, scheduledAt: scheduledFor } },
            startsAt: input.startsAt ?? scheduledFor, accountSigningPublicKey, withdrawalPublicKey,
            home: { v: 1 as const, homeServerIdentityId: input.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] },
            funding, maxLeaseSeconds: input.maxLeaseSeconds ?? 300, setupDigest: digestPrivateProvisionBrokerSetupV1(scopedPreset),
            issuedAt: Date.now(), armingDelegation: delegation, ...input.change,
        };
        const ownerRecipient = await createXWingDraft11Recipient(random(32));
        let envelope;
        try {
            const material = {
                v: 1,
                scope: { homeId: input.homeId, accountId: input.accountId, automationId: scope.automationId,
                    templateVersion: scope.templateVersion, armingGrantId: armId, presetId: scope.presetId },
                definition: { workspace: { directory: '/test' }, executionTarget: { kind: 'session' },
                    inlineDefinition: { version: 1, blocks: [{ kind: 'wait', id: 'wait',
                        document: { text: 'Wait', references: [], attachments: [] } }] } },
                launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                runKeyCensus: { ownerAccountId: input.accountId,
                    ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'test-content-key' },
                    ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(ownerRecipient.publicKey),
                        bindingFingerprint: computeContentPublicKeyFingerprint(ownerRecipient.publicKey) } },
                scopedPreset, ...(input.workflowCopy ? { workflowCopy: input.workflowCopy } : {}),
            };
            const parsedMaterial = ArmedWorkflowRunMaterialV1Schema.safeParse(material);
            if (!parsedMaterial.success) throw new Error(`Invalid signed-arm material fixture: ${parsedMaterial.error.message}`);
            envelope = input.invalidEscrow ? { keyId: input.keyId, ciphertext: 'AA' }
                : await sealPrivateProvisionBrokerArmV1({ keyId: input.keyId, publicKey: input.publicKey }, scope, {
                    material: parsedMaterial.data,
                    delegateSigningSeed: encodeBase64(delegateSeed, 'base64url'),
                }, random);
        } finally {
            ownerRecipient.secretKey.fill(0);
        }
        const unsigned = { ...scope, envelope };
        const accountSignature = encodeBase64(await signInitialAccountMlDsa65Proof(
            createPrivateProvisionBrokerArmSigningInputV1(unsigned), input.recoverySecret, random,
        ), 'base64url');
        const arm = PrivateProvisionBrokerArmV1Schema.parse({ ...unsigned, accountSignature });
        if (!input.invalidEscrow && !await openPrivateProvisionBrokerArmV1({
            keyId: input.keyId, publicKey: input.publicKey, privateKey: input.privateKey,
        }, arm)) throw new Error('Expected the signed test arm to contain readable escrow');
        const { v, brokerId, homeId, accountId, automationId, templateVersion, triggerId } = arm;
        const reference: PrivateProvisionBrokerArmReferenceV1 = { v, brokerId, homeId, accountId, armId, automationId, templateVersion, triggerId,
            delegatePublicKey: arm.armingDelegation.delegate.mlDsa65Pk, withdrawalSigningSeed: encodeBase64(withdrawalSeed, 'base64url') };
        return { arm, reference, scheduledFor, ...derivePrivateProvisionBrokerIdsV1(arm, scheduledFor) };
    } finally {
        signingSeed.fill(0);
        delegateSeed.fill(0);
        withdrawalSeed.fill(0);
    }
}
