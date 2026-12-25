import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { accountSettingsParse } from "@happier-dev/protocol/account/settings/accountSettings";
import { ArtifactReadHeadersBatchInputV1Schema } from "@happier-dev/protocol/artifacts/artifactAccessV1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { runWithServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";
import { resolveAccountSettingsScopeKey } from "@/settings/accountSettings/accountSettingsScopeKey";
import { artifactReadResponse } from "@/testkit/http/artifactHome";
import { prepareSessionStackSkillMigration } from "./startupMetadataUpdate";

describe("W66-P5 prepareSessionStackSkillMigration artifact overlap cost contract", () => {
  let closeServer: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await closeServer?.();
    closeServer = null;
  });

  it("overlaps inherited exclusion and own prompt-stack artifact classification reads (peak concurrency === 2)", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-skill" })).toString("base64url")}.sig`;
    const credentials = { token, encryption: null };
    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const storedArtifact = (id: string) => ({
      id, ownerAccountId: "acct-skill", access: "owner", encryptionMode: "plain", publicAudience: "none",
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent({ v: 1, kind: "prompt_bundle.v2", title: id, bundleSchemaId: "skills.skill_md_v1" }),
    });

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/v1/account/encryption") { res.end(JSON.stringify({ mode: "plain", updatedAt: 0 })); return; }
      if (url.pathname === "/v1/account/encryption/currentness") {
        res.end(JSON.stringify({ mode: "plain", version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/artifacts/read") {
        let body = "";
        for await (const chunk of req) body += String(chunk);
        const request = ArtifactReadHeadersBatchInputV1Schema.safeParse(JSON.parse(body));
        if (!request.success) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "invalid_header_read" }));
          return;
        }
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (inFlight === 2) releaseBoth();
        await bothEntered;
        inFlight -= 1;
        const response = artifactReadResponse(request.data, storedArtifact);
        res.writeHead(response.status).end(JSON.stringify(response.data));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    closeServer = async () => {
      releaseBoth();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    };
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const accountSnapshot = {
      source: "network" as const,
      settings: accountSettingsParse({}),
      rawSettings: {},
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      promptLibraryCatalog: {
        status: "ready" as const,
        rows: [{ record: { key: "coding" as const, value: { v: 1 as const, scope: { kind: "coding" as const }, entries: [] } }, revision: 1 }],
        tombstones: [],
        diagnostics: [],
      },
    };

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await prepareSessionStackSkillMigration(
        {
          work: {
            promptStack: [{ id: "own-entry", ref: { kind: "bundle", artifactId: "art-own" }, enabled: true, placement: "system_append" }],
            disabledInheritedEntryIds: ["inh-entry"],
          },
        },
        {
          credentials,
          disabledInheritedEntries: [{ id: "inh-entry", ref: { kind: "bundle", artifactId: "art-inh" }, enabled: true, placement: "system_append" }],
          accountSnapshot,
          operationContext: {
            credentials,
            serverHttpBaseUrl: baseUrl,
            readSnapshot: () => accountSnapshot,
            isCurrent: async () => true,
          } as any,
          projectEntries: [],
        },
      );
      expect(result).toMatchObject({ status: "ready", migration: { skillIds: new Set(["art-inh", "art-own"]) } });
      expect(peak).toBe(2);
    });
  });
});
