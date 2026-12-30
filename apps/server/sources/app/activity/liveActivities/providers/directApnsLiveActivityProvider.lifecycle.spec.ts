import { describe, expect, it } from "vitest";
import { buildDirectApnsLiveActivityHttp2Request } from "./directApnsLiveActivityProvider";
import { createP8PrivateKey, createRemoteUpdateRequest } from "./directApnsLiveActivityProvider.testkit";

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

describe("S2: directApnsLiveActivityProvider expired JWT cache pruning", () => {
  it("prunes expired APNs provider JWT entries on rotation past the 50-minute APNs rotation window", async () => {
    const privateKeyPem = createP8PrivateKey();
    const request = createRemoteUpdateRequest("session-rot-1");
    const baseMs = 1_800_000_000_000;
    const ROTATED_KEYS = 400;
    const originalTokens: Array<{ keyId: string; token: string; issuedAtMs: number; sha: string }> = [];

    await forceGcAndSettle();
    const heapBefore = process.memoryUsage().heapUsed;

    for (let i = 0; i < ROTATED_KEYS; i += 1) {
      const issuedAtMs = baseMs + i * 3_100_000; // > 50 min (3,000,000 ms) between rotations
      const keyId = `KEYROT-${i}`;
      const sha = `${"a".repeat(2048)}-${i}`;
      const req = buildDirectApnsLiveActivityHttp2Request({
        target: { activityId: "act-1", bundleId: "dev.happier.app" },
        request,
        config: {
          environment: "sandbox",
          teamId: "TEAMROT001",
          keyId,
          privateKeyPem,
          privateKeySha256: sha,
        },
        now: new Date(issuedAtMs),
        deviceToken: "device-token-1",
      });
      if (!req) throw new Error("Expected the rotated-key payload to fit");
      if (i < 50) {
        originalTokens.push({ keyId, token: req.headers.authorization!, issuedAtMs, sha });
      }
    }

    await forceGcAndSettle();
    const heapAfter = process.memoryUsage().heapUsed;

    // Probe the earliest 50 rotated keys at their original issuedAt window:
    // if expired entries were pruned from apnsProviderJwtCache, each probe misses
    // the cache and signs a fresh ES256 token (distinct random signature nonce).
    let staleCacheHits = 0;
    for (const probe of originalTokens) {
      const req = buildDirectApnsLiveActivityHttp2Request({
        target: { activityId: "act-1", bundleId: "dev.happier.app" },
        request,
        config: {
          environment: "sandbox",
          teamId: "TEAMROT001",
          keyId: probe.keyId,
          privateKeyPem,
          privateKeySha256: probe.sha,
        },
        now: new Date(probe.issuedAtMs + 10_000),
        deviceToken: "device-token-1",
      });
      if (!req) throw new Error("Expected the cached-key payload to fit");
      if (req.headers.authorization === probe.token) {
        staleCacheHits += 1;
      }
    }

    console.log(
      `[METRIC][S2] rotatedKeys=${ROTATED_KEYS} staleCacheHits=${staleCacheHits}/50 heapDeltaMB=${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)}`,
    );
    expect(staleCacheHits).toBe(0);
  });
});
