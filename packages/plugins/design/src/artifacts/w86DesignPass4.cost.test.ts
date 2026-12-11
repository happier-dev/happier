import { describe, expect, it, vi } from "vitest";
import { placeDesignBlock } from "./designBlocks.js";
import { importDesignHtml } from "./designMarkup.js";
import { designLayerRows } from "../ui/editor/designWorkProjection.js";
import type { DesignFrameV1 } from "./designWorkV1.js";

describe("W86-UI-SURFACES-P4 design cost contracts", () => {
    it("COST #6: placeDesignBlock preserves exact parameter bindings without scanning styles per parameter", () => {
        const childrenHtml = Array.from({ length: 40 }, (_, i) =>
            `<div style="display:flex;padding:8px;margin:4px;border-radius:6px;gap:8px;font-size:14px;line-height:20px;opacity:1"><span data-design-param="slot${i}">Item ${i}</span></div>`
        ).join("");
        const tree = importDesignHtml(
            `<section style="--param-accent:#112233;color:var(--param-accent);background:var(--param-bg, #fff)">${childrenHtml}</section>`,
        );
        const parameters = Array.from({ length: 10 }, (_, i) => ({
            kind: "enum" as const,
            key: i === 0 ? "accent" : i === 1 ? "bg" : `p${i}`,
            label: `Param ${i}`,
            defaultValue: "a",
            options: [{ value: "a", label: "A" }],
        }));
        const block = { id: "card", title: "Card", revision: 1, parameters, layerTree: tree };
        const entriesSpy = vi.spyOn(Object, "entries");
        try {
            let seq = 0;
            const placed = placeDesignBlock(block, "sys", () => `n${++seq}`);
            expect(placed.parameters.find((p) => p.key.startsWith("accent"))?.token).toBeDefined();
            expect(placed.parameters.find((p) => p.key.startsWith("bg"))?.token).toBeDefined();
            expect(placed.parameters.find((p) => p.key.startsWith("p5"))?.token).toBeUndefined();
            // Must not run O(P * N) Object.entries scans across all layers for each parameter!
            expect(entriesSpy.mock.calls.length).toBeLessThanOrEqual(150);
        } finally {
            entriesSpy.mockRestore();
        }
    });

    it("COST #7: designLayerRows skips stylesOf cascade calls for component, img, svg, and text layers", () => {
        const tree = importDesignHtml(
            `<main>
                <div data-component="Nav"><span>Brand</span></div>
                <img src="x.png" alt="Logo" />
                <svg><path d="M0 0" /></svg>
                <h1>Title text</h1>
                <p>Body paragraph</p>
                <section style="display:flex;flex-direction:column"><p>Inside</p></section>
            </main>`,
        );
        const frame: DesignFrameV1 = { frameId: "f1", frameRevision: 1, layerTree: tree, stylesheet: "", styles: {} };
        const expanded = new Set(Object.keys(tree.nodes));
        const stylesOf = vi.fn((_id: string, layer: Extract<DesignFrameV1["layerTree"]["nodes"][string], { kind: "element" }>) => layer.styles);

        const rows = designLayerRows(frame, expanded, stylesOf);
        expect(rows.length).toBeGreaterThanOrEqual(7);
        expect(stylesOf.mock.calls.length).toBeLessThanOrEqual(2);
    });
});
