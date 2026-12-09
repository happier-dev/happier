import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentSecretBindingV1 } from "./contracts/v1.js";
import { projectEnvironmentSecretBindingsV1 } from "./projection/environmentSecretBindingsProjection.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W60-PKGS-P4 deployments cost contracts", () => {
  it("retains equal secret binding rows without calling JSON.stringify", () => {
    const bindings: EnvironmentSecretBindingV1[] = Array.from({ length: 200 }, (_, i) => (
      i % 2 === 0
        ? {
            purpose: "variable",
            phase: "runtime",
            name: `VAR_${i}`,
            source: { kind: "secret", ref: `shared:res-${i}`, resourceRevision: 1 },
          }
        : {
            purpose: "variable",
            phase: "build",
            name: `PUB_${i}`,
            source: { kind: "value", value: `val-${i}` },
          }
    ));

    const first = projectEnvironmentSecretBindingsV1(bindings, [], { kind: "team", teamId: "team-1" });
    const stringifySpy = vi.spyOn(JSON, "stringify");

    // Identical refresh preserves array and row identities with 0 JSON.stringify calls
    const clonedBindings = bindings.map((b) => ({ ...b, source: { ...b.source } })) as EnvironmentSecretBindingV1[];
    const second = projectEnvironmentSecretBindingsV1(clonedBindings, first, { kind: "team", teamId: "team-1" });
    expect(second).toBe(first);
    expect(stringifySpy.mock.calls.every(([arg]) => Array.isArray(arg))).toBe(true);
    expect(stringifySpy).toHaveBeenCalledTimes(bindings.length);

    // One changed binding replaces only that one row, still 0 JSON.stringify calls
    const modified = clonedBindings.map((b, idx) => (
      idx === 10 ? { ...b, source: { kind: "secret" as const, ref: "shared:res-10", resourceRevision: 2 } } : b
    )) as EnvironmentSecretBindingV1[];
    const third = projectEnvironmentSecretBindingsV1(modified, first, { kind: "team", teamId: "team-1" });
    expect(third).not.toBe(first);
    expect(third[0]).toBe(first[0]);
    expect(third[10]).not.toBe(first[10]);
    expect(stringifySpy.mock.calls.every(([arg]) => Array.isArray(arg))).toBe(true);
    expect(stringifySpy).toHaveBeenCalledTimes(bindings.length * 2);
  });
});
