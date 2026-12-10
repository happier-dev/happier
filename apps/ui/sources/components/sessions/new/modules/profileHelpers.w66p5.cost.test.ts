import { describe, expect, it, vi } from "vitest";
vi.mock("socket.io-client", async original =>
  (await import("@/dev/testkit/harness/serverAccountConnectionHarness")).createSocketIoClientBoundary(original));
import { AIBackendProfileSchema } from "@happier-dev/protocol/profiles/backendProfileSchema";
import { ProfileRecordV1Schema } from "@happier-dev/protocol/profiles/profileRecordV1";
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRowsListResponseV1Schema } from "@happier-dev/protocol/profiles/profileRecordSchemaV1";
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from "@happier-dev/protocol/profiles/profileTransferV1";
import { createHomeHubArtifactHttpBoundary } from "@/dev/testkit/harness/homeHubArtifactHttpBoundary";
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from "@/dev/testkit/harness/serverAccountConnectionHarness";
import { createRootLayoutFeaturesResponse } from "@/dev/testkit/fixtures/featureFixtures";
import { getStorage } from "@/sync/domains/state/storage";
import { projectAiLaunchProfileForLegacyUi } from "@/sync/domains/profiles/aiLaunchProfileCollection";
import { readCurrentLaunchProfileForReview } from "./profileHelpers";

installDisconnectedServerSocketBoundary();

describe("W66-P5 readCurrentLaunchProfileForReview overlap cost contract", () => {
  it("overlaps profile catalog projection fetch with readRawSettings (peak concurrency === 2)", async () => {
    const storage = getStorage();
    const initialState = storage.getState();
    const boundary = createHomeHubArtifactHttpBoundary("review-profile-w66");
    const baseProfile = AIBackendProfileSchema.parse({
      id: "work", name: "Work", environmentVariables: [], envVarRequirements: [], createdAt: 1, updatedAt: 1,
    });
    const record = ProfileRecordV1Schema.parse({
      v: 1, id: "work", enabled: true, promptStack: [],
      definition: { kind: "legacy", profile: baseProfile }, secretBindings: {},
    });
    const transfer = ProfileTransferRowReadResponseV1Schema.parse({
      status: "present", revision: 1,
      content: { t: "plain", v: { v: 1, phase: "active", sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [{ kind: "account_row", id: record.id, revision: 3 }] } },
    });
    const rows = ProfileRowsListResponseV1Schema.parse({
      status: "listed",
      rows: [{ id: record.id, revision: 3, content: { t: "plain", v: record } }],
      diagnostics: [], complete: true, nextCursor: null, referenceGuardRevision: 1, transferControl: transfer,
    });

    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const connection = await restoreServerAccountForTest({
      serverUrl: "https://review-profile-w66.test",
      serverIdentityId: "srv_review_w66",
      accountId: "review-profile-w66",
      request: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/features") return Response.json(createRootLayoutFeaturesResponse());
        if (path === PROFILE_ROWS_ROUTE_V1) {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) releaseBoth();
          await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return Response.json(rows);
        }
        if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: "ready", revision: 1 });
        if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transfer);
        return boundary.request(input, init);
      },
    });
    const { captureActionAccountContext } = await import("@/sync/ops/actions/actionAccountContext");
    const context = await captureActionAccountContext(connection.serverId);
    const wrappedContext = {
      ...context,
      readRawSettings: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (inFlight >= 2) releaseBoth();
        await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
        inFlight -= 1;
        return context.readRawSettings();
      },
    };
    try {
      const reviewedProfile = projectAiLaunchProfileForLegacyUi({ ...baseProfile, enabled: true, promptStack: [], secretBindings: {}, profileRecordRevision: 3 });
      const result = await readCurrentLaunchProfileForReview({ context: wrappedContext as typeof context, profileId: "work", reviewedProfile });
      expect(result.profile).toEqual(reviewedProfile);
      expect(peak).toBe(2);
    } finally {
      context.dispose();
      await connection.dispose();
      storage.setState(initialState, true);
    }
  });
});
