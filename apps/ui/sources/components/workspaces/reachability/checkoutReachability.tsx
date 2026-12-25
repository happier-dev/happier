import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useIsWidgetFrameBody } from '@/components/widgets/frame/widgetFrameBody';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import {
  SurfaceStateCard,
  type SurfaceStateSize,
} from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

export {
  CheckoutReachabilityScope,
  describeCheckoutUnreachable,
  resolveCheckoutReadPresence,
  retryMachineReachability,
  useAnnouncedCheckoutMachine,
  useCheckoutReachabilityAnnouncement,
  useCheckoutReachability,
  useCheckoutReachabilityPresentation,
  type CheckoutMachineScope,
  type CheckoutReachability,
} from './checkoutReachabilityModel';
import {
  presentCheckoutUnreachable,
  useCheckoutReachability,
  type CheckoutMachineScope,
  type CheckoutReachability,
} from './checkoutReachabilityModel';

/**
 * The page's one line ("As of 10:42 · devbox isn't answering · Retry"), under its header. Renders
 * nothing while the machine answers.
 */
export function CheckoutReachabilityLine(
  props: Readonly<{ scope: CheckoutMachineScope; testID?: string }>,
) {
  const reachability = useCheckoutReachability(props.scope);
  return <CheckoutReachabilityLineView reachability={reachability} testID={props.testID} />;
}

/** The same line for a surface that already holds its Machine's reachability. */
export function CheckoutReachabilityLineView(
  props: Readonly<{ reachability: CheckoutReachability; testID?: string }>,
) {
  const { reachability } = props;
  // Going offline and coming back are moments, not jumps: the line reveals and folds away with the
  // shared disclosure motion (height and opacity together, instant under reduced motion), and it keeps
  // its last words while it folds.
  const shownRef = React.useRef(reachability);
  if (reachability.unreachable) shownRef.current = reachability;
  const shown = shownRef.current;
  const outage = shown.unreachable ? presentCheckoutUnreachable(shown) : null;
  return (
    <ExpandableItem
      expanded={reachability.unreachable}
      onExpandedChange={ignoreExpandedChange}
      header={renderNoHeader}
      showDivider={false}
    >
      {outage ? (
        <SurfaceFreshnessLine
          testID={props.testID ?? 'checkout-reachability'}
          reason={joinHappierFacts(outage.cause, outage.lastSeen)}
          action={outage.retry ? { label: t('common.retry'), onPress: outage.retry } : undefined}
        />
      ) : null}
    </ExpandableItem>
  );
}

const ignoreExpandedChange = () => {};
const renderNoHeader = () => null;

/**
 * What a surface under an unreachable checkout shows in place of its own failure. Announced above:
 * no second cause or Retry. A body of its own says in one quiet line what it waits for, so a tab is
 * never blank; a widget or a section among siblings says in that line when it shows. Not announced:
 * it names the cause and offers Retry.
 */
export function CheckoutUnreachableState(
  props: Readonly<{
    reachability: CheckoutReachability;
    size?: SurfaceStateSize;
    /** One section among siblings: its line says when it shows rather than what the page waits for. */
    silent?: boolean;
    /** What this surface shows again once the machine answers ("Your files show up here when it's back."). */
    returns?: string;
    testID?: string;
  }>,
) {
  const { reachability } = props;
  const widget = useIsWidgetFrameBody();
  if (reachability.announced) {
    // A body of its own says what it waits for; a widget or a section among siblings says, in the same one
    // line, when it shows (owner P1 11-15: "Shown when <Machine> is reachable"), never an empty block.
    return (
      <AnnouncedCheckoutLine
        machineName={reachability.machineName}
        gone={reachability.gone}
        among={widget || props.silent === true}
        testID={props.testID ?? 'checkout-unreachable'}
      />
    );
  }
  const outage = presentCheckoutUnreachable(reachability);
  const reason = outage.lastSeen && props.returns ? `${outage.lastSeen} ${props.returns}` : outage.lastSeen ?? props.returns;
  const replacesContent = widget && !props.silent && props.size !== 'line';
  return (
    <SurfaceStateCard
      testID={props.testID ?? 'checkout-unreachable'}
      kind="unavailable"
      replacesContent={replacesContent}
      size={props.size ?? (widget && !replacesContent ? 'line' : undefined)}
      iconName="wifi-slash"
      scene="homeOffline"
      title={outage.cause}
      reason={reason}
      action={outage.retry ? { label: t('surfaceState.tryAgain'), onPress: outage.retry } : undefined}
    />
  );
}

/**
 * The one line a surface draws while the page above already says its machine is not answering: what it waits for
 * ("Waiting for studio"), or, among sibling sections, when it shows ("Shown when studio is reachable").
 */
export function AnnouncedCheckoutLine(
  props: Readonly<{ machineName: string; among: boolean; testID: string; gone?: boolean }>,
) {
  const machine = props.machineName;
  return (
    <SurfaceStateCard
      testID={props.testID}
      kind="unavailable"
      size="line"
      iconName="wifi-slash"
      title={props.gone ? t('machine.notFound') : props.among
        ? t('projects.checkouts.shownWhenReachable', { machine })
        : t('projects.checkouts.waiting', { machine })}
    />
  );
}
