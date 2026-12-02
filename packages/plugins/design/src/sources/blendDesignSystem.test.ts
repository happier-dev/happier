import { describe, expect, it } from 'vitest';
import { blendDesignSystem } from './blendDesignSystem.js';
import { extractDesignEvidence, sampleDesignPalette } from './extractDesignEvidence.js';

describe('Design evidence and blend proposals', () => {
    it('uses the declared frontmatter roles when a registry document has no companion CSS', () => {
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'owner/repo/system', revision: 'abc',
            designMarkdown: '---\ncolors:\n  primary: "#000"\n  on-primary: "#fff"\nrounded:\n  md: 8px\nspacing:\n  md: 12px\n---\nUse plain labels.' });
        const result = blendDesignSystem({ evidence: [evidence] });
        expect(result.tokensCss).toContain('--sc-radius-md: 8px');
        expect(result.tokensCss).toContain('--sc-spacing-md: 12px');
        expect(result.contrast).toContainEqual({ modeId: 'light', foreground: '--sc-primary-foreground', background: '--sc-primary', ratio: 21 });
    });
    it('combines explicit per-aspect choices with traceable sources and a contrast check', () => {
        const foundation = extractDesignEvidence({ source: 'registry', locator: 'owner/repo/design-md/example', revision: 'abc',
            designMarkdown: '# Compact interface', tokensCss: ':root { --background: #fff; --foreground: #000; --font-body: serif; }' });
        const typography = extractDesignEvidence({ source: 'repo', locator: 'checkout/DESIGN.md', revision: 'def',
            tokensCss: ':root { --font-body: sans-serif; }' });
        const result = blendDesignSystem({ evidence: [foundation, typography],
            choices: { typography: typography.id } });
        expect(result.plan.choices.typography).toBe(typography.id);
        expect(result.system.provenance).toEqual(expect.arrayContaining([
            expect.objectContaining({ source: typography.locator, revision: 'def', attributes: ['typography'] }),
        ]));
        expect(result.designMarkdown).toContain('# Compact interface');
        expect(result.tokensCss).toContain('--sc-font-body: sans-serif');
        expect(result.contrast).toContainEqual({ modeId: 'light', foreground: '--sc-foreground', background: '--sc-background', ratio: 21 });
        expect(result.system.specimens).toHaveLength(1);
    });

    it('ranks actual opaque pixels deterministically without inferring their semantic role', () => {
        const palette = sampleDesignPalette({ width: 4, height: 1, rgba: new Uint8Array([
            0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255,
        ]) });
        const evidence = extractDesignEvidence({ source: 'screenshot', locator: 'session/image', revision: 'sha', palette });
        expect(palette).toEqual(['#0000ff', '#ff0000']);
        expect(evidence.completeness).toBe('partial');
        expect(evidence.aspects.colors?.modes[0]?.tokens).toEqual({
            '--sc-sampled-color-1': '#0000ff', '--sc-sampled-color-2': '#ff0000',
        });
    });
});
