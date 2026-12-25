# @happier-dev/plugin-ui

React and React Native primitives and hooks for Happier plugin authors. Realm-neutral
UI declarations and the host API come from `@happier-dev/plugin-sdk/ui`; this package
adds framework components without declaring a second host contract.

## Plugin UI release posture

Plugin UI has one package-level **Developer Preview** source contract. The
workspace package remains `private: true` at `0.0.0` and is unpublished while
the publication gates are open. Source exports, maintained external-author
fixtures, host wiring, package builds, and loaded development-stack QA establish
feature readiness; they do not establish a released package or public SemVer
policy.

External publication requires an explicit product/release decision. Do not
publish, change versions, or remove the private posture as part of feature or
package-hardening work.

Developer Preview support policy:

- The root entry is the ergonomic, curated author tier. Advanced trusted React
  Native/RNW authors may also import the public `./advanced`,
  `./components`, and `./environment` tiers; they compose the same canonical
  implementations and projected environment that Happier core uses, rather
  than a plugin-only primitive library.
- All declared entry points are Developer Preview source contracts while this
  package is private and versioned `0.0.0`; no released compatibility or
  stability promise is implied. Import only the declared package entry
  points, never `src/**` or an undocumented subpath.
- Host factories, internal source files, and app-private UI modules are not public
  plugin APIs.
- React remains a peer dependency supplied by the host workspace.
- React Native is an **optional** peer: it is a host-provided singleton (a plugin
  bundle that inlined it would mount with two runtime worlds), so an author's
  package declares it, externalizes it in its build, and never ships a copy. A
  declarative or hosted-web plugin never installs it at all.

## Text and fill edges (0.3 development)

Use `ContentInset` for prose, facts and controls that sit beside fill surfaces in
a plugin page or Details tab. It draws the remaining text inset after the host
column's gutter and nested content keeps the same edge. It sizes to its content;
the enclosing layout continues to own scrolling and available height.

```tsx
import { CodeBlock, ContentInset, Stack, Text } from '@happier-dev/plugin-ui';

<Stack>
  <CodeBlock code="select count(*) from orders" language="sql" />
  <ContentInset>
    <Text value="Statement statistics show how much time this query takes." />
  </ContentInset>
</Stack>;
```

Keep code blocks, Collection fills and other full-width surfaces outside the
text inset. `Text` itself remains usable inline and inside existing row anatomy.

## Work Map keyboard edits (0.3 development)

In an editable Work Map, use `onNodeKeyDown` to route a focused card's keyboard
command to its editor. Return `true` after handling a key to consume it.
`renderLabel` can put the editor in place of that card's title.

```tsx
import { HappierWorkMapView } from '@happier-dev/plugin-ui';

<HappierWorkMapView
  {...mapProps}
  mode="edit"
  onNodeKeyDown={(node, key) => {
    if (key !== 'F2') return false;
    setRenamingNodeId(node.nodeId);
    return true;
  }}
  renderLabel={node => node.nodeId === renamingNodeId
    ? renderNameEditor(node)
    : undefined}
/>;
```

## Bulk selection (0.3 development)

Selection is opt-in in the unpublished 0.3 development source. Use one
`useListMultiSelectionController({ scopeKey, rows: 'collection' })` for one
logical collection, then pass it to `selection.multiple.store`. The mounted
`List` or `Collection` supplies row order and eligibility, including unmounted
rows; do not maintain another selected-IDs state.

This complete List example assumes your plugin declares the `archive` Action
and the translation keys shown below. The Action receives the selected keys,
performs the effect, and returns its domain result. Translate that result in
your domain owner when it needs more detail than the hook's execution state.

```tsx
import {
  ActionFailure, List, Stack, useExecutePluginAction,
  useListMultiSelectionController, usePluginTranslation,
} from '@happier-dev/plugin-ui';

type Entry = Readonly<{ id: string; title: string; canArchive: boolean }>;

export function EntryList({ items, scopeKey, retainedKeys, onOpen }: {
  items: readonly Entry[];
  scopeKey: string;
  retainedKeys?: readonly string[];
  onOpen: (id: string) => void;
}) {
  const t = usePluginTranslation();
  const selection = useListMultiSelectionController({ scopeKey, rows: 'collection' });
  const archive = useExecutePluginAction({
    pluginId: 'com.example.entries', localId: 'archive',
  });
  const busy = archive.execution.status === 'pending';

  return <List
    accessibilityLabel={t('entries.title', 'Entries')}
    items={items}
    keyForItem={(item: Entry) => item.id}
    renderItem={(item: Entry) => <List.Item title={item.title} />}
    selection={{
      onSelectedKeyChange: onOpen,
      multiple: {
        store: selection,
        isItemSelectable: (item: Entry) => item.canArchive,
        retainedSelectionKeys: retainedKeys,
      },
    }}
    footer={<Stack gap="small">
      <List.SelectionActionBar
        actions={[{
          id: 'archive', label: t('entries.archive', 'Archive selected'),
          glyph: 'check', emphasis: 'primary', busy,
        }]}
        status={busy ? t('entries.archiving', 'Archiving…') : null}
        onAction={(_id, keys) => { void archive.execute({ keys: [...keys] }); }}
      />
      <ActionFailure execution={archive.execution} />
    </Stack>}
  />;
}
```

Mount the surface through `defineUiSurface` as usual. Put
`List.SelectionActionBar` in the List's `footer`, or in a Collection's
`footer` with that Collection's store; it must render inside the same selection
provider. It uses Happier's shared bar, count, overflow menu, and clear control.
A precise-pointer list without an authored bar still shows the default count
and clear control. Touch offers Select/Done. Keep one bar per store, even when
several groups share the selection.

Every action names a `glyph` from Plugin UI's icon set. The bar decides from its
own width whether labels show: all of them when they fit, otherwise every action
as its glyph alone with the count shortened to a number (the label stays the
action's tooltip and accessible name). When even the glyphs do not fit, it keeps
the first ones and the primary and folds the rest under ⋯. There is no prop for
this; a status or a Stop label keeps its words.

`isItemSelectable` excludes placeholders, continuation rows, or other
ineligible records from toggle, range, and select-all while leaving them
readable. Built-in List search retains chosen rows hidden by that search.
When an external owner narrows the dataset before handing it to the List,
supply that owner's still-existing hidden keys through
`retainedSelectionKeys`; this does not make a visible ineligible row eligible.
Remove deleted keys from that retention set. Changing `scopeKey` clears the
selection; ordinary rerenders preserve it. Use stable entity keys and a scope
that identifies the records the actions may address.

With row focus outside an editable field:

| Input | Result |
| --- | --- |
| Arrow keys | Move focus through rows; horizontal direction follows the layout. |
| Home / End | Focus the first / last row. |
| PageUp / PageDown | Move focus by the measured viewport. |
| X / Space | Toggle the focused eligible row. |
| Shift+Arrow | Extend the range, skipping ineligible rows. |
| Shift+Home / Shift+End | Extend the range to the first / last eligible row. |
| Cmd+A (macOS) / Ctrl+A | Select all visible eligible rows. |
| Escape | Clear a live selection; otherwise leave Escape to the surrounding surface. |
| Cmd-click (macOS) / Ctrl-click | Open the clicked row, in a new tab where the app offers one. The selection stays. |
| Shift-click | Extend the selection from its anchor. |

The bar passes selected keys to `onAction`; it does not resolve targets,
authorize work, confirm effects, or execute mutations. Route effects through
your existing Action owner, as `useExecutePluginAction` does above. Forward
its pending state to `busy`, its meaningful localized progress to `status`,
and typed failures to `ActionFailure`. An optional `emphasis` marks one
primary action; omitted emphasis keeps the existing tone-based presentation.
Keep selection until the outcome owner decides to clear it; a refusal or
uncertain outcome must not silently discard the person's chosen rows.

## Package surface

Use the root export for framework components and hooks:

```tsx
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';

function Summary() {
  return (
    <>
      <Text variant="title" tone="accent" value="Review summary" />
      <Text tone="muted" valueKey="acme.review.updated" fallback="Updated just now" />
    </>
  );
}

export const renderSurface = defineUiSurface(Summary);
```

`defineUiSurface` is the artifact entry wrapper: it installs
`PluginUiProvider` around your surface from the render context the host already
passes, so your components never thread `hostApi` or `context` and never mount a
provider themselves.

For universal executable UI, the compiler externalizes the public
`@happier-dev/plugin-ui` export family. The app supplies one physical package
instance through its same-realm host module map, so the wrapper and your
components share React contexts. Export `defineUiSurface(Summary)` from your
artifact entry; the wrapper binds the host-supplied render context and the host
attaches its private provider services. Hosted web runs in a separate iframe
realm. See the canonical [UI artifact contract](https://docs.happier.dev/plugins/ui/ui-artifacts).

The surface stays live: the snapshot the host passes is the FIRST paint, and
every later theme, locale, direction, text-scale and safe-area change arrives
through the host's `watchContext` subscription. Install `PluginUiProvider`
yourself only in an isolated test or complete standalone mount, through the
explicit advanced entry.

RN/RNW artifacts can use `usePluginUiEphemeralSharedScope()` to share one
opaque in-process value between surfaces from the same Account, plugin and
immutable plugin generation. Acquire a versioned plugin-local key only from a
committed effect, subscription or event lifecycle—not during React render—keep
the returned lease for exactly as long as the surface uses the value, and
release it on cleanup. The host disposes the value after its final lease or
when that scope retires. Values that retain opaque execution-origin state such
as provider continuations can return `onExecutionOriginChange`; the host calls
it before a surviving lease on another origin becomes active, while same-origin
client replacement remains uninterrupted. This capability is unavailable to hosted-web frames:
object and function identity cannot cross an iframe, and the hosted bridge has
no scope field. Authors must not replace that boundary with a realm global,
artifact-local cache, JSON mirror or private RPC bridge.

Subpath exports are available for narrower imports:

```ts
import { usePluginHostApi, usePluginResource } from '@happier-dev/plugin-ui';
```

### Themes and CSS surfaces (0.3 development source)

Read the mounted theme with `usePluginTheme()`. Its colours, radii and typography
follow the person's active theme, including its corner shape and typeface.
Spacing, text size, glass and motion keep their existing Appearance owners;
contributing a theme does not override those preferences. `defineUiSurface`
already subscribes to context changes, so authors need no theme poll or second
provider.

Shared controls bind the host's stable CSS surface addresses. For a custom
composition, use the public `SurfaceAddress` type and a component's
`themeSurface` prop:

```tsx
import { Surface, Text, usePluginTheme } from '@happier-dev/plugin-ui';

function ThemeSummary() {
  const theme = usePluginTheme();
  return (
    <Surface themeSurface={{ surface: 'dialog', part: 'body' }} padding="medium">
      <Text value={`Current accent: ${theme.colors.accent}`} />
    </Surface>
  );
}
```

The root also exports `THEME_SURFACE_REGISTRY`, `getThemeSurfaceReference()` and
`themeSurfaceDataSet()` from `@happier-dev/plugin-sdk/ui`. Use those exports to
discover or emit addresses rather than copying a selector list. Native shared
components consume the host's prepared surface styles; web and desktop use the
CSS cascade. Unsupported native declarations remain web-only, so check the
theme editor's coverage before relying on a reshape across platforms. Reading
the theme in author-owned React code can rerender that code when it changes.

Hosted-web frames receive the theme through their existing context bridge. The
bootstrap maintains semantic `--happier-plugin-*` variables and one sanitized
theme stylesheet inside the frame; app-document CSS cannot cross into it.
Custom HTML can use `var(--happier-plugin-color-accent)` and the public surface
attributes. For a standalone document that owns its context binding, the SDK's
`buildPluginUiThemeCssVariables()` and `applyPluginUiThemeCssVariables()` project
the same semantic variables. Reuse the existing context watch rather than
introducing another subscription or sanitizer.

To contribute theme data, see the maintained
[theme authoring example](../plugin-sdk/examples/public-authoring/themes.ts) and
the [theme contribution guide](https://docs.happier.dev/plugins/manifest/contributions#theme-packs-03-development-source).
This is a Developer Preview source contract, not released package availability.

### Primary pointer (0.3 development source)

Render-time pointer choices subscribe through the environment hook:

```tsx
import { useHappierTouchPrimaryPointer, useHappierUiPlatform } from '@happier-dev/plugin-ui/environment';

function useTouchActions() {
  const { platform } = useHappierUiPlatform();
  return useHappierTouchPrimaryPointer(platform);
}
```

The fact updates when a browser's primary pointer changes, including attaching or
removing a trackpad. Native iOS and Android remain touch platforms. Shared
controls already subscribe through `useHappierTouchTargetSize`; custom controls
consume the same fact. The synchronous `isHappierTouchPrimaryPointer(platform)`
and `isHappierCoarsePrimaryPointer()` exports read the current capability for code
outside render; they do not subscribe a component.

### Composer status popovers (0.3 development source)

For a status item that opens details from the composer, `Popover` can draw the
existing `ComposerStatusBadge` inside its owned trigger (0.3 development source):

```tsx
<Popover
  open={open}
  onOpenChange={setOpen}
  trigger="PR #42 · Checks running"
  triggerAppearance="composerStatus"
  triggerComposerStatus={{ tone: 'active', emphasis: 'prominent' }}
  triggerIcon="branch"
  triggerAccessibilityLabel="acme/widgets PR #42 · Checks running"
  sheet={{ title: 'Pull request' }}
>
  {open ? <Text value="Pull request details" /> : null}
</Popover>
```

The overlay still owns the single interactive trigger, expanded state, focus
return and dismissal. The host presents the same content in its phone sheet;
the badge adds no second press handler or detail subscription.

### Host-rendered Action controls (0.3 development source)

Use `Action.Control` when a person's host-owned button must freshly prepare an
invocation through your existing controller:

```tsx
<Action.Control
  action="projects.compute.exec"
  titleKey="localRun.run"
  disabled={!canRun}
  controller={runController}
  signal={renderContext.signal}
  fallback={<Text valueKey="localRun.controlUnavailable" />}
/>
```

`runController.prepare({signal})` returns `{input}` after current validation, or
`null` to cancel. `runController.onSettled(execution)` receives the full canonical
Action envelope, including pending approval, operation identity and unknown failure
details. A controller replacement during a run does not take settlement away from
the controller that prepared it. Preparation must honor cancellation; never replay
an uncertain acceptance.

The component registers the control in the mounted host's action slot; it renders
no author-owned button. The host uses its existing button on native and hosted-web,
outside the iframe, including `detailsPane` destinations. `title` / `titleKey`,
`variant` and `disabled` update presentation without rebinding a running operation.
Unsupported hosts show `fallback` and call optional `onUnavailable(error)`. The SDK
`hostApi.actionControl` supplies the same binding directly for non-React authors;
dispose its handle on cleanup. It exposes only `update(presentation)` and `dispose()`.

For author tests, install `handlers.actionControl` in the existing SDK
`createPluginUiTestkit`. The handler receives `{request, signal, publish}`: retain
`publish` on `bind`, emit `{kind:'prepare', requestId}` to request preparation, then
answer the corresponding `prepared` request with
`{kind:'settled', requestId, execution}`. A bind handler may return a `Disposable`;
subscription or fixture retirement aborts its signal and releases it. This tests
the public controller transport, not physical person authority; that remains a
mounted-host test.

Ordinary `Action.Execute` and `useExecutePluginAction` retain plugin-automation
authority. A host control grants no waiver: explicit Ask and setup consent stay
effective, and Allow for a Project must remain a separate control from Run. See the
[canonical ownership contract](../../docs/plugin-platform.md#mounted-host-action-controls-03-development).

### Resource automations (0.3 development source)

A plugin resource page can mount the host's existing Automations section for its
qualified subject. Declare the resource kind through the SDK's `subjectKinds`
contribution, then pass the selected resource's complete identity:

```tsx
import type { AutomationSubjectV1 } from '@happier-dev/plugin-sdk/automations';
import { AutomationsSection } from '@happier-dev/plugin-ui/components';

function TicketAutomations(props: {
  subject: Extract<AutomationSubjectV1, { kind: 'plugin' }>;
  title: string;
}) {
  return <AutomationsSection subject={props.subject} subjectName={props.title} />;
}
```

Keep the subject's Home, plugin id, kind id and identity together; equal local ids
from different plugins refer to different subjects. The mounted host supplies its
Account scope and the same selected-resource read and authoring controller used by
core resource pages. A hidden section makes no read. Hosts without this binding
show an unavailable state. This is an unreleased 0.3 source contract.

The [external author example](fixtures/external-authoring/src/ticketAutomationsSection.tsx)
uses the same public imports.

### Memory facts (0.3 development source)

Import `HappierMemoryFactRow` and its props from `@happier-dev/plugin-ui/components`
to compose a remembered fact, a caller-formatted metadata line, an optional source
link and independent trailing actions. A source without `onPress` stays plain
text. `expired` and `archived` draw retired text; archived facts retain their full
text. The caller supplies allowed actions, arrival feedback and any source
navigation. Document reads, clocks, expiry decisions and memory writes stay with
the caller; this component introduces no memory service or contribution family.

The [typed memory surface](fixtures/external-authoring/src/memoryFactsSurface.tsx)
uses only public package imports. Compose topic navigation with existing `Item`
rows and state with `EmptyState` or `ErrorState`. Happier core binds the same fact
owner to its existing Item and text through `HappierMemoryFactRowHost`.

### Responsive composition

Use `ListDetailLayout` for a collection and its selected detail in a bounded
fill region. Supply the readable minimum width of each pane and your preferred
list ratio; account for your content's text scale and inner padding in those
minimums. The component measures its own width, reserves the gap, and shows both
panes only when they fit. Until measured, an active detail occupies the region.

```tsx
<ListDetailLayout
  minListWidth={320}
  minDetailWidth={480}
  preferredListRatio={0.4}
  gap="small"
  list={listContent}
  detail={selectedDetail}
/>
```

Selection, navigation and loading remain with the caller. Set `detail` to `null`
to show only the list, or keep a route outlet supplied and control its visibility
with `detailActive`. For a collection index that shows an introduction beside
the list on wide screens, set `detailActive` and `stackedPane="list"`; the list
then stays visible alone when the panes cannot fit. Both pane hosts retain their
identity across resizing and
visibility changes; inactive content stays mounted, hidden from layout and
assistive technology. The caller still owns the identity of the content it
supplies. A `list` render function can read the same measured layout for local
composition; it receives `null` before the first measurement. Put outer padding
around the component and pane padding in `listStyle` or `detailStyle` so its
measurement represents the available pane region.

In 0.3 development source, both `ListDetailLayout` and `Collection` resize their
split rail with the shared pointer, keyboard and accessibility handle. Supply
`resizeKey` to remember its width on this device when mounted in Happier; the
host namespaces that key to the plugin. Without the host sizing port, widths
stay in the mounted component's memory. Use `listWidthPx` and
`onListWidthChange` for controlled geometry, and `onListWidthCommit` to persist
only the released width. `onListWidthReset` handles double-click reset. The
requested width clamps to the existing list/detail minima without changing
when the composition stacks. `labels` can supply `resize`, `resizeHint` and
`resizeValue` for the handle.

These controls apply to the component's own split. A `Collection` whose detail
opens in the app's details pane keeps that host placement and its existing pane
width; `listWidthPx` and `resizeKey` do not override the app pane's sizing.

Use `Columns` with `Column` children for a wrapping layout of up to four columns
per row. `minColumnWidth` determines how many columns fit in the measured
container, `columns` requests their maximum count, and `span` assigns a child
that many column slots, capped at the current count. Children keep their
identity when the container changes width. These components share Happier
core's column implementation; collection selection and data-grid semantics
remain with the caller.

### Capture previews and Session images

This media interface is under development in 0.3. Use these examples only when
your installed SDK and Plugin UI API inventories list the media exports below.

In a mounted Happier RN/RNW surface, `HappierLiveStream` presents a read-only
capture reference through the host's existing stream transport and decoder:

```tsx
<HappierLiveStream
  reference={{ kind: 'plugin', source: { pluginId: 'acme.board', localId: 'preview' } }}
  testID="board-preview"
  fallback={<Text value="Capture previews need a Happier window" />}
/>
```

The source must be declared by this plugin's `captureSources` contribution.
A `{ kind: 'host', sourceId }` reference asks to view a host capture instead.
Each viewer occurrence goes through the existing `capture.view` Action approval;
approval is required by default, and the user can waive it for a particular
plugin in Action settings. Replacing a source closes the old viewing rather
than inheriting its consent. A plugin's own declared capture needs no additional
viewing approval. The component supplies no input or takeover authority: those
stay with host-approved Actions. Where no host renderer is supplied, `fallback`
renders; caller-hosted HTML does not acquire the app's stream renderer.

`StoredImage` takes a `StoredImageRefV1` from `@happier-dev/plugin-sdk/ui`:
the complete file-backed native Session-image reference, including `mediaId`,
`mediaKind`, dimensions, `sizeBytes` and `file` storage/path/digest facts. Pass
the reference from a capture, attachment, snapshot or Session event directly.
It may be reused after remounting or handed to another plugin; no per-mount
Action-result allowlist grants permission. Each read requires the plugin's declared
`sessions` HostAccess **read** scope, including the selected scope for optional
access. It does not inherit the Account-wide linked-Session UI scope. Account
mode and the media's encoding must agree; unavailable encryption material and
mode mismatches stay unavailable rather than falling back to plaintext.

The daemon verifies the exact Session artifact bucket, real file path, size,
digest and image encoding before disclosing bytes. A result's producer does not
replace Sessions READ authority. `sessions.media.publishGenerated` currently
returns publication status, not this native artifact reference; generated-media
records are not interchangeable with `StoredImageRefV1`.

```tsx
<StoredImage image={imageReference} accessibilityLabel="Captured page preview" />
```

Both the app thumbnail and `StoredImage` use the shared `HappierStoredImage`
presentation owner. These are Developer Preview source interfaces, not a claim
of package publication or loaded-runtime certification.

### Settings and detail pages

A plugin page that configures something uses Happier's configuration-page
anatomy through the same presentation owners Happier's own settings use:
`PageHeader` (title, purpose, identity mark, meta line, actions; the host places
its back arrow and hides the title under a native header), `ItemGroup` with a
sentence-case `title`, `description` (a string, a `descriptionKey`, or a rich
sentence around an `InlineCode` command chip) and optional section `action` (one hairline
sheet, rows divided by full-width hairlines), `ItemAddRow` for a sheet's add
action (a leading plus, optional controlled `expanded` state, no chevron), `Item` rows with one control in
`accessory`, `Toggle`, `Select` with `presentation="segmented"` or `"field"`,
`TextField presentation="field"` (typed in place, saved on leaving with `onCommit`),
`SelectionTiles`, `SettingRow` with `SettingValueSlot` and `SettingStatusLine`
(the settings-row anatomy of Happier's own registries), `Form.Actions` with a
`trailing` destructive action and a `footnote`, `LinkDelivery` for handing a link
over, and `EmptyState` with `layout="page"` or `"line"`. Page
geometry and type come from one owner (`HAPPIER_PAGE_METRICS`,
`HAPPIER_PAGE_TEXT` in `./components`); a same-realm host also installs its
exact page colours (`HappierUiPalette`) and page chrome, and without them the
colours resolve from the public theme snapshot. See the published guide
"Settings and detail pages" (`apps/docs/content/docs/plugins/ui/configuration-pages.mdx`).

In 0.3 development source, `Form.submitDisabled` blocks submission while keeping
the draft fields and Cancel available. Use it for incomplete or invalid input;
`Form.disabled` disables the whole form, and `busy` represents an active submission.

`SelectionTiles` in 0.3 development source supports described cards with
`descriptionPlacement="below"`; a card's `preview` leads its description, and an
option with `span="row"` occupies the full grid row. Visual tiles can provide
`renderOptionAccessory` for a quiet menu beside the choice. The callback's
`revealed` flag follows hover or selection; accessory controls remain outside the
choice so opening a menu does not select its tile.

For a theme picker, `ThemePalettePreview` renders the host's static miniature from
an explicit palette. Use `form="window"`, `"phone"` or `"mark"` for its placement;
the drawing has no theme subscriptions or CSS compiler. An opened theme can pass
its already-prepared `surfaceStyles` for supported layout changes.

### Project detail navigation (0.3 development source)

Project `appPage` surfaces use the ordinary `defineUiSurface` context and public
`Collection`/`DetailsPane`. The host docks published details in its existing
Project column on desktop and pushes them on a phone. Keep selection, filters
and Find in the controlled page model while its presentation changes.

Place public `DetailsPaneOpenAsPageButton` in `DetailsPane.actions`. Its
`onPress`, optional `disabled`, `testID` and `accessibilityLabel` bind the shared
control; do not draw another expand button. Call the existing
`host.replacePageLocation(fullPageSubPath, {backLocation: detailSubPath})` and use
the returned `subPath`. Return uses `detailSubPath` with `backLocation` pointing
to the list. These are plugin-local validated locations; the host retains Home,
Project and checkout context. No additional DetailsPane expand prop, route
prefix API or return-route store is needed.
The [external author example](../plugin-sdk/examples/public-authoring) exercises
this binding without a Run-on prerequisite. This source contract is Developer
Preview; generated API and loaded-platform verification remain separate.

### Dialog and sheet headers

`ModalHeader` is the title band Happier's own dialogs and sheets draw: an
optional leading mark, `title` and `subtitle`, context `actions`, and a close
control when you pass `onClose`. Set `compact` when your dialog is on a phone:
with actions present, the title keeps its row beside close and the subtitle and
actions move beneath it at full width, exactly as the host's dialogs do. Without
actions, or on a wide card, everything stays on one row. Happier core's
`ModalCardHeader` binds the same `HappierModalHeader` presentation owner.

```tsx
<ModalHeader
  title="Link a pull request"
  subtitle="Pick the change this review covers."
  actions={<RepositoryChip />}
  onClose={close}
  compact={onPhone}
/>
```

### Technical details and balanced wrapping

`TechnicalDetailsDisclosure` is the "Technical details" row Happier's own
approvals and Run steps draw: the exact ids, codes and raw causes behind a
readable page, folded one tap away. Pass a localized `title` and `lines`, each
`{ key, label, value }`; an open row shows each label quietly above its
selectable mono value, and with no lines it draws nothing. Lead the page with
the readable outcome and keep the code here. It binds the shared
`HappierTechnicalDetailsDisclosure` owner over `CountedDisclosureItem`, which
Happier core binds with its own row and typography.

```tsx
<TechnicalDetailsDisclosure
  title="Technical details"
  lines={[{ key: 'code', label: 'Failure code', value: 'storage_unavailable' }]}
/>
```

Short centred and capsule copy that needs two lines splits them evenly on the
web instead of leaving one word alone. `EmptyState`, `LoadingState`,
`ErrorState`, the shared `HappierInfoTile` and the capsules' titles apply it
already; for your own centred text, add `HAPPIER_BALANCED_TEXT_WRAP` (from
`./components`) to its style. It is `null` on native, which has no balanced
wrapping. Hosted HTML pages, which do not run these components, use a native
`<details>`/`<summary>` for technical details and CSS `text-wrap: balance` for
the same effect.

### Advanced trusted-author tier

Use the root tier for ordinary surfaces. When a curated component does not fit
your composition, trusted React Native/RNW authors may import shared primitive
behavior from `/components` and the mounted environment facts from
`/environment`:

```tsx
import {
  useHappierUiAccessibility,
  useHappierUiLocalization,
} from '@happier-dev/plugin-ui/environment';
import { HappierStack, HappierText } from '@happier-dev/plugin-ui/components';

function AdvancedSummary() {
  const { locale } = useHappierUiLocalization();
  const { textScale } = useHappierUiAccessibility();

  return (
    <HappierStack direction="horizontal" gap={8}>
      <HappierText>{`Summary (${locale}, ${textScale}×)`}</HappierText>
    </HappierStack>
  );
}
```

When an isolated test or complete standalone mount really owns provider and
Resource lifetime, use the explicit advanced entry rather than reopening those
constructors on the beginner root:

```tsx
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
```

Advanced Resource clients can publish intermediate `ResourceContent` through
the read options' optional `onProgress` callback. The same entry admits those
bytes under the read's existing signal and Account lifetime, preserves identical
digest references, and keeps `pending` until the read settles. Retirement or
authority withdrawal rejects later progress. This is a Developer Preview
package construction seam, not another `PluginUiHostApi` method or wire stream.

`/components` exposes lower-level shared primitives and behavior; it does
not grant private app state, host transport, navigation, overlay, or
presentation-host control. `/environment` exposes factual theme, localization,
accessibility, platform, and safe-area capabilities. A mounted surface already
receives those facts through `defineUiSurface`; do not create a second
`PluginUiProvider`, import `presentationHost`, or fabricate a host environment
inside a mounted artifact. `HappierUiEnvironmentProvider` is for an isolated
test or a complete standalone RN/RNW environment where the caller actually owns
every supplied fact.

A renderer host that owns only a prepared theme can install that capability
without supplying unrelated environment facts:

```tsx
import { HappierUiThemeProvider } from '@happier-dev/plugin-ui/environment';

<HappierUiThemeProvider theme={preparedTheme}>
  {children}
</HappierUiThemeProvider>
```

Happier core supplies its canonical theme projection once above app boot.
Mounted plugin environments shadow that theme with their own host snapshot.

### Semantic testkit

For semantic RN/RNW author-surface tests, pair the public SDK fixture with the
public RNW adapter:

```ts
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
```

Pass `createPluginUiRnwSemanticSurfaceAdapter()` as the testkit `adapter` in a
React Native Web test environment. The fixture observes bounded semantics only:
the adapter never returns a DOM node, React/native tree, raw test renderer, or
host-private controller. Do not use it to prove layout, portals, focus,
accessibility runtime behavior, native reconciliation, or loaded-host lifecycle
state. Supply `handlers` for genuine host boundaries; a public `PluginError`
thrown by a handler remains a typed host-operation failure.

Use `getByRole` for one target, `getAllByRole` or `queryAllByRole` for a
collection, and bounded `findByRole` for an asynchronously rendered target.
The public semantic vocabulary includes direct author-surface list, form,
radio-group, tab-panel, and separator semantics; it is not a DOM selector API.

This is deliberately not a host-registry or package test: it does not decide
trust, installation, Surface Registry admission, on-demand activation, native
reconciliation, or loaded-host lifecycle behavior. Prove those outcomes through the
real CLI/daemon/UI lane rather than inventing a fixture-only mount refusal.

### Graduation status

Components graduate one family at a time, and each one lands as a single shared
implementation that Happier's own interface renders too — never as a plugin-only
copy. Graduated so far:

| Family | Status |
|---|---|
| `ListDetailLayout`, `Columns`, `Column` | Shared measured composition used by Happier core and plugin surfaces; pane and column children retain their identity across responsive layout changes |
| `Text` | Real React Native semantics: projected theme typography and tone, user text scale, selectability scope, accessibility identity |
| `Spinner`, `Status`, `State`, `SurfaceState`, `LoadingState`, `EmptyState`, `ErrorState` | Real components over one shared state/feedback implementation Happier's own empty, spinner and status surfaces render too. `SurfaceState` is the full composition (`HappierSurfaceState`) Happier's `SurfaceStateCard` binds: copy, present, summary, one recovery and a quiet second way, note, collapsed diagnostic; `LoadingState` and `ErrorState` (`onRetry`) are it with fewer parts |
| `SettingRow`, `SettingValueSlot`, `SettingStatusLine` | The settings-row anatomy (`HappierSettingValueSlot`, `HappierSettingStatusLine`) Happier's schema settings rows bind; drafts, validation and writes stay with the author's page |
| `LinkDelivery` | The link handover (`HappierLinkDelivery`) Happier's Team links bind: QR beside copy and open, through the host clipboard, external-link and QR owners. It renders, never stores, the link; no share port exists for plugin surfaces |
| `Button` | Real pressable semantics over the shared press→pending owner Happier's own buttons render: async pending, reentry guard, hover/focus, accessible busy/disabled state |
| `ActionPanel`, `ActionPanel.Section`, `Action.Execute` / `.Copy` / `.OpenExternal` / `.OpenSurface` / `.Refresh` | Real toolbar and action semantics. Each member dispatches through the canonical host method for its concern and reports a typed outcome, including the `outcomeUnknown` settlement that must never be retried blindly |
| `Surface`, `Card` | Real native surface hosts over shared surface/press behavior; Happier's `SurfaceCard` consumes that behavior while applying its app-private RN styles locally |
| `List`, `List.Section`, `List.Item`, `Item`, `ItemGroup` | Real list and row semantics over the shared collection owner. Virtualized `List` owns its bounded search/filter/selected-option state before rows reach the native virtualizer; authors retain match semantics and controlled values. Authors mark independently interactive accessories with `accessoryOutsidePressable`; theme injection, touch-target policy, overflow placement and group indexing remain adapter-owned |
| `Form`, `Form.Field`, `Form.TextField`, `Form.Toggle`, `Form.Select`, `Form.ValidationMessage`, `Form.Actions` | Real form semantics over the canonical action-form owner. No asterisks: a `Form` that mixes required and optional fields marks only the optional ones (a quiet "optional"); an all-required form marks none. Authors provide static already-resolved options; host option sources and account inventory remain host-owned. `Form.Actions` is the section action cluster (`HappierFormActions`) Happier's `SectionButtonRow` binds, with a far-edge `trailing` slot and a consequence or refusal `footnote` |
| `Popover`, `Menu`, `SheetMenu`, `Dropdown`, `ContextMenu` | Controlled overlay semantics over the incumbent presentation host. It owns anchoring, focus return, Escape, outside dismissal and Android Back; authors supply only semantic state and items |
| `SessionProvider`, `SessionTranscript`, `SessionComposer`, `SessionChat` | Shipped in 0.3 development source. `SessionProvider` binds one host-mediated Session controller; `SessionTranscript` and `SessionComposer` claim at most one host-rendered part within it. `SessionChat` supplies the standard live chat composition or a read-only transcript through `variant="transcript"`. Happier's Session presentation remains the single implementation, including transcript prompts and approvals. RN/RNW only: when the host cannot render a Session, the author's `fallback` is shown (or nothing when none is supplied) |

`./components` is the author UI layer, also re-exported by the root. It contains
the ergonomic adapters and domain-neutral shared primitives over the same
implementation Happier core consumes. `./environment` supplies their environment
facts. A core adapter may render its own RN host only when the portable author
contract intentionally excludes required private props/styles.

### Collection filters and long titles (0.3 development source)

`CollectionToolbar.refine.sheet.render` is the page's filter form. A funnel at the
end of the Collection's search field opens it at every width: anchored under the
field on a wide page, the shared bottom sheet on a phone, as
`sheet.render({ close, maxHeight, sheet })` in `SheetMenu`'s content slot; the form
applies its own edits and closes itself. `sheet.header: 'none'` is for a form that
leads with its own title (the shared `CollectionConditionEditor`), so the sheet draws
no band over it. Pass what is on as the Collection's `search.tokens`: they stand on
one quiet line under the toolbar, only while something is on. `render()` is the wide
row's other controls (Order); give its pickers to `foldedChoices` as named radio
groups so they end the ⋯ menu when folded. Set `inline: true` when `render()` is itself the whole filter
(a short scope switch): the funnel then appears only when the toolbar folds.

```tsx
import { CollectionConditionEditor, CollectionToolbar, Item, Select } from '@happier-dev/plugin-ui/components';

const editor = (done?: { label: string; onPress: () => void }) => (
  <CollectionConditionEditor model={model} labels={labels} onChange={applyEdit} result={result}
    {...(done ? { onDone: done.onPress, doneLabel: done.label } : {})} />
);
<CollectionToolbar refine={{
  label: 'Filters', activeCount,
  render: () => <Select label="Order" presentation="menu" value={order} options={orderOptions} onChange={chooseOrder} />,
  sheet: { header: 'none',
    render: ({ close }) => editor({ label: `Show ${resultCount} results`, onPress: close }) },
  foldedChoices: { groups: orderGroups, radioGroups: orderRadioGroups, onSelect: chooseOrder },
}} />;
<Item title={filePath} titleEllipsizeMode="middle" />;
```

Use `SheetMenu` directly for a controlled menu that needs a phone sheet:
it takes the same semantic menu props plus `sheet: { title, footer?, header? }` and
optional `triggerCount`, or a `content` render in place of menu rows. The shared
host owns sheet presentation, focus and dismissal. `Item.titleEllipsizeMode="middle"`
keeps a long title on one line with its suffix visible and its full accessible name intact.

In **0.3 development source**, `Menu`, `Dropdown` and `ContextMenu` accept nested
action rows through `MenuItem.submenu`:

```tsx
<Menu open={open} onOpenChange={setOpen} trigger="More"
  triggerAccessibilityLabel="More actions"
  items={[{ id: 'move', label: 'Move to', submenu: {
    title: 'Choose folder',
    items: [{ id: 'work', label: 'Work' }, { id: 'personal', label: 'Personal' }],
  } }]}
  onSelect={id => moveToFolder(id)} />
```

For choices that are expensive to project, set `items: []` and provide
`readChoices`. The presentation host reads those leaf choices while the submenu
is open. They use the menu's `onSelect` handler.

Give every row a distinct id across the tree. Only choosing a leaf calls
`onSelect`; a submenu row opens its choices. The same-realm RN/RNW presentation
host uses Happier's shared dropdown owner for hover, Right/Left keys and focus
return. On a phone the menu becomes one sheet, nested choices push inside it,
and Back returns to their parent. Checkbox leaves stay open; `SheetMenu` keeps
all choices open until its explicit close control. These overlays require the
existing presentation host; a standalone hosted-web frame does not provide it.

### Review summaries (0.3 development source)

Import `HappierReviewSummary` and `projectHappierReviewGlance` from
`@happier-dev/plugin-ui/components` to present a related Review. Pass the saved
Review relation into the existing host Resource reader:

```ts
const reference = { hostRead: 'review.get', input: { reviewId } } as const;
```

Use `useLivePluginResourceProjection` from `@happier-dev/plugin-ui/hostApi`
with that reference. Its decoded value contains the canonical `review` and
`human` projections. Give `projectHappierReviewGlance` the current round, the
Review projection and localized words, then pass its result to the summary's
`glance` prop. The shared projection decides the finding counts and status.
Keep loading and unavailable presentation beside the summary, and use
`host.openResource({ kind: 'artifact', artifactId: reviewId })` for its open
action. When the containing item has no saved Review relation, omit the summary
and its Resource subscription. The shared [pull and merge request summary](../triage-sources/src/ui/happierReviewSummary.tsx)
demonstrates this composition.

### Bot identity and page layout (0.3 development source)

Use `BotFace` with a Bot's public saved `face` value, a stable `seed` and a
pixel `size`. The host's existing Bot face renderer resolves saved choices,
Account defaults, reduced motion and visibility. It does not read a Session
or acquire Bot data for the plugin.

`PageAsideColumns` composes a page body, `aside` and optional `closing` row.
Pass the page's `compact` decision; the host owns the remaining width layout.
Place `PagePinnedBar` after the page's scroll owner to keep actions in reach,
and wrap it in `KeyboardStickyFooter` to use native keyboard avoidance.

These adapters use the app's private presentation bridge in same-realm native
and React Native Web surfaces. Hosts without the matching renderer display the
author's optional `fallback`; they do not copy the app's layout or face logic.
`KeyboardStickyFooter` keeps its children in ordinary flow without the bridge.
Import them from `@happier-dev/plugin-ui/components` or the package root.
`BotTemplateHeader` remains the app's template release/recipient header;
authors compose `PageHeader` with `BotFace` for their own identity surface.

Follow the package's `types` entries to the declarations in `dist/` for exact types.

Spinner presentation belongs to `presentation/feedback/Spinner.tsx`:
`resolveHappierSpinnerPresentation` decides the mark and motion, and
`HappierSpinnerHost` renders that decision for both core and plugin adapters.
Dot timing belongs to `presentation/feedback/spinnerStyles.ts`: a resting style
plays its motion (first dot lit until the last dot is back at rest) at the
chosen speed, then rests for the chosen pause in absolute milliseconds;
continuous styles take the speed only. Frame tables are shared per style, speed
and pause, and native clocks per played cycle length.
The renderer preserves each host's styles and native color values. On Android,
the classic ring keeps its native widget and still overlay mounted together,
so pausing motion preserves the visible mark and native layout. On native
platforms, an explicitly stopped, hidden spinner keeps its layout slot and leaves
accessibility traversal until it resumes. Retained surfaces and inactive tab panels narrow
their parent's presentation activity through a private projection; this does
not change Resource or author work lifetimes or the public Surface Context ABI.

The root component props are deliberately curated. In particular, `Form` and
`Select` accept author-visible, already-resolved option values instead of Action
schema source instructions or host account metadata; List and overlay adapters
derive host-only injection props from their public semantic inputs.

In 0.3 development source, a `Select` with `presentation="menu"` or `"field"`
and no options keeps its trigger disabled. Options can arrive or be withdrawn
while mounted; the caller explains loading, unavailable or empty source data.

## Hosted CI evidence (development source)

`@happier-dev/plugin-ui/ansi` exposes the pure incremental `tokenizeAnsiText`
parser and its token/state types without loading a native or web renderer.
Hosted CI uses these tokens for safe text presentation; it does not render log
HTML, execute OSC commands, or emulate a terminal. Renderer composition remains
with the UI owner.

Hosted log Find uses the public `matchFindText` and Find controller contracts
from `/components`, with `useFindSurfaceRegistration` from `/hostApi`. Reuse the
host's Find bar and registration rather than adding a log-specific matcher or
query Action. Row content continues to use the public collection/work primitives;
the Triage status adapter's intrinsic geometry must be preserved when migrating.

## Published package contents

Release automation publishes what `files` in `package.json` selects. The
source-owned inclusion contract is:

| Entry | What it is |
|---|---|
| `dist/**` | The compiled output: one `.js`, `.js.map`, `.d.ts` and `.d.ts.map` per module. The `index` and `surfaceEntry` entry modules sit at the root; the rest are under `advanced`, `components`, `composer`, `data`, `environment`, `hostApi`, `presentation`, `presentationHost` and `testing` |
| `package.json` | Package metadata and the declared entry points |
| `README.md` | This file |
| `API.md` | The generated public API inventory |

Read `API.md` in `node_modules/@happier-dev/plugin-ui/` for exported names
and the declarations in `dist/` for signatures. CI generates the full API
inventory and declaration report for release comparison. No `src/**`, test,
fixture, or config file is included.
