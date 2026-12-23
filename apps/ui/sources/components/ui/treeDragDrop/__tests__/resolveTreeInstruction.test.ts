import { describe, expect, it } from 'vitest';

import { resolveTreeInstruction } from '../resolveTreeInstruction';

const rowBounds = (y: number) => ({ x: 0, y, width: 320, height: 30 });

const baseRows = [
    {
        id: 'folder:a',
        parentId: null,
        containerId: 'workspace:alpha',
        depth: 0,
        kind: 'container',
        bounds: rowBounds(20),
    },
    {
        id: 'session:a1',
        parentId: 'folder:a',
        containerId: 'folder:a',
        depth: 1,
        kind: 'leaf',
        bounds: { x: 24, y: 60, width: 296, height: 30 },
    },
    {
        id: 'folder:b',
        parentId: null,
        containerId: 'workspace:alpha',
        depth: 0,
        kind: 'container',
        bounds: rowBounds(100),
    },
    {
        id: 'session:root',
        parentId: null,
        containerId: 'workspace:alpha',
        depth: 0,
        kind: 'leaf',
        bounds: rowBounds(140),
    },
] as const;

const baseDropZones = [
    {
        containerId: 'workspace:alpha',
        rootId: 'workspace:alpha',
        parentId: null,
        depth: 0,
        bounds: { x: 0, y: 0, width: 320, height: 20 },
        role: 'root-before-first',
    },
    {
        containerId: 'workspace:alpha',
        rootId: 'workspace:alpha',
        parentId: null,
        depth: 0,
        bounds: { x: 0, y: 180, width: 320, height: 30 },
        role: 'root-after-last',
    },
    {
        containerId: 'folder:empty',
        rootId: 'workspace:alpha',
        parentId: 'folder:empty',
        depth: 1,
        bounds: { x: 24, y: 220, width: 296, height: 34 },
        role: 'container-body',
    },
] as const;

const allowRules = {
    canNestInto: () => true,
    canReorderAround: () => true,
};

function source(overrides: Partial<{ id: string; kind: 'container' | 'leaf'; excludedDescendantIds: ReadonlySet<string> }> = {}) {
    return {
        id: overrides.id ?? 'session:a1',
        kind: overrides.kind ?? 'leaf',
        excludedDescendantIds: overrides.excludedDescendantIds ?? new Set(['session:a1']),
    };
}

describe('resolveTreeInstruction', () => {
    it('resolves a top-third row hit as reorder-before with matching line visual depth', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 103 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-before',
                targetId: 'folder:b',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'folder:b',
                edge: 'top',
                depth: 0,
            },
        });
    });

    it('resolves a bottom-third row hit as reorder-after with matching line visual depth', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'folder:a', kind: 'container', excludedDescendantIds: new Set(['folder:a', 'session:a1']) }),
            pointer: { x: 12, y: 165 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-after',
                targetId: 'session:root',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'session:root',
                edge: 'bottom',
                depth: 0,
            },
        });
    });

    it('resolves a middle-third container hit as nest-into with outline visual', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 115 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'nest-into',
                targetId: 'folder:b',
                containerId: 'folder:b',
                parentId: 'folder:b',
                depth: 1,
            },
            visual: {
                kind: 'outline',
                targetId: 'folder:b',
            },
        });
    });

    it('blocks same-position row hits before choosing an edge operation', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'folder:b', kind: 'container', excludedDescendantIds: new Set(['folder:b']) }),
            pointer: { x: 12, y: 103 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'same-position',
                hintTargetId: 'folder:b',
            },
            visual: { kind: 'none' },
        });
    });

    it('resolves row targets when the dragged source row is not visible', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'session:hidden', kind: 'leaf', excludedDescendantIds: new Set(['session:hidden']) }),
            pointer: { x: 12, y: 103 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-before',
                targetId: 'folder:b',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'folder:b',
                edge: 'top',
                depth: 0,
            },
        });
    });

    it('prioritizes concrete row hits over overlapping drop zones', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: [
                ...baseDropZones,
                {
                    containerId: 'folder:overlap',
                    rootId: 'workspace:alpha',
                    parentId: 'folder:overlap',
                    depth: 3,
                    bounds: { x: 0, y: 95, width: 320, height: 40 },
                    role: 'container-body',
                },
            ],
            source: source(),
            pointer: { x: 12, y: 103 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-before',
                targetId: 'folder:b',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'folder:b',
                edge: 'top',
                depth: 0,
            },
        });
    });

    it('resolves explicit root drop zones without inventing row fallbacks', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 8 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'move-to-root',
                containerId: 'workspace:alpha',
                rootId: 'workspace:alpha',
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'workspace:alpha',
                edge: 'top',
                depth: 0,
                dropZoneRole: 'root-before-first',
            },
        });

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 188 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'move-to-root',
                containerId: 'workspace:alpha',
                rootId: 'workspace:alpha',
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'workspace:alpha',
                edge: 'bottom',
                depth: 0,
                dropZoneRole: 'root-after-last',
            },
        });
    });

    it('resolves sibling boundary drop zones as reorder operations', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: [
                {
                    containerId: 'workspace:alpha',
                    rootId: 'workspace:alpha',
                    parentId: null,
                    depth: 0,
                    bounds: { x: 0, y: 90, width: 320, height: 10 },
                    role: 'sibling-before',
                    targetId: 'folder:b',
                },
            ],
            source: source(),
            pointer: { x: 12, y: 95 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-before',
                targetId: 'folder:b',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'folder:b',
                edge: 'top',
                depth: 0,
            },
        });
    });

    it('resolves a root-empty drop zone as scoped root movement', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: [
                {
                    containerId: 'focused-folder:alpha',
                    rootId: 'folder:focused',
                    parentId: 'folder:focused',
                    depth: 2,
                    bounds: { x: 24, y: 260, width: 296, height: 48 },
                    role: 'root-empty',
                },
            ],
            source: source(),
            pointer: { x: 30, y: 280 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'move-to-root',
                containerId: 'focused-folder:alpha',
                rootId: 'folder:focused',
                depth: 2,
            },
            visual: {
                kind: 'outline',
                targetId: 'focused-folder:alpha',
            },
        });
    });

    it('resolves an empty container body drop zone as nest-into', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 32, y: 238 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'nest-into',
                targetId: 'folder:empty',
                containerId: 'folder:empty',
                parentId: 'folder:empty',
                depth: 1,
            },
            visual: {
                kind: 'outline',
                targetId: 'folder:empty',
            },
        });
    });

    it('blocks dropping a container into its descendant subtree', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'folder:a', kind: 'container', excludedDescendantIds: new Set(['folder:a', 'session:a1']) }),
            pointer: { x: 36, y: 75 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'descendant-cycle',
                hintTargetId: 'session:a1',
            },
            visual: { kind: 'none' },
        });
    });

    it('blocks a middle hit on a leaf row before domain rules run', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'folder:b', kind: 'container', excludedDescendantIds: new Set(['folder:b']) }),
            pointer: { x: 36, y: 75 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'leaf-cannot-be-parent',
                hintTargetId: 'session:a1',
            },
            visual: { kind: 'none' },
        });
    });

    it('blocks max-depth violations for container body zones', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 32, y: 238 },
            rules: {
                ...allowRules,
                maxDepth: 0,
            },
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'max-depth-exceeded',
                hintTargetId: 'folder:empty',
            },
            visual: { kind: 'none' },
        });
    });

    it('blocks max-depth violations for row nesting', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 115 },
            rules: {
                ...allowRules,
                maxDepth: 0,
            },
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'max-depth-exceeded',
                hintTargetId: 'folder:b',
            },
            visual: { kind: 'none' },
        });
    });

    it('blocks max-depth violations for row reordering', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source({ id: 'session:root', excludedDescendantIds: new Set(['session:root']) }),
            pointer: { x: 36, y: 63 },
            rules: {
                ...allowRules,
                maxDepth: 0,
            },
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'max-depth-exceeded',
                hintTargetId: 'session:a1',
            },
            visual: { kind: 'none' },
        });
    });

    it('blocks workspace-scope mismatches reported by domain rules', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 103 },
            rules: {
                canNestInto: () => false,
                canReorderAround: () => false,
            },
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'workspace-scope-mismatch',
                hintTargetId: 'folder:b',
            },
            visual: { kind: 'none' },
        });
    });

    it.each([
        ['its top edge', { x: 12, y: 101 }],
        ['its middle', { x: 12, y: 115 }],
        ['its bottom edge', { x: 12, y: 129 }],
        ['the gap before it', { x: 12, y: 96 }],
    ])('takes a source a container cannot order around it across its whole row: %s', async (_place, pointer) => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: [...baseDropZones, {
                containerId: 'workspace:alpha', rootId: 'workspace:alpha', parentId: null, depth: 0,
                bounds: { x: 0, y: 90, width: 320, height: 10 }, role: 'sibling-before', targetId: 'folder:b',
            }],
            source: source(),
            pointer,
            rules: { canNestInto: () => true, canReorderAround: () => false },
        })).toEqual({
            instruction: { kind: 'nest-into', targetId: 'folder:b', containerId: 'folder:b', parentId: 'folder:b', depth: 1 },
            visual: { kind: 'outline', targetId: 'folder:b' },
        });
    });

    it('blocks root-zone scope mismatches reported by domain rules', async () => {
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 8 },
            rules: {
                ...allowRules,
                canMoveToRoot: () => false,
            },
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'workspace-scope-mismatch',
                hintTargetId: 'workspace:alpha',
            },
            visual: { kind: 'none' },
        });
    });

    it('uses the bottom edge at the exact two-thirds threshold for leaf rows', async () => {
        // Leaf rows keep strict thirds: session:root is at y=140 h=30, so the
        // bottom band starts at the exact two-thirds boundary y=160.
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 160 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-after',
                targetId: 'session:root',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'session:root',
                edge: 'bottom',
                depth: 0,
            },
        });
    });

    it('widens the nest band for container rows so near-edge hits still nest', async () => {
        // folder:b is a container at y=100 h=30. Under strict thirds the nest
        // band would be [110, 120); the widened container band is the centered
        // half [107.5, 122.5), so hits just inside the old reorder edges now
        // nest into the folder instead of reordering around it.
        const nestNearTop = resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 108 },
            rules: allowRules,
        });
        expect(nestNearTop).toEqual({
            instruction: {
                kind: 'nest-into',
                targetId: 'folder:b',
                containerId: 'folder:b',
                parentId: 'folder:b',
                depth: 1,
            },
            visual: { kind: 'outline', targetId: 'folder:b' },
        });

        const nestNearBottom = resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 122 },
            rules: allowRules,
        });
        expect(nestNearBottom).toEqual({
            instruction: {
                kind: 'nest-into',
                targetId: 'folder:b',
                containerId: 'folder:b',
                parentId: 'folder:b',
                depth: 1,
            },
            visual: { kind: 'outline', targetId: 'folder:b' },
        });
    });

    it('keeps the widened band off leaf rows so their near-edge hits still reorder', async () => {
        // session:root is a leaf at y=140 h=30. A pointer at y=148 sits in the
        // top third [140, 150): leaves do NOT get the widened nest band (their
        // middle is a no-op), so this stays a reorder-before instead of falling
        // into a "blocked: leaf-cannot-be-parent" dead zone.
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 12, y: 148 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'reorder-before',
                targetId: 'session:root',
                containerId: 'workspace:alpha',
                parentId: null,
                depth: 0,
            },
            visual: {
                kind: 'line',
                targetId: 'session:root',
                edge: 'top',
                depth: 0,
            },
        });
    });

    it('lets a domain rule adopt a leaf row, with the wide middle band and no folder depth limit', async () => {
        // session:root is a leaf at y=140 h=30. A rule that lets this leaf take the source as a
        // child (a Session put under another Session) turns its middle band into a nest, and the
        // folder depth ceiling does not apply to that relationship.
        const adopt = (y: number) => resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 36, y },
            rules: {
                ...allowRules,
                maxDepth: 0,
                canNestInto: () => false,
                canAdoptLeaf: (_source, target) => target.id === 'session:root',
            },
        });
        expect(adopt(148)).toEqual({
            instruction: {
                kind: 'nest-into',
                targetId: 'session:root',
                containerId: 'session:root',
                parentId: 'session:root',
                depth: 1,
            },
            visual: { kind: 'outline', targetId: 'session:root' },
        });
        expect(adopt(142).instruction.kind).toBe('reorder-before');
        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 36, y: 155 },
            rules: { ...allowRules, canAdoptLeaf: () => false },
        }).instruction).toEqual({ kind: 'blocked', reason: 'leaf-cannot-be-parent', hintTargetId: 'session:root' });
    });

    it('returns no-target when the pointer is outside rows and explicit drop zones', async () => {
        expect(resolveTreeInstruction).toEqual(expect.any(Function));

        expect(resolveTreeInstruction({
            rows: baseRows,
            dropZones: baseDropZones,
            source: source(),
            pointer: { x: 999, y: 999 },
            rules: allowRules,
        })).toEqual({
            instruction: {
                kind: 'blocked',
                reason: 'no-target',
            },
            visual: { kind: 'none' },
        });
    });

    it('keeps a tall container’s reorder edge no wider than the domain’s, and nests from there', () => {
        const at = (y: number, rules: Partial<Parameters<typeof resolveTreeInstruction>[0]['rules']> = {}) => resolveTreeInstruction({
            rows: [{ ...baseRows[0], bounds: { x: 0, y: 0, width: 320, height: 80 } }],
            dropZones: [], source: source({ id: 'folder:b', kind: 'container', excludedDescendantIds: new Set(['folder:b']) }),
            pointer: { x: 40, y }, rules: { ...allowRules, ...rules },
        }).instruction.kind;
        expect(at(15)).toBe('reorder-before');
        expect([9, 15, 69, 71].map(y => at(y, { containerEdgeBandMaxPx: 10 })))
            .toEqual(['reorder-before', 'nest-into', 'nest-into', 'reorder-after']);
        // A row whose quarter is already narrower keeps its quarter.
        expect(at(19, { containerEdgeBandMaxPx: 30 })).toBe('reorder-before');
        expect(at(21, { containerEdgeBandMaxPx: 30 })).toBe('nest-into');
        // A row the source can only order around has no inside to keep free: each half is an edge.
        expect([9, 39, 41, 71].map(y => at(y, { containerEdgeBandMaxPx: 10, canNestInto: () => false })))
            .toEqual(['reorder-before', 'reorder-before', 'reorder-after', 'reorder-after']);
    });
});
