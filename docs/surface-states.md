# Surface state composition

Use one state composition for a page, pane, details area or compact list line. A surface explains what is happening and offers the next useful action; retained data stays visible while its owner refreshes it.

This page describes **0.3 development source**, not completed platform or live-fidelity certification.

## Inline flow prerequisites

`HappierInlineStateRow` is exported by `@happier-dev/plugin-ui` and its
`/presentation` entry. It presents a title, a secondary subtitle, an optional
small primary or secondary action, and an optional text action continuing the
subtitle. A leading mark is opt-in. The containing list owns borders and insets;
inside a choice row's detail the state starts on that row's text edge without
another card. Callers supply localized words and bind the existing Actions;
the row acquires no data or lifecycle state. `/dev/flow-parts` shows both forms.

## Startup storage recovery

Browser record storage owns IndexedDB connection failures and drops a failed open
from its connection cache. When startup cannot open the store for saved drafts,
the recovery screen asks desktop users to quit Happier completely and reopen it.
Browser users can reload the page. Startup preserves the stored drafts and waits
for a successful open before mounting draft editors. On macOS, a full quit
and reopen gives WebKit a fresh storage context.

## Managed Project recovery (0.3 development)

Files and Git use the admitted workspace's typed `managed_power_required`
outcome to offer **Start**. The existing managed power Action submits the start
intent. Observed running allows the panes' shared recovery path to read again.
Controller **Offline** comes from Machine presence and keeps the last successful
content visible when available. **Reconnecting** represents pending recovery
work after reachability returns. The Files tree and Git consume the shared
workspace recovery facts as the replacement watch and reads settle.

A dropped holder ends its watch. The next admitted demand can open a new holder
channel and refresh from the guest. Recovery follows current presence,
controller readiness, power observations, and watch delivery through the
[workspace source](cli-architecture.md#workspace-source-03-development).

## Retained workspace destinations (0.3 development)

A destination moved into a desktop window keeps its source layout entry while that
entry and body are hidden by presentation placement. The recipient uses the real
Session surface, its ordinary loading/error/offline states and existing draft
repository. It reports ready before native reveal. A failed hidden presentation
returns ownership to the source; it does not leave a second writable composer.
Pane and file tabs use their scoped persisted state on move and Return; their
parent and siblings remain mounted at the source. Unpersisted authoring forms
use the existing departure decision before moving. A dirty persisted file moves
without saving, while an explicit tab Close still uses its normal save/discard
decision.

See [destination windows](app-shell-panes.md#destination-windows-03-development) for the
lifecycle and current validation limits.

A full secondary window uses the whole existing shell and its retained layout,
including a blank Home target. It can change Home independently from main.
Missing saved credentials use the ordinary Connect surface; local loading,
offline, dirty-page and Action-settlement states remain owned by that realm.
Closing it checks its own editors; Quit preserves its restore record.
New Window opens on the invoking shell's Home. Empty full shells remain
discoverable through the existing workspace list; activation by window id
preserves selection. An addressed tab Close retains the shell, while the opaque
current-UI Close window command requests its normal native Close and guard.

The Account's `workspace:tabs:v1` record shares intentional open-tab membership,
order, pins and split membership. The keyed device `workspaceLayoutsState` owner retains
window/device layout, active tab/group, MRU, maximize and destination presentation.
It stores each layout in parts (a small head with focus and active tabs, a frame with
membership, order and splits, and one entry per tab with its MRU rank), so a tab switch
writes only the head and the activated tab's entry, not the whole layout.
Receiving a shared record is not a navigation command: an already-open tab keeps
its destination target and instance, including an unsaved editor. A newly arriving
singleton cannot replace an existing local instance merely because the peer used
another tab ID. Remote additions remain discoverable without changing local focus.
The existing tab-sync owner maps that retained local instance to its canonical
shared ID for membership, pin, Close, order and split-pair edits. Its destination
contents and mounted identity remain local; this correspondence is not persisted.

If a peer closes a currently visible tab, the local workspace keeps that instance
in its pane; it does not reopen the tab in the shared record or write a layout in
response. Local navigation reconsiders the already observed shared record and
removes it once the pane leaves it, including visible unfocused split panes.
Background removals still follow shared membership. Explicit local navigation,
Close and pin/reorder edits remain owned by the existing workspace navigation and
intent/CAS owners. No extra handoff document or seed replay store is involved.

The workspace provider observes the browser's existing history-change signal;
an external URL commit does not wait for an unrelated Account publication to
admit its destination. Expo route entries consult the same owner's route
admission for their own pathname before lending an editable body to Expo, even
when that scene renders ahead of the browser-history mirror. Retained hosts
continue to own the document after admission.

A cold Session's Home qualification dispatches through the deepest mounted Expo
navigator. A parsed child state without a navigator key is not a dispatch target:
replacing its `index` at the parent would select Home and lose the Session path.
The installed Expo routing patch preserves that distinction while lazy layouts
hydrate; mounted child navigators still receive their own navigation actions.

## Core and shared owners

The app consumes [`SurfaceStateCard`](../apps/ui/sources/components/ui/surfaces/SurfaceStateCard.tsx) through `@/components/ui/surfaces`. It admits empty, loading, success, error, warning, unavailable and denied states, with translated title/reason, a primary action, optional quiet secondary action, note/help, present-tense live information and diagnostic details.

[`SurfaceStateSizeProvider`](../apps/ui/sources/components/ui/surfaces/surfaceStateSize.tsx) sets `pane`, `details`, `page` or `phone` once at the container, or `line` for a narrow column whose states are one line under their header (the widget frame sets `line` in the Companion and other columns and `pane` on Home and Boards). `useSurfaceStateSize` still reports only the sized steps, so a line column hands plugin surfaces no size. A card's explicit size wins; outside a provider the existing unsized composition remains. `size="line"` is the compact in-list composition. Shared size/type/line metrics come from [`presentation/state/InfoState.tsx`](../packages/plugin-ui/src/presentation/state/InfoState.tsx); change that owner rather than hand-sizing a consumer.

The composition itself (which parts appear, their reading order, action layout, the compact line's inline recovery, where the live region sits and when a diagnostic becomes a disclosure) has one owner: [`HappierSurfaceState`](../packages/plugin-ui/src/presentation/state/SurfaceState.tsx). `SurfaceStateCard` is core's adapter over it: it binds core typography, `RoundButton`, glyphs and the `EmptyState` tile, and keeps the content-replacement report, the iOS announcer, the "Still waiting" clock and translations private. A diagnostic disclosure stays outside the live region, so expanding Details announces nothing new. Both card and line compositions retain the caller's sanitized `diagnosticDetail` alongside `diagnosticCode` inside that collapsed disclosure. Its toggle is the one in-place disclosure control, [`HappierDisclosureToggle`](../packages/plugin-ui/src/presentation/collection/DisclosureToggle.tsx): a caret on the shared `HappierDisclosureTurn` rule and a quiet meta label in one button that owns the name and expanded state. Adapters bind its compact caret (`renderDetailsCaret`; plugin `State` uses `HappierDisclosureCaret`, which resolves the host's caret via `renderDisclosureCaret({ expanded, density })`) and the `details` text role. The optional `renderDetailsToggle` binding receives that toggle's existing intent and presentation props while the shared composition retains the open state. Core uses it to expose the same Details command to visible controls and agents in the mounted current context. Core's failed-Service "Review output" (`ServiceOutputDisclosure`) uses the same toggle, so the two read as one control.

**The kit, one owner per state** (lab `.happier/design-lab/empty-states`, concept `es-kit`):

- **Loading, shape unknown:** `SurfaceStateCard kind="loading"` (`PaneLoadingFallback` binds it), plugin `LoadingState`. A ring over its words as one quiet body line; `HappierSurfaceState` passes `quietTitle` to the tile, because a wait is not an event and never takes a heading's weight.
- **Loading, shape known:** `SkeletonRows` / `ItemLoadStateRows`, plugin `LoadingState rows`, over `HappierSkeletonRows`. A domain placeholder (a chart, code lines) composes `HappierSkeletonBlock`; nothing draws its own pulse.
- **Loading, a lazy destination:** `DestinationBodyLoading` is the one Suspense fallback for every lazy destination, beside a column too. It draws `PageLoadingRows` with `PageHeaderPlaceholder`: the header's room and rows in the page's column, never a page spinner, with no knowledge of the destination. A page's own first read reuses `PageLoadingRows`, so the rows hold across the hand-off (the Run page).
- **Empty:** `EmptyState` with a `scene`. `layout="page"` under a page header, `layout="centered"` in a detail with no header, `layout="line"` among rows. An empty state's art is a scene, never a live surface.
- **Out of reach:** `HomeReachabilityGate`, the one owner of "this Home does not answer". `variant="pane"` replaces a surface with `HomeUnreachablePane`: the Home's name (else its host, never its address or "This Home"), Retry, and Use another Home, which opens Account & Homes as a sheet (`presentHomesChooserSheet`). The cold account restore and a `?server=` link to an unsaved Home that does not answer draw the same page; an unsaved Home's body says to check the address instead of promising its machines and sessions back; the link's "Use another Home" drops the link first, then offers the chooser when signed in elsewhere or the signed-out welcome otherwise; `variant="line"` is the one offline line, drawn by `SurfaceFreshnessLine`, and a page keeps it mounted with no children above content that waits on the Home (Usage, Home). A read that failed for the same cause defers to it (`useActiveHomeUnavailable`, `useFailureExplainedByUnreachableHome`). Plugins use `FreshnessLine icon="unavailable"`.

Plugins use the public Plugin UI state components. Public `SurfaceState` is the plugin adapter over the same composition, and `LoadingState` and `ErrorState` (with `onRetry`) render through it; both adapters also consume the shared state frame, compact line and diagnostic disclosure renderers in `InfoState.tsx`; placement and disclosure are not consumer-owned copies. App-specific `SurfaceStateCard` is a host composition, not permission to import app internals into a plugin or claim all its props exist on each public component. Exact public props are package-owned. Public `ErrorState` distinguishes error, unavailable and denied states and supports compact lines. Static failure states stay silent by default; a caller can explicitly request an announcement for a lifecycle transition, without announcing the diagnostic disclosure again. While the host has one sentence about a part that cannot run now, a failure state says that sentence as one line. A page that already names the same cause, such as the Database Workbench naming its offline Machine, passes `namesHostCause` to `SurfaceState`: it claims the host's sentence so nothing repeats it, and keeps its own words and size with the host's recovery action.

On Home and Boards, a whole-body empty or unavailable state uses a Daybreak scene, including in a grouped half-width card. Host bodies declare replacement with `SurfaceStateCard.replacesContent`; public centered plugin states report it through the same frame context. Native `WidgetFrame` empty bodies declare it automatically. The frame uses compact body room for grouped half-width states through the group layout owner's projection. Supplemental notices use line composition alongside usable content. The narrow Companion keeps its line treatment.

A widget and its setup preview use the same read states. Pending reads show a loading body. A settled centered empty body consumes a host prerequisite when one exists. The Machine prerequisite keeps the shared Add a machine recovery. The state's recovery occupies the widget's action slot when offered. Successful content can still carry a supplemental status line.

### Empty-state scenes

In 0.3 development source, the state's mark slot can draw a Daybreak scene (widgets plan A5 and its library extension) instead of a glyph. [`presentation/state/scenes.ts`](../packages/plugin-ui/src/presentation/state/scenes.ts) is the one scene registry. A scene is data, `{ horizon, moment, planet, planetAt, props[], sky[], accent }`, composed from named parts:

- 11 horizons;
- 7 moments, which place and light the planet;
- 7 planet states;
- 51 single-stroke props, each placed with `x`, `ground`, `scale` and `flip`;
- 6 sky marks.

The registry enforces the composition rules per size: 3, 2 and 1 props and 2, 1 and 0 sky marks at page, pane and thumb, with detail dropped at thumb, and one accent. The 37 built-in scenes (`HAPPIER_SCENE_IDS`) are compositions of these parts. Plugins compose theirs through the same public API (`defineHappierScene`, `defineHappierSceneProp`). `resolveHappierSceneArtSize` decides which states draw a scene: centred or page states with room. Line and inline states keep their glyph. A failure (`error` or `unavailable`) that fills a sized surface (page, pane, details or phone step) draws the shared failure scene defined in the registry (the ridge at dusk with the planet `failed`) unless its caller names a scene; an unsized, line or inline failure is local and keeps its glyph. A failed line draws the failure glyph (`warning-circle`) in rose and a warning line draws the warning triangle in amber; denied, unavailable and empty lines stay muted. Core `SurfaceStateCard` lines and plugin `ErrorState`/`SurfaceState` lines take that tint from one owner, `resolveHappierStateLineGlyphTone` (plugin-ui `InfoState.tsx`); the words stay in secondary ink. Page routes that loaded nothing declare the page step through `usePageSurfaceStateSize` (`page`, or `phone` on a phone).

`planetAt` uses the same 160 × 64 scene coordinates for `x`, `y` and radius `r`, with `rise` placing the planet above the ground when `y` is omitted. Its optional `style: 'airy' | 'balanced' | 'rich'`, `fullness` and `digits` choices are rendered by SceneArt through PlanetCanvas's Brand scene core, including explicit `false` and `0`. The canvas covers the scene so the digit field can extend beyond the limb, while the scene retains its ground clipping and one-shot rise. Omitting all look fields preserves the existing mark calibration; both paths use the same host canvas.

Core's `EmptyState` and `SurfaceStateCard` take `scene`. The public plugin `EmptyState` takes it too and draws through the presentation host's `renderScene`. Both reach the same host renderer, [`SceneArt`](../apps/ui/sources/components/ui/surfaces/SceneArt.tsx). It owns:

- the line ink and widths, from theme tokens;
- the accent and the "needs you" beacon, in the attention amber;
- the Brand planet through `PlanetCanvas` (the scene core for authored looks; `createPlanetDots` with the calibrated lattice, halo, warmth and out-of-reach ink for default marks);
- the one-shot rise of a `rising` planet, which stays still under reduced motion or when the surface is inactive.

Callers choose a scene; they do not draw their own empty-state illustrations.

"Needs you" uses one amber everywhere: Brand's `PLANET_ATTENTION_HEX` feeds the app theme's `state.attention`, the status cell (`createPlanetStatusCell`) and scene beacons. Rose is for failure only.

Notices above retained content share [`HappierBanner`](../packages/plugin-ui/src/presentation/content/Foundation.tsx): the app's `AttentionBanner` binds its theme, actions and diagnostic disclosure, and the public `Banner` binds plugin text and glyphs. The shared renderer owns the tint, outline and responsive action placement. Whole-surface states continue to use the state-card composition. Its `strip` presentation is the compact band across the top of a pane or reading surface (the walkthrough's failure, partial-review, refinement Undo and ended-conversation bands): freshness-line measures, ink hairlines in every tone, a title that leads only when a description finishes the sentence, quiet word actions before the one button, and actions that wrap beneath the words and end at the trailing edge on a narrow pane. Domain owners such as `ScmDiffSummaryFailureNotice` keep their typed classification and copy and draw through `AttentionBanner presentation="strip"`; there is no separate notice family.

Public `Status` and its shared
[`HappierStatus`](../packages/plugin-ui/src/presentation/status/Status.tsx) own
labelled status rows. The default notice is a polite status region; the explicit
`presentation="inline"` variant is one truncating metadata line without live
announcements. Triage cells consume that variant while retaining their domain
state classification and the row's complete accessible description.

Public `RowStatusLine` and shared `HappierRowStatusLine` own compact status
metadata under a row title in 0.3 development source. Agent and Computer Use
rows bind their existing host primitives to that shared composition. Quiet
states show words; warning/failure states add a coloured dot and words. Busy
work may show its spinner alongside the trouble indicator and one inline
recovery link. A finite run's row leads the line with its command (`lead`, mono,
shortened first so the outcome stays whole) and passes `marked`, because its run
glyph already shows the state; Project Scripts rows use this, and the run output
page's larger status line takes its trouble inks from the same owner
(`rowStatusToneColors`). Domain state, copy and operation lifecycle remain caller-owned.
This compact variant preserves its truncation and independent action rather
than becoming an announcing notice.

Permission requests in Session chat and Triage share
[`HappierApprovalPromptChrome`](../packages/plugin-ui/src/presentation/interaction/ApprovalPromptChrome.tsx).
The host adapter and public `ApprovalPrompt` bind their themes; callers retain
preview facts, answer controls, admission and decision lifecycle. A bounded card
keeps its first measured fact visible. Custom facts without a reported first row
keep a scroll window up to the platform's interactive target height, capped by
the facts' actual content height. Presentation does not acquire permission
authority.

Status labels share `HappierBadge`: core's `StatusPill` and public Plugin UI `Badge` read the theme's `state.<status>.textForeground` role for words and counts, including plain and outlined labels. Inline status words and Work status words use the same text roles. Markers and icons retain `state.<status>.foreground` and its 3:1 non-text contrast guidance; text roles retain 4.5:1 guidance. The active state also has an independent text role for selected labels and counts. The public theme snapshot projects text roles as optional `statusText`, so older snapshots and explicit single-hue Work themes keep their existing colour. Default light/dark text is AA on the tinted status surfaces. Appearance profiles remain unclamped: an existing foreground override also supplies the text ink unless the profile explicitly overrides the text role, and explicit component foregrounds remain exact. These roles describe unreleased 0.3 source.

Native composer spans and chip labels also receive text ink. The native theme carrier keeps `warning`/`success` as marker ink for iOS dotted underlines and supplies separate `warningText`/`successText` for Android text spans and warning chip labels. A removed or unavailable Android chip receives separate warning glyph ink, so changing its readable label does not recolour its marker; older payloads keep the existing warning fallback. Native review citation labels carry text ink separately from their severity marks.

Progress and capacity bars share `HappierProgress` in the same presentation module. The app's `MeterBar` supplies the domain's fill and colours; a capacity meter stays silent while named progress reports its value. Numbered setup and checklist markers share [`HappierStep`](../packages/plugin-ui/src/presentation/content/Step.tsx) and its marker renderer. Adapters retain their own step decisions, labels, actions and details.

## Surface material (development)

Public Plugin UI `Surface` and `Card` accept `materialRole="chrome" | "sidebar" | "content" | "card" | "floating"`;
`Surface` defaults to `content`, while `Card` defaults to `card`. They consume the existing shared
`HappierSurface` presentation owner.
The same-realm host renders native material through its incumbent glass owner. Unhosted native
surfaces retain their base color. Web background paint consumes the host's role opacity variables,
with an opaque default when that projection is absent; text and child controls do not inherit a
material opacity. Nested surfaces of the same role consume a separate nested coat projection to
avoid accumulating tint. Material presets, preferences, OS overrides and native availability stay
host-owned; the public role does not introduce another material policy or a wire capability.

The app's policy is [`glassMaterial.ts`](../apps/ui/sources/components/ui/glass/glassMaterial.ts),
with one Account-synced five-group table. Settings presents it as Window (`content`, the app over
the desktop), Title bar and rail (`chrome`), Sidebar (`sidebar`), Elements (`card`) and Menus and
dialogs (`floating`). A browser cannot show the desktop. The presets sit above one Glass/Solid
row per layer; blur strength stays global. The protocol's
[`glassPreferenceMutations.ts`](../packages/protocol/src/actions/settings/glassPreferenceMutations.ts)
owns preset coats, tolerant reads and deltas. Preset detection allows the independent Elements
Glass/Solid toggle; an authored Elements coat makes the table Custom. Preset switches
preserve its Glass/Solid choice. Tables without `card` derive it from their preset, using Auto for
Custom. Numeric Elements writes carry optional `authoredOpacity: true`, so even a value equal to a
default coat remains authored; the Glass/Solid toggle and enabled named presets replace that intent
with their default coat. Solid masks it without erasing it. The marker is part of the undeployed
0.3 table, not a new 0.2 scalar input.
Solid removes glass; Auto uses the W3 layered whole-app coats on a supported desktop and
floating surfaces on phone/browser; Everywhere uses one coat for chrome, sidebar and content. In 0.3 development,
Auto, Everywhere and Clear share Strong/2% floating material, independent of the surrounding
intensity choice. The Account setting `glassTintIntensity` is an integer 0–100 slider, default 12.
The single interpolation owner is `resolveGlassTintValues` in
[`glassTint.ts`](../packages/protocol/src/account/settings/glassTint.ts): anchors 0/50/100 retain the
former Subtle/Medium/Strong values. Elements coats are 1/25/45% (Clear: 1/15/30%); menus are 1/2/25%.
Every coat and compression value interpolates linearly between neighbouring anchors; default 20
gives Elements 10.6% (Clear 6.6%) and menus 1.4%. Stored obsolete strings read as 20; mutations reject
non-integers and values outside 0–100 without clamping. `readGlassTintedMaterials` consumes this mapping.
The stored per-group table never changes with the tint, so preset matching and
custom tables are unaffected; Solid groups stay solid and native renderers keep the stored (Medium)
coats. Web floating and Elements paint composes one coat over the 24px-blurred backdrop, owned by
`resolveGlassBackdropMap` (`glassMaterial.ts`). Before saturation and clipping its affine form is
out = (1 − α)·(s·X + t) + α·C: the tone is
`brightness(s)` (plus a neutral `invert/brightness` lift t only when the coat alone cannot reach the
target) and `saturate(1.05)`. Over the plain page the result is the surface's solid paint
(`edge.cardFill`, `edge.floatingFill` or an authored fill) at every tint, with C solved per channel so
the warm hue is kept. The solve includes saturation and filter clipping. When a saturated authored
fill cannot fit the named coat, it adjusts the effective web coat just enough to
reach every channel, removing the lift when that permits a thinner feasible coat. It still lands on
the authored fill; custom material tables remain exact. At the 0 anchor, glass never takes a neutral lift: when its 1% hair cannot
reach the paint, the coat thickens and the brightness is re-derived at that coat, so k stays exact.
The preferred compression k = (1 − α)·s comes from the same `glassTint.ts` anchors: dark 1 over an ordinary page for
Subtle and Medium (the page shows through); Subtle stays at 1 over a picture too (blur alone, no dim or wash:
inside luminance within ±5% of the blurred backdrop in light, moved only by the paint step in dark); over a picture
Medium .45 and Strong .35 (primary ink keeps 4.5:1 over the balloons' bright sky); Strong .7 over a page; light .43
(.3 Strong), hung from white, and every light k is at most 1 − α so the backdrop is never brightened.
At default 12, k is .863 in light (plain and picture), 1 in dark over a plain page and .868 in dark
over a picture. Neutral lift is allowed only when k < 1 − α; otherwise the coat carries the paint.
The fixed-point and dark wallpaper shell branches do not use
`contrast()`, because it lifts dark backdrops toward mid-grey; the light wallpaper shell still uses
it in its white-anchored tone. Secondary ink would measure about 1.7–1.9:1 over the brightest sky, so backed glass
strengthens it (below) rather than dimming the picture to a slab. Wallpaper chrome and sidebar planes keep
their heavy coat over a `brightness(.65)` tone in dark. Panels pass `floatingRole="panel"` to `GlassSurface`
(`ModalCardFrame` for dialogs and phone sheets; `FloatingOverlay role="panel"` for large anchored panels such as
Add widget, the widget flows, Workflow run inputs and Board settings; menus keep the default `menu` role and its
hair, owner 2026-10-16): the protocol tint anchors give panel coats .55/.7/.85 at 0/50/100
(default .586); a dark menu's coat is the page colour itself (owner 2026-12-03), while a dark panel keeps the solved
coat below (owner 2026-12-06). Under the default glass every light floating surface, menus included, takes the .85 coat
(`resolveGlassPanelCoatOpacity`; owner 2026-11-22, light glass veil), so its k is at most .15. Each coat is painted
as a fixed `color-mix` coat with k ≤ 1 − α and the coat solved so a plain page lands on
`edge.floatingFill`. The light translucent panel publishes the section tint and strong hairline
and lip for shared sheets within it. Page sections and table frames pick up those paints from
the containing material. Dark and solid panels keep the page sheet paint.
Faint ink: a translucent Elements or floating `GlassSurface` with a band,
wallpaper or live desktop behind it redefines `--colors-text-secondary` for its subtree as
`color-mix(in srgb, <text.primary> 70%, transparent)`, so every stylesheet consumer of secondary ink
follows; nothing is set on ordinary pages or unbacked glass. Components that read the theme colour in
JavaScript and inline it (for example `SectionActionButton`) do not follow the variable.
Native Liquid Glass adapts itself and
the existing blur fallback uses its dark/light tint. Clear also lowers the other groups' coats;
Auto remains the default. The shared Settings and Actions material binding writes the
same five-group table, without another persisted mode. Custom opacity runs from fully transparent to
solid without legibility floors or contrast overrides. Code, terminal, diff and message
backgrounds inherit the content material rather than introducing near-solid reading fills.
Elements cover in-flow cards, card-framed widgets, the composer, settings groups and sidebar list
groups. The stored/native Medium coats are 25% in Auto and Everywhere and 15% in Clear, with strong
blur at any intensity. Effective web coats follow the Tint table above (a 1% hair at default Subtle);
their coat colour is solved by the same fixed-point owner. Sidebar- and chrome-held Elements are
backed only by a glass plane over a wallpaper or the live desktop, and paint the page colour. The glass owner resolves Elements solid with exactly their original paint
when no atmosphere band or wallpaper is behind them and the effective content plane is opaque.
Glass therefore means glass where a backing can show through. Reduce Transparency and inactive
windows still force solid. Native Elements use translucent tint without mounting per-card BlurView
or Liquid Glass views; web uses the existing backdrop paint. A card inside a content plane has its
own material, while nested cards in the same group inherit the coat and finish without stacking.
Same-realm plugin surfaces delegate material paint to the host renderer; web surfaces consume its
material variables. The public theme does not serialize another glass table. Embedded composers
use the same Elements role under the root `GlassMaterialRuntime`; `embedStyleTheme` applies their
theme and finish through the existing theme runtime without introducing a material policy.
An atmosphere behind the working page is a runtime input, `atmosphereBehind: none | band | wallpaper`.
The glass paint owner clears inherited page backgrounds whenever a planet or picture is shown.
The shared main-area plane uses the reading coat described below over a picture. Background and glass are independent: Wallpaper
keeps its full-window layout under Solid, Auto on web, inactive windows, Custom and Reduce
Transparency. Functional surfaces retain the resolved material: title bar, sidebar, cards, widgets
and composer stay opaque under Solid and Reduce Transparency. The atmosphere layer supplies the
page colour outside its artwork. Cards, widgets and composer consume Elements from the glass owner;
atmosphere supplies the backing input without adding a separate material decision.
Wallpaper chrome and sidebar blur on inert sibling layers when their material allows it, using the same radius and tone
owners; their content ancestors never acquire a backdrop filter that cuts off nested popovers.
In unreleased 0.3 source, Show background on selects where the atmosphere appears.
Account settings and the startup theme read the same persisted active-Account settings before
transport activation. These display values do not activate the Account or acknowledge
a Settings version. A pending first picture read keeps the selected Picture with no
record, leaving the ordinary content material visible until pixels are ready;
only a settled absence takes the resolver's fallback.
Every main area uses the shell content owner's sibling reading coat when the shared picture is
shown: Sessions, Projects, Home, Inbox, Workflows, Discussions, Machines, Settings and plugin pages
share the existing content blur and 56% light / 66% dark opacity for named
translucent materials. Under Auto, a shown background backs that reading material on web and
without live desktop glass, just as Wallpaper backs the title bar, rail and sidebar. A Horizon
band backs content only; it does not change chrome. Custom opacity and blur, Solid,
inactive-window and Reduce Transparency resolution remain authoritative. Page and pane bodies
inherit this one coat; they add neither a reading coat nor an opaque fallback of their own.
On a cold Session arrival, unresolved Project membership or an unread override demands no picture
bytes. Accepted membership and the Project organization row (or a
complete census proving inheritance) select the background through the existing atmosphere owner;
Home's picture is not a placeholder for unknown membership. Shared Sessions use the viewer's
Home presentation without consuming the owner's private Project census.
Phone composers, including a selected workflow, also consume Elements; ordinary dialogs and
sheets use the floating owner through `ModalCardFrame`.
Native material changes replace only the background, preserving child input/scroll state.
Shared surfaces also retain their material host when their coat is removed. In unreleased
0.3 source, `HappierMaterialSurfaceRender` receives `noCoat: true` for a surface without a
material role. The host keeps its root, paint layer and providers mounted, paints no material,
and inherits its containing plane. Custom render adapters must forward that input to their
incumbent material owner instead of returning a different component. Widget frame changes
between card and plain therefore retain the body and header controls.
Containing material roles reach shared and core field, row and control paint through
`HappierMaterialRoleProvider`: opaque inner fills become theme ink over glass, while authored alpha
fills and effective solid surfaces retain their original paint. Solid-control paint (primary fills,
their contrasting labels and gradients, disabled primary fills, and selected segmented thumbs)
is exempt at the shared material colour resolver, on both core and plugin surfaces. Controls supply
the semantic paint role rather than classifying a fill by its colour value. Disabled glass surfaces publish the
solid paint decision too. Native adapters consume the same host resolver; unhosted native surfaces
do not invent a material policy.
Web floating motion uses the existing overlay motion owner to animate unblurred content, leaving
the material sibling still. An opacity fade on its ancestor would establish a CSS backdrop root;
the settled content keeps no retained transform. Plain, nonmaterial overlays keep their frame motion.
OS Reduce Transparency preserves the stored choice but resolves solid with a visible reason.
Desktop and Android expose the OS accessibility destination with an observable failure result;
an honest iOS settings destination remains unresolved in the current build lane. Browsers observe
the standard reduced-transparency media query where available. Native inactive windows also
flatten. The main-window owner reports successful
native backing before the web root clears its opaque canvas. Blur Off can retain transparent
backing. The 0.2 enable/intensity keys remain inputs; the old device-local backdrop switch is no
longer a second runtime decision.

Soft finish remains one theme ink in
[`raisedEdge.ts`](../apps/ui/sources/theme/raisedEdge.ts). Dark defaults derive its hue and saturation
from the card fill, raised to 80% HSL lightness at peak alpha 0.025. The finish is a fixed 32 px band
(`SurfaceFinishGradient.band`), drawn by `happierSurfaceGradientWebStyle` (background size/position) and
`HappierSurfaceGradientLayer` (a native strip): dark lights the top edge, light shades the bottom edge to its
0.024 ink, and the rest of the surface is flat whatever its height. Primary and secondary button finishes stay
full-height (buttons are short). Authored `effect.surfaceFinish` colour and alpha apply as set;
Flat adds no finish overlay and preserves the existing fill, border and edge.

Mounted web roots paint HTML, body and the app root through
[`useWebRootCanvasPresentation`](../apps/ui/sources/theme/useWebRootCanvasPresentation.ts),
which subscribes to the canonical theme. The main window supplies its existing
native-backing decision; embedded roots use a solid canvas, and desktop overlay
windows retain their own transparent presentation. Theme-profile changes do not
imperatively repaint those web canvases. Startup paint remains pre-mount, while
native root and system-background updates remain profile-runtime-owned.

## Loading indicators

In 0.3 development source, loading bars and the transcript first-paint shape share
`HappierSkeletonPulse` in [`Skeleton.tsx`](../packages/plugin-ui/src/presentation/feedback/Skeleton.tsx).
It uses the existing CSS skeleton pulse on web and the native animation driver elsewhere.
The transcript supplies active-view and reduced-motion facts; its geometry and readiness remain transcript-owned.

In 0.3 development source, Sync publishes `isDataReady` when the first Settings
and Profile bootstrap attempts settle. Settings still precedes the independent
Sessions inventory, whose hydration and metadata upgrades do not delay workspace
restoration. The workspace publishes its scoped Session route anchor before
restoration; after Settings applies the client encryption requirement, Sync starts
that Session's coalesced exact read while Profile can still be pending. The
inventory and peripheral acquisition yield until that read settles, including its
key opening, without delaying core readiness. List queries, visible-row hydration
and reachability/reconnect recovery share that same foreground phase, so none can
start competing inventory or draft recovery while the routed read is pending.
This phase does not wait for Profile or Account-wide draft readiness.
On the web Home destination, the visible roster and mounted Machine, Project,
and Authoring Memory consumers admit their own Account reads. Opening an authoring
action can request the same scoped memory used by mounted preference readers. The
Home layout reads its exact Artifact when displayed and reuses the held revision
while its observed header stays current. Saved Secret catalog materialization,
Action-owned Artifact reads, and Workflow Run list projections also join the
Sync-owned foreground phase before opening unrelated content.
Their existing scoped loaders keep ownership of freshness, cancellation
and retry; they do not create another startup queue. Foreground key admission
does not by itself guarantee that the routed body has rendered.
An exact-read failure preserves the
route's retry state and lets background acquisition continue. A failed core attempt exposes the existing sync-error
state immediately; the same queues continue recovery. Startup observes
`invalidateAndAwait`, without a queue-drain deadline. Machines, Artifacts, plugin
availability, purchases, pets and independent background lists do not delay this publication. Machine inventory
loading and settlement come from the per-Home `machineListStatusByServerId`, so
core readiness alone never means there are no Machines. The workspace can restore
retained tabs without waiting for the Account-wide draft collection or
pending-message recovery. The separate
`isSessionDraftsReady` fact belongs to the same Sync owner and describes the
Account collection. Editable hosts use `SessionDraftHydrationBoundary` to request
only their own addresses after the same runtime preparation and legacy migration;
they can take custody while unrelated draft pages continue in the background.
Workflow definition seeds need preparation but no Session draft read. New Session
hosts hydrate an explicit draft or remembered ordinary-entry draft before choosing
their identity. Exact reads share the repository's reconciliation, durability and
in-flight read owner; inactive Homes retain their scoped invocation authority.
The existing local-draft fallback still applies when a read fails. Warm refreshes
retain admitted editors, while Account retirement withdraws admission. Both
Account facts reset when authority changes. Outbox recovery remains ordered after
the full draft hydration attempt, even when a foreground editor is already usable.

Session list acquisition and full Session hydration are separate in 0.3 development.
The list owns its ordinary and attention page frontiers; neither automatically
drains continuations without page demand. Activity membership retains truthful incomplete
coverage instead of exhausting every page in the background. Actual virtualizer
visibility publishes scoped list-row demand through `sessionSurfaceVisibility`.
Sync batches newly visible rows through the same coalesced exact reader used by
routes, without subscribing their transcripts. Running agents, attention facts,
report relationships and persisted scroll positions alone do not demand full
Session content. Routed Sessions, mounted content consumers and explicit operations
retain their own reads. Hidden row changes keep their list projection until a
consumer demands fresh detail; list visibility is distinct from transcript
visibility and human presence. Explicit metadata inventories and owner operations
retain their scoped acquisition semantics.

The private Account Follow receiver needs offscreen candidates even when the
Activity surface is closed. After a complete read against a Home that supports
the candidate selector, the existing Session-list warm cache retains the
Account-scoped rows with their Changes cursor and pruning floor. Encrypted
rows are stored as ciphertext. The receiver reconciles newer Changes and exact
Session access before publishing retained membership. An unknown or pruned
window triggers a fresh candidate read. The visible list keeps its own page demand.

Unopened row identities reserve their existing avatar, title and path slots with
still placeholders. Metadata absence alone does not start a presentation clock:
demand may legitimately remain absent while the list projection is retained.

Content demand does not authorize skipping access reconciliation. An authoritative
withdrawal must retire the exact Home's retained Session and list memberships even
when no content consumer is mounted; refreshing a partial list head alone cannot
prove that an older retained row remains accessible.
Secondary-Home head refreshes reconcile retained rows omitted from that head
through the canonical exact access reader, without opening Session content. Exact
absence retires the Home-qualified row and every membership through the shared
retirement owner. A failed read preserves the row and exposes failed freshness
instead of treating transport failure as lost access.

Workspace core readiness admits the first scoped layout restoration. Once
`useWorkspaceState` has restored that Account/window, a later pending core
publication retains its layout and mounted destinations; a different or
unavailable scope withdraws it. Draft and feature owners still decide whether
their own content can be admitted, and navigation mutations remain disabled
while core readiness is pending. Late local-layout settings publications do
not replace a mounted editor or replay its consumed navigation seed.
Once scoped layout restoration admits a retained route, transport initialization
does not become another hydration barrier when a phone-width layout remounts.
On authenticated web routes awaiting onboarding teardown, the canonical
presentation owner marks the workspace deferred. Its route-entry loading mirror,
not a temporary editable Expo body, waits for the retained host. Deliberately
excluded public/overlay presentations and native phone routes keep Expo/stack
ownership; deferred admission does not enable the workspace or bypass draft
and feature decisions.

Plugin Settings and App deep links pass their existing `PluginSurfaceFallback`
skeleton to the workspace route-entry owner while Account/workspace hydration
is pending. The temporary editable page stays unmounted until the retained route
can own it. This changes the placeholder, not the hydration or request lifecycle;
the page renderer still awaits its actual loader outcome without a new timeout.
The root auth gate redirects signed-out protected plugin routes to the existing
welcome/sign-in route before mounting their bodies.

In 0.3 development source, core's `ActivitySpinner` and plugin `Spinner` share the frame generation and platform renderers in [`presentation/feedback`](../packages/plugin-ui/src/presentation/feedback/Spinner.tsx). The default is the eight-dot Happier mark: the seven-dot H plus a bottom-centre dot. Appearance retains each seven-dot H motion as an `h…` choice, alongside the Classic Ring. Shape is part of the shared style descriptor; consumers do not add their own dot or animation.

Core injects device-local style, speed and pause preferences, including pending release previews through the existing presentation host. Mounted plugin surfaces receive the same preferences in the optional `SurfaceContext.theme.spinner` presentation data; public `Spinner` and busy controls consume them through the shared environment and renderer. Contexts without these preferences use the shared default. Both preserve paused marks, reduced-motion breathing, explicit color overrides and the existing native clocks/web filmstrips. The host remains the sole owner of reduced motion and active-view policy. This addition belongs to the unpublished 0.3 development author contract: new readers accept omitted preferences, while prior strict theme readers reject the new field.

## Retained content and recovery

In 0.3 development source, Plugin UI `State` consumes the `PluginUiResourceSnapshot` returned by the Resource hooks directly. An admitted value stays mounted during refresh or failure; `FreshnessLine` shows pending work or the retained failure beside recovery. Without a value, initial loading and failed reads use the shared state components, and `onRetry` invokes the consumer's canonical refresh. The consumer declares emptiness with `isEmpty`; the presentation does not infer it from Resource bytes. Standalone author `SceneArt` uses the same scene registry and mounted host renderer as empty states.

In unreleased 0.3 source, a dynamic Resource can still be preparing its declared
runtime before its first read. That pending read is loading, not an empty
result. The Resource owner awaits preparation and exposes its failure through
the existing read/retry path; presentation adds no preparation timeout.

Usage's Account reconnect observation replaces an interrupted Resource read
through the shared Resource owner's existing supersede path. Its host-private
invalidation keeps admitted content and transient-read recovery; ordinary data
pushes still coalesce behind admitted work. This is in-process recovery in
unreleased 0.3 source and changes no plugin wire event or Account authority.

In unreleased 0.3 source, a host Resource watch refused with
`target_unavailable` settles with that reason and keeps any admitted
snapshot stale. The next Machine push or reconnect reopens the watch through
the existing admission path. A Home credential-scope denial ends the watch,
clears the retained snapshot and preserves the refusal code in diagnostics.

[`SurfaceFreshnessLine`](../apps/ui/sources/components/ui/surfaces/SurfaceFreshnessLine.tsx) presents the retained observation's time, refresh/reconnect reason and optional recovery action. Show it alongside retained content, under the header; when there is no retained content, show the appropriate loading/error/unavailable card instead. It and the public Plugin UI freshness component consume the same `HappierFreshnessLine` renderer and freshness-text formatter. Domain adapters still own observation timestamps and recovery actions.

Loading narration and diagnostic disclosure belong to the composition. The card does not own retries, availability, permissions or the underlying request lifecycle. Supply truthful state from that domain's owner, stop live activity at its terminal outcome and keep technical codes behind details. Avoid a second consumer-local spinner/error parser or timer for the same work.

In 0.3 development source, the shared plugin-surface reason projection explains typed Collection conflicts, Resource admission failures, host-access disclosure mismatches and transport failures. Resource adapters may carry the cause in diagnostics beneath a generic unavailable envelope; only known diagnostic codes select product copy. Retained declarative documents keep that specific cause and use the same recovery selection as initial plugin views. Retry invokes the owning read or mount attempt; repair invokes the route's existing plugin-management callback, and a missing callback never creates a button. Artifact byte sources preserve bounded transport failures while continuing through the existing source order; successful fallback still wins, and integrity refusals take precedence when acquisition fails.

In 0.3 development source, a configuration page can pass `pageNoticeActive` to its existing `ItemList` when one notice explains a shared failure. The page renders that notice after its identity; `usePageNoticeActive` from [`listPresentation.tsx`](../apps/ui/sources/components/ui/lists/listPresentation.tsx) lets sections omit only repeated states with that same cause. Independent failures remain visible. Nested list and floating/grouped scopes reset the fact, so menus and separate lists retain their own explanations. This is presentation context, not request state or execution authority.

The Plugins page owns retained-snapshot recovery notices for its collection and adjacent detail pane. Routine refresh keeps prior content quiet; failed reads retain one actionable notice. A standalone plugin page owns its own notice, and a cold detail without prior content keeps the loading state.

Retained Plugin UI projections admit renderers against the bound controller's structurally installed Host API methods, separately from live invocation availability. Same-Account retained data can keep a page mounted with context and navigation available while effects return retryable `unavailable`; it does not grant fresh execution or semantic publication authority. Account, parent or containing-document retirement clears structural admission through that same controller, rather than borrowing another mount's authority.

The interaction boundary also accepts the renderer's content-readiness fact: an
already loaded RN module or inline HTML can render read-only on a cold mount
while effects remain unavailable. Without loaded content or an earlier live
paint, the boundary shows the cold state. Interaction availability alone is not
proof that content is absent.

Plugin Resource hooks retain their store snapshot when host mount activity turns inactive, release their read/watch subscription, and refresh through the same owner when activity resumes. Providers without a host activity fact keep their existing live behavior. Imperative `hostApi.watchResource` subscriptions remain caller-owned until disposal; view consumers should use the Resource hooks rather than create another presentation-driven polling lifecycle.

The shared Plugin UI `useSessionState` / `useSessionStates` hooks consume that same host activity eligibility. They retain the last ready Session snapshot while inactive, release watches and pending reads, ignore retired callbacks, and re-read on reactivation. The host's `readSession` remains the snapshot authority; these hooks add no cache, timer or Session status classifier. Providers without an activity fact remain live.

## Activity items (0.3 development)

The [Activity owner](../apps/ui/sources/activity/attention/activityAttentionTypes.ts) accepts Sessions and scoped work items. A work item carries the exact Home and Account, a typed subject, a stable source identity and an occurrence identity. Its presentation includes a shared work status, a safe title and secondary line, and an open target. Use `status` for a phase or quiet update, `progress` when the source owns both completed and total counts, and `needs_you` for a committed hold or an explicit decision.

[Workflow Runs](../apps/ui/sources/activity/source/buildWorkflowActivityItem.ts) enter from the scoped Inbox Follow reader or an actively viewed Run. The committed Run summary owns holds and progress. A hold opens its invocation or held Session. [Triage and Review](../apps/ui/sources/activity/source/buildAccountNoticeActivityItem.ts) enter through existing Account notice publication and retire when that reader reports the notice resolved. An ordinary notice stays quiet. A decision or requested Review verdict can take a needs-you slot.

[Delivery admission](../apps/ui/sources/activity/delivery/resolveActivitySurfaceDeliveryAdmission.ts) applies exact Home policy and Follow/mute where the source has a Follow identity. The Account's per-surface visibility preferences exclude disabled kinds at admission, before slot selection. Sessions, Workflow Runs, Reviews and Triage are all enabled by default. [Selection](../apps/ui/sources/activity/selection/resolveActivitySurfaceSlots.ts) shares slot limits, priority and dwell with Sessions. The [view model](../apps/ui/sources/activity/presentation/buildActivitySurfaceViewModel.ts) applies the surface's preview ceiling. The expanded desktop notch and widget snapshots expose admitted item fields. Local Live Activities carry the item's state, owner timestamp and opaque open token within the ActivityKit 4 KB limit. They use the same effective Home and device preview ceiling as Sessions. Title-only also shows the item's title. Include-preview adds the safe secondary line supplied by the item owner. Workflow items also carry completed and total steps when the Run reports both. The timestamp is the Run's creation time or the notice's publication time. Remote Live Activity updates use the Session contract. An open resolves against the current viewer and current admission. Mutating work remains with the destination's existing Action.

## Configurable iOS Home Screen widgets (0.3 development)

The app and WidgetKit extension share compact UTF-8 JSON under `happier-home-widgets-v1/` in the Expo Widgets App Group. Each writer atomically replaces a complete file. These are device-local projections. The app uses its current admitted readers and applies the owner's preview ceiling before persisting display fields. E2EE keys, transcripts, workspace paths, provider replies, and credentials stay in the app.

### File contract

All kind strings are lower case. The seven kinds are `workflow`, `sessions`, `triage`, `reviews`, `usage`, `status`, and `metric`. Timestamps and durations are milliseconds, with timestamps measured from the Unix epoch.

| File | Writer | JSON |
|---|---|---|
| `entities-<kind>.json` | App | `{"v":1,"entities":[{"id":"<64 lowercase hex>","title":"Build","subtitle":"Waiting","kind":"workflow","needsYou":true,"recency":1796038200000}]}`. Order is needs-you first, then most recent first, then ID. |
| `placements.json` | Extension | `{"v":1,"placements":[{"id":"<placement id>","kind":"workflow","entityId":"<64 lowercase hex>","showSensitive":false}]}`. Replace with the complete installed inventory. A placement ID is 1–64 ASCII letters, digits, underscores, or hyphens. The extension uses the first 60 entity-ID characters followed by `-s` for show-sensitive or `-h` for hide-sensitive. Equivalent placements can share the file. |
| `snapshot-<kind>-<placement id>.json` | App | The envelope and template below. Render it only when its version is supported, its `route` matches the chosen `entityId`, and its `showSensitive` matches the placement. Missing files are an unloaded or unavailable pin. |

The app matches each placement with a currently authorized subject using both the kind and the opaque ID. A placement can request a refresh of a matching subject through its existing reader. The file supplies no read credentials or Action inputs. A malformed or unsupported inventory supplies no placements. The app removes snapshots for retired subjects or removed configurations and clears the catalog when widget delivery is disabled. Entity IDs are opaque and Account-qualified.

GitHub Actions and Releases are Status entries for Projects with a GitHub repository. The GitHub plugin reads the default branch HEAD, recent branch runs, and latest release for that Project. The Metric picker uses the Account's Telemetry services, Workbench databases in Projects and deployment Environments, and saved PostHog Trends. Pinned metrics use the source Action's declared snapshot projection and the exact Machine or personal Connected Account that supplied the candidate. The assigned Triage queue publishes the Activity projection's outstanding count and uses `atLeast` when that projection is partial.

The Activity reader supplies Session candidates, Workflow Runs, and Triage and Review notices. The active Account's Workflow library supplies saved definitions and reads Run summaries for pinned definitions. The active Account's Review reader supplies the pinned Review queue. A continued Review page publishes an `atLeast` count. The active Account's Usage resource supplies daily spend, cumulative 30-day spend with the comparison series when available, and quota with the tightest observed window and reset. Those reads start for matching pins. Machine inventory and presence supply individual Machine and fleet Status entries. The configured-check owner supplies saved checks and their observed status, with history when the owner reports a single matching target. Unavailable subject sources yield no picker entities. A zero timestamp marks an observation time the owner does not supply.

```json
{
  "v": 1,
  "template": "figure",
  "title": "",
  "source": "Usage",
  "glyph": "chart.bar",
  "unit": {"kind": "currency", "code": "USD"},
  "window": {"start": 1795996800000, "end": 1796083200000, "label": "Today"},
  "asOf": 1796038200000,
  "state": "ok",
  "sensitive": true,
  "showSensitive": false,
  "privacy": "status_only",
  "route": "<64 lowercase hex>",
  "delta": {"absolute": 5, "percent": 25},
  "pace": 52.17391304347826,
  "usual": {"low": 11, "high": 20},
  "data": {"template": "figure", "value": 25, "compare": {"value": 20, "label": ""}}
}
```

- `unit.kind` is `count`, `duration`, `bytes`, `percent`, `currency` (with `code`, uppercase ISO 4217), or `rate` (with `per` of `s`, `min`, or `h`).
- `state` is `ok`, `stale`, `unreachable`, `noAccess`, `deleted`, `empty`, or `signedOut`. `privacy` is the maximum preview allowed by the app and is one of `status_only`, `title_only`, or `include_preview`. At `status_only`, the app omits step names and writes empty display titles and template labels, including for plugin metrics. The extension applies family and locked-device redaction when rendering. Currency and owner-marked values are sensitive unless the placement opts out. PostHog Trends use the Insight’s currency format and monetary sum or average to mark sensitive values. Event counts are visible by default.
- `glyph` is one of `arrow.triangle.branch`, `terminal`, `tray`, `checkmark.seal`, `chart.bar`, `waveform.path.ecg`, or `chart.xyaxis.line`. The `route` value is an opaque current subject token.
- Optional fields are omitted. `needsYou`, if present, is `{"since":1796038200000,"question":"Approve the release?"}`. The question may be omitted when the preview ceiling hides it. The app computes delta from a comparable value, uses a null percentage when its denominator is zero, and emits the low and high of finite comparable observations when there are at least eight prior periods. Pace extrapolates within the window or carries an owner's existing forecast. For quota, the app omits pace when the quota owner cannot project it.
- At `include_preview`, a snapshot with an available button carries `decisionsAllowed: true` and `actions: [{kind,target}]`. Session Allow once and Deny and Workflow Mark seen resolve against current offers. Workflow Approve, Workflow Retry and GitHub CI Retry carry the exact operands read at publication. A held invocation qualifies for Approve when its current result can be accepted as offered. Workflow Retry requires one recovery disposition, and GitHub CI Retry requires one failed run on a complete Project-head read. The buffered interaction submits those operands through the existing Action as the signed-in person on the addressed Home. If widgets have been disabled, the tap resolves to opening the addressed Project or invocation. Without a matching signed-in Account, it resolves to the app landing screen. A typed Action refusal projects `pendingAction` with `phase: failed`, the owner's error code and an Open to review or Open target.
- Text limits are Unicode code points. Title 24, source 28, picker subtitle 40, window and comparison label 16, and question 60.

### Template payloads

Each `data.template` matches the top-level `template`. A point is `{"t":1796038200000,"v":25}`. A missing observation has `v: null`. The app clips to the largest supported draw window. The extension applies family-specific limits to the same payload.

| Template | Data fields and writer limits |
|---|---|
| `figure` | `value` (number or null), optional `compare {value,label}` and `better` (`up`, `down`, `none`). |
| `line` | `shape` (`level` or `cumulative`), then `points`, optional `compare` point array, `limits [{v,label}]` (2 with labels of 14) and `hourlyWeek` (up to 168 points instead of 60 per array). A ranked line chart uses `rows [{label,value,points}]` with up to 6 rows, 12-character labels and 60 points each. |
| `bars` | `buckets` of up to 31 nonnegative or null points, optional `partial` (boolean) for the last bucket, period total `value`, and `compare {value,label}`. |
| `meter` | `meter {used,limit,start,resetAt}` and optional `rows [{used,limit,start,resetAt,label}]` of up to 3 with 12-character labels. |
| `steps` | Up to 12 `steps [{name?,state,startedAt?,endedAt?}]`. Names are 12 characters. Step state is `done`, `running`, `waiting`, `failed`, `skipped`, or `pending`. Optional aggregate fields are `total`, `fraction` and `startedAt`. Use an owner total when available. |
| `status` | `status` (`ok`, `running`, `waiting`, `failed`, `unknown`), `detail` (40), `since`, and optional `history [{t,state}]` of up to 90 with state `ok`, `failed`, `running`, or `none`. |
| `list` | `count {exact}` or `count {atLeast,coverage}` (40), and up to 6 `rows [{state,title,whisper?,since,needsYou?,share?}]`. Fleet snapshots may include `reachable`, the number of online Machines across all groups. Row state uses the status vocabulary. Title and whisper are each 40 characters. |

The caps follow the widget templates' minimum mark width and spacing. The largest point budget is six rows of 60 points. A point with two widest finite decimal numbers and its JSON punctuation is at most 65 bytes. JSON-escaped label text can take six bytes per code point. The fixture fills the largest forms with wide numbers and escaped text and measures UTF-8 bytes on the actual serialized output.

| Kind | Largest filled fixture |
|---|---:|
| Workflow | 6,095 bytes |
| Sessions | 5,231 bytes |
| Triage | 5,231 bytes |
| Reviews | 5,231 bytes |
| Usage | 22,168 bytes |
| Status | 6,095 bytes |
| Metric | 24,404 bytes |

The app batches one WidgetCenter reload when a placed snapshot's material projection changes or is removed. It refreshes and requests a reload every 30 minutes while the enabled app is active. iOS can coalesce timeline reloads.

### Extension rendering

[`HappierWidgetGallery.swift`](../apps/ui/widgets/native/HappierWidgetGallery.swift) registers the seven kinds as `AppIntentConfiguration` widgets (iOS 17 and later; the Live Activity keeps iOS 16). expo-widgets 55 generates only `StaticConfiguration`, so its plugin generates no widget and `liveActivity.widgetName` names the one native bundle entry. Each kind's picker is an `EntityStringQuery` over `entities-<kind>.json`, run in the extension: "Needs you now" first, then the rest, searchable by title and state line. On every timeline request the extension rewrites `placements.json` from `WidgetCenter.getCurrentConfigurations`. [`HappierWidgetTemplates.swift`](../apps/ui/widgets/native/HappierWidgetTemplates.swift) draws the T1–T7 templates. A pin without a matching snapshot shows the subject's title and "Open Happier to load". A pin whose subject left the list shows "No longer available". A snapshot older than two refresh intervals, or one whose `state` is `stale` or `unreachable`, is drawn stale: the reading and form recede and the stamp starts with its as-of time. `deleted`, `noAccess` and `signedOut` draw the kind's form at rest, never the last data. A sensitive value is drawn as "Unlock to see" under the system's privacy redaction (locked phone, StandBy), and its usual range and comparison are hidden with it. At `status_only` a list shows its count and form, never "+N more", and a Run without step names numbers its steps. The usual range belongs to the latest reading, so a line draws it as a bracket at the right edge (now), not as a band across the window. The extension's accent colour is ink (`withWidgetAccentColor.js`), so the configuration picker is not tinted system blue. The Sessions kind with no Session chosen draws the activity snapshot that the runtime writes under `HappierSessionsWidget`.

Medium and larger tiles draw up to two buttons when `decisionsAllowed` is true. Action buttons ask for an unlock and send `HappierWidget.<kind>` and the opaque target through the Live Activity's buffered interaction path. A refusal replaces the buttons with a fallback that opens the item in Happier. Later today asks for an unlock and writes `{subject, quietUntil}` into the App Group, with `quietUntil` in epoch milliseconds at the next local midnight. The app projection and extension use the subject's quiet period. The tile drops its attention and buttons, ranks itself at zero relevance, and schedules a timeline entry for the end of the quiet period.

## Related

[Collection presentation](collection-presentation.md), [Plugin platform](plugin-platform.md), [DESIGN.md](../DESIGN.md), [UI instructions](../apps/ui/AGENTS.md).
