import { expect, it } from 'vitest';
import { DesignStylesheetV1Schema, importDesignHtml, parseDesignStylesheet } from './designMarkup.js';

it('preserves text wrapping and line clamping in inline styles and responsive stylesheets', () => {
    const declarations = 'text-wrap: balance; overflow-wrap: anywhere; line-clamp: 3';
    const tree = importDesignHtml(`<h1 style="${declarations}">Launch day</h1>`);
    const expected = { 'text-wrap': 'balance', 'overflow-wrap': 'anywhere', 'line-clamp': '3' };
    expect(tree.nodes[tree.roots[0]!]).toMatchObject({ styles: expected });

    const stylesheet = DesignStylesheetV1Schema.parse(`@container (width < 400px) { h1 { ${declarations} } }`);
    const styles: Record<string, string> = {};
    parseDesignStylesheet(stylesheet)?.walkDecls(declaration => {
        styles[declaration.prop] = declaration.value;
    });
    expect(styles).toEqual(expected);
});

it('preserves canonical SVG tag and attribute casing when importing pasted markup', () => {
    const tree = importDesignHtml('<svg><defs><linearGradient gradientUnits="userSpaceOnUse"><stop offset="0"/></linearGradient></defs></svg>',
        { rejectUnsafe: true });
    expect(Object.values(tree.nodes)).toContainEqual(expect.objectContaining({
        kind: 'element',
        tag: 'linearGradient',
        attributes: { gradientUnits: 'userSpaceOnUse' },
    }));
});

it('retains supported frame and layer styles when reporting unsupported repo declarations', () => {
    const issues: string[] = [];
    const readFrameStyles: Record<string, string>[] = [];
    const tree = importDesignHtml(
        '<div data-design-repo-frame="" style="background: url(https://example.test/frame.png); color: navy">' +
        '<p style="background: url(https://example.test/layer.png); font-weight: 700">Launch day</p></div>',
        { repo: { issue: (_offset, message) => issues.push(message), frameStyles: styles => readFrameStyles.push(styles) } },
    );
    expect(readFrameStyles).toEqual([{ color: 'navy' }]);
    expect(tree.nodes[tree.roots[0]!]).toMatchObject({ styles: { 'font-weight': '700' } });
    expect(issues).toHaveLength(2);
});
