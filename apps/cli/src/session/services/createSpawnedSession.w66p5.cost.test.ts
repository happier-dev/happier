import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildTrustedHostSessionInputAdmissionV1 } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { createSessionRecordFixture } from "@/testkit/backends/sessionFixtures";
import { runWithServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";
import { createSpawnedSession } from "./createSpawnedSession";

const CANONICAL_TAG_SEEDED = `create:v1:${"A".repeat(43)}`;
const CANONICAL_TAG_CAPS = `create:v1:${"B".repeat(43)}`;

describe("W66-P5 createSpawnedSession overlap cost contracts", () => {
  let closeServer: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await closeServer?.();
    closeServer = null;
  });

  async function startOverlapHome(sessionId: string, onOverlap: (kind: string) => Promise<void>) {
    const rawSession = createSessionRecordFixture({
      id: sessionId,
      active: true,
      encryptionMode: "plain",
      metadata: JSON.stringify({ path: "/tmp/work", host: "test", machineId: "machine-1" }),
      dataEncryptionKey: null,
    });
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const send = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(body));
      };
      if (url.pathname.startsWith("/v1/access-keys/")) { return send(200, { accessKey: { id: "ak-1", data: "ok" } }); }
      if (url.pathname === "/v1/features") { return send(200, { features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } } }, capabilities: { encryption: { storagePolicy: "plaintext_only", allowAccountOptOut: true, defaultAccountMode: "plain" } } }); }
      if (url.pathname === "/v1/account/encryption/currentness") {
        await onOverlap("currentness");
        return send(200, { mode: "plain", version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      }
      if (url.pathname === "/v1/account/settings" && req.method === "GET") {
        await onOverlap("settings");
        return send(200, { settings: JSON.stringify({}), settingsVersion: 1 });
      }
      if (url.pathname === `/v2/sessions/${sessionId}` && req.method === "GET") {
        await onOverlap("session-get");
        return send(200, { session: rawSession });
      }
      if (url.pathname === "/v2/session-organization" && req.method === "GET") {
        await onOverlap("org-placement");
        return send(200, { snapshot: { schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] } });
      }
      if (url.pathname === `/v2/sessions/${sessionId}/pending` && req.method === "POST") {
        await onOverlap("pending-input");
        return send(200, { didWrite: true, pending: { localId: "p-1", seq: 1, createdAt: 1, updatedAt: 1 } });
      }
      if (url.pathname === "/v1/sessions" && req.method === "POST") {
        return send(200, { session: rawSession, created: true });
      }
      if (url.pathname === `/v1/sessions/${sessionId}/machine-access-key` && req.method === "POST") {
        return send(200, { ok: true });
      }
      if (url.pathname === "/v1/machines/machine-1" && req.method === "GET") {
        await onOverlap("machine-caps");
        return send(200, {
          machine: {
            id: "machine-1",
            kind: "persistent",
            revokedAt: null,
            replacedByMachineId: null,
            storageMode: "plain",
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1,
          },
        });
      }
      if (url.pathname === "/v1/auth/session-check" || url.pathname === "/v1/account/profile") {
        return send(200, { id: "acct-w66" });
      }
      return send(404, { error: "not_found", path: url.pathname });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    };
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("overlaps fresh post-spawn visibility fetch with account encryption currentness read (peak concurrency === 2)", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w66-fresh" })).toString("base64url")}.sig`;
    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const baseUrl = await startOverlapHome("sess-w66-fresh", async (kind) => {
      if (kind !== "session-get" && kind !== "currentness") return;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      if (inFlight >= 2) releaseBoth();
      await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
      inFlight -= 1;
    });

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await createSpawnedSession({
        credentials: { token, encryption: null },
        admittedAccount: { credentials: { token, encryption: null }, serverHttpBaseUrl: baseUrl, isCurrent: async () => true },
        machineId: "machine-1",
        directory: "/tmp/work",
        machineActionTransport: async () => ({
          type: "success",
          sessionId: "sess-w66-fresh",
          sessionCreationOutcome: { disposition: "created", organizationPlacement: { folderId: null, tagIds: [] } },
        }),
      });
      expect(result.sessionId).toBe("sess-w66-fresh");
      expect(peak).toBe(2);
    });
  });

  it("overlaps seeded birth currentness + accountSettings reads AND post-launch orgPlacement + submitSpawnInitialInput (both peak === 2)", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w66-seeded" })).toString("base64url")}.sig`;
    let birthInFlight = 0;
    let birthPeak = 0;
    let releaseBirth!: () => void;
    const birthEntered = new Promise<void>((r) => { releaseBirth = r; });

    let postInFlight = 0;
    let postPeak = 0;
    let releasePost!: () => void;
    const postEntered = new Promise<void>((r) => { releasePost = r; });

    const baseUrl = await startOverlapHome("sess-w66-seeded", async (kind) => {
      if (kind === "currentness" || kind === "settings") {
        birthInFlight += 1;
        birthPeak = Math.max(birthPeak, birthInFlight);
        if (birthInFlight >= 2) releaseBirth();
        await Promise.race([birthEntered, new Promise((r) => setTimeout(r, 40))]);
        birthInFlight -= 1;
      }
      if (kind === "org-placement" || kind === "pending-input") {
        postInFlight += 1;
        postPeak = Math.max(postPeak, postInFlight);
        if (postInFlight >= 2) releasePost();
        await Promise.race([postEntered, new Promise((r) => setTimeout(r, 40))]);
        postInFlight -= 1;
      }
    });

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await createSpawnedSession({
        credentials: { token, encryption: null },
        admittedAccount: { credentials: { token, encryption: null }, serverHttpBaseUrl: baseUrl, isCurrent: async () => true },
        machineId: "machine-1",
        directory: "/tmp/work",
        deferLaunch: true,
        sessionCreationTag: CANONICAL_TAG_SEEDED as any,
        serverIdentityId: "home-w66",
        initialInput: { text: "hello seeded" },
        buildInitialInputHandoff: () => ({
          inputAdmission: buildTrustedHostSessionInputAdmissionV1("cli"),
        }),
        machineAdmissionTransport: async (req) => {
          postInFlight += 1;
          postPeak = Math.max(postPeak, postInFlight);
          if (postInFlight >= 2) releasePost();
          await Promise.race([postEntered, new Promise((r) => setTimeout(r, 40))]);
          postInFlight -= 1;
          return { status: "accepted", localId: req.localId };
        },
      });
      expect(result.sessionId).toBe("sess-w66-seeded");
      expect(birthPeak).toBe(2);
      expect(postPeak).toBe(2);
    });
  });

  it("overlaps readMachineOperationProtocolCapabilitiesV1 with preparePromptStack when tool policy already requires capability check (peak === 2)", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w66-caps" })).toString("base64url")}.sig`;
    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const baseUrl = await startOverlapHome("sess-w66-caps", async (kind) => {
      if (kind !== "machine-caps") return;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      if (inFlight >= 2) releaseBoth();
      await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
      inFlight -= 1;
    });

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await createSpawnedSession({
        credentials: { token, encryption: null },
        admittedAccount: { credentials: { token, encryption: null }, serverHttpBaseUrl: baseUrl, isCurrent: async () => true },
        accountEncryptionCurrentness: { mode: "plain", version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        accountSettings: {},
        machineId: "machine-1",
        directory: "/tmp/work",
        deferLaunch: true,
        sessionCreationTag: CANONICAL_TAG_CAPS as any,
        allowedTools: ["Read"],
        preparePromptStack: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) releaseBoth();
          await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
        },
      });
      expect(result.sessionId).toBe("sess-w66-caps");
      expect(peak).toBe(2);
    });
  });
});
