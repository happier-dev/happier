import { HappierSurfaceStateFit } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import {
  UnauthenticatedRouteStep,
  type AuthRouteStepAction,
} from '@/components/onboarding/ui/AuthRouteStepFrame';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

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
  /** A link or result that leads nowhere, announced: the step's problem signed out, the sheet's state card signed in. */
  problem?: boolean;
  /** Signed out: the step's Back. Signed in: the sheet's close. */
  onBack?: () => void;
  /** Signed in: a footer of the question's own, in place of the primary and quiet pair. */
  footer?: React.ReactNode;
  children?: React.ReactNode;
}>;

/**
 * The signed-in sheet's problem: the shared state card under the family picture, which stays in the sheet's head so it
 * never moves between states. The answers stay in the footer, so a press that ended here keeps its button's focus.
 */
function ConnectFamilyProblem(props: Readonly<{ testID: string; titleTestID: string; title: string; reason?: string }>) {
  const phone = useDeviceType() === 'phone';
  return (
    <HappierSurfaceStateFit.Provider value="content">
      <SurfaceStateCard
        testID={props.testID}
        kind="error"
        icon={null}
        size={phone ? 'phone' : 'page'}
        title={props.title}
        // The problem is the sheet's heading, under the id the consumer's heading keeps across states.
        titleContent={<Text testID={props.titleTestID} accessibilityRole="header" aria-level={1}>{props.title}</Text>}
        reason={props.reason}
        accessibilitySemantics="status"
      />
    </HappierSurfaceStateFit.Provider>
  );
}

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
        title={props.title}
        titleTestID={props.titleTestID}
        subtitle={props.subtitle}
        mark={<ConnectFamilyHead end={props.end} phase={props.phase} />}
        status={props.problem}
        onBack={props.onBack}
        primary={props.primary}
        secondary={props.secondary}
      >
        {props.children ?? null}
      </UnauthenticatedRouteStep>
    );
  }
  const footer =
    props.footer ??
    (props.primary ? (
      <FlowSurfaceActions
        placement="column"
        primary={props.primary}
        secondary={props.secondary}
      />
    ) : undefined);
  const problemTitle = props.problem ? props.title : undefined;
  return (
    <ConnectFamilySheet
      testID={props.testID}
      end={props.end}
      phase={props.phase}
      captions={props.captions}
      title={problemTitle === undefined ? props.title : undefined}
      titleTestID={props.titleTestID}
      subtitle={problemTitle === undefined ? props.subtitle : undefined}
      footer={footer}
      onClose={props.onBack}
    >
      {problemTitle === undefined ? props.children : (
        <>
          <ConnectFamilyProblem
            testID={`${props.testID}-state`}
            titleTestID={props.titleTestID ?? `${props.testID}-title`}
            title={problemTitle}
            reason={props.subtitle}
          />
          {props.children}
        </>
      )}
    </ConnectFamilySheet>
  );
}
