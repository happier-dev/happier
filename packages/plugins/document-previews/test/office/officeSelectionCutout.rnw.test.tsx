// @vitest-environment jsdom
import { chromium } from '@playwright/test';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { PLUGIN_MANIFEST } from '../../src/manifest.js';
import type { OfficeSelectionAttachmentValue } from '../../src/office/composer/officeSelectionAttachment.js';
import { renderSurface } from '../../src/ui/office/OfficeSelectionCutout.js';

let mounted: PluginUiTestkit | undefined;
afterEach(async () => {
    await act(async () => { await mounted?.dispose(); });
    mounted = undefined;
    vi.unstubAllGlobals();
});

async function show(value: OfficeSelectionAttachmentValue) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const view = PLUGIN_MANIFEST.contributes.ui!.views[0]!;
    await act(async () => {
        mounted = await createPluginUiTestkit({
            identity: { instanceId: view.id, mountNonce: 'office-selection-cutout' },
            surface: renderSurface,
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: PLUGIN_MANIFEST.id, localId: view.id }, container: view.container },
                target: { kind: 'project', projectKey: 'cutout' },
            }),
            launchInput: { instance: { value } },
        });
    });
}

it('keeps every value under its own column when a row has an empty cell', async () => {
    const value: OfficeSelectionAttachmentValue = {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B4:C5' }, label: 'Prices, B4 to C5' },
        outline: ['Prices'],
        cells: [
            { ref: 'B4', value: 24, text: '€24.00', name: 'Small bowl' }, { ref: 'C4', value: 30, text: '€30.00', name: 'Small bowl' },
            { ref: 'C5', value: 36, text: '€36.00', name: 'Large bowl' },
        ],
    };
    await show(value);
    const at = (text: string) => [...document.querySelectorAll('[dir]')].find(element => element.textContent === text)!;
    const column = at('€36.00').parentElement!.parentElement!;
    expect(column.contains(at('€30.00'))).toBe(true);
    expect(column.contains(at('€24.00'))).toBe(false);
});

// A price list: names, then as many columns of numbers as asked for.
function sheet(rowNumbers: number[], columns: string, first = 'A'): OfficeSelectionAttachmentValue {
    return {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'A1:XFD1048576' }, label: 'Prices' },
        outline: ['Prices'],
        cells: rowNumbers.flatMap(row => [...columns].filter(column => column >= first).map(column => column === 'A'
            ? { ref: `A${row}`, value: `Clay ${row}`, text: `Clay ${row}` }
            : { ref: `${column}${row}`, value: row, text: `${column}: €${row}`, name: `Clay ${row}` })),
    };
}
const words = () => [...document.querySelectorAll('[data-testid="office-attachment"] [dir]')].map(element => element.textContent);

it('shows a pointed row with its name and every value, and no line for what is missing', async () => {
    await show(sheet([5], 'ABCD'));
    expect(words()).toEqual(['Clay 5', 'B: €5', 'C: €5', 'D: €5']);
});

it.each([
    ['a row', sheet([5], 'ABCDE'), 'and 1 more column', 'E: €5'],
    ['a wider row', sheet([5], 'ABCDEF'), 'and 2 more columns', 'E: €5'],
    ['columns without their names', sheet([4, 5], 'ABCDE', 'B'), 'and 1 more column', 'E: €5'],
    ['a whole sheet', sheet([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'ABCDE'), 'and 4 more rows, 1 more column', 'E: €5'],
    ['a wide whole sheet', sheet([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'ABCDEF'), 'and 4 more rows, 2 more columns', 'F: €5'],
    ['a long sheet', sheet([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'ABCD'), 'and 4 more rows', 'D: €7'],
])('says what it leaves out of %s', async (_what, value, line, leftOut) => {
    await show(value);
    expect(words().at(-1)).toBe(line);
    expect(words()).toContain('Clay 5');
    expect(words()).not.toContain(leftOut);
});

it('keeps the names beside a pointed column of words, also under an empty corner', async () => {
    const value = sheet([4], 'B', 'B');
    await show({ ...value, cells: [{ ref: 'B1', value: 'Colour', text: 'Colour' }, { ref: 'B4', value: 'White', text: 'White', name: 'Clay 4' }] });
    expect(words()).toEqual(['B1', 'Clay 4', 'Colour', 'White']);
});

it('says where numbers stand that nobody named', async () => {
    const value = sheet([4, 5], 'BC', 'B');
    await show({ ...value, cells: value.cells.map(({ name: _name, ...cell }) => cell) });
    expect(words()).toEqual(['B4', 'B5', 'B: €4', 'B: €5', 'C: €4', 'C: €5']);
});

it('keeps a whole sheet inside the piece: a long title is shortened, prices and row names stay', async () => {
    const rows: [string, (string | number)[]][] = [
        ['1', ['Riverbank Clay']], ['2', ['Prices from 1 March 2026, delivered to Little Kiln Studio']], ['3', ['Clay', 'One bag', 'Bags', 'Together']],
        ['4', ['White stoneware', 14, 4, 56]], ['5', ['Speckled stoneware', 17, 3, 51]],
    ];
    await show({
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'A1:XFD1048576' }, label: 'Prices' },
        outline: ['Prices'],
        cells: rows.flatMap(([row, values]) => values.map((value, index) => ({
            ref: `${'ABCD'[index]}${row}`, value, text: index % 2 === 1 && typeof value === 'number' ? `€${value}` : String(value),
        }))),
    });
    const css = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText)).join('\n');
    const markup = document.querySelector('[data-testid="office-attachment"]')!.outerHTML;
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.setContent(`<style>${css}</style><div style="display:flex;flex-direction:column;width:280px;font-family:sans-serif">${markup}</div>`);
        const texts = await page.locator('[dir]').evaluateAll(elements => elements.filter(element => element.textContent).map(element => {
            const box = element.getBoundingClientRect();
            return { text: element.textContent!, left: box.left, right: box.right, cut: element.scrollWidth > element.clientWidth };
        }));
        const of = (text: string) => texts.find(entry => entry.text === text)!;
        expect(texts.filter(entry => entry.left < 8 || entry.right > 288)).toEqual([]);
        // A title runs over the columns beside it and leaves the names and prices their room.
        expect(['Riverbank Clay', 'One bag', 'Bags', 'Together', '€17', '3', '€51'].map(text => [text, of(text).cut])).toEqual(
            ['Riverbank Clay', 'One bag', 'Bags', 'Together', '€17', '3', '€51'].map(text => [text, false]));
        expect(of('Prices from 1 March 2026, delivered to Little Kiln Studio').cut).toBe(true);
        // Words stand on the left, numbers on the right, under their heading.
        expect(Math.abs(of('Riverbank Clay').left - of('White stoneware').left)).toBeLessThan(1);
        expect(Math.abs(of('€17').right - of('One bag').right)).toBeLessThan(1);
        expect(of('€17').left).toBeGreaterThan(of('One bag').left + 5);
    } finally {
        await browser.close();
    }
});
