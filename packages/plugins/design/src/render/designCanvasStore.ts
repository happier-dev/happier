/**
 * The canvas's live state, kept outside React (plan `design.gesture.drag`: 0 React commits per pointer move).
 *
 * Gestures write here on every pointer event; DOM binders paint from here (the world transform, the selection box,
 * the live X/Y/W/H readout) without a render. React components read only what changes per decision (tool,
 * selection) or per row (hover), through key-scoped subscriptions, so a pointer move costs no commit and a hover
 * change re-renders the two rows whose state flipped.
 */

export type DesignCanvasTool =
  | 'select'
  | 'hand'
  | 'frame'
  | 'text'
  | 'draw'
  | 'comment'
  | 'mix';
export type DesignCamera = Readonly<{ x: number; y: number; zoom: number }>;
/** A layer's box in design pixels (the frame's own coordinate space), live while it is dragged or resized. */
export type DesignLiveGeometry = Readonly<{
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}>;
/** A rectangle in viewport pixels. */
export type DesignViewportRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type DesignSnapGuide = Readonly<{ axis: 'x' | 'y'; at: number; from: number; to: number }>;

type Channel =
  | 'camera'
  | 'tool'
  | 'selection'
  | 'geometry'
  | 'marquee'
  | 'guides'
  | 'hover';

/** The canvas zoom range: 10%–800%. */
export const DESIGN_ZOOM_MIN = 0.1;
export const DESIGN_ZOOM_MAX = 8;
/** One press of a zoom button: a quarter in, or back out by the same ratio. */
export const DESIGN_ZOOM_STEP = 1.25;

export function clampDesignZoom(zoom: number): number {
  return Math.min(DESIGN_ZOOM_MAX, Math.max(DESIGN_ZOOM_MIN, zoom));
}

/** How every zoom readout writes the camera's zoom. */
export function designZoomText(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

export type DesignCanvasStore = Readonly<{
  camera: () => DesignCamera;
  setCamera: (camera: DesignCamera) => void;
  panBy: (dx: number, dy: number) => void;
  /** Zoom by `factor` about a viewport point, keeping the design point under it in place. */
  zoomAt: (x: number, y: number, factor: number) => void;
  tool: () => DesignCanvasTool;
  setTool: (tool: DesignCanvasTool) => void;
  selection: () => readonly string[];
  setSelection: (layerIds: readonly string[]) => void;
  geometry: () => DesignLiveGeometry | null;
  setGeometry: (geometry: DesignLiveGeometry | null) => void;
  marquee: () => DesignViewportRect | null;
  setMarquee: (rect: DesignViewportRect | null) => void;
  guides: () => readonly DesignSnapGuide[];
  setGuides: (guides: readonly DesignSnapGuide[]) => void;
  hover: () => string | null;
  setHover: (layerId: string | null) => void;
  subscribe: (channel: Channel, listener: () => void) => () => void;
  /** Notified only when this layer's hovered state flips. */
  subscribeHover: (layerId: string, listener: () => void) => () => void;
}>;

function sameGeometry(a: DesignLiveGeometry | null, b: DesignLiveGeometry | null): boolean {
  return a === b || (a !== null && b !== null
    && a.layerId === b.layerId && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function sameViewportRect(a: DesignViewportRect | null, b: DesignViewportRect | null): boolean {
  return a === b || (a !== null && b !== null
    && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function sameGuides(a: readonly DesignSnapGuide[], b: readonly DesignSnapGuide[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.axis !== right.axis || left.at !== right.at || left.from !== right.from || left.to !== right.to) {
      return false;
    }
  }
  return true;
}

export function createDesignCanvasStore(
  initial: Readonly<{ camera?: DesignCamera; tool?: DesignCanvasTool }> = {},
): DesignCanvasStore {
  let camera: DesignCamera = initial.camera ?? { x: 0, y: 0, zoom: 1 };
  let tool: DesignCanvasTool = initial.tool ?? 'select';
  let selection: readonly string[] = [];
  let geometry: DesignLiveGeometry | null = null;
  let marquee: DesignViewportRect | null = null;
  let guides: readonly DesignSnapGuide[] = [];
  let hover: string | null = null;
  const listeners = new Map<Channel, Set<() => void>>();
  const hoverListeners = new Map<string, Set<() => void>>();

  const emit = (channel: Channel) => {
    for (const listener of listeners.get(channel) ?? []) listener();
  };
  const store: DesignCanvasStore = {
    camera: () => camera,
    setCamera(next) {
      const zoom = clampDesignZoom(next.zoom);
      if (next.x === camera.x && next.y === camera.y && zoom === camera.zoom)
        return;
      camera = { x: next.x, y: next.y, zoom };
      emit('camera');
    },
    panBy(dx, dy) {
      store.setCamera({
        x: camera.x + dx,
        y: camera.y + dy,
        zoom: camera.zoom,
      });
    },
    zoomAt(x, y, factor) {
      const zoom = clampDesignZoom(camera.zoom * factor);
      const scale = zoom / camera.zoom;
      store.setCamera({
        x: x - (x - camera.x) * scale,
        y: y - (y - camera.y) * scale,
        zoom,
      });
    },
    tool: () => tool,
    setTool(next) {
      if (next === tool) return;
      tool = next;
      emit('tool');
    },
    selection: () => selection,
    setSelection(next) {
      if (
        next.length === selection.length &&
        next.every((id, index) => id === selection[index])
      )
        return;
      selection = [...next];
      emit('selection');
    },
    geometry: () => geometry,
    setGeometry(next) {
      if (sameGeometry(next, geometry)) return;
      geometry = next;
      emit('geometry');
    },
    marquee: () => marquee,
    setMarquee(next) {
      if (sameViewportRect(next, marquee)) return;
      marquee = next;
      emit('marquee');
    },
    guides: () => guides,
    setGuides(next) {
      if (sameGuides(guides, next)) return;
      guides = next;
      emit('guides');
    },
    hover: () => hover,
    setHover(next) {
      if (next === hover) return;
      const before = hover;
      hover = next;
      for (const id of [before, next]) {
        if (id === null) continue;
        for (const listener of hoverListeners.get(id) ?? []) listener();
      }
      emit('hover');
    },
    subscribe(channel, listener) {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    subscribeHover(layerId, listener) {
      let set = hoverListeners.get(layerId);
      if (!set) hoverListeners.set(layerId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) hoverListeners.delete(layerId);
      };
    },
  };
  return store;
}

/** Paint the camera onto the world element (and its `--z`, for counter-scaled frame labels). */
export function bindWorldTransform(
  world: HTMLElement,
  store: DesignCanvasStore,
): () => void {
  let lastZoom: number | undefined;
  const paint = () => {
    const { x, y, zoom } = store.camera();
    world.style.transform = `translate3d(${x}px, ${y}px, 0px) scale(${zoom})`;
    if (zoom !== lastZoom) {
      lastZoom = zoom;
      world.style.setProperty('--z', String(zoom));
    }
  };
  paint();
  return store.subscribe('camera', paint);
}

/** Paint the live geometry as `X … Y … W … H …` into a text element (the size readout under a selection). */
export function bindLiveGeometryText(
  element: HTMLElement,
  store: DesignCanvasStore,
): () => void {
  let lastText: string | undefined;
  const paint = () => {
    const geometry = store.geometry();
    const text = geometry
      ? `X ${Math.round(geometry.x)}  Y ${Math.round(geometry.y)}  W ${Math.round(geometry.width)}  H ${Math.round(geometry.height)}`
      : '';
    if (text === lastText) return;
    lastText = text;
    element.textContent = text;
  };
  paint();
  return store.subscribe('geometry', paint);
}
