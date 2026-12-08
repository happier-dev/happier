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
