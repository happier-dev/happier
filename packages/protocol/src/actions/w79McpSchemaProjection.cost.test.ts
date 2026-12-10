import { describe, expect, it, vi } from "vitest";
import { projectActionSchemaForToolAdvertisement } from "./actionSpecSections.js";
import { jsonSchemaContainsReference } from "./actionInputJsonSchema.js";
import { ActionDiscoveryDefinitionSummaryV1Schema } from "./actionDefinitionV1.js";
import { actionSpecToActionDefinitionV1, projectActionDefinitionForExternalDiscovery } from "./actionCatalog.js";
import { getActionSpec } from "./actionSpecs.js";

describe("W79 MCP schema projection & discovery cost contracts", () => {
  it("projectActionSchemaForToolAdvertisement performs zero JSON.stringify/JSON.parse round-trips", () => {
    const cleanSchema = Object.freeze({
      type: "object",
      properties: Object.freeze({
        sessionId: Object.freeze({ type: "string" }),
        message: Object.freeze({ type: "string" }),
      }),
      required: Object.freeze(["sessionId", "message"]),
    });
    const refSchema = Object.freeze({
      type: "object",
      definitions: Object.freeze({
        mode: Object.freeze({ type: "string", enum: ["fast", "deep"] }),
      }),
      properties: Object.freeze({
        mode: Object.freeze({ $ref: "#/definitions/mode" }),
      }),
    });
    const strSpy = vi.spyOn(JSON, "stringify");
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const outClean = projectActionSchemaForToolAdvertisement(cleanSchema);
      expect(outClean).toBe(cleanSchema);
      const outRef = projectActionSchemaForToolAdvertisement(refSchema);
      expect(outRef.definitions).toBeUndefined();
      expect((outRef.properties as any).mode.type).toBe("string");
      expect((outRef.properties as any).mode.enum).toEqual(["fast", "deep"]);
      expect(strSpy).toHaveBeenCalledTimes(0);
      expect(parseSpy).toHaveBeenCalledTimes(0);
    } finally {
      strSpy.mockRestore();
      parseSpy.mockRestore();
    }
  });

  it("jsonSchemaContainsReference short-circuits immediately on first $ref without scanning remaining siblings", () => {
    let getterReads = 0;
    const properties: Record<string, unknown> = {
      first: { $ref: "#/definitions/target" },
    };
    for (let i = 0; i < 50; i += 1) {
      Object.defineProperty(properties, `after_${i}`, {
        enumerable: true,
        get() {
          getterReads += 1;
          return { type: "string" };
        },
      });
    }
    expect(jsonSchemaContainsReference({ type: "object", properties })).toBe(true);
    expect(getterReads).toBe(0);
  });

  it("projectActionDefinitionForExternalDiscovery parses once via full schema without double-parsing summary schema", () => {
    const def = actionSpecToActionDefinitionV1(getActionSpec("session.message.send"), { surface: "api", includeOutputSchema: true });
    const summarySpy = vi.spyOn(ActionDiscoveryDefinitionSummaryV1Schema, "parse");
    try {
      const projected = projectActionDefinitionForExternalDiscovery(def);
      expect(projected.id).toBe("session.message.send");
      expect(summarySpy).toHaveBeenCalledTimes(0);
    } finally {
      summarySpy.mockRestore();
    }
  });
});
