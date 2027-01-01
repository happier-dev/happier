import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from "@happier-dev/protocol/activity/accountNoticeArtifactKindsV1";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { buildPlainArtifactRevisionFrameV1 } from "@happier-dev/protocol/artifacts/artifactRevisionDetailsV1";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initEncrypt } from "@/modules/encrypt";

import { artifactProvenanceMatchesAccountMode, artifactStoredContentMatchesAccountMode, openArtifactProvenanceBytes, openArtifactStoredContentBytes,
    openArtifactStoredContentPair, storePlainArtifactDbBytes } from "./artifactStoredContent";


const plainKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
const contentBytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
const context = { accountId: "account-1", artifactId: "artifact-1", mode: "plain" as const, dataEncryptionKey: plainKey };

beforeAll(async () => {
    vi.stubEnv("HANDY_MASTER_SECRET", "artifact-stored-content-test");
    vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST", "server_sealed");
    await initEncrypt();
});
afterAll(() => vi.unstubAllEnvs());

it("admits protected Artifact writes only with an exact owner envelope", async () => {
    const dataKey = tweetnacl.randomBytes(32);
    const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
        purpose: 'artifact',
        suite: 'legacy',
        dataKey, recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes,
    });
    const content = { mode: "e2ee" as const, header: Uint8Array.of(128), body: Uint8Array.of(129) };
    expect(artifactStoredContentMatchesAccountMode({ ...content, dataEncryptionKey: ownerEnvelope })).toBe(true);
    const selfEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "artifact", dataKey,
        contentRoot: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes });
    const recipient = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
    const otherEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: "other", purpose: "artifact", dataKey,
        recipientPublicKey: recipient.publicKey, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes });
    expect(artifactStoredContentMatchesAccountMode({ ...content, dataEncryptionKey: selfEnvelope })).toBe(true);
    expect(artifactStoredContentMatchesAccountMode({ ...content, dataEncryptionKey: otherEnvelope })).toBe(false);
    expect(artifactStoredContentMatchesAccountMode({ ...content, dataEncryptionKey: otherEnvelope,
        kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }),
    })).toBe(false);
    expect(artifactStoredContentMatchesAccountMode({
        ...content, dataEncryptionKey: ownerEnvelope.subarray(0, -1),
    })).toBe(false);
    expect(artifactStoredContentMatchesAccountMode({
        ...content, dataEncryptionKey: Uint8Array.from(ownerEnvelope, (byte, index) => index === 0 ? 255 : byte),
    })).toBe(false);
});

describe("stored Artifact readers", () => {
    it("opens additive sealed envelopes while retaining ciphertext and storage identity validation", () => {
        const content = contentBytes({ title: "stored" });
        const sealed = storePlainArtifactDbBytes({ ...context, field: "header", content })!;
        const wrapper = JSON.parse(new TextDecoder().decode(sealed));
        const persisted = new TextEncoder().encode(JSON.stringify({ ...wrapper, future: { version: 2 } }));
        expect(openArtifactStoredContentBytes({ ...context, field: "header", content: persisted })).toEqual(content);
        expect(openArtifactStoredContentBytes({ ...context, artifactId: "other", field: "header", content: persisted })).toBeNull();
        expect(openArtifactStoredContentBytes({ ...context, field: "header",
            content: new TextEncoder().encode(JSON.stringify({ ...wrapper, c: 42 })) })).toBeNull();
        expect(openArtifactStoredContentBytes({ ...context, mode: "e2ee", field: "header", content: persisted })).toBeNull();
    });

    it("opens version details only for the document, version and Account mode they were saved for", () => {
        const details = buildPlainArtifactRevisionFrameV1({ artifactId: context.artifactId, bodyVersion: 3,
            provenance: { savedBy: { kind: "person", accountId: context.accountId } } });
        const content = contentBytes(details);
        const input = { ...context, bodyVersion: 3, provenanceDataEncryptionKey: null, content };
        expect(openArtifactProvenanceBytes(input)).toEqual(content);
        const sealed = storePlainArtifactDbBytes({ ...context, field: "provenance", content })!;
        expect(openArtifactProvenanceBytes({ ...input, content: sealed })).toEqual(content);
        expect(openArtifactProvenanceBytes({ ...input, artifactId: "other" })).toBeNull();
        expect(openArtifactProvenanceBytes({ ...input, bodyVersion: 4 })).toBeNull();
        expect(openArtifactProvenanceBytes({ ...input, mode: "e2ee" })).toBeNull();
        expect(openArtifactProvenanceBytes({ ...input, content: contentBytes({ ...details, readers: { t: "plain",
            v: { ...details.readers!.v, bodyVersion: "3" } } }) })).toBeNull();
        expect(artifactProvenanceMatchesAccountMode({ ...input, provenance: content })).toBe(true);
        const oldForm = contentBytes({ v: 1, artifactId: context.artifactId, bodyVersion: 3,
            provenance: { savedBy: { kind: "person", accountId: context.accountId } } });
        expect(openArtifactProvenanceBytes({ ...input, content: oldForm })).toBeNull();
        expect(artifactProvenanceMatchesAccountMode({ ...input, provenance: oldForm })).toBe(false);
    });
});

describe("openArtifactStoredContentPair", () => {
    it("rejects stored content whose key marker disagrees with the persisted Account mode", () => {
        const opened = openArtifactStoredContentPair({
            accountId: "account-1",
            artifactId: "artifact-1",
            mode: "e2ee",
            dataEncryptionKey: Buffer.from(
                ARTIFACT_PLAIN_DATA_KEY_MARKER,
                "base64",
            ),
            header: Buffer.from(
                encodePlainArtifactStoredContent({ title: "plain" }),
                "base64",
            ),
            body: Buffer.from(
                encodePlainArtifactStoredContent({ body: "plain" }),
                "base64",
            ),
        });

        expect(opened).toBeNull();
    });

    it("rejects encrypted stored content in a persisted plain Account", () => {
        const opened = openArtifactStoredContentPair({
            accountId: "account-1",
            artifactId: "artifact-1",
            mode: "plain",
            dataEncryptionKey: Buffer.from("encrypted-key"),
            header: Buffer.from("encrypted-header"),
            body: Buffer.from("encrypted-body"),
        });

        expect(opened).toBeNull();
    });
});
