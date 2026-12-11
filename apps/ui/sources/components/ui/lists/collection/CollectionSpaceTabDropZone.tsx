import * as React from 'react';
import { View } from 'react-native';
import type {
  EntityDragKindV1,
  EntityDropAdmissionV1,
  EntityDropEffectV1,
  EntityDropOutcomeV1,
} from '@happier-dev/protocol/plugins/ui';
import {
  useEntityDragDropRuntime,
  useEntityDropTargetState,
  TreeDropOutline,
  useEntityDropDomBinding,
  type EntityDropResolveContext,
  type WindowBounds,
} from '@/components/ui/treeDragDrop';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';

/** The entity owner's Add to space admission and mounted Action, shared by every collection tab. */
export type CollectionSpaceDrop = Readonly<{
  resolve: (
    context: EntityDropResolveContext,
    spaceId: string,
  ) => EntityDropAdmissionV1;
  execute: (
    effect: EntityDropEffectV1,
    context: EntityDropResolveContext,
  ) => Promise<EntityDropOutcomeV1>;
}>;

const OUTLINE_STYLE = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  pointerEvents: 'none',
} as const;

/** This leaf alone subscribes to the carry; pointer frames never rerender the strip. */
function CollectionSpaceTabTarget(
  props: Readonly<{
    spaceId: string;
    acceptedKinds: readonly EntityDragKindV1[];
    spaceDrop: () => CollectionSpaceDrop | null;
    targetId: string;
    testID: string;
    bounds: () => WindowBounds | null;
    measure: () => Promise<void>;
  }>,
): React.ReactElement | null {
  const runtime = useEntityDragDropRuntime();
  const latest = React.useRef(props);
  latest.current = props;
  React.useEffect(() => runtime.registerTarget({
    id: props.targetId,
    scopeMode: 'source',
    acceptedKinds: props.acceptedKinds,
    captureKinds: props.acceptedKinds,
    getBounds: () => latest.current.bounds(),
    measureBounds: () => latest.current.measure(),
    resolve: (context) =>
      latest.current.spaceDrop()?.resolve(context, latest.current.spaceId) ?? {
        status: 'refused',
        reason: { code: 'unavailable', message: 'unavailable' },
      },
    execute: async (effect, context) =>
      latest.current.spaceDrop()?.execute(effect, context) ?? {
        status: 'refused',
        reason: { code: 'unavailable', message: 'unavailable' },
      },
  }), [props.acceptedKinds, props.targetId, runtime]);
  const snapshot = useEntityDropTargetState(runtime, props.targetId);
  // Outcome and refusal copy is the realm's preview; the tab only draws the standard admitted outline.
  return snapshot?.admission?.status === 'allowed' &&
    snapshot.phase === 'carrying' ? (
    <TreeDropOutline
      testID={`${props.testID}-drop`}
      visual={{ kind: 'outline', targetId: props.targetId }}
      style={OUTLINE_STYLE}
    />
  ) : null;
}

/**
 * A collection space tab delegates admission and execution to its entity owner.
 * The leaf alone subscribes to the carry, so pointer frames never rerender the strip.
 */
export const CollectionSpaceTabDropZone = React.memo(function CollectionSpaceTabDropZone(
  props: Readonly<{
    spaceId: string;
    acceptedKinds: readonly EntityDragKindV1[];
    spaceDrop: () => CollectionSpaceDrop | null;
    testID: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const runtime = useEntityDragDropRuntime();
  const targetId = React.useId();
  const host = React.useRef<View | null>(null);
  const hostBounds = useDragSessionWindowBounds(runtime, host);
  const dropOptions = React.useMemo(
    () => ({ captureKinds: props.acceptedKinds, beforeRelease: hostBounds.invalidate }),
    [props.acceptedKinds, hostBounds.invalidate],
  );
  const dropRef = useEntityDropDomBinding(runtime, dropOptions);
  const attach = React.useCallback(
    (node: View | null) => {
      host.current = node;
      hostBounds.invalidate();
      dropRef(node);
    },
    [dropRef, hostBounds],
  );
  return (
    <View
      ref={attach}
      collapsable={false}
      testID={props.testID}
      onLayout={hostBounds.onLayout}
    >
      {props.children}
      <CollectionSpaceTabTarget
        spaceId={props.spaceId}
        acceptedKinds={props.acceptedKinds}
        spaceDrop={props.spaceDrop}
        targetId={targetId}
        testID={props.testID}
        bounds={hostBounds.getBounds}
        measure={hostBounds.measure}
      />
    </View>
  );
});
