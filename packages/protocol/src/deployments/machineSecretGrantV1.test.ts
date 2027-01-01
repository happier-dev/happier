import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { createRequesterAccountKeyProofV1 } from '../crypto/accountKeyProofV1.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, signInitialAccountMlDsa65Proof } from '../crypto/accountMlDsa65.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { AccountArmedWorkflowGrantV1Schema, AutomationArmingGrantV1Schema } from '../automations/automationApiV3.js';
import { createMachineInstallationBindingSigningInputV1, verifyMachineInstallationBindingV1 } from '../machines/identity/machineInstallationBindingV1.js';
import { describe, expect, it } from 'vitest';
import * as contract from './machineSecretGrantV1.js';

describe('MachineSecretGrantV1', () => {
    it('admits only closed, installation-bound subjects without an Environment epoch', () => {
        const base = { v: 1, machineId: 'machine', installationId: 'installation', sealedContent: 'opaque' };
        const subjects = [
            { kind: 'secret', environmentId: 'environment', resourceId: 'resource', resourceRevision: 3 },
            { kind: 'environmentValues', environmentId: 'environment', binding: { purpose: 'variable', phase: 'runtime',
                grantRef: '00000000-0000-4000-8000-000000000001' } },
            { kind: 'connectorToken', provider: { pluginId: 'example.tunnel', localId: 'tunnel' }, connectorId: 'connector' },
            { kind: 'connectorToken', provider: { kind: 'builtin', id: 'tailscale' }, connectorId: 'connector' },
            { kind: 'connectorToken', provider: { kind: 'builtin', id: 'cloudflare' }, connectorId: 'connector' },
        ];
        for (const subject of subjects) {
            const grant = { ...base, ...subject };
            expect(contract.MachineSecretGrantV1Schema.safeParse(grant).success).toBe(true);
            expect(contract.MachineSecretGrantV1Schema.safeParse({ ...grant, environmentRevision: 9 }).success).toBe(false);
            expect(contract.MachineSecretGrantV1Schema.safeParse({ ...grant, installationId: '' }).success).toBe(false);
            const admitted = contract.MachineSecretGrantSubjectV1Schema.parse({ v: 1, machineId: 'machine', installationId: 'installation', ...subject });
            const ref = contract.machineSecretGrantSubjectKey(admitted);
            expect(contract.parseMachineSecretGrantSubjectKey(ref)).toEqual(admitted);
            if (admitted.kind === 'environmentValues') expect(ref).not.toContain('PORT');
            expect(contract.parseMachineSecretGrantSubjectKey(ref.slice(0, -1) + ',"extra"]')).toBeNull();
            expect(contract.parseMachineSecretGrantSubjectKey(' ' + ref)).toBeNull();
        }
        for (const invalid of ['grant-a', '{}', '[1,"unknown","machine","installation"]', '[2,"connectorToken","machine","installation","p","c","id"]']) {
            expect(contract.parseMachineSecretGrantSubjectKey(invalid)).toBeNull();
        }
        expect(contract.MachineSecretGrantV1Schema.safeParse({ ...base, ...subjects[0], resourceRevision: 0 }).success).toBe(false);
        expect(contract.MachineSecretGrantV1Schema.safeParse({ ...base, ...subjects[1], binding: { purpose: 'variable', phase: 'runtime',
            grantRef: '00000000-0000-4000-8000-000000000001', name: 'PORT' } }).success).toBe(false);
        expect(contract.MachineSecretGrantV1Schema.safeParse({ ...base, ...subjects[2], provider: { pluginId: 'example.tunnel', localId: 'tunnel', credential: 'invalid' } }).success).toBe(false);
        expect(contract.MachineSecretGrantV1Schema.safeParse({ ...base, ...subjects[2], environmentId: 'environment' }).success).toBe(false);

        const retainedPlugin = contract.MachineConnectorSecretGrantSubjectV1Schema.parse({ v: 1, kind: 'connectorToken',
            machineId: 'machine', installationId: 'installation', provider: { pluginId: 'example.tunnel', localId: 'tunnel' }, connectorId: 'connector' });
        expect(contract.machineSecretGrantSubjectKey(retainedPlugin))
            .toBe('[1,"connectorToken","machine","installation","example.tunnel","tunnel","connector"]');
        const builtinKey = '[1,"connectorToken","machine","installation",{"kind":"builtin","id":"cloudflare"},"connector"]';
        expect(contract.parseMachineSecretGrantSubjectKey(builtinKey)).toEqual({ v: 1, kind: 'connectorToken',
            machineId: 'machine', installationId: 'installation', provider: { kind: 'builtin', id: 'cloudflare' }, connectorId: 'connector' });
        expect(contract.parseMachineSecretGrantSubjectKey(builtinKey.replace('"kind":"builtin","id":"cloudflare"', '"id":"cloudflare","kind":"builtin"'))).toBeNull();
        expect(contract.parseMachineSecretGrantSubjectKey(builtinKey.replace('"id":"cloudflare"', '"id":"cloudflare","pluginId":"example.tunnel"'))).toBeNull();
        const first = { v: 1 as const, kind: 'secret' as const, machineId: 'machine', installationId: 'installation',
            environmentId: 'environment', resourceId: 'resource', resourceRevision: 3 };
        expect(contract.machineSecretGrantSubjectKey(first)).not.toBe(contract.machineSecretGrantSubjectKey({ ...first, resourceRevision: 4 }));
        expect(contract.machineSecretGrantSubjectKey(first)).not.toBe(contract.machineSecretGrantSubjectKey({ ...first, installationId: 'replacement' }));
        expect(contract.machineSecretGrantSubjectKey(first)).toBe(contract.machineSecretGrantSubjectKey({
            resourceRevision: 3, resourceId: 'resource', installationId: 'installation', machineId: 'machine',
            environmentId: 'environment', kind: 'secret', v: 1,
        }));
    });
});

const randomBytes = (length: number) => new Uint8Array(length).fill(7);
const key = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');

async function accountKey(secret: Uint8Array) {
    return key(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)));
}

async function fixture() {
    const recoverySecret = new Uint8Array(32).fill(1);
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(2));
    const scope: contract.HostedRestrictedRunGrantOriginScopeV1 = {
        homeId: 'srv_originFixture',
        accountId: 'owner',
        automationId: 'workflow',
        templateVersion: 3,
        armingGrantId: 'arm',
        runId: 'run',
        automationRunId: 'automation-run',
        managedId: 'managed',
        machineId: 'guest',
        installationId: 'guest-installation',
        installationMlDsa65Pk: key(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey),
        installationXWingPk: key(recipient.publicKey),
    };
    const sealedContent = await contract.sealMachineSecretGrantBoxV1({
        plaintext: new Uint8Array([19]),
        recipientXWingPublicKey: recipient.publicKey,
        context: new Uint8Array([13]),
        randomBytes,
    });
    const accountMlDsa65Pk = await accountKey(recoverySecret);
    return { scope, sealedContent, accountMlDsa65Pk, recoverySecret, randomBytes };
}

describe('hosted Restricted Run grant origin', () => {
    it('requires a computer that holds the Account’s content root to name the exact per-arm key before the Account signs', async () => {
        const input = await fixture();
        const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const contentRoot = deriveAccountContentRootV2(input.recoverySecret);
        const controller = {
            kind: 'teamController' as const, accountId: 'controller-owner', machineId: 'controller',
            installationId: 'controller-installation',
        };
        const scope = {
            v: 1 as const, homeId: input.scope.homeId, accountId: input.scope.accountId,
            automationId: 'auto_00000000000000000000000000', templateVersion: 1,
            armingGrantId: '00000000-0000-4000-8000-000000000001', presetId: 'preset',
            resources: [{ kind: 'savedSecret' as const, ownerAccountId: 'owner', resourceId: 'secret', resourceRevision: 7 }],
            capability: 'restrictedEnrollmentAndFirstRun' as const,
            delegate: controller, sealedContentDigest: computeSha256HexDigest(input.sealedContent),
        };
        const issued = await contract.attestTeamControllerArmingKeyV1({ scope, installationSecretKey: privateKey.secretKey, contentRoot });
        const sign = { scope: issued.scope, accountMlDsa65Pk: input.accountMlDsa65Pk, recoverySecret: input.recoverySecret, randomBytes };
        expect(await contract.signRestrictedArmingDelegationV1(sign)).toBeNull();
        const proof = issued.accountKeyProof;
        const delegation = await contract.signRestrictedArmingDelegationV1({ ...sign, teamControllerProof: proof });
        if (!delegation) throw new Error('Expected a signed controller delegation');
        const arm = { v: 1 as const, homeId: scope.homeId, automationId: scope.automationId,
            templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId,
            resources: scope.resources, recipientBindingDigest: key(new Uint8Array(32)), sealedContent: input.sealedContent };
        expect(AutomationArmingGrantV1Schema.safeParse({ ...arm, armingDelegation: delegation }).success).toBe(true);
        expect(AutomationArmingGrantV1Schema.safeParse({ ...arm, armingDelegation: delegation, sealedContent: 'substituted' }).success).toBe(false);
        expect(AutomationArmingGrantV1Schema.safeParse(arm).success).toBe(true);
        const swapped = await contract.attestTeamControllerArmingKeyV1({
            scope: { ...scope, armingGrantId: '00000000-0000-4000-8000-000000000002' },
            installationSecretKey: privateKey.secretKey, contentRoot,
        });
        expect(swapped.scope.delegate.mlDsa65Pk).not.toBe(issued.scope.delegate.mlDsa65Pk);
        expect(await contract.signRestrictedArmingDelegationV1({ ...sign, scope: swapped.scope, teamControllerProof: proof })).toBeNull();
        expect(await contract.signRestrictedArmingDelegationV1({
            ...sign, scope: { ...issued.scope, resources: [] }, teamControllerProof: proof,
        })).toBeNull();
        const older = await contract.attestTeamControllerArmingKeyV1({ scope, installationSecretKey: privateKey.secretKey,
            contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(18)) });
        expect(older.scope).toEqual(issued.scope);
        const underContentKey = createRequesterAccountKeyProofV1({ kind: 'team_controller_arming_key', scope: issued.scope }, { contentKey: contentRoot });
        for (const teamControllerProof of [older.accountKeyProof, underContentKey]) {
            expect(await contract.signRestrictedArmingDelegationV1({ ...sign, teamControllerProof })).toBeNull();
        }
        expect(contract.TeamControllerArmingKeyAttestationV1Schema.safeParse({ scope: issued.scope,
            installationSignature: key(new Uint8Array(64)) }).success).toBe(false);

        const seed = await contract.readTeamControllerArmingSigningSeedV1({
            delegation, installationId: controller.installationId, installationSecretKey: privateKey.secretKey,
        });
        if (!seed) throw new Error('Expected the enrolled installation to derive the per-arm seed');
        try {
            expect(key(await deriveAccountMlDsa65PublicKey(seed))).toBe(issued.scope.delegate.mlDsa65Pk);
            const runScope = {
                ...input.scope, automationId: scope.automationId, templateVersion: scope.templateVersion,
                armingGrantId: scope.armingGrantId, automationRunId: input.scope.runId,
            };
            const currentArm = {
                v: 1 as const, homeId: scope.homeId, accountId: scope.accountId, automationId: scope.automationId,
                templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId, resources: scope.resources,
                recipientBindingDigest: key(new Uint8Array(32)), sealedContent: input.sealedContent,
                tokenEpoch: 0, armingDelegation: delegation,
            };
            const proof = await contract.signHostedRestrictedRunGrantOriginV2({
                ...input, scope: runScope, delegation, delegateSigningSeed: seed,
            });
            expect(await contract.verifyHostedRestrictedRunGrantOriginV1({
                ...input, scope: runScope, proof,
                delegated: { currentArm, scope: runScope, presetId: scope.presetId, delegate: controller },
            })).toBe(true);
        } finally {
            seed.fill(0);
        }
        expect(await contract.readTeamControllerArmingSigningSeedV1({
            delegation, installationId: controller.installationId, installationSecretKey: installationKeyPairFixture(new Uint8Array(32).fill(18)).secretKey,
        })).toBeNull();
    });

    it('authenticates delegated Restricted installation and Run proofs only under the current exact arm', async () => {
        const input = await fixture();
        const scope = {
            ...input.scope, automationId: 'auto_00000000000000000000000000',
            automationRunId: input.scope.runId, armingGrantId: '00000000-0000-4000-8000-000000000001',
        };
        const { homeId, accountId, automationId, templateVersion, armingGrantId, runId, managedId,
            machineId, installationId, installationMlDsa65Pk, installationXWingPk } = scope;
        const expected = { v: 1 as const, homeId, accountId, machineId, installationId, installationMlDsa65Pk, installationXWingPk };
        const presetId = 'preset';
        const resources = [{ kind: 'savedSecret' as const, ownerAccountId: 'owner', resourceId: 'secret', resourceRevision: 7 }];
        const delegateSeed = new Uint8Array(32).fill(22);
        const signedScope = {
            v: 1, homeId, accountId, automationId, templateVersion, armingGrantId, presetId, resources,
            capability: 'restrictedEnrollmentAndFirstRun',
            delegate: { kind: 'teamController', accountId: 'controller-owner', machineId: 'controller',
                installationId: 'controller-installation', mlDsa65Pk: key(await deriveAccountMlDsa65PublicKey(delegateSeed)) },
        } as const;
        const signingInput = (body: object) => new TextEncoder().encode(createCanonicalJsonSigningInput(body));
        const delegation = { ...signedScope, accountSignature: key(await signInitialAccountMlDsa65Proof(
            signingInput({ domain: 'happier:restricted-arming-delegation:v1', scope: signedScope }),
            input.recoverySecret, randomBytes,
        )) };
        const accountStatement = { delegation, accountMlDsa65Pk: input.accountMlDsa65Pk };
        expect(await contract.verifyRestrictedArmingDelegationV1(accountStatement)).toBe(true);
        expect(await contract.verifyRestrictedArmingDelegationV1({ ...accountStatement,
            delegation: { ...delegation, presetId: 'another-preset' },
        })).toBe(false);
        expect(await contract.verifyRestrictedArmingDelegationV1({ ...accountStatement,
            accountMlDsa65Pk: signedScope.delegate.mlDsa65Pk,
        })).toBe(false);
        const signForPlacement = async (message: Uint8Array) => ({
            v: 2 as const, delegation,
            delegateSignature: key(await signAccountMlDsa65(signingInput({
                domain: 'happier:restricted-arming-delegate-proof:v2',
                delegationSha256: computeSha256HexDigest(createCanonicalJsonSigningInput(delegation)),
                runId, managedId, message: key(message),
            }), delegateSeed, randomBytes)),
        });
        const currentArm = { v: 1 as const, homeId, accountId, automationId, templateVersion, armingGrantId, resources,
            recipientBindingDigest: key(new Uint8Array(32)), sealedContent: input.sealedContent, tokenEpoch: 0, armingDelegation: delegation };
        const { mlDsa65Pk: _publicKey, ...delegate } = signedScope.delegate;
        const delegated = { currentArm, presetId, scope, delegate };
        const proof = await signForPlacement(signingInput({
            domain: 'happier:hosted-restricted-run-grant-origin:v1', scope,
            sealedContentSha256: computeSha256HexDigest(input.sealedContent),
        }));
        const { v: _direct, ...facts } = expected;
        const binding = { ...facts, ...await signForPlacement(createMachineInstallationBindingSigningInputV1(expected)) };
        const originInput = { ...input, scope, proof, delegated };
        const bindingInput = { binding, expected, accountMlDsa65Pk: input.accountMlDsa65Pk, delegated };
        expect(await verifyMachineInstallationBindingV1(bindingInput)).toEqual(binding);
        expect(await contract.verifyHostedRestrictedRunGrantOriginV1(originInput)).toBe(true);
        expect(AccountArmedWorkflowGrantV1Schema.parse(currentArm).armingDelegation).toEqual(delegation);

        expect(await verifyMachineInstallationBindingV1({ ...bindingInput, delegated: undefined })).toBeNull();
        expect(await verifyMachineInstallationBindingV1({ ...bindingInput, delegated: { ...delegated, scope: { ...scope, managedId: 'other' } } })).toBeNull();
        const staleArm = { ...currentArm, resources: [{ ...resources[0]!, resourceRevision: 8 }] };
        expect(await contract.verifyHostedRestrictedRunGrantOriginV1({ ...originInput, delegated: { ...delegated, currentArm: staleArm } })).toBe(false);
        expect(await contract.verifyHostedRestrictedRunGrantOriginV1({ ...originInput, proof: { ...proof, delegateSignature: binding.delegateSignature } })).toBe(false);
    });

    it('authenticates a custodian delivery for the current enrolled installation and exact arm', async () => {
        const input = await fixture();
        const proof = await contract.signHostedRestrictedRunGrantOriginV1(input);
        expect(proof).toMatchObject({ v: 1, accountSignature: expect.any(String) });
        expect(await contract.verifyHostedRestrictedRunGrantOriginV1({ ...input, proof })).toBe(true);
    });

    it('rejects a re-arm, another Run or recipient, a changed ciphertext and a stale Account signer', async () => {
        const input = await fixture();
        const proof = await contract.signHostedRestrictedRunGrantOriginV1(input);
        const replacement = await createXWingDraft11Recipient(new Uint8Array(32).fill(9));
        const replacementMlDsa65 = installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey;
        const staleAccountKey = await accountKey(new Uint8Array(32).fill(10));
        const ciphertext = decodeBase64(input.sealedContent);
        ciphertext[ciphertext.length - 1] ^= 1;
        const alternativeClaims = [
            { scope: { ...input.scope, homeId: 'srv_otherHome' } },
            { scope: { ...input.scope, accountId: 'other-owner' } },
            { scope: { ...input.scope, automationId: 'other-workflow' } },
            { scope: { ...input.scope, templateVersion: input.scope.templateVersion + 1 } },
            { scope: { ...input.scope, armingGrantId: 'second-arm' } },
            { scope: { ...input.scope, runId: 'other-run' } },
            { scope: { ...input.scope, automationRunId: 'other-automation-run' } },
            { scope: { ...input.scope, managedId: 'other-managed' } },
            { scope: { ...input.scope, machineId: 'other-machine' } },
            { scope: { ...input.scope, installationId: 'other-installation' } },
            { scope: { ...input.scope, installationXWingPk: key(replacement.publicKey) } },
            { scope: { ...input.scope, installationMlDsa65Pk: key(replacementMlDsa65) } },
            { accountMlDsa65Pk: staleAccountKey },
            { sealedContent: encodeBase64(ciphertext) },
            { sealedContent: '' },
            { proof: null },
        ];
        for (const claim of alternativeClaims) {
            expect(await contract.verifyHostedRestrictedRunGrantOriginV1({ ...input, proof, ...claim })).toBe(false);
        }
        expect(await contract.signHostedRestrictedRunGrantOriginV1({ ...input, accountMlDsa65Pk: staleAccountKey })).toBeNull();
    });
});
