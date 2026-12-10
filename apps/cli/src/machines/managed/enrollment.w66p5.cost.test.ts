import { describe, expect, it, vi } from "vitest";
import { resolveHomeTargetFromDescriptor } from "@happier-dev/cli-common/homeTarget";
import { ManagedMachineFullV1Schema } from "@happier-dev/protocol/machines/managed/managedMachineV1";
import { ManagedResourceV1Schema } from "@happier-dev/protocol/machines/managed/providerFactsV1";

const overlapState = vi.hoisted(() => ({
  inFlight: 0,
  peak: 0,
  releaseBoth: null as null | (() => void),
  bothEntered: null as null | Promise<void>,
}));

vi.mock("./enrollmentSshTrust", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./enrollmentSshTrust")>();
  return {
    ...actual,
    resolveManagedEnrollmentSshTrust: vi.fn(async (input: Parameters<typeof actual.resolveManagedEnrollmentSshTrust>[0]) => {
      overlapState.inFlight += 1;
      overlapState.peak = Math.max(overlapState.peak, overlapState.inFlight);
      if (overlapState.inFlight >= 2) overlapState.releaseBoth?.();
      await Promise.race([overlapState.bothEntered ?? Promise.resolve(), new Promise((r) => setTimeout(r, 40))]);
      overlapState.inFlight -= 1;
      return actual.resolveManagedEnrollmentSshTrust(input);
    }),
  };
});

vi.mock("@/capabilities/systemTasks/ssh/liveRemoteSshBootstrap", () => ({
  createLiveRemoteSshBootstrapTaskKind: () => ({
    run: async () => ({ machineId: "enrolled-ssh-1" }),
  }),
  resolveLiveRemoteHostTrust: vi.fn(async () => ({ status: "trusted" })),
}));

import { runManagedMachineEnrollment } from "./enrollment";

describe("W66-P5 SSH enrollment credential + trust + bootstrap import overlap cost contract", () => {
  it("overlaps materializeBootstrapCredential with resolveManagedEnrollmentSshTrust (peak concurrency >= 2) and disposes credential cleanly", async () => {
    overlapState.inFlight = 0;
    overlapState.peak = 0;
    overlapState.bothEntered = new Promise<void>((resolve) => { overlapState.releaseBoth = resolve; });

    const resource = ManagedResourceV1Schema.parse({
      contributionRef: { pluginId: "test.ssh", localId: "vm" }, schemaVersion: 1, value: { id: "vm-1" },
    });
    const correlation = {
      homeId: "srv_home", managedId: "managed-ssh-1", requestId: "req-1", expectedIntentRevision: 1,
      controller: { machineId: "ctrl-1", installationId: "inst-1" }, resource,
    };
    const machine = ManagedMachineFullV1Schema.parse({
      id: correlation.managedId, homeId: correlation.homeId, custodianAccountId: "acct-1",
      launch: { provider: resource.contributionRef, schemaVersion: 1, name: "SSH Guest", choices: {} },
      controller: correlation.controller, allocation: "bound", bootstrapCredentialRef: { kind: "shared_resource", resourceId: "cred-1" }, creationState: "active", resource,
      desired: "start", desiredWhen: "now", intentRevision: 1, retention: { kind: "until-delete" },
      wakeOnAcceptedMessage: false, enrollmentIdentity: { kind: "existingUser", role: "personal" },
    });
    const target = resolveHomeTargetFromDescriptor({
      descriptor: {
        v: 1, homeServerIdentityId: correlation.homeId, canonicalServerUrl: "https://home.example.test",
        revision: 1, endpoints: [{ kind: "https", url: "https://home.example.test" }],
      },
      authority: "trusted_enrollment",
    });
    let disposed = false;

    const result = await runManagedMachineEnrollment({
      correlation,
      homeCorrelation: { homeId: correlation.homeId, managedId: correlation.managedId, requestId: correlation.requestId, expectedIntentRevision: 1 },
      target,
      carrier: {
        kind: "ssh", address: "10.0.0.5", user: "ubuntu", port: 22,
        credentialRef: { kind: "shared_resource", resourceId: "cred-1" },
      },
      channel: "stable",
    }, {
      readCurrentManagedRow: async () => machine,
      materializeBootstrapCredential: async () => {
        overlapState.inFlight += 1;
        overlapState.peak = Math.max(overlapState.peak, overlapState.inFlight);
        if (overlapState.inFlight >= 2) overlapState.releaseBoth?.();
        await Promise.race([overlapState.bothEntered ?? Promise.resolve(), new Promise((r) => setTimeout(r, 40))]);
        overlapState.inFlight -= 1;
        return { path: "/tmp/fake-key", dispose: async () => { disposed = true; } };
      },
    });

    expect(result.machineId).toBe("enrolled-ssh-1");
    expect(disposed).toBe(true);
    expect(overlapState.peak).toBeGreaterThanOrEqual(2);
  });
});
