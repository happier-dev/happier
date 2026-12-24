import * as React from 'react';
import { prepareAccountCredentialJourney, type AccountCredentialJourney as JourneyRequest } from '@/auth/flows/accountCredentialJourney';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { describeAccountServiceFailure } from './accountServiceFailurePresentation';

/** Do not mount a secret form until the journey is in its owning realm. */
type AccountCredentialJourneyProps = Readonly<{
    request: JourneyRequest | null;
    children: React.ReactNode;
}>;

export function AccountCredentialJourney(props: AccountCredentialJourneyProps): React.ReactElement {
    const [journey, setJourney] = React.useState(props.request);
    if (!isSameJourney(journey, props.request)) setJourney(props.request);
    return <AccountCredentialJourneyBody key={JSON.stringify(journey)} {...props} />;
}

/** A Home that learns its identity while a form is open keeps its journey, and so what the person typed. */
function isSameJourney(current: JourneyRequest | null, next: JourneyRequest | null): boolean {
    if (JSON.stringify(current) === JSON.stringify(next)) return true;
    if (!current || !next || current.kind === 'account_directory' || next.kind === 'account_directory') return false;
    return JSON.stringify({ ...current, profileRef: next.profileRef }) === JSON.stringify(next)
        && areServerProfileIdentifiersEquivalent(current.profileRef, next.profileRef);
}

function AccountCredentialJourneyBody(props: AccountCredentialJourneyProps): React.ReactElement {
    const [move] = React.useState(() => props.request ? prepareAccountCredentialJourney(props.request) : null);
    const [state, setState] = React.useState<'pending' | 'moved' | 'failed'>('pending');
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!move) return;
        let mounted = true;
        setState('pending');
        void move().then(() => { if (mounted) setState('moved'); }, () => { if (mounted) setState('failed'); });
        return () => { mounted = false; };
    }, [attempt, move]);
    if (!move) return <>{props.children}</>;
    return <SurfaceStateCard
        testID="account-credential-journey"
        kind={state === 'pending' ? 'loading' : state === 'failed' ? 'unavailable' : 'empty'}
        title={state === 'pending' ? t('common.loading') : state === 'failed' ? describeAccountServiceFailure({ source: 'oauth_callback', code: 'not_finished' }).title : t('common.done')}
        {...(state === 'failed' ? { action: { label: t('common.retry'), onPress: () => setAttempt(value => value + 1) } } : {})}
        accessibilitySemantics="status"
    />;
}
