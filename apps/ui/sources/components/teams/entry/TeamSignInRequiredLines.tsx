import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

import type { TeamSignInRequirement } from './teamSignInRequirement';

/** One line per Team whose part of a shared list waits for that Team's own sign-in, each with its one step. */
export function TeamSignInRequiredLines(props: Readonly<{
    testIDPrefix: string;
    signIns: readonly TeamSignInRequirement[];
}>): React.ReactNode {
    return props.signIns.map(signIn => (
        <SurfaceStateCard
            key={signIn.teamId}
            testID={`${props.testIDPrefix}-team-sign-in:${signIn.teamId}`}
            size="line"
            kind="warning"
            iconName="key"
            title={signIn.message}
            accessibilitySemantics="status"
            action={signIn.action}
        />
    ));
}
