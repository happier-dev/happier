import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { EntityDropOutcomeV1, JsonValue } from '@happier-dev/plugin-sdk';
import { Platform, View } from 'react-native';
import type { HappierStyleProp } from '../presentation/portableTypes.js';
import { bindHostedEntityDragSource, bindHostedEntityDropTarget } from '@happier-dev/plugin-sdk/ui/client';
import type { PluginHostedEntityDragSourceMount } from '@happier-dev/plugin-sdk/ui/client';
import type { PluginUiEntityDropDestinationV1, PluginUiEntityDragDropStateV1 } from '@happier-dev/plugin-sdk/ui';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { usePluginHostApi } from '../hostApi/context.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { HappierDragGripTrigger } from '../presentation/interaction/DragGrip.js';
import { HappierDropTargetOutline } from '../presentation/interaction/DropTargetOutline.js';
import { HappierStagedMoveDock, type HappierReleasePreviewHost } from '../presentation/interaction/ReleasePreview.js';
import { resolveHappierStagedMoveKey, resolveHappierDropChooserSections } from '../presentation/interaction/dragDrop.js';
import { describeHappierDropAnnouncement, describeHappierDropOutcome, resolveHappierStagedMoveHints, type HappierDropOutcomeVocabulary } from '../presentation/interaction/dropOutcome.js';
import { HappierText } from '../presentation/text/Text.js';
import { HostedAnchoredMenu } from './Overlay.js';
import { ListItemSelectionContext } from './List.js';
import { HappierRowOperationContext } from '../presentation/collection/rowOperation.js';

const HostedPreviewText: HappierReleasePreviewHost['Text'] = props => <HappierText {...props} />;
// A hosted realm has no host icon pack: the outcome's words carry it, never a stand-in mark.
const HOSTED_PREVIEW_HOST: HappierReleasePreviewHost = { Text: HostedPreviewText, renderGlyph: () => null };

/** The hosted realm's words for the one outcome presenter; the host realm words its own the same way. */
function hostedDropVocabulary(translate: ReturnType<typeof usePluginTranslation>): HappierDropOutcomeVocabulary {
  return {
    pendingDetail: translate('entityDrag.pending', 'Waiting to confirm'),
    refusedTitle: translate('entityDrag.cantMoveHere', 'Can’t move it here'),
    lateRefusalTitle: (effect) => `${effect.preview.verb} · ${translate('entityDrag.refused', 'didn’t go through')}`,
    unknownTitle: (effect) => `${effect.preview.verb} · ${translate('entityDrag.unknown', 'not sure it went through')}`,
    unknownDetail: translate('entityDrag.unknownDetail', 'Check in a moment before trying again'),
  };
}
const destinationKey = (destination: PluginUiEntityDropDestinationV1) => `${destination.targetId}\u0000${JSON.stringify(destination.destination ?? null)}`;
function gripGlyph(color: string, size: number): ReactNode {
  return <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden>{[4, 9, 14].flatMap(y => [6, 12].map(x => <circle key={`${x}:${y}`} cx={x} cy={y} r="1.4" fill={color} />))}</svg>;
}

const HostedDropParent = createContext<string | undefined>(undefined);
const EMPTY_CHOOSER_SECTIONS: ReturnType<typeof resolveHappierDropChooserSections> = Object.freeze([]);
const DROP_TARGET_BASE_STYLE = Object.freeze({ position: 'relative' as const });
const DROP_OUTLINE_STYLE = Object.freeze({ position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0 });
function HostedDragSource(props: DragSourceProps): ReactElement {
  const hostApi = usePluginHostApi();
  const element = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLElement | null>(null);
  const mount = useRef<PluginHostedEntityDragSourceMount | null>(null);
  const staged = useRef(false);
  // The row owns pickup keys during the hosted round trip; Escape must also retire its continuation.
  const pendingPickup = useRef<AbortController | null>(null);
  const chosenIndex = useRef(0);
  const [destinations, setDestinations] = useState<readonly PluginUiEntityDropDestinationV1[]>([]);
  const destinationsRef = useRef(destinations);
  destinationsRef.current = destinations;
  const [chosen, setChosen] = useState<Readonly<{
    phase: 'carrying' | 'pending';
    admission: PluginUiEntityDropDestinationV1['admission'];
  }> | null>(null);
  const [chooser, setChooser] = useState(false);
  const theme = usePluginTheme();
  const translate = usePluginTranslation();
  const mountId = useId();
  const reference = useRef(props.reference);
  const referenceRevision = useRef(0);
  const onDropOutcome = useRef(props.onDropOutcome);
  onDropOutcome.current = props.onDropOutcome;
  if (reference.current !== props.reference && !sameStrictJsonValue(reference.current, props.reference, { omitUndefinedObjectMembers: true })) {
    referenceRevision.current += 1;
  }
  reference.current = props.reference;
  const referenceKey = referenceRevision.current;
  useEffect(() => {
    if (!element.current || props.disabled) return;
    let settled = false;
    const binding = bindHostedEntityDragSource({ hostApi, element: element.current, mountId, sourceId: props.sourceId, reference: reference.current, ...(grip.current ? { handle: grip.current } : {}),
      onState: state => {
        if (state.current && state.phase === 'settled' && state.outcome) {
          if (!settled) { settled = true; onDropOutcome.current?.(state.outcome); }
        } else settled = false;
        setDestinations(state.destinations); destinationsRef.current = state.destinations;
        if (!state.current || (staged.current && (state.phase === 'idle' || state.phase === 'settled'))) {
          pendingPickup.current?.abort(); pendingPickup.current = null;
          staged.current = false; setChosen(null); setChooser(false);
        } else if (state.admission === null) setChosen(null);
        else {
          const { phase, admission } = state;
          if (phase === 'carrying' || phase === 'pending') {
            setChosen(previous => previous ? { phase, admission } : previous);
          }
        }
      },
      onError: () => { element.current?.setAttribute('draggable', 'false'); } });
    mount.current = binding;
    void binding.ready.catch(() => undefined);
    return () => { pendingPickup.current?.abort(); pendingPickup.current = null; staged.current = false; mount.current = null; setChosen(null); setChooser(false); binding.dispose(); };
  }, [hostApi, mountId, props.sourceId, referenceKey, props.disabled, props.organizing]);
  const reset = () => { pendingPickup.current?.abort(); pendingPickup.current = null; staged.current = false; setChosen(null); setChooser(false); };
  const pickUp = async () => {
    const binding = mount.current;
    if (!binding || pendingPickup.current !== null || staged.current) return;
    const pickup = new AbortController();
    pendingPickup.current = pickup;
    try {
      if (!await binding.ready || pickup.signal.aborted || mount.current !== binding) return;
      const places = await binding.destinations();
      if (pickup.signal.aborted || mount.current !== binding || !places.accepted) return;
      const values = places.destinations ?? [];
      setDestinations(values); destinationsRef.current = values;
      const started = await binding.beginKeyboard();
      if (pickup.signal.aborted || mount.current !== binding || !started.accepted) return;
      staged.current = true; chosenIndex.current = 0;
      const first = values[0];
      if (first) { await binding.choose(first); if (!pickup.signal.aborted && mount.current === binding) setChosen({ phase: 'carrying', admission: first.admission }); }
    } finally {
      if (pendingPickup.current === pickup) pendingPickup.current = null;
    }
  };
  const vocabulary = useMemo(() => chosen ? hostedDropVocabulary(translate) : null, [chosen, translate]);
  const outcome = chosen && vocabulary ? describeHappierDropOutcome(chosen, vocabulary)
    ?? { tone: 'refused' as const, title: vocabulary.refusedTitle } : null;
  const announcement = outcome ? describeHappierDropAnnouncement(outcome) : null;
  const carrying = chosen?.phase === 'carrying';
  const hints = useMemo(() => carrying ? resolveHappierStagedMoveHints({ rtl: element.current?.ownerDocument.dir === 'rtl', labels: {
    choose: translate('entityDrag.choose', 'Choose'), drop: translate('entityDrag.drop', 'Drop'),
    cancel: translate('entityDrag.cancel', 'Cancel'), escapeKey: translate('entityDrag.escapeKey', 'esc'),
  } }) : [], [carrying, translate]);
  const sections = useMemo(() => chooser ? resolveHappierDropChooserSections({ unavailableTitle: translate('entityDrag.unavailable', 'Unavailable'), options: destinations.map(destination => ({
    id: destinationKey(destination), label: destination.label ?? (destination.admission.status === 'allowed' ? destination.admission.effect.preview.target : destination.admission.reason.message), group: destination.group,
    ...(destination.admission.status === 'refused' ? { refusedReason: destination.admission.reason.message } : {}),
  })) }) : EMPTY_CHOOSER_SECTIONS, [chooser, destinations, translate]);
  const handleKeyDown = (key: string, repeat: boolean): boolean => {
    if (pendingPickup.current !== null) {
      const intent = resolveHappierStagedMoveKey({ key, staged: true, repeat, rtl: element.current?.ownerDocument.dir === 'rtl' });
      if (intent === null) return false;
      if (intent === 'cancel') { void mount.current?.cancel(); reset(); }
      return true;
    }
    const intent = resolveHappierStagedMoveKey({ key, staged: staged.current, repeat, rtl: element.current?.ownerDocument.dir === 'rtl' });
    if (!intent || !mount.current) return false;
    if (intent === 'pickUp') { void pickUp(); return true; }
    if (intent === 'cancel') { void mount.current.cancel(); reset(); return true; }
    if (chosen?.phase === 'pending') return true;
    if (intent === 'drop') { const binding = mount.current; void binding.commit().then(() => { if (mount.current === binding) reset(); }); return true; }
    const values = destinationsRef.current;
    const direction = intent === 'previous' || intent === 'out' ? -1 : 1;
    chosenIndex.current = Math.min(Math.max(0, chosenIndex.current + direction), Math.max(0, values.length - 1));
    const destination = values[chosenIndex.current];
    if (destination) { setChosen({ phase: 'carrying', admission: destination.admission }); void mount.current.choose(destination); }
    return true;
  };
  const rowOpHandlers = useRef({ pickUp, handleKeyDown, disabled: props.disabled === true });
  rowOpHandlers.current = { pickUp, handleKeyDown, disabled: props.disabled === true };
  const moveLabel = translate('entityDrag.move', 'Move item');
  const disabled = props.disabled === true;
  const rowOperation = useMemo(() => ({
    id: 'entity.move', label: moveLabel, disabled,
    onSelect: () => { if (!staged.current) void rowOpHandlers.current.pickUp(); },
    onKeyDown: (key: string, event: unknown) => {
      if (rowOpHandlers.current.disabled) return false;
      const input = event as Readonly<{ repeat?: boolean }>;
      return (staged.current || pendingPickup.current !== null) && rowOpHandlers.current.handleKeyDown(key, input.repeat === true);
    },
  }), [disabled, moveLabel]);
  return <HappierRowOperationContext.Provider value={rowOperation}><div ref={element} data-testid={props.testID} role="group" aria-label={translate('entityDrag.move', 'Move item')} tabIndex={props.disabled ? undefined : props.tabIndex ?? 0} onKeyDown={event => {
    if (event.target !== event.currentTarget || !handleKeyDown(event.key, event.repeat)) return;
    event.preventDefault(); event.stopPropagation();
  }}>{props.children}<div role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{announcement ?? ''}</div>
    {props.organizing && !props.disabled ? <HappierDragGripTrigger
      controlRef={node => { grip.current = node instanceof HTMLElement ? node : null; }}
      testID={props.testID ? `${props.testID}-grip` : undefined} accessibilityLabel={translate('entityDrag.move', 'Move item')}
      expanded={chooser} density="touch"
      tabIndex={props.tabIndex}
      colors={{ glyph: theme.colors.secondaryText, activeGlyph: theme.colors.accent, activeFill: theme.colors.control, hoverFill: theme.colors.control, focusRing: theme.colors.focus }}
      onKeyDown={(key, event) => handleKeyDown(key, typeof event === 'object' && event !== null && 'repeat' in event && event.repeat === true)}
      renderGlyph={gripGlyph} onPress={() => {
      const binding = mount.current;
      if (!binding || staged.current) return;
      void binding.destinations().then(result => { if (mount.current === binding && result.accepted) { setDestinations(result.destinations ?? []); setChooser(true); } });
    }} /> : null}
    {outcome ? <HappierStagedMoveDock outcome={outcome} hints={hints} colors={{ surface: theme.colors.surface, border: theme.colors.border, divider: theme.colors.divider, text: theme.colors.text, textSecondary: theme.colors.secondaryText, accent: theme.colors.accent, allowedFill: theme.colors.control, refusedFill: theme.colors.controlDisabled, keycapFill: theme.colors.control, shadow: theme.colors.overlay }} host={HOSTED_PREVIEW_HOST} /> : null}
    {chooser ? <HostedAnchoredMenu anchorRef={grip} onOpenChange={setChooser} accessibilityLabel={translate('entityDrag.choose', 'Choose destination')}
      items={sections.filter(section => section.title === undefined).flatMap(section => section.options.map(option => ({ id: option.id, label: option.label, subtitle: option.detail, disabled: option.disabled })))}
      groups={sections.filter(section => section.title !== undefined).map(section => ({ id: section.id, accessibilityLabel: section.title!, items: section.options.map(option => ({ id: option.id, label: option.label, subtitle: option.detail, disabled: option.disabled })) }))}
      onSelect={id => {
        const destination = destinationsRef.current.find(value => destinationKey(value) === id); const binding = mount.current;
        if (destination && binding) void binding.perform(destination).then(() => { if (mount.current === binding) reset(); });
      }} /> : null}
  </div></HappierRowOperationContext.Provider>;
}
function HostedDropTarget(props: DropTargetProps): ReactElement {
  const hostApi = usePluginHostApi();
  const theme = usePluginTheme();
  const [feedback, setFeedback] = useState<PluginUiEntityDragDropStateV1 | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const mountId = useId();
  const parentId = useContext(HostedDropParent);
  const targetInput = useRef(props.input);
  const inputRevision = useRef(0);
  const prevInput = targetInput.current ?? null;
  const nextInput = props.input ?? null;
  if (prevInput !== nextInput && !sameStrictJsonValue(prevInput, nextInput, { omitUndefinedObjectMembers: true })) {
    inputRevision.current += 1;
  }
  targetInput.current = props.input;
  const inputKey = inputRevision.current;
  useEffect(() => {
    if (!element.current || props.disabled) return;
    const mount = bindHostedEntityDropTarget({ hostApi, element: element.current, mountId, targetId: props.targetId,
      onState: setFeedback,
      ...(targetInput.current === undefined ? {} : { input: targetInput.current }), ...(parentId === undefined ? {} : { parentId }) });
    void mount.ready.catch(() => undefined);
    return () => { setFeedback(null); mount.dispose(); };
  }, [hostApi, mountId, parentId, props.targetId, inputKey, props.disabled]);
  const setElementRef = useCallback((node: unknown) => {
    element.current = node instanceof HTMLDivElement ? node : null;
  }, []);
  const active = !props.disabled && feedback?.current && feedback.admission?.status === 'allowed' && (feedback.phase === 'carrying' || feedback.phase === 'pending');
  const outlineColors = useMemo(() => ({ border: theme.colors.accent, background: theme.colors.control }), [theme.colors.accent, theme.colors.control]);
  return <HostedDropParent.Provider value={props.disabled ? parentId : mountId}><View ref={setElementRef} testID={props.testID} aria-busy={Boolean(active && feedback?.phase === 'pending')} style={[DROP_TARGET_BASE_STYLE, props.style]}>{props.children}
    {active ? <HappierDropTargetOutline testID={props.testID ? `${props.testID}-outline` : undefined} colors={outlineColors} style={DROP_OUTLINE_STYLE} /> : null}
  </View></HostedDropParent.Provider>;
}

/** An instance of this plugin's manifest-declared source, never a caller-built host identity. */
export type DragSourceProps = Readonly<{
  sourceId: string;
  reference: JsonValue;
  children: ReactNode;
  disabled?: boolean;
  /** Touch dragging is offered only while the surrounding list is intentionally organizing. */
  organizing?: boolean;
  /** Sequential keyboard access; composite rows expose Move through their own menu and shortcut. */
  tabIndex?: -1 | 0;
  testID?: string;
  /** Observe the original effect's settlement to reread domain data; never replay it. */
  onDropOutcome?: (outcome: EntityDropOutcomeV1) => void;
}>;

/** A mounted instance of this plugin's declared target; its registration resolves admitted Actions. */
export type DropTargetProps = Readonly<{
  targetId: string;
  input?: JsonValue;
  children: ReactNode;
  disabled?: boolean;
  /** Geometry of the target itself, including an empty Collection column. */
  style?: HappierStyleProp;
  testID?: string;
}>;

/** Physical input, reference validation and retirement belong to the mounted host. */
export function DragSource(props: DragSourceProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const row = useContext(ListItemSelectionContext);
  const input = row === null ? props : { ...props, tabIndex: -1 as const };
  return <>{host?.renderDragSource ? host.renderDragSource(input) : Platform.OS === 'web' ? <HostedDragSource {...input} /> : props.children}</>;
}

/** Every presentation realm rejoins the same target registry and Action admission owner. */
export function DropTarget(props: DropTargetProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  return <>{host?.renderDropTarget ? host.renderDropTarget(props) : Platform.OS === 'web' ? <HostedDropTarget {...props} /> : props.children}</>;
}
