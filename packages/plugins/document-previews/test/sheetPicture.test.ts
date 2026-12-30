import { expect, it } from 'vitest';

import { cellNumberText, sheetPicture } from '../src/formats/sheetPicture.js';
import { element, elements, parseXml, textContent } from '../src/formats/xml.js';

it.each([
    ['14', '"€"0', '€14'],
    ['2.5', '0.00" kg"', '2.50 kg'],
    ['-12.5', '#,##0.00;(#,##0.00)', '(12.50)'],
    ['1234567', '[$€-407]#,##0', `€${(1234567).toLocaleString()}`],
    ['0.125', '0.0%', '12.5%'],
    ['3', '', '3'],
    ['0.30000000000000004', '', '0.3'],
    ['', '"€"0', ''],
])('shows %s with %s as its cell does', (value, format, shown) => {
    expect(cellNumberText(value, format)).toBe(shown);
});

const styles = parseXml(`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;€&quot;0"/></numFmts>
<fonts><font><sz val="11"/></font><font><b/><sz val="16.5"/></font></fonts>
<fills><fill><patternFill/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3E4DF"/></patternFill></fill></fills>
<borders><border/></borders><cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="1" borderId="0"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`);

function picture(xml: string) {
    const sheet = parseXml(xml);
    return sheetPicture(sheet, { rows: elements(element(sheet, 'sheetData')!, 'row'), label: cell => textContent(cell) }, styles);
}

it('draws the file at a glance: widths, merged head, fill, bold and currency, up to the last used column', () => {
    const html = picture(`<worksheet><cols><col min="1" max="1" width="24"/><col min="2" max="16384" width="9"/></cols><sheetData>
<row r="1"><c r="A1" s="1" t="str"><v>Riverbank</v></c><c r="B1" s="1"/></row><row r="3"><c r="A3" t="str"><v>Porcelain</v></c><c r="B3" s="2"><v>24</v></c><c r="F3"/></row>
</sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`);
    expect(html.match(/<col /gu)).toHaveLength(2);
    expect(html.match(/<tr /gu)).toHaveLength(3);
    expect(html).toContain('width:241px');
    expect(html).toMatch(/<td[^>]* colspan="2"[^>]*font-weight:600;font-size:1\.5em;background:light-dark\(rgb\(243 228 223\)[^>]*>Riverbank</u);
    expect(html).toMatch(/<td class="n c">€24</u);
});

it('lets words run over an empty neighbour, and keeps markup in a cell as words', () => {
    const html = picture(`<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>long words</v></c><c r="B1" s="1"/><c r="C1" t="str"><v>&lt;b&gt;</v></c></row></sheetData></worksheet>`);
    expect(html).toContain('<td>long words</td>');
    expect(html).toContain('&lt;b&gt;');
});
