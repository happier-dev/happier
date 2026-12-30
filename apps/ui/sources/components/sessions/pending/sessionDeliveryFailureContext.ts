import * as React from 'react';

import type { SessionInstrumentStripLineAction } from '@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip';

/** Why the Session refused a queued message, with the Session's own step, said under that message instead of on the composer's line. */
export type SessionDeliveryFailureLine = Readonly<{
    /** The queued message that carries the refusal. */
    rowId: string;
    text: string;
    detail?: string;
    action?: SessionInstrumentStripLineAction;
}>;

/** Provided beside the composer that decides the line; the pending block that holds the message draws it. */
export const SessionDeliveryFailureContext = React.createContext<SessionDeliveryFailureLine | null>(null);
