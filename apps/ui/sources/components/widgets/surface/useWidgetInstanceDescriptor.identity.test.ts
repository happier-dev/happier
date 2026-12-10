import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    isSameWidgetDefinitionV1,
    widgetCandidateDefinitionV1,
    type WidgetDefinitionRefV1,
} from "@happier-dev/protocol/widgets";
import type { WidgetCandidate } from "@/components/widgets/widgetCatalog";
import {
    buildWidgetCandidateLookup,
    findWidgetCandidateForDefinition,
} from "./useWidgetInstanceDescriptor";

function makeInlineCandidate(id: string, title: string, tag: string): WidgetCandidate {
    return {
        kind: "inline",
        tag,
        definition: {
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
        },
    } as unknown as WidgetCandidate;
}

describe("useWidgetInstanceDescriptor canonical protocol definition identity (R41 F4)", () => {
    it("delegates definition keying to Protocol widgetDefinitionIdentityKeyV1 with zero local lookup-key rule", () => {
        const src = fs.readFileSync(path.join(__dirname, "useWidgetInstanceDescriptor.ts"), "utf8");
        expect(src).toContain("widgetDefinitionIdentityKeyV1");
        expect(src).not.toMatch(/function\s+widgetDefinitionLookupKey\b/);
    });

    it("matches candidates.find(isSameWidgetDefinitionV1) across mixed builtin, artifact, installed (colon traps), inline, and duplicate candidates", () => {
        const candidates: WidgetCandidate[] = [
            { kind: "builtin", tag: "b1-first", definition: { kind: "builtin", id: "session.overview" } } as unknown as WidgetCandidate,
            { kind: "builtin", tag: "b1-dup", definition: { kind: "builtin", id: "session.overview" } } as unknown as WidgetCandidate,
            { kind: "builtin", tag: "b-colon", definition: { kind: "builtin", id: "a:b:c" } } as unknown as WidgetCandidate,
            { kind: "artifact", tag: "a1-first", definition: { kind: "artifact", artifactId: "art:1" } } as unknown as WidgetCandidate,
            { kind: "artifact", tag: "a1-dup", definition: { kind: "artifact", artifactId: "art:1" } } as unknown as WidgetCandidate,
            { kind: "artifact", tag: "a-colon", definition: { kind: "artifact", artifactId: "b:session.overview" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-ab-c-first", surface: { pluginId: "a:b", localId: "c" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-ab-c-dup", surface: { pluginId: "a:b", localId: "c" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-a-bc", surface: { pluginId: "a", localId: "b:c" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-1a-b", surface: { pluginId: "1:a", localId: "b" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-1-ab", surface: { pluginId: "1", localId: "a:b" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-empty-left", surface: { pluginId: "", localId: "x:y" } } as unknown as WidgetCandidate,
            { kind: "installed", tag: "i-empty-right", surface: { pluginId: "x:y", localId: "" } } as unknown as WidgetCandidate,
            makeInlineCandidate("inl-1", "One", "inline-1-first"),
            makeInlineCandidate("inl-1", "One", "inline-1-dup"),
            makeInlineCandidate("inl-1", "Two", "inline-2"),
        ];

        const queries: readonly WidgetDefinitionRefV1[] = [
            ...candidates.map((candidate) => widgetCandidateDefinitionV1(candidate)),
            { kind: "builtin", id: "missing:builtin" as any },
            { kind: "artifact", artifactId: "missing:artifact" },
            { kind: "installed", surface: { pluginId: "a:b:c", localId: "" } },
            widgetCandidateDefinitionV1(makeInlineCandidate("inl-missing", "Missing", "missing")),
        ];

        const lookup = buildWidgetCandidateLookup(candidates);
        for (const query of queries) {
            const expected = candidates.find((candidate) =>
                isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), query));
            const actual = findWidgetCandidateForDefinition(lookup, query);
            expect(actual).toBe(expected);
        }
    });
});
