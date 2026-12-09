import { afterEach, describe, expect, it, vi } from "vitest";

describe("W62-CLI-REG remoteSshBootstrapMachineKind & remoteHomeEnrollmentFlow lazy enrollmentV1 contract", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/machines/enrollmentV1");
    vi.doUnmock("@happier-dev/protocol/machines/machinePublishedContentV1");
    vi.resetModules();
  });

  it("imports remoteSshBootstrapMachineKind and remoteHomeEnrollmentFlow with 0 enrollmentV1/machinePublishedContentV1 loads", async () => {
    let enrollmentV1Loads = 0;
    let publishedContentLoads = 0;
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/machines/enrollmentV1", () => {
      enrollmentV1Loads += 1;
      throw new Error("Unexpected eager import of @happier-dev/protocol/machines/enrollmentV1");
    });
    vi.doMock("@happier-dev/protocol/machines/machinePublishedContentV1", () => {
      publishedContentLoads += 1;
      throw new Error("Unexpected eager import of @happier-dev/protocol/machines/machinePublishedContentV1");
    });

    const [kindMod, flowMod] = await Promise.all([
      import("./remoteSshBootstrapMachineKind.js"),
      import("../flows/remoteHomeEnrollmentFlow.js"),
    ]);

    expect(enrollmentV1Loads).toBe(0);
    expect(publishedContentLoads).toBe(0);
    expect(typeof kindMod.createRemoteSshBootstrapMachineTaskKind).toBe("function");
    expect(typeof flowMod.runRemoteHomeEnrollmentFlow).toBe("function");

    const parsed = kindMod.parseRemoteBootstrapMachineParams({
      ssh: { target: "dev@example.test", auth: "agent" },
      relay: { relayUrl: "https://home.example.test" },
      machineDisplayName: "Dev Box",
      deploymentAppBinding: { serviceName: "web", port: 8080 },
    });
    expect(parsed.machineDisplayName).toBe("Dev Box");
    expect(parsed.deploymentAppBinding).toEqual({ serviceName: "web", port: 8080 });
    expect(() => kindMod.parseRemoteBootstrapMachineParams({
      ssh: { target: "dev@example.test", auth: "agent" },
      relay: { relayUrl: "https://home.example.test" },
      deploymentAppBinding: { serviceName: "", port: 0 },
    })).toThrow();
    expect(enrollmentV1Loads).toBe(0);
    expect(publishedContentLoads).toBe(0);
  }, 30_000);

  it("lazily validates managedEnrollment and initialMachineMetadata via canonical enrollmentV1 inside async execution", async () => {
    vi.resetModules();
    const { parseRemoteBootstrapMachineParamsAsync } = await import("./remoteSshBootstrapMachineKind.js");
    await expect(parseRemoteBootstrapMachineParamsAsync({
      ssh: { target: "dev@example.test", auth: "agent" },
      relay: { relayUrl: "https://home.example.test" },
      managedEnrollment: { invalid: true },
    })).rejects.toThrow();

    await expect(parseRemoteBootstrapMachineParamsAsync({
      ssh: { target: "dev@example.test", auth: "agent" },
      relay: { relayUrl: "https://home.example.test" },
      initialMachineMetadata: { unexpectedField: true },
    })).rejects.toThrow();
  }, 30_000);
});
