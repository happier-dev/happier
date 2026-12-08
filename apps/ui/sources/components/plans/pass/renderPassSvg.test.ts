import { describe, expect, it } from 'vitest';

import { qrSvgShapesInBox } from '@/components/qr/qrSvgShapes';
import { SUPPORTER_PASS_STYLE_IDS } from '@/sync/domains/settings/registry/local/supporterPassStyleSetting';

import { passMetrics } from './passFace';
import { renderPassSvg } from './renderPassSvg';

const identity = { number: 42, name: 'Ada & <Co>', sinceMs: Date.UTC(2026, 10, 3) };

/** The first QR module drawn for `url` at the pass's code size, as the SVG writes it. */
function firstQrModule(url: string, width: number): string {
    const m = passMetrics(width);
    const first = qrSvgShapesInBox(url, m.qr - m.qrPad * 2)[0]!;
    return first.kind === 'rect' ? `width="${Number(first.width.toFixed(2))}"` : first.d;
}

describe('renderPassSvg', () => {
    it('prints a Supporter card with its number, holder and supporter page, safe for any name', () => {
        const svg = renderPassSvg({ card: 'supporter', style: 'glyph-number', material: 'graphite', editionLabel: 'Plus', identity, width: 360 });

        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(svg).toContain('SUPPORTER NO.');
        expect(svg).toContain('>0042<');
        expect(svg).toContain('PLUS');
        expect(svg).toContain('happier.dev/s/0042');
        expect(svg).toContain('Ada &amp; &lt;Co&gt;');
        expect(svg).not.toContain('<Co>');
        expect(svg).toContain(firstQrModule('https://happier.dev/s/0042', 360));
    });

    it('prints a Contributor card that points at the contributors page', () => {
        const svg = renderPassSvg({ card: 'contributor', style: 'holo-foil', material: 'paper', editionLabel: 'Contributor', identity: { number: 1, name: null, sinceMs: null }, width: 360 });

        expect(svg).toContain('CONTRIBUTOR NO.');
        expect(svg).toContain('>0001<');
        expect(svg).toContain('happier.dev/contributors');
        expect(svg).not.toContain('happier.dev/s/');
        expect(svg).not.toContain('SUPPORTER NO.');
        expect(svg).toContain(firstQrModule('https://happier.dev/contributors', 360));
    });

    it('draws every style in both finishes, the same way every time', () => {
        for (const style of SUPPORTER_PASS_STYLE_IDS) {
            for (const material of ['graphite', 'paper'] as const) {
                const input = { card: 'supporter' as const, style, material, editionLabel: 'Supporter', identity, width: 360 };
                const svg = renderPassSvg(input);
                expect(svg).toContain('clip-path="url(#pass-frame)"');
                expect(svg).not.toMatch(/NaN|undefined/);
                expect(renderPassSvg(input)).toBe(svg);
            }
        }
    });
});
