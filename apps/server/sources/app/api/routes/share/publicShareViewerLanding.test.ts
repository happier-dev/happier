import { expect, it } from 'vitest';

import { renderPublicShareViewerLandingHtml } from './publicShareViewerLanding';

function luminance(color: string): number {
    const hex = color.slice(1);
    const channels = hex.length === 3 ? [...hex].map(digit => digit.repeat(2)) : hex.match(/../g)!;
    const linear = channels.map(channel => {
        const value = Number.parseInt(channel, 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

it.each(['light', 'dark'])('keeps quiet reader text legible in %s mode', theme => {
    const html = renderPublicShareViewerLandingHtml({ entryUrl: '/viewer.js', delivery: 'stored' });
    const palettes = [...html.matchAll(/:root\{([^}]*)\}/g)].map(match => match[1]!);
    const palette = palettes[theme === 'light' ? 0 : 1]!;
    const ink = luminance(/--fg3:(#[\da-f]+)(?=[;}])/i.exec(palette)![1]!);
    const background = luminance(/--bg:(#[\da-f]+)(?=[;}])/i.exec(palette)![1]!);
    const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
});
