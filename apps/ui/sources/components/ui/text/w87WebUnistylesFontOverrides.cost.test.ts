import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
    HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID,
    observeDocumentUnistylesFontMetrics,
} from "./webUnistylesFontOverrides";

describe("W87 Bonus B — webUnistylesFontOverrides eliminates redundant CSSOM & textContent bridge work", () => {
    it("skips CSSOM rule inspection for unrelated/non-font rules and avoids redundant getPropertyValue fallback on empty style strings", async () => {
        const dom = new JSDOM("<!doctype html><html><head><style></style></head><body></body></html>");
        const { document } = dom.window;
        const sheet = document.styleSheets[0]!;
        const rawRules = sheet.cssRules;
        let cssRulesReads = 0;
        Object.defineProperty(sheet, "cssRules", {
            configurable: true,
            get() {
                cssRulesReads += 1;
                return rawRules;
            },
        });

        // Baseline: how many times JSDOM itself reads sheet.cssRules during 1 unpatched insertRule.
        sheet.insertRule(".baseline_0 { color: green; }", 0);
        const jsdomReadsPerInsert = cssRulesReads;

        const stop = observeDocumentUnistylesFontMetrics(document);
        try {
            const getPropSpy = vi.spyOn(dom.window.CSSStyleDeclaration.prototype, "getPropertyValue");
            cssRulesReads = 0;

            // Insert 80 unrelated rules (no unistyles_, no @-rule) + 80 unistyles non-font rules.
            for (let i = 0; i < 80; i += 1) {
                sheet.insertRule(`.unrelated_${i} { color: red; padding: ${i}px; }`, 0);
                sheet.insertRule(`.unistyles_box_${i} { background-color: blue; margin: ${i}px; }`, 0);
            }
            const extraWrapperCssRulesReads = cssRulesReads - 160 * jsdomReadsPerInsert;
            // BEFORE: wrapInsertRule indexes `this.cssRules[result]` on every single rule (160 extra reads!)
            // AND pickMetricFromRule runs `rule.style.fontSize || rule.style.getPropertyValue("font-size")` (240 calls!).
            // AFTER: 0 extra wrapper cssRules reads and 0 getPropertyValue calls!
            expect(extraWrapperCssRulesReads).toBeLessThanOrEqual(1);
            expect(getPropSpy).toHaveBeenCalledTimes(0);

            // Real font rule still works and publishes accurately (including late cssText mutations!).
            sheet.insertRule(".unistyles_title { font-size: 15px; line-height: 21px; }", 0);
            sheet.insertRule(".unistyles_late_empty {}", 0);
            const lateRule = sheet.cssRules[0] as CSSStyleRule;
            lateRule.style.cssText = "font-size: 18px; line-height: 27px;";
            await Promise.resolve();
            const override = document.getElementById(HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID)!;
            expect(override.textContent).toContain(".unistyles_title");
            expect(override.textContent).toContain("font-size: calc(15px * var(--happier-ui-font-scale)) !important;");
            expect(override.textContent).toContain("line-height: 1.4 !important;");
            expect(override.textContent).toContain(".unistyles_late_empty");
            expect(override.textContent).toContain("font-size: calc(18px * var(--happier-ui-font-scale)) !important;");
            expect(override.textContent).toContain("line-height: 1.5 !important;");
        } finally {
            stop();
            dom.window.close();
        }
    });
});
