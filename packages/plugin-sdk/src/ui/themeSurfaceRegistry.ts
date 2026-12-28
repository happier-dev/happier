/** Stable CSS addresses; entries are published together with their owning emission. */
/** Direct editable token, actual inputs to a computed paint, or paint without editable inputs. */
export type ThemeSurfacePaintSource =
  | Readonly<{ kind: 'token'; ref: string }>
  | Readonly<{ kind: 'derived'; from: readonly [string, ...string[]] }>
  | Readonly<{ kind: 'fixed' }>;

export type ThemeSurfacePaintRole = Readonly<{
  facet: 'background' | 'foreground' | 'border';
  source: ThemeSurfacePaintSource;
}>;

type Part = Readonly<{ kind: 'view' | 'text'; platform?: 'web'; states?: readonly string[] }>;
const view = { kind: 'view' } as const;
const defaultView = { ...view, states: ['default'] } as const;
const text = { kind: 'text' } as const;
const webView = { kind: 'view', platform: 'web' } as const;
const webText = { kind: 'text', platform: 'web' } as const;

export const THEME_SURFACE_REGISTRY = {
  sidebar: { labelKey: 'themeSurfaceLabels.sidebar', parts: { root: view, header: view, row: view, footer: view, section: webView }, states: ['default'] },
  navigation: { labelKey: 'themeSurfaceLabels.navigation', parts: { root: webView, destinations: webView }, states: ['default'] },
  'app-content': { labelKey: 'themeSurfaceLabels.appContent', parts: { root: webView }, states: ['default'] },
  'main-pane': { labelKey: 'themeSurfaceLabels.mainPane', parts: { root: webView }, states: ['default'] },
  'detail-pane': { labelKey: 'themeSurfaceLabels.detailPane', parts: { root: webView }, states: ['default'] },
  'side-pane': { labelKey: 'themeSurfaceLabels.sidePane', parts: { root: webView }, states: ['default'] },
  'page-header': { labelKey: 'themeSurfaceLabels.pageHeader', parts: { root: webView, 'title-row': webView }, states: ['default'] },
  'settings-page': { labelKey: 'themeSurfaceLabels.settingsPage', parts: { root: webView }, states: ['default'] },
  'settings-section': { labelKey: 'themeSurfaceLabels.settingsSection', parts: { root: webView }, states: ['default'] },
  'settings-row': { labelKey: 'themeSurfaceLabels.settingsRow', parts: { root: webView }, states: ['default', 'disabled', 'selected'] },
  'file-tree': { labelKey: 'themeSurfaceLabels.fileTree', parts: { root: webView }, states: ['default'] },
  'file-editor': { labelKey: 'themeSurfaceLabels.fileEditor', parts: { root: webView }, states: ['default'] },
  terminal: { labelKey: 'themeSurfaceLabels.terminal', parts: { root: webView, toolbar: webView, output: webView }, states: ['default'] },
  store: { labelKey: 'themeSurfaceLabels.store', parts: { root: webView }, states: ['default'] },
  'theme-library': { labelKey: 'themeSurfaceLabels.themeLibrary', parts: { root: webView }, states: ['default'] },
  toast: { labelKey: 'themeSurfaceLabels.toast', parts: { root: webView, stack: webView }, states: ['default'] },
  'session-row': { labelKey: 'themeSurfaceLabels.sessionRow', parts: { root: view, title: text, meta: text, status: text }, states: ['default', 'selected'] },
  'user-bubble': { labelKey: 'themeSurfaceLabels.userBubble', parts: { root: view, text }, states: ['default'] },
  'assistant-text': { labelKey: 'themeSurfaceLabels.assistantText', parts: { root: view, paragraph: webText, heading: webText, link: webText, quote: webText, list: webText }, states: ['default'] },
  'code-block': { labelKey: 'themeSurfaceLabels.codeBlock', parts: { root: view, header: view, body: view }, states: ['default'] },
  'tool-row': { labelKey: 'themeSurfaceLabels.toolRow', parts: { root: view, icon: view, title: text, detail: text }, states: ['default'] },
  composer: { labelKey: 'themeSurfaceLabels.composer', parts: { root: view, input: view, toolbar: view, send: view }, states: ['default', 'disabled'] },
  'chat-header': { labelKey: 'themeSurfaceLabels.chatHeader', parts: { root: view, title: text, facts: view }, states: ['default'] },
  'tab-bar': { labelKey: 'themeSurfaceLabels.tabBar', parts: { root: defaultView, tab: view, label: text, icon: view }, states: ['default', 'disabled', 'selected'] },
  button: { labelKey: 'themeSurfaceLabels.button', parts: { root: view, label: text, icon: view }, states: ['default', 'disabled', 'selected'] },
  'model-picker': { labelKey: 'themeSurfaceLabels.modelPicker', parts: { root: view, provider: text, row: view, effort: view }, states: ['default', 'selected', 'disabled'] },
  'project-picker': { labelKey: 'themeSurfaceLabels.projectPicker', parts: { root: view, row: view, label: text }, states: ['default', 'selected', 'disabled'] },
  menu: { labelKey: 'themeSurfaceLabels.menu', parts: { root: defaultView, row: view, separator: defaultView }, states: ['default', 'disabled', 'selected', 'checked', 'expanded'] },
  input: { labelKey: 'themeSurfaceLabels.input', parts: { root: view, text: text }, states: ['default', 'disabled'] },
  dialog: { labelKey: 'themeSurfaceLabels.dialog', parts: { root: view, header: view, body: view, footer: view }, states: ['default'] },
  switch: { labelKey: 'themeSurfaceLabels.switch', parts: { root: view, track: view, thumb: view }, states: ['default', 'disabled', 'checked'] },
  tooltip: { labelKey: 'themeSurfaceLabels.tooltip', parts: { root: view, text: text }, states: ['default'] },
  'inline-code': { labelKey: 'themeSurfaceLabels.inlineCode', parts: { root: text, text: text }, states: ['default'] },
} as const satisfies Record<string, Readonly<{ labelKey: string; parts: Readonly<Record<string, Part>>; states: readonly string[] }>>;

export type SurfaceId = keyof typeof THEME_SURFACE_REGISTRY;
export type SurfacePart<S extends SurfaceId> = keyof typeof THEME_SURFACE_REGISTRY[S]['parts'] & string;
export type ThemeSurfaceState<S extends SurfaceId> = typeof THEME_SURFACE_REGISTRY[S]['states'][number];
export type SurfaceAddress = { [S in SurfaceId]: Readonly<{ surface: S; part: SurfacePart<S>; state?: ThemeSurfaceState<S> }> }[SurfaceId];
export type ThemeSurfacePaintDescriptor = Readonly<{
  address: SurfaceAddress;
  selector: string;
  label: string;
  paintRoles: readonly ThemeSurfacePaintRole[];
}>;
export type ThemeSurfaceReference = Readonly<{
  id: SurfaceId;
  labelKey: typeof THEME_SURFACE_REGISTRY[SurfaceId]['labelKey'];
  parts: readonly string[];
  states: readonly string[];
}>;

/** The guide and surface reference project the same emitted address authority. */
export function getThemeSurfaceReference(): readonly ThemeSurfaceReference[] {
  return (Object.keys(THEME_SURFACE_REGISTRY) as SurfaceId[]).map(id => ({
    id,
    labelKey: THEME_SURFACE_REGISTRY[id].labelKey,
    parts: Object.keys(THEME_SURFACE_REGISTRY[id].parts),
    states: THEME_SURFACE_REGISTRY[id].states,
  }));
}

export function themeSurfaceDataSet<S extends SurfaceId>(surface: S, part: SurfacePart<S>, state: ThemeSurfaceState<S>) {
  return { surface, part, state } as const;
}

function getThemeSurfacePartStates(surface: SurfaceId, part: string): readonly string[] | undefined {
  const entry = THEME_SURFACE_REGISTRY[surface];
  const parts: Readonly<Record<string, Part>> = entry.parts;
  if (!Object.prototype.hasOwnProperty.call(parts, part)) return undefined;
  return parts[part]!.states ?? entry.states;
}

export function isThemeSurfaceAddress(surface: string, part = 'root', state = 'default'): boolean {
  return Object.prototype.hasOwnProperty.call(THEME_SURFACE_REGISTRY, surface)
    && getThemeSurfacePartStates(surface as SurfaceId, part)?.includes(state) === true;
}

/** Actual paint refs come from the host's resolved token/part metadata, never guessed from pixels. */
export function getThemeSurfacePaintMap(
  resolvePaint: (address: SurfaceAddress) => Readonly<{ label: string; paintRoles: readonly ThemeSurfacePaintRole[] }>,
): readonly ThemeSurfacePaintDescriptor[] {
  return (Object.keys(THEME_SURFACE_REGISTRY) as SurfaceId[]).flatMap((surface) =>
    Object.keys(THEME_SURFACE_REGISTRY[surface].parts).flatMap((part) => {
      const selector = `[data-surface="${surface}"][data-part="${part}"]`;
      const address = { surface, part } as SurfaceAddress;
      return [
        { address, selector, ...resolvePaint(address) },
        ...getThemeSurfacePartStates(surface, part)!.filter((state) => state !== 'default').map((state) => {
          const stateAddress = { surface, part, state } as SurfaceAddress;
          return { address: stateAddress, selector: `${selector}[data-state="${state}"]`, ...resolvePaint(stateAddress) };
        }),
      ];
    }),
  );
}
