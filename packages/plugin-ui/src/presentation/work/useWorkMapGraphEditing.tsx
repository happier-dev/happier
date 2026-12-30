import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';

import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '../../environment/interactiveTarget.js';
import type { HappierWorkHost, HappierWorkTheme } from './workTheme.js';
import { workMapGraphCurve, type HappierWorkMapGraphEdge, type WorkMapGraphCard, type WorkMapGraphLine } from './workMapGraphLayout.js';

type Point = Readonly<{ x: number; y: number }>;
type Target = Readonly<{ nodeId: string; reason: string | null }>;
type Draft = Readonly<{
  kind: 'connection';
  from: string;
  pointerId: number | null;
  point: Point | null;
  target: Target | null;
}>;
type Editing = Draft | Readonly<{ kind: 'refused'; target: Target }>
  | Readonly<{ kind: 'edge'; edge: HappierWorkMapGraphEdge }> | null;

type EditingOptions = Readonly<{
  cards: readonly WorkMapGraphCard[];
  allCards?: readonly WorkMapGraphCard[];
  lines: readonly WorkMapGraphLine[];
  canvasRef: RefObject<HTMLElement | null>;
  canvasSize: Readonly<{ width: number; height: number }>;
  precisePointer: boolean;
  testIDPrefix: string;
  connectorColor: string;
  theme: HappierWorkTheme;
  Text: HappierWorkHost['Text'];
  focusCard: (nodeId: string) => void;
  labelForNode?: (nodeId: string) => string | undefined;
  onConnect?: (from: string, to: string) => void;
  onDisconnect?: (from: string, to: string) => void;
  refuse?: (from: string, to: string) => string | null;
  removeLabel?: string;
  /** The one card Tab reaches; its own lines are reached beside it, so a large map isn't a walk through every line. */
  tabStop?: string;
}>;

const HANDLE_SIZE = 12;
const HANDLE_HIT_SIZE = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
const EDGE_HIT_WIDTH = 14;

const handleStyle: CSSProperties = {
  position: 'absolute', right: -HANDLE_HIT_SIZE / 2, top: '50%', transform: 'translateY(-50%)',
  width: HANDLE_HIT_SIZE, height: HANDLE_HIT_SIZE, display: 'grid', placeItems: 'center',
  zIndex: 1, cursor: 'crosshair',
};

function rightPort(card: WorkMapGraphCard): Point {
  return { x: card.x + card.width, y: card.y + card.height / 2 };
}

function leftPort(card: WorkMapGraphCard): Point {
  return { x: card.x, y: card.y + card.height / 2 };
}

function nextCard(cards: readonly WorkMapGraphCard[], origin: WorkMapGraphCard, key: string): WorkMapGraphCard | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return null;
  let nearest: WorkMapGraphCard | null = null;
  let nearestDistance = Infinity;
  for (const card of cards) {
    const dx = card.x + card.width / 2 - (origin.x + origin.width / 2);
    const dy = card.y + card.height / 2 - (origin.y + origin.height / 2);
    const primary = key === 'ArrowLeft' ? -dx : key === 'ArrowRight' ? dx : key === 'ArrowUp' ? -dy : dy;
    if (primary <= 0) continue;
    const distance = dx * dx + dy * dy;
    if (distance < nearestDistance) {
      nearest = card;
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function useWorkMapGraphEditing({
  cards, allCards = cards, lines, canvasRef, canvasSize, precisePointer, testIDPrefix, connectorColor, theme, Text,
  focusCard, labelForNode, onConnect, onDisconnect, refuse, removeLabel, tabStop,
}: EditingOptions) {
  const cardsById = useMemo(() => new Map(cards.map((card) => [card.nodeId, card])), [cards]);
  const allCardsById = useMemo(() => new Map(allCards.map((card) => [card.nodeId, card])), [allCards]);
  // Capture owns a gesture until one terminal event consumes it. Keep the event value current even
  // if another pointer-up or lost-capture arrives before React paints the cleared preview.
  const current = useRef<Editing>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const update = useCallback((next: Editing) => {
    current.current = next;
    setEditing(next);
  }, []);

  const cancel = useCallback((draft: Draft) => {
    update(null);
    const canvas = canvasRef.current;
    if (draft.pointerId !== null && canvas?.hasPointerCapture?.(draft.pointerId)) {
      canvas.releasePointerCapture(draft.pointerId);
    }
  }, [canvasRef, update]);

  useLayoutEffect(() => {
    const draft = current.current;
    if (draft?.kind === 'connection' && (!onConnect || !cardsById.has(draft.from)
      || (draft.pointerId !== null && !precisePointer))) cancel(draft);
  }, [cancel, cardsById, onConnect, precisePointer]);

  function targetFor(draft: Draft, nodeId: string | null): Target | null {
    if (nodeId === null || draft.from === nodeId) return null;
    return { nodeId, reason: refuse?.(draft.from, nodeId) ?? null };
  }

  function finish(draft: Draft, target: Target | null) {
    cancel(draft);
    if (target === null) return;
    if (target.reason !== null) {
      update({ kind: 'refused', target });
      return;
    }
    onConnect?.(draft.from, target.nodeId);
  }

  function pointerLocation(event: PointerEvent<HTMLElement>) {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    const point = {
      x: (event.clientX - bounds.left) * canvasSize.width / bounds.width,
      y: (event.clientY - bounds.top) * canvasSize.height / bounds.height,
    };
    // Capture retargets pointer events to the canvas. The hit test also accounts for its scroll clip.
    const document = canvas.ownerDocument;
    const inside = typeof document.elementFromPoint !== 'function'
      || canvas.contains(document.elementFromPoint(event.clientX, event.clientY));
    const card = inside ? cards.find(({ x, y, width, height }) =>
      point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height) : undefined;
    return { point, nodeId: card?.nodeId ?? null };
  }

  const canvasPointerProps = {
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const draft = current.current;
      if (draft?.kind !== 'connection' || draft.pointerId !== event.pointerId) return;
      const { point, nodeId } = pointerLocation(event);
      const target = draft.target?.nodeId === nodeId ? draft.target : targetFor(draft, nodeId);
      update({ ...draft, point, target });
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const draft = current.current;
      if (draft?.kind !== 'connection' || draft.pointerId !== event.pointerId) return;
      finish(draft, targetFor(draft, pointerLocation(event).nodeId));
    },
    onPointerCancel: cancelPointer,
    onLostPointerCapture: cancelPointer,
  };

  function cancelPointer(event: PointerEvent<HTMLElement>) {
    const draft = current.current;
    if (draft?.kind === 'connection' && draft.pointerId === event.pointerId) cancel(draft);
  }

  const renderConnectionHandle = useCallback((nodeId: string) => {
    if (!precisePointer || !onConnect || !cardsById.has(nodeId)) return null;
    return (
      <span
        data-testid={`${testIDPrefix}-connect-${nodeId}`}
        aria-hidden="true"
        style={handleStyle}
        onPointerDown={(event) => {
          const canvas = canvasRef.current;
          if (!canvas || event.pointerType === 'touch' || event.button !== 0 || current.current?.kind === 'connection') return;
          event.preventDefault();
          event.stopPropagation();
          canvas.setPointerCapture?.(event.pointerId);
          focusCard(nodeId);
          update({ kind: 'connection', from: nodeId, pointerId: event.pointerId, point: null, target: null });
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <span style={{ width: HANDLE_SIZE, height: HANDLE_SIZE, borderRadius: '50%', boxSizing: 'border-box',
          border: `1px solid ${connectorColor}`, background: theme.colors.surface, pointerEvents: 'none' }} />
      </span>
    );
  }, [canvasRef, cardsById, connectorColor, focusCard, onConnect, precisePointer, testIDPrefix, theme.colors.surface, update]);

  /** A card that takes the keyboard ends a line's selection. */
  function onCardFocus() {
    if (current.current?.kind === 'edge') update(null);
  }

  function onCardKeyDown(nodeId: string, key: string): boolean {
    const draft = current.current;
    if (key === 'Escape' && draft !== null) {
      if (draft.kind === 'connection') cancel(draft);
      else update(null);
      return true;
    }
    const card = cardsById.get(nodeId);
    if (!onConnect || !card) return false;
    if ((key === 'c' || key === 'C') && draft?.kind !== 'connection') {
      update({ kind: 'connection', from: nodeId, pointerId: null, point: null, target: null });
      return true;
    }
    if (draft?.kind !== 'connection' || draft.pointerId !== null) return false;
    if (key === 'Enter') {
      finish(draft, targetFor(draft, nodeId));
      return true;
    }
    if (!key.startsWith('Arrow')) return false;
    const next = nextCard(cards, card, key);
    if (next !== null) {
      const target = targetFor(draft, next.nodeId);
      update({ ...draft, point: leftPort(next), target });
      focusCard(next.nodeId);
    }
    return true;
  }

  function moveFocusFrom(nodeId: string, key: string): boolean {
    const origin = allCardsById.get(nodeId);
    if (!origin) return false;
    const next = nextCard(allCards, origin, key);
    if (!next) return false;
    focusCard(next.nodeId);
    return true;
  }

  const remove = useCallback((line: WorkMapGraphLine) => {
    update(null);
    focusCard(line.from);
    onDisconnect?.(line.edge.from, line.edge.to);
  }, [focusCard, onDisconnect, update]);

  const lineTabStop = editing?.kind === 'edge' ? editing.edge.from : tabStop;
  const edgeHitPaths = useMemo(() => onDisconnect ? lines.map((line) => {
    const { edge } = line;
    const from = labelForNode?.(edge.from);
    const to = labelForNode?.(edge.to);
    const select = () => update({ kind: 'edge', edge });
    return (
      <path
        key={JSON.stringify([edge.from, edge.to])}
        data-testid={`${testIDPrefix}-edge-${edge.from}-${edge.to}`}
        role="button"
        aria-label={[removeLabel, from, to].filter(Boolean).join(' · ')}
        tabIndex={edge.from === lineTabStop ? 0 : -1}
        d={line.path}
        fill="none"
        stroke="transparent"
        strokeWidth={EDGE_HIT_WIDTH}
        pointerEvents={precisePointer ? 'stroke' : 'none'}
        style={{ cursor: 'pointer' }}
        onFocus={select}
        onPointerDown={(event) => { if (event.pointerType === 'touch') event.preventDefault(); }}
        onClick={(event) => {
          if ('pointerType' in event.nativeEvent && event.nativeEvent.pointerType === 'touch') return;
          event.stopPropagation();
          select();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Delete') {
            if (!event.repeat) remove(line);
          } else if (event.key === 'Enter' || event.key === ' ') {
            select();
          } else if (event.key === 'Escape') {
            update(null);
            focusCard(line.from);
          } else {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
        }}
      />
    );
  }) : null, [focusCard, labelForNode, lines, lineTabStop, onDisconnect, precisePointer, remove, removeLabel, testIDPrefix, update]);

  const draft = editing?.kind === 'connection' ? editing : null;
  const origin = draft ? cardsById.get(draft.from) : undefined;
  const target = editing?.kind === 'refused' ? editing.target : draft?.target ?? null;
  const refusedCard = target?.reason != null ? cardsById.get(target.nodeId) : undefined;
  const selectedLine = editing?.kind === 'edge' && onDisconnect
    ? lines.find(({ edge }) => edge.from === editing.edge.from && edge.to === editing.edge.to)
    : undefined;
  const livePath = draft && origin ? (
    <path
      data-testid={`${testIDPrefix}-live-edge`}
      d={workMapGraphCurve(rightPort(origin), draft.point ?? rightPort(origin))}
      fill="none"
      stroke={refusedCard ? theme.colors.danger.foreground : theme.colors.text}
      strokeWidth={1.5}
      aria-hidden="true"
      pointerEvents="none"
    />
  ) : null;

  const overlayStyle: CSSProperties = {
    position: 'absolute', zIndex: 2, borderRadius: theme.radii.control,
    background: theme.colors.surface, padding: `${theme.spacing.xsmall}px ${theme.spacing.small}px`,
    border: `1px solid ${theme.colors.border}`,
  };

  const edgeRemoveControl = (
    <>
      {selectedLine && removeLabel ? (
        <button
          type="button"
          data-testid={`${testIDPrefix}-remove-edge`}
          style={{ ...overlayStyle, left: selectedLine.middle.x, top: selectedLine.middle.y,
            transform: 'translate(-50%, -50%)', cursor: 'pointer', whiteSpace: 'nowrap' }}
          onClick={(event) => { event.stopPropagation(); remove(selectedLine); }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            update(null);
            focusCard(selectedLine.from);
          }}
        ><Text role="mapDetail" style={{ color: theme.colors.text }}>{removeLabel}</Text></button>
      ) : null}
      {onConnect ? (
        <span
          role="status"
          style={refusedCard ? { ...overlayStyle, left: refusedCard.x, top: refusedCard.y + refusedCard.height, pointerEvents: 'none' }
            : { position: 'absolute', width: 0, height: 0 }}
        >{refusedCard && target?.reason ? (
          <Text role="mapDetail" style={{ color: theme.colors.danger.textForeground ?? theme.colors.danger.foreground }}>{target.reason}</Text>
        ) : null}</span>
      ) : null}
    </>
  );

  return {
    canvasPointerProps, renderConnectionHandle, onCardFocus, onCardKeyDown, moveFocusFrom, target,
    livePath, edgeHitPaths, edgeRemoveControl, selectedEdgePath: selectedLine?.path ?? null,
  };
}
