import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { encodeBase64 } from "@happier-dev/protocol";
import { createPluginInstallationManifestPublisherSigningInputV1 } from "@happier-dev/protocol/plugins/installations/manifests";
import { verifyMachineInstallationStatement } from "@happier-dev/protocol/machines/identity/installationSignature";

import { installationKeyPairFixture } from "../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit";

import { signPluginInstallationPublisherHeader } from "./publisherProof";

describe("machine-installation publisher proof", () => {
  it("signs the exact GET path and canonical bodyless digest for worker reads", () => {
    const keyPair = installationKeyPairFixture();
    const encoded = signPluginInstallationPublisherHeader({
      identity: {
        installationId: "installation-1",
        privateKey: encodeBase64(keyPair.secretKey, "base64url"),
      },
      machineId: "machine-1",
      method: "GET",
      path: "/v3/automations/worker/assignments",
      body: null,
    });
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));

    expect(decoded.proof).toMatchObject({
      method: "GET",
      path: "/v3/automations/worker/assignments",
      machineId: "machine-1",
      installationId: "installation-1",
      bodySha256Base64Url: createHash("sha256").update("null").digest("base64url"),
    });
    const { signatureBase64Url, ...signedProof } = decoded.proof;
    expect(verifyMachineInstallationStatement(
      createPluginInstallationManifestPublisherSigningInputV1({ proof: signedProof }),
      signatureBase64Url,
      keyPair.publicKey,
    )).toBe(true);
  });
});
