import { describe, expect, it } from 'vitest';

import { resolveHappierWorkStatusSurfaceStyle, type HappierWorkStatusColors } from './workStatus.js';

const state = (name: string) => ({
  foreground: `var(--${name}-ink)`, textForeground: `var(--${name}-text)`,
  border: `var(--${name}-border)`, background: `var(--${name}-background)`,
});

describe('resolveHappierWorkStatusSurfaceStyle', () => {
  it('keeps the soft ring, halo and wash when the theme colours are CSS variables', () => {
    const colors: HappierWorkStatusColors = {
      surface: 'var(--surface)', secondaryText: 'var(--secondary)', attention: state('attention'), danger: state('danger'),
    };
    const attention = resolveHappierWorkStatusSurfaceStyle('attention', colors);
    const soft = (color: string, share: number, ground = 'transparent') => `color-mix(in srgb, ${color} ${share}%, ${ground})`;

    expect(attention?.borderColor).toContain(soft('var(--attention-border)', 55));
    expect(attention?.boxShadow).toContain(soft('var(--attention-border)', 12));
    // Opaque over the card's own fill, so nothing beneath the card shows through.
    expect(attention?.backgroundColor).toContain(soft('var(--attention-border)', 5, 'var(--surface)'));

    const danger = resolveHappierWorkStatusSurfaceStyle('danger', colors);
    expect(danger?.borderColor).toContain(soft('var(--danger-border)', 55));
    expect(danger?.boxShadow).toContain(soft('var(--danger-border)', 12));
    expect(danger?.backgroundColor).toBe('var(--danger-background)');
  });
});
