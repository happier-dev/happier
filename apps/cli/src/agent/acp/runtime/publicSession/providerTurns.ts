import { isDeepStrictEqual } from 'node:util';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { AcpProviderTurnLifecycle } from '../../turn/providerTurns';

export type PublicProviderTurnEvidence =
  | Readonly<{ kind: 'provider-continuation-registered'; continuationId: string; parentTurnId: string; parentToolCallId: string }>
  | Readonly<{ kind: 'provider-continuation-released'; continuationId: string }>
  | Readonly<{ kind: 'provider-tool-contexts-released'; parentTurnId: string; toolCallIds: string[] }>;

/** Stores only the composer's admitted turn metadata; host witness admission is separate. */
export function createPublicProviderTurns<
  Parent extends Readonly<{ turnId: string; causalPermissionAuthority?: unknown }>,
>(params: Readonly<{
  isCurrent(): boolean;
  canBegin(): boolean;
  flush?(): Promise<void>;
  publish(event: PublicProviderTurnEvidence): void;
  /** The admitted-input authority of the turn that currently owns the session, if any. */
  readActiveAuthority(): Parent['causalPermissionAuthority'] | undefined;
  begin(input: Readonly<{
    agentTurnId: string;
    cause?: { parent: Parent; continuationId: string };
    inheritedAuthority?: Parent['causalPermissionAuthority'];
  }>): void;
}>): Readonly<{
  capture(toolCallId: string, parent: Parent): void;
  /** A permission mode changed in the running session starts a new policy boundary for unattributed work. */
  rebaseOnLiveWork(): void;
  lifecycle: AcpProviderTurnLifecycle;
}> {
  const parents = new Map<string, Parent | null>();
  const tasks = new Map<string, Parent | null>();
  /**
   * The one authority every background task registered since the last policy boundary was admitted under, or
   * `mixed` when they differ. Native work the source cannot attribute may descend from any of them.
   */
  type BackgroundAuthority = Readonly<{ authority: Parent['causalPermissionAuthority'] }> | 'mixed' | null;
  let background: BackgroundAuthority = null;
  const mergeBackground = (current: BackgroundAuthority, parent: Parent): BackgroundAuthority => {
    if (current === 'mixed') return current;
    if (current === null) return { authority: parent.causalPermissionAuthority };
    return isDeepStrictEqual(current.authority, parent.causalPermissionAuthority) ? current : 'mixed';
  };
  /** Release captured parents by turn so the host can retire matching tool witnesses without affecting other admitted turns. */
  const releaseToolCalls = (ids: readonly string[]) => {
    const grouped = new Map<string, string[]>();
    for (const id of ids) {
      const parent = parents.get(id);
      parents.delete(id);
      if (!parent) continue;
      const group = grouped.get(parent.turnId) ?? [];
      group.push(id);
      grouped.set(parent.turnId, group);
    }
    for (const [parentTurnId, toolCallIds] of grouped) {
      params.publish({ kind: 'provider-tool-contexts-released', parentTurnId, toolCallIds });
    }
  };
  return {
    rebaseOnLiveWork() {
      background = null;
      for (const parent of tasks.values()) if (parent) background = mergeBackground(background, parent);
    },
    /** Retain the admitted parent snapshot; ambiguous tool identifiers cannot supply continuation authority. */
    capture(toolCallId, parent) {
      const previous = parents.get(toolCallId);
      // Observer identifiers must remain unambiguous across live source turns.
      if (previous && previous.turnId !== parent.turnId) {
        params.publish({ kind: 'provider-tool-contexts-released', parentTurnId: previous.turnId, toolCallIds: [toolCallId] });
        params.publish({ kind: 'provider-tool-contexts-released', parentTurnId: parent.turnId, toolCallIds: [toolCallId] });
        parents.set(toolCallId, null);
      } else if (previous === null) {
        params.publish({ kind: 'provider-tool-contexts-released', parentTurnId: parent.turnId, toolCallIds: [toolCallId] });
      } else {
        parents.set(toolCallId, parent);
      }
    },
    lifecycle: {
      foregroundActive: () => !params.canBegin(),
      flush: params.flush,
      /** Register each native task once against an unambiguous parent captured by the public composer. */
      registerContinuation({ id, parentToolCallId }) {
        const parent = parents.get(parentToolCallId);
        if (!params.isCurrent() || !readNonBlankOpaqueIdentifier(id) || !parent || tasks.has(id)) return false;
        tasks.set(id, parent);
        background = mergeBackground(background, parent);
        params.publish({ kind: 'provider-continuation-registered', continuationId: id, parentTurnId: parent.turnId, parentToolCallId });
        return true;
      },
      /** Unattributed work keeps the active turn's policy only when every background task shares that exact authority. */
      sharesUnattributedPolicy() {
        const active = params.readActiveAuthority();
        if (!active) return false;
        return background === null || (background !== 'mixed' && isDeepStrictEqual(background.authority, active));
      },
      /** Consume registered parent metadata only when the composer is idle, preserving its admitted policy for the descendant. */
      beginContinuation({ id, turnId }) {
        if (!params.isCurrent() || !params.canBegin() || !readNonBlankOpaqueIdentifier(turnId)) return false;
        if (id === undefined) {
          if (tasks.size === 0) return false;
          // Work the source cannot attribute inherits the one authority all background work shares.
          params.begin({
            agentTurnId: turnId,
            ...(background && background !== 'mixed' && background.authority ? { inheritedAuthority: background.authority } : {}),
          });
          return true;
        }
        const parent = tasks.get(id);
        if (!parent) return false;
        tasks.set(id, null);
        params.begin({ cause: { parent, continuationId: id }, agentTurnId: turnId });
        return true;
      },
      releaseToolCalls,
      /** Revoke outstanding continuation and parent witnesses before discarding this source's captured metadata. */
      dispose() {
        for (const [continuationId, parent] of tasks) {
          if (parent) params.publish({ kind: 'provider-continuation-released', continuationId });
        }
        tasks.clear();
        releaseToolCalls([...parents.keys()]);
      },
    },
  };
}
