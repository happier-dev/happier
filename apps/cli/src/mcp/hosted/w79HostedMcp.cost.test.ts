import { describe, expect, it, vi } from "vitest";
import { prepareHostedMcpToolHandlers } from "./handlers";

describe("W79 hosted MCP handlers cost contracts", () => {
  it("hosted MCP processJSONSchema avoids structuredClone overhead while returning an isolated mutable copy", () => {
    const prepared = prepareHostedMcpToolHandlers({
      pluginId: "w79-plugin",
      spec: {
        id: "w79-hosted",
        name: "W79 Hosted",
        transport: { kind: "hosted" },
        hosted: {
          tools: [
            {
              name: "ext.w79-plugin.echo",
              description: "Echo",
              inputSchema: {
                type: "object",
                properties: {
                  text: { type: "string" },
                  nested: { type: "object", properties: { count: { type: "number" } } },
                },
                required: ["text"],
              },
              handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
            },
          ],
        },
      } as any,
    });
    const cloneSpy = vi.spyOn(globalThis, "structuredClone");
    try {
      const json1: Record<string, unknown> = {};
      const json2: Record<string, unknown> = {};
      (prepared.tools[0]!.meta.inputSchema as any)._zod.processJSONSchema({}, json1);
      (prepared.tools[0]!.meta.inputSchema as any)._zod.processJSONSchema({}, json2);
      expect(json1).toEqual(json2);
      expect(json1.properties).not.toBe(json2.properties);
      expect(cloneSpy).toHaveBeenCalledTimes(0);
    } finally {
      cloneSpy.mockRestore();
    }
  });
});
