import * as React from 'react';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import {
  UnauthenticatedRouteStep,
  type AuthRouteStepAction,
} from '@/components/onboarding/ui/AuthRouteStepFrame';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { t } from '@/text';

import {
  ConnectFamilyHead,
  type ConnectFamilyCaption,
  type ConnectFamilyEnd,
  type ConnectFamilyPhase,
} from './ConnectFamilyHead';
import { ConnectFamilySheet } from './ConnectFamilySheet';

export type ConnectFamilyFrameProps = Readonly<{
  end: ConnectFamilyEnd;
  phase: ConnectFamilyPhase;
  testID: string;
  /** The signed-out step's identity in the welcome workflow, when it differs from `testID`. */
  stepId?: string;
  /** The signed-out shell's identity, when a surface's tests and specimens already name it. */
  shellTestID?: string;
  /**
   * Whether to ask in the sheet. Defaults to whether this device was signed in when the frame first drew: a sign-in
   * that completes here keeps its step until the route moves on.
   */
  signedIn?: boolean;
  captions?: readonly [
    ConnectFamilyCaption,
    ConnectFamilyCaption,
    ConnectFamilyCaption,
  ];
  title?: string;
  /** The heading's test id when the consumer's heading keeps its own identity across states; defaults to `<testID>-title`. */
  titleTestID?: string;
  subtitle?: string;
  /** The one way on, and a quiet second (Go to Home, Not now). */
  primary?: AuthRouteStepAction;
  secondary?: AuthRouteStepAction;
  /** A link or result that leads nowhere, announced: the step's problem signed out, the sheet's own question head signed in. */
  problem?: boolean;
  /** Signed out: the step's Back. Signed in: the sheet's close; `false` when the sheet goes on to its next step. */
  onBack?: () => void | false;
  /**
   * A problem's own way out, which leaves as `onBack` does. Signed out: the step's "Back to Happier". Signed in: Go to
   * Home, the sheet's one answer when there is nothing else to do and its quiet second otherwise.
   */
  leave?: Readonly<{ testID: string }>;
  /** Signed in: a footer of the question's own, in place of the primary and quiet pair. */
  footer?: React.ReactNode;
  /** Signed in: one step inside the question, and how its body scrolls (`ConnectFamilySheet`). */
  step?: string;
  body?: 'fill';
  children?: React.ReactNode;
}>;

/**
 * Where a connect-family question asks. Signed out, it is one more step of the welcome split (sign-in hands off in the
 * same pane) with the family picture over its heading. Signed in, it is the family sheet: the picture in the question
 * head, the question under it and its answer in the footer. Terminal links, older account links, certificate sign-in,
 * Team invitations, shared Sessions and device approval all ask here.
 */
export function ConnectFamilyFrame(props: ConnectFamilyFrameProps) {
  const authenticated = useOptionalAuth()?.isAuthenticated === true;
  const [enteredSignedIn] = React.useState(authenticated);
  const signedIn = props.signedIn ?? (enteredSignedIn && authenticated);
  if (!signedIn) {
    const stepId = props.stepId ?? props.testID;
    return (
      <UnauthenticatedRouteStep
        shellTestID={props.shellTestID ?? `unauth-shell-${stepId}`}
        stepId={stepId}
        testID={props.testID}
        planet={props.end === 'team' ? 'team' : undefined}
        title={props.title}
        titleTestID={props.titleTestID}
        subtitle={props.subtitle}
        mark={<ConnectFamilyHead end={props.end} phase={props.phase} />}
        status={props.problem}
        leave={props.leave}
        onBack={props.onBack}
        primary={props.primary}
        secondary={props.secondary}
      >
        {props.children ?? null}
      </UnauthenticatedRouteStep>
    );
  }
  const goHome: AuthRouteStepAction | undefined = props.problem && props.leave && props.onBack
    ? { testID: props.leave.testID, label: t('terminal.goToHome'), onPress: props.onBack, iconName: null }
    : undefined;
  const primary = props.primary ?? goHome;
  const footer =
    props.footer ??
    (primary ? (
      <FlowSurfaceActions
        placement="sheet"
        primary={primary}
        secondary={props.secondary ?? (props.primary ? goHome : undefined)}
      />
    ) : undefined);
  // A problem is one more state of the sheet: its heading is the question head's title, the same title every state
  // draws under the family picture, so it never changes style or moves. The answers stay in the footer, so a press that
  // ended here keeps its button's focus, and the problem is announced as it arrives.
  const problemAnnouncement = props.problem ? [props.title, props.subtitle].filter(Boolean).join('. ') : '';
  return (
    <>
      <ConnectFamilySheet
        testID={props.testID}
        end={props.end}
        phase={props.phase}
        captions={props.captions}
        title={props.title}
        titleTestID={props.titleTestID}
        subtitle={props.subtitle}
        footer={footer}
        step={props.step}
        body={props.body}
        onClose={props.onBack}
      >
        {props.children}
      </ConnectFamilySheet>
      <PoliteAccessibilityStatus
        statusTestID={`${props.testID}-status`}
        transitionKey={problemAnnouncement}
        announcement={problemAnnouncement}
      />
    </>
  );
}
