import { act, cloneElement, Fragment, StrictMode, isValidElement, useLayoutEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { Pressable, Text as NativeText, TextInput, View } from 'react-native';

import {
  PluginUiSemanticRoleSchema,
  readPluginUiTestkitTargetedSurfaceAdmission,
} from '@happier-dev/plugin-sdk/testing';
import type {
  PluginUiSemanticAdapterNode,
  PluginUiSemanticRole,
  PluginUiSemanticState,
  PluginUiSemanticSurfaceAdapter,
  PluginUiSemanticSurfaceMount,
  PluginUiSemanticTarget,
} from '@happier-dev/plugin-sdk/testing';
import type { RenderContext, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import type { ScmFileViewedRequest, ScmFileViewedSource } from '@happier-dev/plugin-sdk/scm';
import type { HostPeopleDirectory, HostPeopleDirectoryRequest } from '../hostApi/peopleDirectory.public.js';
import type { HostSessionStartMachine, HostSessionStartReadiness, HostSessionStartSetup, HostSessionStartSetupBlock } from '../hostApi/sessionStartReadiness.public.js';
import type { HostChangedFilesDisplay } from '../hostApi/changedFilesDisplay.public.js';
import type { HappierFocusable } from '../presentation/portableTypes.js';
import type { PluginUiEphemeralSharedScope } from '../hostApi/ephemeralSharedScope.public.js';
import type { FindSurfaceRegistrationHost } from '../presentation/find/useFindSurfaceRegistration.js';
import type { HappierChangedFilesReviewRequest } from '../presentation/content/ChangedFilesReview.js';

import { Text } from '../components/Text.js';
import type { WorkerUpdateCardProps } from '../components/WorkerUpdateCard.js';
import type { AnchoredDiscussionThreadProps } from '../components/AnchoredDiscussionThread.js';
import type { CommentWalkProps } from '../components/CommentWalk.js';
import { createPluginUiActionBindingPresentation, type PluginUiActionBindingCommit } from '../presentationHost/actionBindingPresentation.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiDetailsPaneHost,
  type PluginUiDetailsPanePresentation,
  type PluginUiPaneHeaderHost,
  type PluginUiPaneHeaderPresentation,
  type PluginUiPresentationHost,
  type PluginUiSessionPartPresentation,
  type PluginUiTargetedSurfacePresentation,
} from '../presentationHost/context.js';
import { PLUGIN_UI_PRIVATE_SURFACE_ENTRY_PROVIDER_KEY } from '../privateCarrierKeys.js';

/** Optional strict targeted-Surface support for the public RNW semantic adapter. */
export type PluginUiRnwSemanticSurfaceAdapterOptions = Readonly<{
  /** Replay initial effect setup/cleanup at the React root to test mount continuity. */
  strictMode?: boolean;
  /**
   * Present overlays (`Popover`, `Menu`, `Dropdown`, a `Select` menu) inline
   * while they are open, the way the app host presents them in its portal, so
   * their rows are reachable by role. Off by default: a mount with no overlay
   * host renders only the trigger.
   */
  overlays?: boolean;
  /** Supply platform scroll observations for a collection embedded in its page or overlay. */
  createScrollActivityTracker?: PluginUiPresentationHost['createScrollActivityTracker'];
  /** Explicit host gesture boundary shared with the SDK Action-control test host. */
  actionBindings?: Readonly<{ commit: PluginUiActionBindingCommit }>;
  /** Test-environment physical focus owner used by public logical focus targets. */
  physicalFocus?: (target: HappierFocusable) => boolean;
  /**
   * Present session parts the way a same-realm Happier host does, as semantic stand-ins: a
   * `SessionChat` or `SessionProvider` becomes a `group` named "Session <id>" ("Session <id>, read
   * only" for a read-only view) holding its transcript and composer stand-ins. The host's real Session
   * view is app product composition and never runs here. Omitted, session parts render the author's
   * `fallback`, as in any host that cannot present a Session.
   */
  sessions?: boolean;
  /**
   * Present the host-backed work primitives the way a same-realm Happier host does, as semantic stand-ins: a
   * `WorkerUpdateCard` becomes a `group` named "Run report <runId>", and an `AnchoredDiscussionThread` a `group`
   * named "Comments on <entryId>" (", internal" for an Internal thread, ", read only" without a composer) holding a
   * "Comment" text box and a "Send" button (which reports a committed comment through `onPosted`) unless read only. The host's real card and Discussion are app composition and never run
   * here. Omitted, both render the author's `fallback`.
   */
  hostWork?: boolean;
  /**
   * Present `CommentWalk` with this in place of the host's own walk, which is app composition and never runs here. A
   * test reads the comments it is given and calls its answers. Omitted, it draws nothing, as in a host without a walk.
   */
  commentWalk?: (props: CommentWalkProps) => ReactNode;
  /**
   * The host's Viewed owner for a pull request (`useScmFileViewed`): the source a same-realm host would join for
   * this request. Omitted, the surface has no Viewed source, as in a host without one.
   */
  scmFileViewed?: (request: ScmFileViewedRequest) => ScmFileViewedSource | null;
  scmIncludeCoAuthoredBy?: boolean;
  /**
   * The host's collaboration people directory (`useHostPeopleDirectory`), called as the same-realm hook would be.
   * Omitted, the surface has none, as in a host without one.
   */
  peopleDirectory?: (request: HostPeopleDirectoryRequest) => HostPeopleDirectory | null;
  /** What the host's start window says about a Machine (`useHostSessionStartReadiness`), called as the same-realm hook would be. */
  sessionStartReadiness?: (machine: HostSessionStartMachine) => HostSessionStartReadiness | null;
  sessionStartSetupReadiness?: (setup: HostSessionStartSetup | null) => readonly HostSessionStartSetupBlock[];
  /** The host's change list display (`useHostChangedFilesDisplay`), called as the same-realm hook would be. */
  changedFilesDisplay?: () => HostChangedFilesDisplay;
  /**
   * Present `ChangedFilesReview` the way a same-realm host does, as a semantic stand-in: a `group` named by its
   * label listing every file, each an "Open <path>" button that reads that one file through `loadDiff` and shows
   * its diff (or its reason). The host's real review (index, tree/list, prefetch window) is app composition and
   * never runs here. Omitted, the component renders its author fallback (the paths only).
   */
  changedFilesReview?: boolean;
  /** Observe the actual host request when the semantic changed-files review is enabled. */
  observeChangedFilesReview?: (request: HappierChangedFilesReviewRequest) => void;
  /** Optional host-owned scope shared by the artifact mounts under test. */
  ephemeralSharedScope?: PluginUiEphemeralSharedScope;
  /** Existing host Find registration boundary; the fixture supplies no parallel registry. */
  find?: FindSurfaceRegistrationHost;
  /**
   * Mount the surface as the host mounts an app page: inside a page with the app details pane beside it. A
   * `DetailsPane` (or a `Collection` opening an item) then renders its detail in a host pane drawn OUTSIDE the
   * surface's React tree — a `group` named "Details pane", with the host's "Close details" control and the band
   * title when one is given. `available: false` is a page whose pane is not beside it right now (a phone, side panes
   * turned off). Omitted, the surface is in no pane host.
   */
  detailsPane?: Readonly<{ available: boolean }>;
  /**
   * Mount the surface as the host mounts a session tab: under the pane header the host draws for it. What the
   * surface's `PaneHeaderContent` publishes then renders in a host header OUTSIDE the surface's React tree — a
   * `group` named "Pane header" with the widget-frame caption, the live line and the actions. Omitted, the surface has
   * no pane header.
   */
  paneHeader?: boolean;
  targetedSurfaces?: Readonly<{
    /** Read the current strict daemon cold-admission projection on every render. */
    readCurrentMounts(): unknown;
    /** Read the actual public manifest exported by the exact contributor package. */
    readContributorManifest(pluginId: string): unknown;
    /**
     * Optional mounted-test probe around admitted content. The real admission
     * still runs first; this only lets a source-side test component exercise
     * target-provided React context such as mutation completion.
     */
    renderAdmittedContent?: (input: Readonly<{ content: ReactNode; launchInput: PluginUiTargetedSurfacePresentation['input'] }>) => ReactNode;
  }>;
}>;

function renderSemanticSessionPart(input: PluginUiSessionPartPresentation): ReactNode {
  if (input.part === 'transcript' || input.part === 'composer') {
    return <Text value={input.part === 'transcript' ? 'Session transcript' : 'Session composer'} />;
  }
  const name = `Session ${input.sessionId}${input.readOnly ? ', read only' : ''}`;
  return (
    <View role="group" aria-label={name}>
      {input.part === 'provider' ? input.children : (
        <>
          <Text value="Session transcript" />
          {input.readOnly ? null : <Text value="Session composer" />}
        </>
      )}
    </View>
  );
}

function renderSemanticWorkerUpdateCard(input: WorkerUpdateCardProps): ReactNode {
  return <View role="group" aria-label={`Run report ${input.run.runId}`}><Text value="Run report" /></View>;
}

function renderSemanticAnchoredDiscussionThread(input: Omit<AnchoredDiscussionThreadProps, 'fallback'>): ReactNode {
  return <SemanticAnchoredDiscussionThread {...input} />;
}

function SemanticAnchoredDiscussionThread(input: Omit<AnchoredDiscussionThreadProps, 'fallback'>): ReactElement {
  const [draft, setDraft] = useState('');
  // The host's footer choice on an item with an external side: Internal | the source, opening on the source.
  const [mode, setMode] = useState<'internal' | 'external'>('external');
  const external = mode === 'external' ? input.externalComment : undefined;
  const name = `Comments on ${input.anchor.entryId}${input.audience === 'internal' && !external ? ', internal' : ''}${input.readOnly ? ', read only' : ''}`;
  const sendLabel = external?.sendLabel ?? 'Send';
  return (
    <View role="group" aria-label={name}>
      {input.itemActivity?.fallback}
      {input.readOnly ? null : <>
        <TextInput aria-label="Comment" placeholder={external?.placeholder} value={draft} onChangeText={setDraft} />
        {input.externalComment === undefined ? null : (
          <View role="radiogroup" aria-label="Where this comment goes">
            {(['internal', 'external'] as const).map((option) => (
              <Pressable key={option} role="radio" aria-checked={mode === option}
                aria-label={option === 'internal' ? 'Internal' : input.sourceName ?? 'Public'} onPress={() => setMode(option)}>
                <NativeText>{option === 'internal' ? 'Internal' : input.sourceName ?? 'Public'}</NativeText>
              </Pressable>
            ))}
          </View>
        )}
        <Pressable role="button" aria-label={sendLabel} disabled={external?.disabled || external?.pending} onPress={() => {
          if (external) {
            void external.onSend(draft).then(sent => { if (sent) setDraft(''); });
          } else {
            setDraft('');
            input.onPosted?.();
          }
        }}><NativeText>{sendLabel}</NativeText></Pressable>
        {external?.unavailableReason ? <NativeText>{external.unavailableReason}</NativeText> : null}
      </>}
    </View>
  );
}

function SemanticChangedFile(props: Readonly<{ request: HappierChangedFilesReviewRequest; path: string }>) {
  const [shown, setShown] = useState<string | null>(null);
  const focused = props.request.focusPath === props.path;
  // The host's review opens a focused file; the stand-in reads it the same way a press does.
  useLayoutEffect(() => { if (focused) open(); }, [focused]);
  function open() {
    void props.request.loadDiff(props.path, new AbortController().signal).then((diff) => {
      setShown(diff.state === 'unavailable' ? diff.reason
        : diff.state === 'truncated' ? `${diff.unifiedDiff}\n${diff.reason}` : diff.unifiedDiff);
    });
  }
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open ${props.path}`} onPress={open}>
        <NativeText>{props.path}</NativeText>
      </Pressable>
      {shown === null ? null : <NativeText testID={`changed-file-diff:${props.path}`}>{shown}</NativeText>}
    </View>
  );
}

function SemanticChangedFilesReview(props: Readonly<{ request: HappierChangedFilesReviewRequest }>) {
  const { request } = props;
  return (
    <View role="group" aria-label={request.label}>
      {request.leadingContent}
      {request.files.map((file) => <SemanticChangedFile key={file.path} request={request} path={file.path} />)}
      {request.trailingContent}
    </View>
  );
}

function createSemanticPresentationHost(input: Readonly<{
  options: PluginUiRnwSemanticSurfaceAdapterOptions;
  readCurrentContext(): RenderContext;
  detailsPane?: PluginUiDetailsPaneHost;
  paneHeader?: PluginUiPaneHeaderHost;
}>): PluginUiPresentationHost {
  return Object.freeze({
    ...(input.options.actionBindings === undefined ? {} : createPluginUiActionBindingPresentation(input.options.actionBindings.commit)),
    ...(input.options.find === undefined ? {} : { find: input.options.find }),
    ...(input.options.createScrollActivityTracker === undefined ? {} : { createScrollActivityTracker: input.options.createScrollActivityTracker }),
    ...(input.options.scmFileViewed === undefined ? {} : { useScmFileViewed: input.options.scmFileViewed }),
    ...(input.options.scmIncludeCoAuthoredBy === undefined ? {} : {
      useScmIncludeCoAuthoredBy: () => input.options.scmIncludeCoAuthoredBy === true,
    }),
    ...(input.options.peopleDirectory === undefined ? {} : { usePeopleDirectory: input.options.peopleDirectory }),
    ...(input.options.sessionStartReadiness === undefined ? {} : { useSessionStartReadiness: input.options.sessionStartReadiness }),
    ...(input.options.sessionStartSetupReadiness === undefined ? {} : { useSessionStartSetupReadiness: input.options.sessionStartSetupReadiness }),
    ...(input.options.changedFilesDisplay === undefined ? {} : { useChangedFilesDisplay: input.options.changedFilesDisplay }),
    ...(input.options.changedFilesReview === true ? { renderChangedFilesReview: (request: HappierChangedFilesReviewRequest) => {
      input.options.observeChangedFilesReview?.(request);
      return <SemanticChangedFilesReview request={request} />;
    } } : {}),
    ...(input.detailsPane === undefined ? {} : {
      detailsPane: input.detailsPane,
      // The host's shared Open as page control, as a plain host-drawn button the test presses by name.
      renderDetailsPaneOpenAsPageButton: (button: Readonly<{ onPress: () => unknown; disabled?: boolean; accessibilityLabel?: string }>) => (
        <Pressable accessibilityRole="button" accessibilityLabel={button.accessibilityLabel ?? 'Open as page'}
          disabled={button.disabled === true} onPress={() => { void button.onPress(); }}>
          <NativeText>Open as page</NativeText>
        </Pressable>
      ),
    }),
    ...(input.paneHeader === undefined ? {} : { paneHeader: input.paneHeader }),
    ...(input.options.physicalFocus === undefined
      ? {}
      : { focusTarget: input.options.physicalFocus }),
    renderMarkdown: input.options.overlays === true
      ? (markdown: Readonly<{ value: string }>) => <Text value={markdown.value} />
      : () => null,
    renderCodeBlock: () => null,
    renderPopover: input.options.overlays === true
      ? (popover: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => (popover.open
        ? popover.content({ requestClose: () => popover.onRequestClose(), maxHeight: 10_000,
            ...(input.options.actionBindings === undefined ? {} : { commitActionBinding: input.options.actionBindings.commit }),
          })
        : null)
      : () => null,
    // A glyph draws nothing here; one its author named keeps that name, so a test can find which mark was chosen.
    renderIcon: (icon: Readonly<{ testID?: string }>) => icon.testID === undefined ? null : <View testID={icon.testID} />,
    ...(input.options.sessions === true ? { renderSessionPart: renderSemanticSessionPart } : {}),
    ...(input.options.commentWalk === undefined ? {} : { renderCommentWalk: input.options.commentWalk }),
    ...(input.options.hostWork === true ? {
      renderWorkerUpdateCard: renderSemanticWorkerUpdateCard,
      renderAnchoredDiscussionThread: renderSemanticAnchoredDiscussionThread,
    } : {}),
    renderTargetedSurface(presentation: PluginUiTargetedSurfacePresentation) {
      const context = input.readCurrentContext();
      const targetedSurfaces = input.options.targetedSurfaces;
      if (targetedSurfaces === undefined || !context.surface.targetedContributions) return presentation.fallback ?? null;
      const admission = readPluginUiTestkitTargetedSurfaceAdmission({
        mounts: targetedSurfaces.readCurrentMounts(),
        target: context.surface.targetedContributions.target,
        surface: presentation.surface,
        launchInput: presentation.input,
        contributorManifest: targetedSurfaces.readContributorManifest(
          presentation.surface.contributor.pluginId,
        ),
        ...(presentation.instanceKey === undefined ? {} : { instanceKey: presentation.instanceKey }),
      });
      if (!admission) return presentation.fallback ?? null;
      const content = <Text value={admission.content.text} />;
      return (
        <Fragment key={admission.key}>
          {targetedSurfaces.renderAdmittedContent?.({ content, launchInput: presentation.input }) ?? content}
        </Fragment>
      );
    },
  });
}

/**
 * The app details pane as the host binds it to a page: the surface publishes the pane from where it declares it, and
 * the pane itself is a sibling of the surface, outside every plugin provider — so only what the surface carries
 * across (its own context bridge) reaches the detail. The pane's own chrome is therefore host-drawn (plain React
 * Native), never a plugin component.
 */
function createSemanticDetailsPane(placement: Readonly<{ available: boolean }>): Readonly<{ binding: PluginUiDetailsPaneHost; pane: ReactNode }> {
  let published: PluginUiDetailsPanePresentation | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const read = () => published;
  function Publisher(props: Readonly<{ input: PluginUiDetailsPanePresentation }>): null {
    const { input } = props;
    useLayoutEffect(() => {
      published = input;
      listeners.forEach((listener) => listener());
    });
    // Unmounted (the surface stopped declaring a pane), the pane has nothing to show.
    useLayoutEffect(() => () => {
      published = null;
      listeners.forEach((listener) => listener());
    }, []);
    return null;
  }
  function Pane(): ReactElement | null {
    const input = useSyncExternalStore(subscribe, read, read);
    if (input === null || !input.open) return null;
    return (
      <View role="group" aria-label="Details pane">
        {input.title === undefined ? null : <NativeText accessibilityRole="header">{input.title}</NativeText>}
        {input.subtitle === undefined ? null : typeof input.subtitle === 'string' ? <NativeText>{input.subtitle}</NativeText>
          : <NativeText>{input.subtitle.map(fact => typeof fact === 'string' ? fact
            : <NativeText key={fact.key} accessibilityRole="link" onPress={fact.onPress}>{fact.text}</NativeText>)}</NativeText>}
        {input.actions}
        <Pressable accessibilityRole="button" accessibilityLabel="Close details" onPress={() => input.onClose()}>
          <NativeText>Close details</NativeText>
        </Pressable>
        {input.children}
      </View>
    );
  }
  return {
    binding: {
      useAvailable: () => placement.available,
      renderDetailsPane: (input) => <Publisher input={input} />,
    },
    pane: <Pane />,
  };
}

/** The session tab's pane header as the host draws it: a sibling of the surface, outside every plugin provider. */
function createSemanticPaneHeader(): Readonly<{ binding: PluginUiPaneHeaderHost; header: ReactNode }> {
  let published: PluginUiPaneHeaderPresentation | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const read = () => published;
  function Publisher(props: Readonly<{ input: PluginUiPaneHeaderPresentation }>): null {
    const { input } = props;
    useLayoutEffect(() => {
      published = input;
      listeners.forEach((listener) => listener());
    });
    useLayoutEffect(() => () => {
      published = null;
      listeners.forEach((listener) => listener());
    }, []);
    return null;
  }
  function Header(): ReactElement | null {
    const input = useSyncExternalStore(subscribe, read, read);
    if (input === null) return null;
    return (
      <>
        <View role="group" aria-label="Pane header">
          {input.caption == null ? null : <NativeText>{input.caption}</NativeText>}
          {input.line === null ? null : <NativeText>{input.line.map((part) => typeof part === 'string' ? part : part.text).join(' · ')}</NativeText>}
          {input.actions}
        </View>
        {input.open == null || input.caption == null ? null : (
          <NativeText role="link" aria-label={`${input.openAttention ? `${input.openAttention} · ` : ''}Open ${input.caption}`} onPress={input.open}>
            {input.openAttention ? `${input.openAttention} · ` : ''}Open {input.caption}
          </NativeText>
        )}
      </>
    );
  }
  return {
    binding: { renderPaneHeader: (input) => <Publisher input={input} /> },
    header: <Header />,
  };
}

function renderSemanticSurface(input: Readonly<{
  surface: RenderSurface;
  context: RenderContext;
  presentationHost?: PluginUiPresentationHost;
  ephemeralSharedScope?: PluginUiEphemeralSharedScope;
}>): ReactNode {
  const raw = input.surface(input.context) as ReactNode;
  const rawType = isValidElement(raw) ? raw.type : null;
  const rendered = input.ephemeralSharedScope !== undefined
    && isValidElement(raw)
    && (typeof rawType === 'function' || (typeof rawType === 'object' && rawType !== null))
    && Reflect.get(rawType, PLUGIN_UI_PRIVATE_SURFACE_ENTRY_PROVIDER_KEY) === true
      ? cloneElement(
          raw as ReactElement<Record<string, unknown>>,
          { ephemeralSharedScope: input.ephemeralSharedScope },
        )
      : raw;
  return input.presentationHost === undefined
    ? rendered
    : (
        <PluginUiPresentationHostProviderInternal host={input.presentationHost}>
          {rendered}
        </PluginUiPresentationHostProviderInternal>
      );
}

const PRESSABLE_ROLES = new Set<PluginUiSemanticRole>([
  'button',
  'checkbox',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'switch',
  'tab',
]);

function normalizeText(value: string | null | undefined): string | undefined {
  const normalized = value?.replace(/\s+/gu, ' ').trim();
  return normalized ? normalized : undefined;
}

function readRole(element: HTMLElement): PluginUiSemanticRole | undefined {
  const rawRole = element.getAttribute('role');
  if (rawRole === 'img') return 'image';
  const parsed = PluginUiSemanticRoleSchema.safeParse(rawRole);
  if (parsed.success) return parsed.data;
  const tagName = element.tagName.toLowerCase();
  if (tagName === 'input' || tagName === 'textarea') return 'textbox';
  if (tagName === 'img') return 'image';
  if (element.hasAttribute('aria-label') && element.querySelector('img') !== null) return 'image';
  return undefined;
}

function readName(element: HTMLElement): string | undefined {
  const labelledBy = element.getAttribute('aria-labelledby');
  const labelledName = labelledBy
    ? labelledBy.split(/\s+/u)
        .map((id) => element.ownerDocument.getElementById(id)?.textContent)
        .map(normalizeText)
        .filter((text): text is string => text !== undefined)
        .join(' ')
    : undefined;
  return normalizeText(labelledName)
    ?? normalizeText(element.getAttribute('aria-label'))
    ?? normalizeText(element.textContent);
}

function readBooleanAria(element: HTMLElement, attribute: string): boolean | undefined {
  const value = element.getAttribute(attribute);
  return value === 'true' ? true : value === 'false' ? false : undefined;
}

function readState(element: HTMLElement): PluginUiSemanticState | undefined {
  const disabled = readBooleanAria(element, 'aria-disabled')
    ?? (element.matches(':disabled') ? true : undefined);
  const busy = readBooleanAria(element, 'aria-busy');
  const selected = readBooleanAria(element, 'aria-selected');
  const checkedValue = element.getAttribute('aria-checked');
  const checked = checkedValue === 'mixed' ? 'mixed' as const : readBooleanAria(element, 'aria-checked');
  const expanded = readBooleanAria(element, 'aria-expanded');
  if ([disabled, busy, selected, checked, expanded].every((value) => value === undefined)) return undefined;
  return Object.freeze({
    ...(disabled === undefined ? {} : { disabled }),
    ...(busy === undefined ? {} : { busy }),
    ...(selected === undefined ? {} : { selected }),
    ...(checked === undefined ? {} : { checked }),
    ...(expanded === undefined ? {} : { expanded }),
  });
}

function readTextFieldFacts(element: HTMLElement): Readonly<{
  label?: string;
  placeholder?: string;
  value?: string;
}> {
  const tagName = element.tagName.toLowerCase();
  if (tagName !== 'input' && tagName !== 'textarea') return {};
  const input = element as HTMLInputElement | HTMLTextAreaElement;
  const label = readName(element);
  const placeholder = normalizeText(input.getAttribute('placeholder'));
  return Object.freeze({
    ...(label === undefined ? {} : { label }),
    ...(placeholder === undefined ? {} : { placeholder }),
    value: input.value,
  });
}

/**
 * Whether the platform has taken this element out of the accessibility tree.
 *
 * A surface that keeps a region MOUNTED but hidden — a retained pane, a stacked
 * composition whose other pane is off screen — is making a real accessibility
 * claim: the reader cannot see it, so a screen reader must not read it and Tab
 * must not enter it. An adapter that reported every element the DOM still holds
 * would answer that claim with the opposite of the truth, and every assertion
 * built on it ("the list is not on screen while the entry is open") would pass
 * for a surface that never hid anything.
 *
 * Hiding is inherited by the subtree and jsdom computes no inherited layout, so
 * the ancestors up to the mount container are walked explicitly. The element's
 * OWN declaration is read rather than a resolved cascade: React Native Web
 * writes the styles this package produces as inline declarations, and asking
 * jsdom to resolve a full cascade for every element of every snapshot costs far
 * more than the class-authored hiding no Happier surface produces.
 *
 * Both platform layout hiding and the explicit accessibility-tree contract hide
 * a node here: `display: none`, `visibility: hidden`, `hidden`, or
 * `aria-hidden="true"` on the node or any ancestor.
 */
function isHiddenFromAccessibilityTree(element: HTMLElement, container: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return true;
    if (node.getAttribute('aria-hidden') === 'true') return true;
    if (node.style.display === 'none' || node.style.visibility === 'hidden') return true;
    if (node === container) break;
  }
  return false;
}

function readSemanticNode(
  element: HTMLElement,
  handle: string,
): PluginUiSemanticAdapterNode | undefined {
  const role = readRole(element);
  if (!role) return undefined;
  const state = readState(element);
  const name = readName(element);
  const textField = readTextFieldFacts(element);
  return Object.freeze({
    handle,
    role,
    ...(name === undefined ? {} : { name }),
    ...(state === undefined ? {} : { state }),
    ...(textField.label === undefined ? {} : { label: textField.label }),
    ...(textField.placeholder === undefined ? {} : { placeholder: textField.placeholder }),
    ...(textField.value === undefined ? {} : { value: textField.value }),
    ...(PRESSABLE_ROLES.has(role) && state?.disabled !== true ? { actions: ['press'] as const } : {}),
  });
}

function semanticTargetMatches(
  node: PluginUiSemanticAdapterNode,
  target: PluginUiSemanticTarget,
): boolean {
  return node.role === target.role
    && node.name === target.name
    && node.state?.disabled === target.state?.disabled
    && node.state?.busy === target.state?.busy
    && node.state?.selected === target.state?.selected
    && node.state?.checked === target.state?.checked
    && node.state?.expanded === target.state?.expanded
    && node.label === target.label
    && node.placeholder === target.placeholder
    && node.value === target.value;
}

function readTextNodes(container: HTMLElement): readonly Readonly<{ content: string }>[] {
  const texts: Readonly<{ content: string }>[] = [];
  // DOM TreeWalker `SHOW_TEXT`; keep traversal owned by the mounted document rather
  // than depending on an ambient DOM global in an external author runner.
  const textNodeFilter = 4;
  const walker = container.ownerDocument.createTreeWalker(container, textNodeFilter);
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    const content = normalizeText(current.textContent);
    if (content === undefined) continue;
    // Text the platform has hidden is not text the reader can reach, for the
    // same reason its enclosing element is not a semantic node.
    const owner = current.parentElement;
    if (owner !== null && isHiddenFromAccessibilityTree(owner, container)) continue;
    texts.push(Object.freeze({ content }));
  }
  return Object.freeze(texts);
}

type SemanticRnwMount = Readonly<{
  container: HTMLElement;
  render(element: ReactNode): Promise<void>;
  unmount(): void;
}>;

type SemanticReactRoot = Readonly<{
  render(element: ReactNode): void;
  unmount(): void;
}>;

async function mountRnw(element: ReactNode): Promise<SemanticRnwMount> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: SemanticReactRoot | undefined;
  try {
    const reactDomClientModule = 'react-dom/client';
    const { createRoot } = await import(reactDomClientModule) as Readonly<{
      createRoot(container: Element): SemanticReactRoot;
    }>;
    await act(async () => {
      root = createRoot(container);
      root.render(element);
    });
    if (!root) throw new Error('The Plugin UI semantic surface did not mount.');
  } catch (error) {
    const partiallyMountedRoot = root;
    try {
      if (partiallyMountedRoot) act(() => { partiallyMountedRoot.unmount(); });
    } finally {
      container.remove();
    }
    throw error;
  }
  const mountedRoot = root;
  if (!mountedRoot) throw new Error('The Plugin UI semantic surface did not mount.');
  let unmounted = false;
  return {
    container,
    async render(next) {
      if (unmounted) throw new Error('The Plugin UI semantic surface is no longer current.');
      // Publishing context is synchronous. Separate async act scopes overlap
      // when host publications arrive together and strand later React updates.
      act(() => { mountedRoot.render(next); });
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      try {
        act(() => { mountedRoot.unmount(); });
      } finally {
        container.remove();
      }
    },
  };
}

/**
 * RNW adapter behind the public semantic testing entry.
 *
 * Only bounded roles, names, states and supported actions cross into the SDK
 * testkit. DOM nodes, React roots and private presentation hosts never do.
 */
export function createPluginUiRnwSemanticSurfaceAdapter(
  options: PluginUiRnwSemanticSurfaceAdapterOptions = {},
): PluginUiSemanticSurfaceAdapter<RenderSurface> {
  return {
    async mount({ surface, context, signal }) {
      if (signal.aborted) throw new Error('The Plugin UI semantic surface was already cancelled.');
      let currentContext = context;
      const detailsPane = options.detailsPane === undefined
        ? undefined
        : createSemanticDetailsPane(options.detailsPane);
      const paneHeader = options.paneHeader === true ? createSemanticPaneHeader() : undefined;
      const presentationHost = options.targetedSurfaces === undefined
        && options.scmFileViewed === undefined
        && options.scmIncludeCoAuthoredBy === undefined
        && options.peopleDirectory === undefined
        && options.sessionStartReadiness === undefined
        && options.sessionStartSetupReadiness === undefined
        && options.changedFilesDisplay === undefined
        && options.changedFilesReview !== true
        && options.find === undefined
        && options.createScrollActivityTracker === undefined
        && options.physicalFocus === undefined
        && options.actionBindings === undefined
        && options.overlays !== true
        && options.sessions !== true
        && options.hostWork !== true
        && options.commentWalk === undefined
        && detailsPane === undefined
        && paneHeader === undefined
        ? undefined
        : createSemanticPresentationHost({
            options,
            readCurrentContext: () => currentContext,
            ...(detailsPane === undefined ? {} : { detailsPane: detailsPane.binding }),
            ...(paneHeader === undefined ? {} : { paneHeader: paneHeader.binding }),
          });
      const renderPage = (renderContext: RenderContext): ReactNode => {
        const page = renderSemanticSurface({
          surface,
          context: renderContext,
          presentationHost,
          ...(options.ephemeralSharedScope === undefined
            ? {}
            : { ephemeralSharedScope: options.ephemeralSharedScope }),
        });
        const content = paneHeader === undefined && detailsPane === undefined ? page : (
          <>
            {paneHeader === undefined ? null : paneHeader.header}
            {page}
            {detailsPane === undefined ? null : detailsPane.pane}
          </>
        );
        return options.strictMode === true ? <StrictMode>{content}</StrictMode> : content;
      };
      const mount = await mountRnw(renderPage(context));
      let revision = 0;
      let disposed = false;
      let disposal: Promise<void> | undefined;
      const elementsByHandle = new Map<string, HTMLElement>();
      const handlesByElement = new WeakMap<HTMLElement, string>();
      let nextHandle = 0;
      const handleForElement = (element: HTMLElement): string => {
        const existing = handlesByElement.get(element);
        if (existing !== undefined) return existing;
        const handle = `element-${nextHandle}`;
        nextHandle += 1;
        handlesByElement.set(element, handle);
        return handle;
      };
      const assertActive = () => {
        if (disposed || signal.aborted) throw new Error('The Plugin UI semantic surface is no longer current.');
      };
      const dispose = (): Promise<void> => {
        if (disposal) return disposal;
        disposed = true;
        disposal = Promise.resolve().then(() => {
          signal.removeEventListener('abort', onAbort);
          elementsByHandle.clear();
          mount.unmount();
        });
        return disposal;
      };
      const onAbort = () => { void dispose(); };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        await dispose();
        throw new Error('The Plugin UI semantic surface was cancelled while mounting.');
      }

      const semanticMount: PluginUiSemanticSurfaceMount = {
        async snapshot() {
          assertActive();
          elementsByHandle.clear();
          const nodes: PluginUiSemanticAdapterNode[] = [];
          for (const element of mount.container.querySelectorAll<HTMLElement>('[role], input, textarea, img, [aria-label]')) {
            if (isHiddenFromAccessibilityTree(element, mount.container)) continue;
            const handle = handleForElement(element);
            const node = readSemanticNode(element, handle);
            if (!node) continue;
            elementsByHandle.set(handle, element);
            nodes.push(node);
          }
          return Object.freeze({
            revision,
            nodes: Object.freeze(nodes),
            texts: readTextNodes(mount.container),
          });
        },
        async update(nextContext: RenderContext) {
          assertActive();
          const previousContext = currentContext;
          currentContext = nextContext;
          try {
            await mount.render(renderPage(nextContext));
          } catch (error) {
            currentContext = previousContext;
            throw error;
          }
          assertActive();
          revision += 1;
          elementsByHandle.clear();
        },
        async invoke({ revision: requestedRevision, handle, action, target }) {
          assertActive();
          if (requestedRevision !== revision || action !== 'press') {
            throw new Error('The Plugin UI semantic target is stale.');
          }
          const element = elementsByHandle.get(handle);
          const node = element ? readSemanticNode(element, handle) : undefined;
          if (
            !element
            || !element.isConnected
            || !mount.container.contains(element)
            || !node
            || !node.actions?.includes('press')
            || !semanticTargetMatches(node, target)
          ) {
            throw new Error('The Plugin UI semantic target is no longer pressable.');
          }
          await act(async () => { element.click(); });
        },
        dispose,
      };
      return semanticMount;
    },
  };
}
