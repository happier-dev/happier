import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import {
    encodeBase64,
} from "@happier-dev/protocol";
import { describe, expect, it } from "vitest";

import {
    readVerifiedMachineSocketInstallationIdFromSocketData,
    resolveMachineSocketInstallationIdentity,
} from "./machineSocketInstallationProof";

const accountId = "account-1";
const machineId = "machine-1";

function createSignedSocketProof(params: Readonly<{
    installationId: string;
    proofMachineId?: string;
}>, keyPair: Readonly<{
    publicKey: Uint8Array;
    ed25519PublicKey: Uint8Array;
    secretKey: Uint8Array;
}> = installationKeyPairFixture()) {
    return {
        installationId: params.installationId,
        installationPublicKey: encodeBase64(keyPair.ed25519PublicKey, "base64url"),
        installationProof: signMachineInstallationProof({
            payload: {
                version: 1,
                installationId: params.installationId,
                machineId: params.proofMachineId ?? machineId,
                accountId,
            },
            privateKey: keyPair.secretKey,
        }),
        row: {
            installationId: params.installationId,
            installationPublicKey: new Uint8Array(keyPair.ed25519PublicKey),
            installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
        },
        keyPair,
    };
}

describe("machine Socket installation proof", () => {
    it("attests only the current stored installation from a valid Socket proof", () => {
        const current = createSignedSocketProof({ installationId: "installation-current" });

        expect(resolveMachineSocketInstallationIdentity({
            accountId,
            machineId,
            machine: current.row,
            socketAuth: current,
        })).toEqual({ kind: 'verified', installationId: 'installation-current' });
        expect(readVerifiedMachineSocketInstallationIdFromSocketData({
            verifiedMachineInstallationId: "installation-current",
        })).toBe("installation-current");
    });

    it.each(['installation-id', 'public-key'])('classifies a valid displaced %s proof', (change) => {
        const current = createSignedSocketProof({ installationId: "installation-current" });
        const displaced = createSignedSocketProof({
            installationId: change === 'installation-id' ? "installation-old" : current.installationId,
        }, change === 'installation-id' ? current.keyPair : installationKeyPairFixture());
        expect(resolveMachineSocketInstallationIdentity({
            accountId, machineId,
            machine: current.row,
            socketAuth: displaced,
        })).toEqual({ kind: 'displaced' });
    });

    it.each([
        {
            name: "an absent proof",
            socketAuth: {},
            createMachine: () => createSignedSocketProof({ installationId: "installation-current" }),
            createSocketAuth: undefined,
            expected: { kind: 'unverified' },
        },
        {
            name: "a signed substitute installation",
            socketAuth: null,
            createMachine: () => createSignedSocketProof({ installationId: "installation-current" }),
            createSocketAuth: () => createSignedSocketProof({ installationId: "installation-substitute" }),
            expected: { kind: 'displaced' },
        },
    ])("does not attest $name", ({ socketAuth, createMachine, createSocketAuth, expected }) => {
        const machineIdentity = createMachine();
        const resolvedSocketAuth = createSocketAuth?.() ?? socketAuth;

        expect(resolveMachineSocketInstallationIdentity({
            accountId,
            machineId,
            machine: machineIdentity.row,
            socketAuth: resolvedSocketAuth,
        })).toEqual(expected);
    });

    it("does not attest a stale proof replayed from another machine target", () => {
        const current = createSignedSocketProof({ installationId: "installation-current" });
        const stale = createSignedSocketProof({
            installationId: "installation-current",
            proofMachineId: "machine-retired",
        }, current.keyPair);

        expect(resolveMachineSocketInstallationIdentity({
            accountId,
            machineId,
            machine: current.row,
            socketAuth: stale,
        })).toEqual({ kind: 'unverified' });
    });

    it.each([
        { name: "a row that holds no ML-DSA-65 key", row: { installationMlDsa65PublicKey: null } },
        { name: "a row that holds another ML-DSA-65 key", row: { installationMlDsa65PublicKey: installationKeyPairFixture().publicKey } },
        { name: "a row without the old name", row: { installationPublicKey: null }, kind: 'verified' },
    ])("reads the proof under the row's own ML-DSA-65 key: $name", ({ row, kind }) => {
        const current = createSignedSocketProof({ installationId: "installation-current" });

        expect(resolveMachineSocketInstallationIdentity({
            accountId, machineId, machine: { ...current.row, ...row }, socketAuth: current,
        })).toMatchObject({ kind: kind ?? 'unverified' });
    });
});
