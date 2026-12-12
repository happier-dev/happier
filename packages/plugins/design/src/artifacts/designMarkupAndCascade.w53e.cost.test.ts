import postcss from 'postcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inlineDesignCascade } from './designCode.js';
import { importDesignHtml, parseDesignCssDeclarations } from './designMarkup.js';
import type { DesignFrameV1 } from './designWorkV1.js';

describe('Design markup import & CSS cascade cost contracts (W53-E)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses ordinary inline CSS declarations on HTML import without invoking postcss.parse per element and keeps unsafe rejection parity', () => {
    const elementCount = 400;
    const html = Array.from(
      { length: elementCount },
      (_, i) => `<div id="n${i}" style="display: flex; flex-direction: column; padding: 12px 16px; color: #112233; background-color: rgb(10, 20, 30); opacity: 0.9">Item ${i}</div>`,
    ).join('');

    const parseSpy = vi.spyOn(postcss, 'parse');
    const tree = importDesignHtml(html, { rejectUnsafe: true });
    expect(tree.roots).toHaveLength(elementCount);
    expect(tree.nodes[tree.roots[0]!]).toMatchObject({
      kind: 'element',
      styles: {
        display: 'flex',
        'flex-direction': 'column',
        padding: '12px 16px',
        color: '#112233',
        'background-color': 'rgb(10, 20, 30)',
        opacity: '0.9',
      },
    });
    // Fast-path inline declaration parser avoids 400-800 PostCSS AST constructions.
    expect(parseSpy).toHaveBeenCalledTimes(0);

    // Security & edge-case parity: unsafe declarations MUST still fail closed!
    expect(parseDesignCssDeclarations('background: url(https://evil.test/x.png)')).toBeUndefined();
    expect(parseDesignCssDeclarations('color: expression(alert(1))')).toBeUndefined();
    expect(parseDesignCssDeclarations('behavior: url(#default#VML)')).toBeUndefined();
    expect(parseDesignCssDeclarations('color: red; @import "evil.css"')).toBeUndefined();
    expect(parseDesignCssDeclarations('color: red; /* comment */ padding: 4px')).toEqual({ color: 'red', padding: '4px' });
    expect(parseDesignCssDeclarations('color: red !important; --sc-accent: #007aff')).toEqual({
      color: 'red !important',
      '--sc-accent': '#007aff',
    });
    expect(parseDesignCssDeclarations('font-family: "Inter", sans-serif; color: var(--sc-ink)')).toEqual({
      'font-family': '"Inter", sans-serif',
      color: 'var(--sc-ink)',
    });
    expect(() => importDesignHtml('<div style="background: url(https://evil.test/x.png)">bad</div>', { rejectUnsafe: true })).toThrow();
    expect(() => importDesignHtml('<div style="unknown-prop: 1">bad</div>', { rejectUnsafe: true })).toThrow();
  });

  it('hoists rule.walkDecls once per rule and indexes elements by id/class/tag during inlineDesignCascade', () => {
    const groupCount = 40;
    const perGroup = 10;
    const nodes: DesignFrameV1['layerTree']['nodes'] = {};
    const roots: string[] = [];
    for (let g = 0; g < groupCount; g += 1) {
      const parentId = `g-${g}`;
      const children: string[] = [];
      for (let i = 0; i < perGroup; i += 1) {
        const id = `c-${g}-${i}`;
        children.push(id);
        nodes[id] = {
          kind: 'element',
          namespace: 'html',
          tag: i === 0 ? 'h2' : 'p',
          attributes: {
            id: `el-${g}-${i}`,
            class: `card item-${g}${i === 0 ? ' lead' : ''}`,
          },
          styles: i === 0 ? { opacity: '0.8' } : {},
          children: [],
        };
      }
      nodes[parentId] = {
        kind: 'element',
        namespace: 'html',
        tag: 'section',
        attributes: { class: `group group-${g}` },
        styles: {},
        children,
      };
      roots.push(parentId);
    }

    const rules: string[] = [
      '.card { color: #111; padding: 8px; }',
      'h2.lead { font-weight: 700; color: #222 !important; }',
      'section.group > p.card { margin: 4px; }',
    ];
    for (let g = 0; g < groupCount; g += 1) {
      rules.push(`.item-${g} { gap: ${g}px; }`);
      rules.push(`#el-${g}-0 { letter-spacing: 1px; }`);
    }
    const frame: DesignFrameV1 = {
      frameId: 'f1',
      frameRevision: 1,
      styles: {},
      stylesheet: rules.join('\n'),
      layerTree: { roots, nodes },
    };

    const walkDeclsSpy = vi.spyOn(postcss.Rule.prototype, 'walkDecls');
    const cascaded = inlineDesignCascade(frame);

    // There are 3 + 80 = 83 rules. Hoisting walkDecls once per rule must call it <= 83 times
    // (previously called once per matching element = > 1,200 times!).
    expect(walkDeclsSpy.mock.calls.length).toBeLessThanOrEqual(rules.length);

    // Exact specificity, !important, combinator, and inline-override parity:
    expect(cascaded.get('c-5-0')).toEqual({
      color: '#222',
      padding: '8px',
      'font-weight': '700',
      gap: '5px',
      'letter-spacing': '1px',
      opacity: '0.8',
    });
    expect(cascaded.get('c-5-3')).toEqual({
      color: '#111',
      padding: '8px',
      margin: '4px',
      gap: '5px',
    });

    const edited: DesignFrameV1 = {
      ...frame,
      frameRevision: 2,
      layerTree: {
        ...frame.layerTree,
        nodes: {
          ...nodes,
          'c-5-3': {
            kind: 'element',
            namespace: 'html',
            tag: 'p',
            attributes: { class: 'card item-5' },
            styles: { opacity: '0.5' },
            children: [],
          },
        },
      },
    };
    const reparseSpy = vi.spyOn(postcss, 'parse');
    expect(inlineDesignCascade(edited).get('c-5-3')).toEqual({
      ...cascaded.get('c-5-3'),
      opacity: '0.5',
    });
    expect(reparseSpy).not.toHaveBeenCalled();
  });
});
