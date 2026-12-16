import { describe, expect, it } from 'vitest';
import {
  addDesignGradientStop, designGradientAngle, designGradientHandles, designGradientLabel, designGradientPosition,
  dragDesignGradient, parseDesignGradient, serializeDesignGradient, setDesignGradientAngle, setDesignGradientKind,
} from './designGradients.js';

const box = { width: 200, height: 120 };

describe('design gradient vector', () => {
  it('reads CSS side keywords and degrees onto the same box-relative vector', () => {
    expect(parseDesignGradient('linear-gradient(to right, red, blue)', box)).toEqual(parseDesignGradient('linear-gradient(90deg, red 0%, blue 100%)', box));
    expect(parseDesignGradient('linear-gradient(90deg, red, blue)', box)).toMatchObject({ kind: 'linear', start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } });
    expect(parseDesignGradient('linear-gradient(red, gold, blue)', box)).toMatchObject({ stops: [{ at: 0 }, { at: 50 }, { at: 100 }] });
    expect(parseDesignGradient('#fff', box)).toBeUndefined();
    expect(parseDesignGradient('linear-gradient(90deg, red)', box)).toBeUndefined();
  });

  it('turns through every angle 0°–360° and writes back exactly what it read', () => {
    for (const angle of [0, 45, 135, 212, 359.5]) {
      const css = `linear-gradient(${angle}deg, #1e3a5f 0%, #f3b48f 100%)`;
      const gradient = parseDesignGradient(css, box)!;
      expect(gradient.kind === 'linear' && designGradientAngle(gradient, box)).toBeCloseTo(angle, 1);
      expect(serializeDesignGradient(gradient, box)).toBe(css);
    }
  });

  it('projects a free vector’s stops onto CSS’s own gradient line', () => {
    const gradient = dragDesignGradient(parseDesignGradient('linear-gradient(90deg, #000, #fff)', box)!, 'end', { x: 0.5, y: 0 }, box);
    const css = serializeDesignGradient(gradient, box);
    const [, angle, a, b] = /^linear-gradient\((\d+(?:\.\d+)?)deg, #000 ([\d.]+)%, #fff ([\d.]+)%\)$/u.exec(css)!;
    expect(Number(angle)).toBeCloseTo(59, 0);
    expect(Number(a)).toBeCloseTo(13.24, 1);
    expect(Number(b)).toBeCloseTo(63.24, 1);
  });

  it('moves a stop along the vector, clamped to its ends', () => {
    const gradient = parseDesignGradient('linear-gradient(90deg, red 0%, gold 50%, blue 100%)', box)!;
    expect(dragDesignGradient(gradient, 'stop:1', { x: 0.25, y: 0.9 }, box).stops[1]).toEqual({ color: 'gold', at: 25 });
    expect(dragDesignGradient(gradient, 'stop:1', { x: 1.4, y: 0.5 }, box).stops[1]!.at).toBe(100);
  });

  it('gives radial a centre and radius and conic a centre and start angle', () => {
    const radial = parseDesignGradient('radial-gradient(circle 40px at 25% 50%, red 0%, blue 100%)', box)!;
    expect(designGradientHandles(radial, box).map(handle => handle.handle)).toEqual(['center', 'radius']);
    const wider = dragDesignGradient(radial, 'radius', { x: 0.25 + 60 / 200, y: 0.5 }, box);
    expect(serializeDesignGradient(wider, box)).toBe('radial-gradient(circle 60px at 25% 50%, red 0%, blue 100%)');
    const conic = parseDesignGradient('conic-gradient(from 0deg at 50% 50%, red 0%, blue 100%)', box)!;
    const turned = dragDesignGradient(conic, 'angle', { x: 0.5, y: 0.9 }, box);
    expect(serializeDesignGradient(turned, box)).toBe('conic-gradient(from 180deg at 50% 50%, red 0%, blue 100%)');
    expect(serializeDesignGradient(dragDesignGradient(conic, 'angle', { x: 0.2, y: 0.5 }, box), box)).toMatch(/^conic-gradient\(from 270deg/u);
  });

  it('adds a stop where the line is pressed, coloured as the gradient is there', () => {
    const gradient = parseDesignGradient('linear-gradient(90deg, #000000 0%, #ffffff 100%)', box)!;
    const at = designGradientPosition(gradient, { x: 0.25, y: 0.8 }, box);
    expect(at).toBe(25);
    const added = addDesignGradientStop(gradient, at);
    expect(added.index).toBe(1);
    expect(added.gradient.stops).toEqual([
      { color: '#000000', at: 0 },
      { color: 'color-mix(in srgb, #000000, #ffffff 25%)', at: 25 },
      { color: '#ffffff', at: 100 },
    ]);
    expect(serializeDesignGradient(added.gradient, box))
      .toBe('linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 25%, #ffffff 100%)');
    // A stop pressed on top of an existing colour repeats that colour rather than mixing it with itself.
    const same = parseDesignGradient('linear-gradient(90deg, red 0%, red 100%)', box)!;
    expect(addDesignGradientStop(same, 40).gradient.stops[1]).toEqual({ color: 'red', at: 40 });
    // Past the ends the stop takes the end colour.
    expect(addDesignGradientStop(gradient, 0).gradient.stops[0]).toEqual({ color: '#000000', at: 0 });
  });

  it('sets an angle, switches kind and names the fill for the Inspector row', () => {
    const linear = parseDesignGradient('linear-gradient(135deg, red 0%, blue 100%)', box)!;
    expect(designGradientLabel(linear, box)).toBe('Linear · 135°');
    const turned = setDesignGradientAngle(linear, 212, box);
    expect(serializeDesignGradient(turned, box)).toBe('linear-gradient(212deg, red 0%, blue 100%)');
    expect(designGradientLabel(setDesignGradientAngle(linear, -90, box), box)).toBe('Linear · 270°');
    const conic = setDesignGradientKind(linear, 'conic', box);
    expect(serializeDesignGradient(conic, box)).toBe('conic-gradient(from 135deg at 50% 50%, red 0%, blue 100%)');
    expect(designGradientLabel(setDesignGradientAngle(conic, 90, box), box)).toBe('Conic · 90°');
    // Radial keeps CSS's own farthest-corner size, so it stays relative to the layer until its radius is dragged.
    const radial = setDesignGradientKind(conic, 'radial', box);
    expect(serializeDesignGradient(radial, box)).toBe('radial-gradient(circle at 50% 50%, red 0%, blue 100%)');
    expect(parseDesignGradient('radial-gradient(circle at 50% 50%, red 0%, blue 100%)', box)).toEqual(radial);
    expect(designGradientHandles(radial, box)[1]).toEqual({ handle: 'radius', at: { x: 0.5 + Math.hypot(100, 60) / 200, y: 0.5 } });
    expect(designGradientLabel(radial, box)).toBe('Radial');
    // And back to linear keeps the stops and takes the conic start angle as its direction.
    expect(serializeDesignGradient(setDesignGradientKind(conic, 'linear', box), box)).toBe('linear-gradient(135deg, red 0%, blue 100%)');
  });
});

it.each(['circle', 'circle at center', 'ellipse', 'ellipse at center', 'at 25% 50%'])('reads the radial prelude %s without making it a color stop', prelude => {
  const gradient = parseDesignGradient(`radial-gradient(${prelude}, red, blue)`, box);
  expect(gradient).toMatchObject({ kind: 'radial', stops: [{ color: 'red', at: 0 }, { color: 'blue', at: 100 }] });
  expect(parseDesignGradient(serializeDesignGradient(gradient!, box), box)).toEqual(gradient);
});
it('does not present unsupported radial sizing as a color stop', () => {
  expect(parseDesignGradient('radial-gradient(closest-side at center, red, blue)', box)).toBeUndefined();
});

it.each([
  ['rgb(255 0 0 / 50%)', 'hsl(240 100% 50%)'],
  ['var(--sc-primary)', 'color-mix(in srgb, red, blue)'],
])('retains the single colour expressions %s and %s as percentage-positioned gradient stops', (start, end) => {
  expect(parseDesignGradient(`linear-gradient(90deg, ${start} 10%, ${end} 60%)`, box)?.stops).toEqual([
    { color: start, at: 10 }, { color: end, at: 60 },
  ]);
});
