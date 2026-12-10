import { describe, expect, it } from "vitest";
import {
    isSameWidgetDefinitionV1,
    widgetDefinitionIdentityKeyV1,
} from "./builtinWidgetDescriptorV1.js";
import type { WidgetDefinitionRefV1 } from "./widgetInstanceV1.js";

function makeInlineDefinition(id: string, title: string): WidgetDefinitionRefV1 {
    return {
        kind: "inline",
        definition: {
            v: 1,
            id,
            title,
            description: "Inline widget",
            sizeDeclaration: { sizes: ["small", "medium"], defaultSize: "medium" },
            surface: {
                kind: "pluginSurface",
                surface: { pluginId: "inline.plugin", localId: `surface:${id}` },
            },
        },
    } as unknown as WidgetDefinitionRefV1;
}

describe("widgetDefinitionIdentityKeyV1 canonical definition identity", () => {
    it("matches isSameWidgetDefinitionV1 across every pair of builtin, artifact, installed (including colon/length-prefix traps), and inline definitions", () => {
        const defs: readonly WidgetDefinitionRefV1[] = [
            { kind: "builtin", id: "session.overview" as any },
            { kind: "builtin", id: "a:b:c" as any },
            { kind: "builtin", id: "i:1:a:b" as any },
            { kind: "artifact", artifactId: "art-1" },
            { kind: "artifact", artifactId: "a:b:c" },
            { kind: "artifact", artifactId: "b:session.overview" },
            { kind: "installed", surface: { pluginId: "a:b", localId: "c" } },
            { kind: "installed", surface: { pluginId: "a", localId: "b:c" } },
            { kind: "installed", surface: { pluginId: "1:a", localId: "b" } },
            { kind: "installed", surface: { pluginId: "1", localId: "a:b" } },
            { kind: "installed", surface: { pluginId: "plugin:12", localId: "34:local" } },
            { kind: "installed", surface: { pluginId: "plugin:12:34", localId: "local" } },
            { kind: "installed", surface: { pluginId: "", localId: "a:b" } },
            { kind: "installed", surface: { pluginId: "a:b", localId: "" } },
            makeInlineDefinition("inline-1", "First"),
            makeInlineDefinition("inline-1", "Second"),
        ];

        for (let i = 0; i < defs.length; i += 1) {
            const left = defs[i]!;
            const leftKey = widgetDefinitionIdentityKeyV1(left);
            if (left.kind === "inline") {
                expect(leftKey).toBeNull();
            } else {
                expect(typeof leftKey).toBe("string");
            }
            for (let j = 0; j < defs.length; j += 1) {
                const right = defs[j]!;
                const same = isSameWidgetDefinitionV1(left, right);
                expect(same).toBe(i === j);
                if (left.kind !== "inline" && right.kind !== "inline") {
                    expect(leftKey === widgetDefinitionIdentityKeyV1(right)).toBe(same);
                }
            }
        }
    });
});
