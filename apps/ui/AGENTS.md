# Happier UI Instructions

Package-specific instructions for `apps/ui`. These supplement the root constitution and override broader guidance where more specific.

## Product design and experience

- Read `../../DESIGN.md` in full before creating or changing user-facing UI, UX, copy, motion, onboarding, responsive composition, accessibility behavior, or meaningful loading/empty/error/recovery states when the work can materially affect the experience, and before a substantive design review. Purely mechanical changes and small non-material experience edits do not need the full document unless a design decision arises. It is the canonical definition of Happier as a **Warm and Fluid Companion** and of the experience quality expected across mobile, web, and desktop.
- Load `.agents/skills/happier-ui-craft` before designing, building, or reviewing a surface. It holds the working method and taste rules (hierarchy, anatomy, control choice, copy, stability, side-by-side validation) that apply `DESIGN.md`.
- The design doctrine does not authorize unrelated redesigns or scope expansion. Inspect and reuse canonical components, tokens, motion primitives, copy patterns, and state/navigation owners before adding or changing a pattern.
- External design and landing-page skills are optional accelerators, never doctrine; `DESIGN.md`, these instructions and canonical code win. Routing: `.agents/skills/happier-ui-craft/references/external-skills.md`.
- React/React Native tool skills (`vercel-*`, `react-devtools`, `argent-react-native-*`) are optional accelerators too; Happier's owners and measured evidence override them. Routing: the same reference.

## Commands and validation

Use pnpm and the package scripts:

- `pnpm run start` — Expo development server.
- `pnpm run ios` / `pnpm run android` / `pnpm run web` — platform targets.
- `pnpm run test` — Vitest tests.
- `pnpm run tauri:dev` / `pnpm run tauri:build:*` — desktop flows.

Follow [Testing and landing](../../docs/testing.md) for focused checks and landed typecheck results.

Typecheck partitions are derived by `scripts/deriveTypecheckProjects.mjs`; change that producer, never hand-register files ([testing](../../docs/testing.md)).

## Structure and ownership

- Expo Router routes live in `sources/app/**` and remain thin screen entrypoints; extract non-trivial UI/logic into domain-owned components, hooks, sync modules, or utilities.
- Keep `components/`, `hooks/`, `utils/`, and `sync/` roots thin and prefer real domain subfolders.
- Preserve `@/...` aliases and update every import/export during moves; do not leave compatibility wrappers by default.
- Buckets are lowercase; feature folders may follow the established camelCase convention. Avoid `_folders` outside Expo Router and `__tests__` conventions.
- Session UI belongs under `components/sessions/**`, not a competing singular folder.
- Do not hand-roll home-directory handling. Absolute expansion: `sources/utils/path/pathUtils.ts#resolveAbsolutePath`. Display: `sources/utils/sessions/formatPathRelativeToHome.ts`. Path equality rules: `../cli/AGENTS.md` "Paths".
- Shared packages that the web App bundles must not import Node modules; a `node:crypto` import in `packages/cli-common` once broke the web bundle.

## Sync boundaries

- `sources/sync/sync.ts` is the public sync orchestrator/wiring entrypoint.
- `sync/api/**` owns request/response adapters and protocol mapping.
- `sync/runtime/**` owns small cross-cutting runtime helpers.
- `sync/encryption/**` owns encryption/decryption/sealing/share-key helpers.
- `sync/engine/**` owns effectful orchestration.
- `sync/store/**` owns state domains, selectors, normalization, and persistence-facing state.
- `sync/domains/**` owns domain behavior and must not depend on `sync/store/**`.
- `sync/ops/**` owns orchestration-facing operations.
- Bundled plugin-UI artifacts and the source web/Expo inventory: change the generator (`scripts/generateBundledPluginUiArtifacts.mjs`) or declaration, never the output ([plugin platform](../../docs/plugin-platform.md), after the UI publisher).

## Agent and Provider composition

- Agent UI contributions belong in `packages/plugins/<agentId>/src/ui/**` and project through generated host composition in `sources/agents/catalog/**` and `sources/agents/registry/**`.
- Do not recreate the retired `sources/agents/providers/**` host tree.
- Model Provider UI composition belongs in `sources/providers/**` and consumes first-class Provider contracts from protocol/plugin contributions.
- Generic screens, components, and sync code must not branch on Agent or Provider ids when a typed contribution, catalog hook, registry result, or provider-binding adapter can own the variation.

Details: [Agent catalog](../../docs/agents-catalog.md), [Providers](../../docs/providers.md), and [plugin platform/SDK ownership](../../docs/plugin-platform.md).

## Theme, typography, and i18n

- Use Unistyles theme tokens; do not hardcode colors or raw hex/rgb values.
- A bounded art-directed experience may define a named, theme-aware palette in one domain-owned token module when global semantic theme roles are genuinely insufficient. Feature components consume those named tokens rather than scattering raw values; document the boundary and light/dark/accessibility behavior, and do not turn it into a competing global design system.
- Icons use themed colors, tints, and backgrounds.
- Use app `Text`/`TextInput` primitives so in-app font scaling works. Text takes a type role from `HAPPIER_TYPE_SCALE` (`variant` + `emphasis`, or `Typography.variant(role, emphasis)` in a style); never write a font size, line height or tracking at a call site. Transcript, Markdown, terminal and code keep their domain scales.
- Spacing uses `theme.space` steps and the layout roles in `HAPPIER_PAGE_METRICS`; pages get their column and gutters from `PageFrame`. A missing value is a change to that owner, not a local number.
- All user-visible strings, accessibility labels, and placeholders use `t(...)` and are added to every locale under `sources/text/translations/`.
- Inspect existing translation keys first and reuse common keys when appropriate.

## UI primitives and interaction

- Never use React Native `Alert`; use `@/modal`.
- Use the app `Popover` + `FloatingOverlay` systems for menus, tooltips, and context menus.
- Preserve existing modal/popover portal behavior and canonical web-dialog entrypoints.
- Apply layout width constraints from `@/components/layout` to full-screen scroll/content containers.
- Keep existing-object settings lists separate from creation/attachment actions.
- Worktrees remain usable without first creating a workspace.

## Configuration surfaces

Doctrine: `../../DESIGN.md` → "Configuration surfaces". Shared ownership: [Collection presentation](../../docs/collection-presentation.md) and [surface states](../../docs/surface-states.md). Binding implementation:

- **Page:** a full configuration/detail page is an `ItemList` (page presentation by default) that starts with a
  `PageHeader` (settings routes: `SettingsPageHeader`, titled from `settingsRouteRegistry`).
  `ItemGroup` and `Item` below it take the page anatomy automatically; menus and popovers reset to
  the grouped look in `FloatingOverlay`. Do not hand-build section headers, row dividers, sheets or
  dropdown triggers.
- **Shape first:** these page, section and row rules are the configuration shape. Before building
  any page, decide its information hierarchy and the content kind of each region (configure, browse
  and act, monitor, read, create, navigate) by `.agents/skills/happier-ui-craft` → "Information design
  comes before components". Records go in a `Collection`, health in status and history, an entity in
  a header with facts. A non-settings page made only of `ItemGroup`s of `Item`s is the wrong shape.
- **Sections:** use `ItemGroup` `title` + `description` (+ `action`), not `footer`, on configuration pages.
- **Rows:** on configuration pages, `Item` with one right-side control. Set `accessoryLayout="adaptive"` for segmented
  controls and field selects, and `"stacked"` for visual pickers and text areas. Preference rows pass
  no `icon`; identity marks (agent, provider, service, machine, avatar) stay.
- **Visual pickers:** `SelectionTiles variant="visual"` with `preview` elements that render the real
  component at static props (no subscriptions, no RPCs).
- **Collections:** `ListDetailLayout` (rail + detail, push when narrow) for deep entities;
  `ExpandableItem` rows for shallow ones. Selection comes from the route.
- **Machine context:** `MachineAdministrationTargetSelector presentation="chip"` in the page header
  actions. Keep it rendered through loading and error states.
- **Search:** declare every rendered setting in the page's `defineSettingsPage` module, register it in
  `settingsPageDeclarations.ts`, and render rows through `SettingRow`/`SettingAnchor` so the label and
  anchor come from the declaration.

## Performance and continuity

- Preserve last-known-good UI during refresh; do not flash empty/loading states for hydrated lists, transcripts, detail panels, or cached snapshots. This covers derived facts too: while an owner resolves or revalidates, consumers keep the last settled value (a Machine label, an availability or credential state, a hydrated Session) and treat `resolving` as its own state, never as a `null`, `unavailable` or `loading` that flips back to the same value.
- Status UI must be truthful. Spinners, progress states, disabled actions, activity labels, and completion indicators derive from the canonical lifecycle owner and stop or transition on success, failure, cancellation, disconnect, and recovery. Do not maintain a second UI-only interpretation of whether work is active. A retry that ends the way the last attempt ended publishes nothing new: an already-unreachable target stays presented as unreachable across its retry attempts instead of cycling through loading and error.
- Do not use indefinite JavaScript-, layout-, or continuously repainting decorative animations. Long-running status motion must be compositor/worklet-safe where applicable, pause while hidden, backgrounded, or offscreen, honor reduced motion, and be measured when its frame, CPU, GPU, or battery cost can be material. One-shot layout transitions (pane or column open/close, docked width, drawers, drag previews) also stay off the JS thread: move them with transform, opacity or clip on the compositor (Web Animations on web, Reanimated shared values or worklets on native) and change layout once, at the start or end. Never interpolate `width`/`height`/`left` with a non-native driver or a per-frame React state or store write. Web example: `animateWebPaneColumn` in `components/ui/panels/MultiPaneHost.tsx`.
- Preserve referential stability for unchanged rows, items, maps, and arrays; patch the smallest affected state. Reconcile incoming state — a server echo, a refetch, a settings sync — against the current value and reuse the previous reference for structurally equal parts; replacing a container wholesale re-renders every consumer of every field it holds even when nothing changed. Reconcile through the one structural-sharing owner, `sync/domains/state/structuralSharing.ts` (`retainIfEqual`, `retainShallow`, `retainDeep`, `retainKeyedRows`); do not add a local deep-equal. Reuse is per field and per entry, not all-or-nothing: when one fact changes, every other fact, map entry, and array keeps its previous identity. A builder that returns the previous object only when everything is equal and otherwise rebuilds everything re-keys every consumer on each partial change. Zustand no-op updaters return the previous state itself: an empty partial still creates a root state and notifies subscribers. Exercise notification suppression with the real store, since a merge-only test harness cannot prove that contract.
- A clock is not a fact. Equality checks, cache and memo keys, change or observation tokens, and published derived state exclude timestamps, cursors, revisions stamped on every read, presence ticks, and attempt counters unless that exact value is what the consumer renders. One included clock makes every consumer of the whole structure change on every tick (live examples: machine `activeAt` in a header cache key, an Account-wide cursor stamped into each plugin's availability observation, a refresh clock publishing an Account change).
- Avoid rebuilding expensive derived state unless structural inputs changed, and build variant-specific props, options, and derived data inside the branch that consumes them; a builder that runs on every render and is then discarded by the other variant is pure waste.
- Always-mounted navigation chrome, badges, tabs, and closed popovers consume only their canonical stable summary projection (for example a count, attention bit, or lifecycle state). Mount detailed record subscriptions, joins, sorting, labels, row models, and action callbacks inside the module-scope leaf that is actually open, focused, or otherwise data-active; hiding its rendered output is insufficient while its hooks remain mounted. The summary and detail paths must delegate classification to the same domain owner so deferring detail work does not create a second policy. Prove both sides: unrelated updates retain the closed summary identity without mounting detail work, while opening or focusing the surface produces current details and preserves continuity when it closes or blurs.
- Retained surfaces (kept-mounted tabs, parked panes, mirror scenes, hidden editors) do no live work while not presented: gate their subscriptions, timers, layout reads and list prop updates on the presentation owner, and never hard-code `presented: true`. A hidden `display: none` surface reads 0×0 through direct DOM measurement (the shared RNW layout path keeps the last size), so lists and measurement loops hold their last presented inputs instead of re-laying out. Hiding a mounted list with `display: none` is not a saving until measured: it can mount the whole inventory. Prove N data changes while hidden → 0 renders of the hidden subtree, and current data when presented again. Owners: `useLayoutPresentationActive` (`components/ui/presentation/PluginSurfaceFocusEligibility`), `RetainedPanelSurface` with `suspendWhenHidden`, and `usePresentedValue` (the same module) for every Legend host's props and other last-presented values. A retained route body derives route-owned facts from their owner across retargets. Never seed those facts into local state only on mount.
- Unopened composer controls and pickers do not issue machine RPCs, decrypt records, or build detail projections. Expose one descriptor-level intent/open signal and route every visible-chip, keyboard/focus, hover, and collapsed-overflow entry point through it; the same detail owner may then preserve last-known state and refresh while demanded. Do not add a second load path for overflow or a mount-time fallback for devices without hover.
- Keep subscriptions/selectors as narrow as the ownership model permits and verify render scope/counts when a change can fan out. Passing a whole store object or snapshot down into child hooks or components re-couples everything the selector just narrowed — pass the fields, or subscribe in the leaf that uses them. Do not apply blanket `memo`, `useMemo`, `useCallback`, or caches without a demonstrated benefit and correct invalidation. Returning the same selected result can prevent a render while still recomputing on every store notification; measure computation as well as renders, and reuse unchanged projected inputs through the existing owner with its freshness and lifecycle invalidation. A hook that subscribes to a whole collection or record (all Machines, all Sessions, a whole Machine or Profile record, a draft list, route or navigation state, a whole pane scope) to read one entry, label, count, boolean or id is the recurring defect: select that fact through the owner's selector so the reader renders only when its value changes. Review check: a whole-collection or whole-record hook whose result the component only `.find`s, `.some`s, counts, indexes or reads one field from. Owners: `useMachineListForServerSelection`, `useActiveMachineFacts`, `useServerScopedMachineLabel`, `useMachineField` and the `useServerScopedMachine(…, select)` overload (`sync/store/hooks.ts`); `useCurrentRouteParamsSelector` and `useWorkspaceFocusedRouteSelector` for route facts (expo `usePathname`/`useGlobalSearchParams` are lint-restricted); `useAppPaneScope(scopeId, selector)` for pane facts.
- A virtualized list that keeps `renderItem` stable through refs must project every global non-item input that changes row behavior through its existing `extraData` owner. Parent props and updated callbacks do not by themselves update mounted or recycled cells. Keep high-frequency row-local state in a row-local subscription owner instead of using `extraData` to invalidate every mounted row. For active/inactive surfaces, prove the transition reaches the mounted row boundary and removes row-local subscriptions; checking only the list wrapper is insufficient.
- Put high-frequency state — composer text, scroll offset, pointer position, elapsed time — in an external store subscribed by the leaf that renders it. Held in `useState` inside a screen-level hook or model, it re-runs every hook and every consumer of that model on each keystroke or frame.
- A value that will land in a dependency array must be identity-stable at the caller; an inline arrow, object, or array literal passed down re-triggers every effect, memo, and subscription it reaches. A value read only after commit belongs in a ref, not in the dependency array. The same holds for context `value`s, list `data`/`extraData`/`renderItem` and memoized child props. Usual sources: `?? []`/`?? {}`/`|| []` fallbacks (use a frozen module-scope empty constant), inline object or arrow props, objects rebuilt from equal parts, and a roving or selected key folded into a list-wide `extraData` signature (give it a per-row subscription instead). Review check: search the changed hunks for `?? [`, `?? {`, `value={{` and inline arrows passed to memoized children. Keep handlers stable with `useEventCallback` (`hooks/ui/useEventCallback.ts`).
- Mount effects do not write persisted or synced state. A write on mount round-trips through the server echo and buys a second render wave on every mount; persist on real user intent instead.
- Collect ids and call the batched owner once; a request issued per row, per item, or per effect run is an N+1 even when each call is cheap, and it is the batching owner's contract that must change, not the call site's loop. Any read-then-await-then-write path needs in-flight sharing so concurrent runs collapse onto one request instead of racing and each writing back a snapshot taken before the others landed.
- Internal queue and admission bounds must protect a named measured resource or external/platform contract. Do not reject ordinary concurrent bulk work merely because an implementation-owned queue reaches an arbitrary multiple of its batch size, and never turn queue pressure into a bulk native-to-JavaScript fallback that moves CPU work onto the UI runtime. Serialize or coalesce at the canonical owner, preserve cancellation, and keep any required timeout observable.
- Memory investigations: follow `.agents/skills/happier-performance/references/measurement.md` → "Memory investigations".
- For transcript/session-list work, validate scroll anchoring, pagination, viewport restoration, virtualization, and large-session responsiveness.
- A list, menu, picker, settings page, inbox, tab strip or canvas whose item count scales with user data renders through the existing virtualized-list owner, or near-viewport windowing for canvases and grouped pages. Never map a data-sized array into mounted rows or opt a picker out of virtualization. Prove rows or cards mounted per open stay bounded by the viewport at a census-sized fixture. Owners: `VirtualizedList` (`components/ui/lists/virtualized`) and `useMeasuredNearViewport` (`components/widgets/nearViewport.ts`).
- Treat the native first transcript viewport as bounded presentation work: reuse the existing native prepend/page-size owner when a smaller first page fills the viewport, while keeping catch-up and repair paging at their correctness-owned size. Do not create a second page-size policy in the screen or list.
- A changing component *type* remounts its whole subtree, discarding state, measurements, scroll position, and animations. So never pick between two types on state or a prop — vary the subscription, props, or callback inside one component instead. The same defect fires unconditionally when a component is *declared* in a render body or a `useMemo`, since every recompute mints a new type and re-fires its effects; with a periodically-changing dependency such as a clock tick, it remounts on a timer. Hoist components to module scope and pass what they closed over as props. Returning an element or a render callback from a memo is fine; returning a new component type is not. Native wrapper and scroll-view accessory topology counts too: conditionally adding or removing `RefreshControl` can change child position or wrapper type and remount retained rows. Keep the native element topology stable, gate its work and handlers through props, and verify focus cycles preserve row mounts and scroll position.
- Performance work must preserve accessibility, responsive layout, i18n, and platform behavior, with measured validation when feasible.

## Testing and live validation

- Prefer `@/dev/testkit` and helpers under `sources/dev/testkit/**`.
- Do not create inline mock families for boundaries already owned by the testkit, including `expo-router`, `@/text`, `@/modal`, `react-native`, `react-native-unistyles`, and storage.
- Exercise real UI/domain logic below those boundaries and assert observable behavior rather than copy, raw styles, implementation details, or incidental calls.
- Render and inspect incremental visual changes.
- Use `.agents/skills/happier-testing` for browser/device live gates (including device-QA bundle pinning) and known memory-heavy suite guidance.
