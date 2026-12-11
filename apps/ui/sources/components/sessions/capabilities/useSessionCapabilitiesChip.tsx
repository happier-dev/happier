import * as React from 'react';
import { useWindowHeight } from '@/utils/platform/useWindowHeight';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { Metadata } from '@happier-dev/session-core/state';

import type { CapabilityCost } from '@/components/capabilities/facts/CapabilityFacts';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type {
  AgentInputExtraActionChip,
  AgentInputStatusBadge,
} from '@/components/sessions/agentInput/agentInputContracts';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { useSkillComposerSource } from '@/sync/domains/skills/useSkillComposerSource';
import type { SkillComposerSource } from '@/sync/domains/skills/skillComposerGroups';
import { t } from '@/text';

import {
  createCapabilitiesActionChip,
  SESSION_CAPABILITIES_POPOVER_HEIGHT_RATIO,
} from './createCapabilitiesActionChip';
import {
  SessionCapabilitiesContent,
  type SessionCapabilitiesChange,
  type SessionCapabilitiesUndo,
} from './SessionCapabilitiesContent';
import {
  buildSessionCapabilitiesModel,
  type SessionCapabilitiesChipSummary,
  type SessionCapabilitiesLastKnown,
  type SessionCapabilitiesModel,
  type SessionCapabilitiesModelInput,
} from './sessionCapabilitiesModel';
import { useSessionCapabilitiesOpenRequest } from './sessionCapabilitiesRoute';
import { useSessionCapabilityRestart } from './sessionCapabilityRestart';
import {
  useExistingSessionCapabilitiesPopover,
  useNewSessionCapabilitiesPopover,
  type NewSessionCapabilitiesDraft,
  type SessionCapabilitiesTarget,
} from './useSessionCapabilitiesPopover';

import { CLOSED_DETAIL, useSessionCapabilitiesDetail, type Detail, type SheetTarget, type ModelInput } from './useSessionCapabilitiesDetail';
export { CLOSED_DETAIL, useSessionCapabilitiesDetail, type SheetTarget } from './useSessionCapabilitiesDetail';
type Base = Omit<
  SessionCapabilitiesModelInput,
  keyof Detail | keyof ModelInput
>;

function asSessionMetadata(value: unknown): Metadata | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : null;
}

type SheetPropsSnapshot = Readonly<{
  serverId: string | null;
  base: Base;
  modelInput: ModelInput;
  onChange: SessionCapabilitiesChange;
  onRetry: (factsKey?: string) => void;
  machineName: string;
  target: SheetTarget;
  undo?: SessionCapabilitiesUndo | null;
  /** What the chip remembers of this Session's last sheet (read once, when the sheet opens). */
  readKnown: () => SessionCapabilitiesLastKnown | null;
  onKnown: (known: SessionCapabilitiesLastKnown) => void;
}>;

type SheetPropsStore = Readonly<{
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => SheetPropsSnapshot;
}>;

/** The open sheet: mounts the detail owners, projects the full model and renders the shared body. */
function SessionCapabilitiesSheet(
  props: Readonly<{
    store: SheetPropsStore;
    onAttention: (attention: boolean) => void;
    maxHeight: number;
  }>,
) {
  const sheetProps = React.useSyncExternalStore(
    props.store.subscribe,
    props.store.getSnapshot,
    props.store.getSnapshot,
  );
  const router = useRouter();
  const height = useWindowHeight();
  const sheetMaxHeight = Math.min(
    props.maxHeight,
    Math.round(height * SESSION_CAPABILITIES_POPOVER_HEIGHT_RATIO),
  );
  const [known] = React.useState(sheetProps.readKnown);
  const { detail, renderMark } = useSessionCapabilitiesDetail(
    sheetProps.serverId,
    sheetProps.base.machineOnline === undefined ? true : sheetProps.base.machineOnline,
    sheetProps.onRetry,
    sheetProps.target,
    sheetProps.modelInput,
    sheetProps.machineName,
    known?.costs,
  );
  const model = React.useMemo(
    () =>
      buildSessionCapabilitiesModel({
        ...sheetProps.base,
        ...detail,
        ...sheetProps.modelInput,
      }),
    [sheetProps.base, detail, sheetProps.modelInput],
  );
  const { onAttention } = props;
  React.useLayoutEffect(
    () => onAttention(model.attention),
    [onAttention, model.attention],
  );
  // The chip keeps what this sheet now knows, so the next open holds its size and its cost facts.
  const { onKnown } = sheetProps;
  const { view } = sheetProps.modelInput;
  React.useEffect(() => {
    if (view === null) return;
    const costs = new Map<string, CapabilityCost>();
    for (const item of [...view.skills.items, ...view.mcp.items]) {
      const cost = detail.cost?.(item.kind, item.id);
      if (cost) costs.set(`${item.kind}:${item.id}`, cost);
    }
    onKnown({ rows: { skills: model.groups[0].rows.length, mcp: model.groups[1].rows.length }, costs });
  }, [view, detail, model.groups, onKnown]);
  const onOpen = React.useCallback(
    (destination: 'skills' | 'mcp') =>
      router.push(
        (destination === 'skills'
          ? SETTINGS_ROUTES.skills
          : SETTINGS_ROUTES.mcp) as never,
      ),
    [router],
  );
  return (
    <SessionCapabilitiesContent
      model={model}
      onChange={sheetProps.onChange}
      undo={sheetProps.undo}
      onRetry={sheetProps.onRetry}
      onOpen={onOpen}
      renderMark={renderMark}
      machineName={sheetProps.machineName}
      maxHeight={sheetMaxHeight}
      knownRows={known?.rows}
      testID="session-capabilities"
    />
  );
}

function useCapabilitiesChip(
  params: Readonly<{
    placementId?: string;
    /** A draft's own attached-skill count (its selection), known before any preview. */
    attachedSkills?: number;
    summary: SessionCapabilitiesChipSummary;
    modelInput: ModelInput;
    base: Base;
    stabilityKey: string;
    serverId: string | null;
    machineName: string;
    onChange: SessionCapabilitiesChange;
    onRetry: (factsKey?: string) => void;
    demandPreview: () => void;
    openRequest?: Readonly<{ consume: () => void }> | null;
    target: SheetTarget;
    undo?: SessionCapabilitiesUndo | null;
  }>,
): AgentInputExtraActionChip {
  // Last known from the open sheet; the closed chip reads no statuses of its own.
  const [sheetAttention, setSheetAttention] = React.useState(false);
  const {
    summary,
    modelInput,
    base,
    stabilityKey,
    serverId,
    machineName,
    onChange,
    onRetry,
    demandPreview,
    openRequest,
    target,
    undo,
  } = params;
  // Unknown is never zero: until the first preview the chip names what it holds, not "0 skills".
  // A draft that holds skills names them before its preview ("1 skill"); the preview's own label takes over once loaded.
  const attachedSkills = params.attachedSkills ?? 0;
  const label = modelInput.view ? summary.chipLabel
    : attachedSkills > 0 ? t('capabilities.session.counts', { skills: attachedSkills, mcp: 0 })
      : `${t('capabilities.skills.title')} · MCP`;
  const attention = summary.attention || sheetAttention;
  // What this Session's sheet last knew (its rows and cost facts), in memory only: the chip outlives the open sheet.
  const knownRef = React.useRef<Readonly<{ key: string; known: SessionCapabilitiesLastKnown }> | null>(null);
  const readKnown = React.useCallback(
    () => (knownRef.current?.key === stabilityKey ? knownRef.current.known : null),
    [stabilityKey],
  );
  const onKnown = React.useCallback(
    (known: SessionCapabilitiesLastKnown) => {
      knownRef.current = { key: stabilityKey, known };
    },
    [stabilityKey],
  );
  const sheetStoreRef = React.useRef<{
    current: SheetPropsSnapshot;
    listeners: Set<() => void>;
    store: SheetPropsStore;
  } | null>(null);
  const nextSheetProps: SheetPropsSnapshot = {
    serverId,
    base,
    modelInput,
    onChange,
    onRetry,
    machineName,
    target,
    undo,
    readKnown,
    onKnown,
  };
  if (sheetStoreRef.current === null) {
    const listeners = new Set<() => void>();
    sheetStoreRef.current = {
      current: nextSheetProps,
      listeners,
      store: {
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        getSnapshot: () => sheetStoreRef.current!.current,
      },
    };
  }
  const sheetStoreBox = sheetStoreRef.current;
  const sheetPropsChanged =
    sheetStoreBox.current.serverId !== nextSheetProps.serverId ||
    sheetStoreBox.current.base !== nextSheetProps.base ||
    sheetStoreBox.current.modelInput !== nextSheetProps.modelInput ||
    sheetStoreBox.current.onChange !== nextSheetProps.onChange ||
    sheetStoreBox.current.onRetry !== nextSheetProps.onRetry ||
    sheetStoreBox.current.machineName !== nextSheetProps.machineName ||
    sheetStoreBox.current.target !== nextSheetProps.target ||
    sheetStoreBox.current.undo !== nextSheetProps.undo ||
    sheetStoreBox.current.readKnown !== nextSheetProps.readKnown ||
    sheetStoreBox.current.onKnown !== nextSheetProps.onKnown;
  if (sheetPropsChanged) {
    sheetStoreBox.current = nextSheetProps;
  }
  React.useLayoutEffect(() => {
    if (sheetStoreBox.listeners.size === 0) return;
    for (const listener of sheetStoreBox.listeners) listener();
  }, [serverId, base, modelInput, onChange, onRetry, machineName, target, undo, readKnown, onKnown, sheetStoreBox]);
  const demandPreviewRef = React.useRef(demandPreview);
  demandPreviewRef.current = demandPreview;
  const onIntent = React.useCallback(() => {
    demandPreviewRef.current();
  }, []);
  return React.useMemo(
    () =>
      createCapabilitiesActionChip({
        placementId: params.placementId,
        ...(params.attachedSkills === undefined ? {} : { attachedSkills: params.attachedSkills }),
        label,
        attention,
        stabilityKey,
        onIntent,
        openRequest,
        popoverContent: ({ maxHeight }) => (
          <SessionCapabilitiesSheet
            store={sheetStoreBox.store}
            onAttention={setSheetAttention}
            maxHeight={maxHeight}
          />
        ),
      }),
    [
      label,
      attention,
      stabilityKey,
      onIntent,
      openRequest,
      sheetStoreBox,
      params.placementId,
      params.attachedSkills,
    ],
  );
}

/**
 * The composer chip for a new-session draft, a workflow default or step override, and a trigger: "This
 * session gets" edits only the draft (P2 `useNewSessionCapabilities`); nothing is written until launch.
 */
export function useNewSessionCapabilitiesChip(
  params: Readonly<{
    placementId?: string;
    draft: NewSessionCapabilitiesDraft;
    machineName: string;
    /** REACH's presence for the draft's machine; omitted where no machine is chosen yet (authoring). */
    machineOnline?: boolean | null;
  }>,
): Readonly<{
  chip: AgentInputExtraActionChip;
  model: SessionCapabilitiesModel;
  /** The composer `$` source: a library pick edits this same draft. */
  skillSource: SkillComposerSource | null;
}> {
  const machineOnline = params.machineOnline;
  const closedInput = React.useMemo(
    () => ({ ...CLOSED_DETAIL, ...(machineOnline === undefined ? {} : { machineOnline }) }),
    [machineOnline],
  );
  const popover = useNewSessionCapabilitiesPopover(params.draft, closedInput, { summaryOnly: true });
  const { setItem, refresh } = popover;
  const onChange = React.useCallback<SessionCapabilitiesChange>(
    async (change) => setItem(change.kind, change.id, change.state),
    [setItem],
  );
  const onRetry = React.useCallback((factsKey?: string) => {
    void refresh(factsKey);
  }, [refresh]);
  const draft = params.draft;
  const target = React.useMemo<SheetTarget>(() => ({ draft: { machineId: draft.machineId, directory: draft.directory,
    agentId: draft.agentId, projectKey: draft.projectKey } }), [draft.machineId, draft.directory, draft.agentId, draft.projectKey]);
  const stabilityKey = `draft:${draft.machineId ?? ''}:${draft.directory}:${draft.agentId}:${draft.targetServerId ?? ''}`;
  // The open sheet names the draft's machine (offline line, "<machine>'s copy wins").
  const machineName = params.machineName;
  const base = React.useMemo<Base>(
    () => ({ machineName, ...(machineOnline === undefined ? {} : { machineOnline }) }),
    [machineName, machineOnline],
  );
  const attachedSkills = draft.selection?.skills?.forceIncludeSkillIds.length ?? 0;
  const chip = useCapabilitiesChip({
    placementId: params.placementId,
    attachedSkills,
    summary: popover.summary,
    modelInput: popover.modelInput,
    base,
    stabilityKey,
    serverId: draft.targetServerId ?? null,
    machineName: params.machineName,
    onChange,
    onRetry,
    demandPreview: popover.demandPreview,
    target,
  });
  const skillSource = useSkillComposerSource({ serverId: draft.targetServerId ?? null, agentId: draft.agentId,
    machineId: draft.machineId ?? null, machineName: params.machineName, owner: setItem });
  return {
    chip,
    get model() {
      return popover.model;
    },
    skillSource,
  };
}

/**
 * The composer chip and the one apply line for an existing session: P2's session owner writes through
 * `session.capabilities.set` (optimistic, rolled back on failure, Undo resends the previous override).
 */
export function useExistingSessionCapabilitiesChip(
  params: Readonly<{
    target: Extract<SessionCapabilitiesTarget, { kind: 'session' }>;
    machineName: string;
    machineOnline: boolean | null;
    /** No turn running and no approval waiting: the D34 Restart may run. */
    turnSettled: boolean;
    stop: () => Promise<boolean>;
    resume: () => Promise<boolean>;
  }>,
): Readonly<{
  chip: AgentInputExtraActionChip;
  model: SessionCapabilitiesModel;
  applyBadge: AgentInputStatusBadge | null;
  undoLast: () => Promise<unknown>;
  /** The composer `$` source: a library pick writes through this Session's own controller and apply line. */
  skillSource: SkillComposerSource | null;
}> {
  const { machineName, machineOnline, turnSettled } = params;
  const base = React.useMemo<Base>(
    () => ({ machineName, machineOnline, turnSettled }),
    [machineName, machineOnline, turnSettled],
  );
  const input = React.useMemo(() => ({ ...CLOSED_DETAIL, ...base }), [base]);
  const popover = useExistingSessionCapabilitiesPopover(params.target, input, { summaryOnly: true });
  const { setItem, refresh } = popover;
  const sessionId = params.target.sessionId;
  const target = React.useMemo<SheetTarget>(() => ({ sessionId, metadata: popover.metadata }), [sessionId, popover.metadata]);
  const onChange = React.useCallback<SessionCapabilitiesChange>(
    async (change) => {
      const result = await setItem(change.kind, change.id, change.state);
      // P2 already rolled the row back; say so once on the app's notice owner.
      if (!result.ok && result.message !== 'read_only') {
        publishPresentationNotice({
          key: `session-capabilities:${sessionId}`,
          message: t('capabilities.control.changeFailed'),
          severity: 'error',
        });
      }
      return result;
    },
    [setItem, sessionId],
  );
  const onRetry = React.useCallback((factsKey?: string) => {
    void refresh(factsKey);
  }, [refresh]);
  const { undoReceipt, undoLast } = popover;
  const undo = React.useMemo<SessionCapabilitiesUndo | null>(
    () =>
      undoReceipt
        ? {
            title: undoReceipt.title,
            change: undoReceipt.change,
            onUndo: () => {
              void undoLast().then((result) => {
                if (!result.ok && result.message !== 'read_only') {
                  publishPresentationNotice({
                    key: `session-capabilities:${sessionId}`,
                    message: t('capabilities.control.changeFailed'),
                    severity: 'error',
                  });
                }
              });
            },
          }
        : null,
    [undoReceipt, undoLast, sessionId],
  );
  const route = useSessionCapabilitiesOpenRequest();
  const { consume } = route;
  const openRequest = React.useMemo(
    () => (route.requested ? { consume } : null),
    [route.requested, consume],
  );
  const chip = useCapabilitiesChip({
    summary: popover.summary,
    modelInput: popover.modelInput,
    base,
    stabilityKey: `session:${sessionId}`,
    serverId: params.target.serverId,
    machineName,
    onChange,
    onRetry,
    demandPreview: popover.demandPreview,
    openRequest,
    target,
    undo,
  });
  const { badge } = useSessionCapabilityRestart({
    notice: popover.summary.applyNotice,
    stop: params.stop,
    resume: params.resume,
  });
  const sessionMetadata = asSessionMetadata(popover.metadata);
  const skillSource = useSkillComposerSource({ serverId: params.target.serverId,
    agentId: sessionMetadata ? resolveAgentIdFromSessionMetadata(sessionMetadata) : null,
    machineId: sessionMetadata?.machineId ?? null, machineName, owner: setItem,
    applyTiming: popover.applyTiming?.skills ?? null });
  return {
    chip,
    get model() {
      return popover.model;
    },
    applyBadge: badge,
    undoLast: popover.undoLast,
    skillSource,
  };
}
