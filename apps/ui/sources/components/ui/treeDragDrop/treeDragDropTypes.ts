export type WindowBounds = Readonly<{
    x: number;
    y: number;
    width: number;
    height: number;
}>;

export type WindowPointer = Readonly<{
    x: number;
    y: number;
}>;

export type TreeContainerScope = Readonly<{
    id: string;
    parentId: string | null;
    depth: number;
}>;

export type TreeContainerDropZoneRole =
    | 'container-body'
    | 'sibling-before'
    | 'sibling-after'
    | 'root-before-first'
    | 'root-after-last'
    | 'root-empty';

export type TreeContainerDropZone = Readonly<{
    containerId: string;
    rootId: string;
    parentId: string | null;
    depth: number;
    bounds: WindowBounds;
    role: TreeContainerDropZoneRole;
    targetId?: string;
}>;

export type TreeRowKind = 'container' | 'leaf';

export type TreeRow = Readonly<{
    id: string;
    parentId: string | null;
    containerId: string;
    depth: number;
    kind: TreeRowKind;
    bounds: WindowBounds;
}>;

export type TreeDragSource = Readonly<{
    id: string;
    kind: TreeRowKind;
    excludedDescendantIds: ReadonlySet<string>;
    /** Farthest descendant depth relative to the carried row. */
    branchHeight?: number;
}>;

export type TreeDropRules = Readonly<{
    canNestInto: (source: TreeDragSource, targetId: string) => boolean;
    canReorderAround: (source: TreeDragSource, target: TreeRow, parentId: string | null) => boolean;
    canMoveToRoot?: (source: TreeDragSource, dropZone: TreeContainerDropZone) => boolean;
    /**
     * Lets a leaf row take the source as a child through a domain relationship that is not
     * structural containment (a Session put under a lead Session). An adopted leaf gets the wide
     * nest band and resolves `nest-into` on itself; `maxDepth` and `canNestInto` govern structural
     * containers only, so this rule owns every limit of the relationship it grants.
     */
    canAdoptLeaf?: (source: TreeDragSource, target: TreeRow) => boolean;
    /**
     * The most of a container row's top and bottom that stays a reorder edge, where a container can draw more
     * than its own heading (an empty folder's hint): the extra height is room to drop inside, not a wider edge.
     */
    containerEdgeBandMaxPx?: number;
    maxDepth?: number;
}>;

export type BlockedReason =
    | 'same-position'
    | 'descendant-cycle'
    | 'workspace-scope-mismatch'
    | 'leaf-cannot-be-parent'
    | 'max-depth-exceeded'
    | 'no-target';

export type TreeInstruction =
    | Readonly<{ kind: 'reorder-before'; targetId: string; containerId: string; parentId: string | null; depth: number }>
    | Readonly<{ kind: 'reorder-after'; targetId: string; containerId: string; parentId: string | null; depth: number }>
    | Readonly<{ kind: 'nest-into'; targetId: string; containerId: string; parentId: string; depth: number }>
    | Readonly<{ kind: 'move-to-root'; containerId: string; rootId: string; depth: number }>
    | Readonly<{ kind: 'blocked'; reason: BlockedReason; hintTargetId?: string }>
    | Readonly<{ kind: 'idle' }>;

export type TreeInstructionVisual =
    | Readonly<{ kind: 'line'; targetId: string; edge: 'top' | 'bottom'; depth: number; dropZoneRole?: TreeContainerDropZoneRole }>
    | Readonly<{ kind: 'outline'; targetId: string }>
    | Readonly<{ kind: 'none' }>;

export type TreeDropResult = Readonly<{
    instruction: TreeInstruction;
    visual: TreeInstructionVisual;
}>;

export type ResolveTreeInstructionParams = Readonly<{
    rows: ReadonlyArray<TreeRow>;
    dropZones: ReadonlyArray<TreeContainerDropZone>;
    source: TreeDragSource;
    pointer: WindowPointer | null;
    rules: TreeDropRules;
}>;
