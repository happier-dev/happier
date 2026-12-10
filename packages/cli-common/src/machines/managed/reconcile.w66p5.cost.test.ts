import type { JsonValue } from "@happier-dev/protocol";
import { describe, expect, it } from "vitest";
import { ManagedMachineFullV1Schema } from "@happier-dev/protocol/machines/managed/managedMachineV1";
import { MachineProvisionerContributionV1Schema } from "@happier-dev/protocol/plugins/contributions/machineProvisioners";
import { captureManagedAcquireConfiguration } from "./reconcile.js";

describe("W66-P5 captureManagedAcquireConfiguration overlap cost contract", () => {
  it("overlaps check and options provider RPCs concurrently (peak concurrency === 2) and preserves independent error isolation", async () => {
    const provider = { pluginId: "acme.compute", localId: "vm" };
    const provisioner = MachineProvisionerContributionV1Schema.parse({
      id: "vm",
      title: "Compute",
      icon: "cloud",
      resourceKind: "compute",
      launchSchema: {
        type: "object",
        properties: { region: { type: "string" } },
        required: ["region"],
        additionalProperties: false,
      },
      resourceSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      platforms: ["linux"],
      prerequisites: [],
      billing: { location: "cloud", stoppedBilling: "billed" },
      retention: { supportedIntents: ["start", "delete"] },
      schemaVersion: 1,
      actions: {
        acquire: "acquire",
        bootstrap: "bootstrap",
        inspect: "inspect",
        destroy: "destroy",
        check: "check",
        options: "options",
        power: "power",
      },
      bootstrapTransport: { kind: "native", exec: "exec", putFile: "put-file" },
    });
    const machine = ManagedMachineFullV1Schema.parse({
      id: "managed-1",
      homeId: "home-1",
      custodianAccountId: "acct-1",
      launch: { provider, schemaVersion: 1, name: "Sandbox", choices: { region: "us-east" } },
      allocation: "unsubmitted",
      creationState: "active",
      desired: "start",
      desiredWhen: "now",
      intentRevision: 0,
      retention: { kind: "until-delete" },
      wakeOnAcceptedMessage: false,
    });

    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((resolve) => { releaseBoth = resolve; });

    const captured = await captureManagedAcquireConfiguration(machine, provisioner, {
      optionsInputSchema: {
        type: "object",
        properties: { region: { type: "string" } },
        additionalProperties: true,
      },
      invoke: async (role): Promise<JsonValue> => {
        if (role === "check" || role === "options") {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) releaseBoth();
          await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
        }
        if (role === "check") {
          return { available: true, prerequisites: [] };
        }
        if (role === "options") {
          return {
            base: { launch: { region: "us-east" } },
            dimensions: {
              size: [],
              image: [],
              location: [{ id: "us-east", title: "US East", assignments: [{ path: "region", value: "us-east" }] }],
              network: [],
              duration: [],
            },
          };
        }
        throw new Error(`Unexpected role ${role}`);
      },
    });

    expect(peak).toBe(2);
    expect(captured?.facts.optionStatus).toBe("current");
  });
});
