import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { EnvironmentVariableBindingV1Schema } from '@happier-dev/deployments/contracts/v1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxPublicKeyFromEd25519PublicKey, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { openXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeEnvironmentMachineSecretGrantEnvelope, machineSecretGrantXWingContextV1,
    readEnvironmentMachineSecretGrantEnvelope } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

const issuer = { homeId: 'home', accountId: 'account' };

/** One installation: its Ed25519 identity and its independent X-Wing recipient seed. */
async function createInstallationKeys() {
    const seed = new Uint8Array(randomBytes(32));
    const xWingSeed = new Uint8Array(randomBytes(32));
    const recipient = await createXWingDraft11Recipient(xWingSeed);
    recipient.secretKey.fill(0);
    return { seed, publicKey: ed25519.getPublicKey(seed), xWingSeed, xWingPublicKey: recipient.publicKey };
}

describe('installed Machine grant custody', () => {
    it('round-trips every canonical nonsecret source through the authenticated installation decoder', async () => {
        const custody = await import('./machineSecretGrant.js');
        const installation = await createInstallationKeys();
        const definitions: unknown[] = [
            { kind: 'value', value: '3000' },
            { kind: 'reference', environmentId: 'data', export: 'db', via: 'privateNetwork' },
            ...['primaryUrl', 'commitSha', 'deploymentId', 'environmentName'].map(fact => ({ kind: 'deploymentFact', fact })),
            { kind: 'deploymentFact', fact: 'domainUrl', domainId: 'domain' },
        ];
        for (const source of definitions) {
            const binding = EnvironmentVariableBindingV1Schema.parse({ purpose: 'variable', phase: 'runtime', name: 'FACT',
                grantRef: '00000000-0000-4000-8000-000000000001', source });
            if (binding.source.kind === 'secret') throw new Error('Expected nonsecret fixture source');
            const content = { kind: 'environmentValues' as const,
                binding: { purpose: binding.purpose, phase: binding.phase, name: binding.name, grantRef: binding.grantRef },
                definition: binding.source };
            const grant = await custody.sealMachineSecretGrant({ issuer,
                subject: { v: 1, kind: 'environmentValues', machineId: 'machine', installationId: 'installation',
                    environmentId: 'environment', binding: { purpose: binding.purpose, phase: binding.phase, grantRef: binding.grantRef } },
                installationXWingPublicKey: installation.xWingPublicKey, content,
            });
            const identity = { machineId: 'machine', installationId: 'installation', installationXWingSeed: installation.xWingSeed };
            if (grant.kind !== 'environmentValues') throw new Error('Expected an Environment values grant');
            expect(await custody.openMachineSecretGrant({ ...identity, grant })).toEqual(content);
            expect(await custody.openMachineSecretGrant({ ...identity, grant: { ...grant, environmentId: 'other' } })).toBeNull();
        }
    });

    it('authenticates exact resource and installation with variable names sealed to the installation', async () => {
        const custody = await import('./machineSecretGrant.js').catch(() => null);
        expect(custody, 'installed-key grant custody must exist').not.toBeNull();
        if (!custody) return;
        const installation = await createInstallationKeys();
        const content = { kind: 'secret' as const, value: 'grant-custody-sentinel' };
        const grant = await custody.sealMachineSecretGrant({ issuer,
            subject: { v: 1, kind: 'secret', machineId: 'machine', installationId: 'installation',
                environmentId: 'environment', resourceId: 'resource', resourceRevision: 2 },
            installationXWingPublicKey: installation.xWingPublicKey, content,
        });
        if (grant.kind !== 'secret') throw new Error('Expected a saved secret grant');
        const open = { grant, machineId: 'machine', installationId: 'installation', installationXWingSeed: installation.xWingSeed };
        expect(await custody.openMachineSecretGrant(open)).toEqual(content);
        expect(JSON.stringify(grant)).not.toContain(content.value);
        expect(await custody.openMachineSecretGrant({ ...open, grant: { ...grant, resourceRevision: 3 } })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, grant: { ...grant, environmentId: 'other' } })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, installationId: 'replacement' })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, installationXWingSeed: installation.seed })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, installationXWingSeed: new Uint8Array(randomBytes(32)) })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, grant: { ...grant, resourceId: 'another-resource' } })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...open, grant: { ...grant, sealedContent: grant.sealedContent.slice(0, -8) } })).toBeNull();
    });

    it('seals to the installation X-Wing key under the exact subject and refuses the classical box', async () => {
        const custody = await import('./machineSecretGrant.js');
        const installation = await createInstallationKeys();
        const subject = { v: 1 as const, kind: 'secret' as const, machineId: 'machine', installationId: 'installation',
            environmentId: 'environment', resourceId: 'resource', resourceRevision: 2 };
        const content = { kind: 'secret' as const, value: 'xwing-grant-sentinel' };
        const grant = await custody.sealMachineSecretGrant({ issuer, subject,
            installationXWingPublicKey: installation.xWingPublicKey, content });
        const stored = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent);
        if (!stored) throw new Error('Expected the issuer-bound grant envelope');
        const envelope = decodeBase64(stored.ciphertext);
        expect(envelope[0]).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        // The envelope is a plain X-Wing `machine-secret-grant` box over the exact subject context.
        const recipient = await createXWingDraft11Recipient(installation.xWingSeed);
        const kem = await loadXWingDraft11();
        expect(openXWingBoxV1({ envelope, recipient, kem, purpose: 'machine-secret-grant',
            context: machineSecretGrantXWingContextV1(subject, issuer) })).not.toBeNull();
        expect(openXWingBoxV1({ envelope, recipient, kem, purpose: 'machine-secret-grant',
            context: machineSecretGrantXWingContextV1({ ...subject, resourceRevision: 3 }, issuer) })).toBeNull();
        const identity = { machineId: 'machine', installationId: 'installation', installationXWingSeed: installation.xWingSeed };
        expect(await custody.openMachineSecretGrant({ ...identity, grant })).toEqual(content);
        // The pre-X-Wing classical box to the installation Ed25519 key is neither written nor read.
        const plaintext = new TextEncoder().encode(JSON.stringify({ subject, content }));
        const classical = { ...subject, sealedContent: encodeBase64(sealBoxBundle({ plaintext,
            recipientPublicKey: deriveBoxPublicKeyFromEd25519PublicKey(installation.publicKey),
            randomBytes: length => new Uint8Array(randomBytes(length)) })) };
        expect(await custody.openMachineSecretGrant({ ...identity, grant: classical })).toBeNull();
    });

    it('opens non-secret definitions and Machine connectors only under their own authenticated subjects', async () => {
        const custody = await import('./machineSecretGrant.js').catch(() => null);
        expect(custody).not.toBeNull();
        if (!custody) return;
        const installation = await createInstallationKeys();
        const values = await custody.sealMachineSecretGrant({ issuer,
            subject: { v: 1, kind: 'environmentValues', machineId: 'machine', installationId: 'installation',
                environmentId: 'environment', binding: { purpose: 'variable', phase: 'runtime',
                    grantRef: '00000000-0000-4000-8000-000000000002' } },
            installationXWingPublicKey: installation.xWingPublicKey,
            content: { kind: 'environmentValues', binding: { purpose: 'variable', phase: 'runtime', name: 'PORT',
                grantRef: '00000000-0000-4000-8000-000000000002' }, definition: { kind: 'value', value: '3000' } },
        });
        if (values.kind !== 'environmentValues') throw new Error('Expected an Environment values grant');
        const identity = { machineId: 'machine', installationId: 'installation', installationXWingSeed: installation.xWingSeed };
        expect(JSON.stringify(values)).not.toContain('PORT');
        expect(await custody.openMachineSecretGrant({ ...identity, grant: values })).toEqual({ kind: 'environmentValues',
            binding: { purpose: 'variable', phase: 'runtime', name: 'PORT', grantRef: '00000000-0000-4000-8000-000000000002' },
            definition: { kind: 'value', value: '3000' } });
        expect(await custody.openMachineSecretGrant({ ...identity, grant: { ...values,
            binding: { purpose: 'variable', phase: 'build', grantRef: '00000000-0000-4000-8000-000000000002' } } })).toBeNull();
        const connector = await custody.sealMachineSecretGrant({ issuer,
            subject: { v: 1, kind: 'connectorToken', machineId: 'machine', installationId: 'installation',
                provider: { pluginId: 'example.tunnel', localId: 'tunnel' }, connectorId: 'connector' },
            installationXWingPublicKey: installation.xWingPublicKey, content: { kind: 'connectorToken', token: 'connector-token-sentinel' },
        });
        if (connector.kind !== 'connectorToken') throw new Error('Expected a connector token grant');
        expect(await custody.openMachineSecretGrant({ ...identity, grant: connector })).toEqual({ kind: 'connectorToken', token: 'connector-token-sentinel' });
        expect(await custody.openMachineSecretGrant({ ...identity, grant: { ...connector, connectorId: 'another' } })).toBeNull();
        expect(await custody.openMachineSecretGrant({ ...identity, grant: { ...connector,
            provider: { pluginId: 'another.tunnel', localId: 'tunnel' } } })).toBeNull();
    });

    it('authenticates the issuing Home and Account for environment and connector grants', async () => {
        const { sealMachineSecretGrant, openMachineSecretGrant } = await import('./machineSecretGrant.js');
        const installation = await createInstallationKeys();
        const subject = { v: 1 as const, machineId: 'machine', installationId: 'installation' };
        const environment = { issuer, installationXWingPublicKey: installation.xWingPublicKey,
            subject: { ...subject, kind: 'secret' as const, environmentId: 'environment', resourceId: 'resource', resourceRevision: 1 },
            content: { kind: 'secret' as const, value: 'environment-secret' } };
        const connector = { issuer, installationXWingPublicKey: installation.xWingPublicKey,
            subject: { ...subject, kind: 'connectorToken' as const, provider: { pluginId: 'example.tunnel', localId: 'tunnel' }, connectorId: 'connector' },
            content: { kind: 'connectorToken' as const, token: 'connector-secret' } };
        const grants = await Promise.all([sealMachineSecretGrant(environment), sealMachineSecretGrant(connector)]);
        const recipient = { machineId: subject.machineId, installationId: subject.installationId,
            installationXWingSeed: installation.xWingSeed };
        for (const grant of grants) {
            expect(await openMachineSecretGrant({ ...recipient, grant })).not.toBeNull();
        }
        for (const foreignIssuer of [{ ...issuer, homeId: 'another-home' }, { ...issuer, accountId: 'another-account' }]) {
            const opened = await Promise.all(grants.map(grant => {
                const sealed = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent);
                if (!sealed) throw new Error('Expected issuer metadata');
                return openMachineSecretGrant({ ...recipient, grant: { ...grant, sealedContent:
                    encodeEnvironmentMachineSecretGrantEnvelope({ ...sealed, issuer: foreignIssuer }) } });
            }));
            expect(opened).toEqual([null, null]);
        }
    });

    it('cannot be opened once the Environment content it was saved with is changed on the grant', async () => {
        const { sealMachineSecretGrant, openMachineSecretGrant } = await import('./machineSecretGrant.js');
        const installation = await createInstallationKeys();
        const secretMark = 'a'.repeat(64);
        const grant = await sealMachineSecretGrant({ issuer, secretMark, installationXWingPublicKey: installation.xWingPublicKey,
            subject: { v: 1, kind: 'secret', machineId: 'machine', installationId: 'installation', environmentId: 'environment',
                resourceId: 'resource', resourceRevision: 1 }, content: { kind: 'secret', value: 'environment-secret' } });
        const recipient = { machineId: 'machine', installationId: 'installation', installationXWingSeed: installation.xWingSeed };
        const sealed = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent);
        if (!sealed) throw new Error('Expected issuer metadata');
        expect(sealed).toMatchObject({ secretMark });
        expect(await openMachineSecretGrant({ ...recipient, grant })).toEqual({ kind: 'secret', value: 'environment-secret' });
        const { secretMark: _mark, ...unmarked } = sealed;
        for (const changed of [unmarked, { ...sealed, secretMark: 'b'.repeat(64) }]) {
            expect(await openMachineSecretGrant({ ...recipient, grant: { ...grant,
                sealedContent: encodeEnvironmentMachineSecretGrantEnvelope(changed) } })).toBeNull();
        }
    });
});
