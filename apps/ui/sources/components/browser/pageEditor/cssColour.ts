/** The browser answers `rgb(…)`, a person types `#…`: both name the same colour. */
export function toHex(colour: string): string | null {
    const short = /^#([\da-f])([\da-f])([\da-f])$/i.exec(colour.trim());
    if (short) return `#${short.slice(1).map((digit) => digit + digit).join('')}`.toLowerCase();
    if (/^#[\da-f]{6}$/i.test(colour.trim())) return colour.trim().toLowerCase();
    const parts = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(colour.trim());
    if (!parts || Number.parseFloat(parts[4] ?? '1') === 0) return null;
    return `#${parts.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
}

type Hue = 'black' | 'white' | 'grey' | 'brown' | 'sand' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink';

/** What a person would call the colour. Null where the value names none (a gradient, a variable). */
export function colourName(colour: string): Hue | null {
    const hex = toHex(colour);
    if (!hex) return null;
    const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
    const most = Math.max(red, green, blue);
    const spread = most - Math.min(red, green, blue);
    const light = most - spread / 2;
    if (light > 0.96) return 'white';
    if (light < 0.08) return 'black';
    const full = spread / (1 - Math.abs(2 * light - 1));
    if (full < 0.1) return 'grey';
    const turn = most === red ? ((green - blue) / spread + 6) % 6 : most === green ? (blue - red) / spread + 2 : (red - green) / spread + 4;
    const hue = turn * 60;
    if (hue >= 15 && hue < 65 && light > 0.78) return 'sand';
    if (hue >= 10 && hue < 48 && light < 0.36) return 'brown';
    if (hue < 15 || hue >= 345) return light > 0.75 ? 'pink' : 'red';
    if (hue < 45) return 'orange';
    if (hue < 70) return 'yellow';
    if (hue < 165) return 'green';
    if (hue < 255) return 'blue';
    if (hue < 295) return 'purple';
    return 'pink';
}
