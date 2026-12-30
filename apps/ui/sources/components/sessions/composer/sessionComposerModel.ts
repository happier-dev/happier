import type { SessionManagedRunPresentation } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import type { SessionDeliveryFailureLine } from '@/components/sessions/pending/sessionDeliveryFailureContext';
import type * as React from 'react';

import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { PermissionComposerPlacement } from './sessionPermissionComposer';

/**
 * The existing mounted Session composer's render contract. A host seats `content` once,
 * in the screen or its sheet; it never creates another controller or copies its draft.
 * The mounted Session retains the controller and its Account/context lifetime.
 */
export type SessionComposerModel = Readonly<{
    content: React.ReactNode;
    ref: ComposerRefV1;
    address: SessionAddress;
    sending: boolean;
    focus: () => void;
    permissionComposer?: PermissionComposerPlacement;
    /**
     * What floats in the transcript column's bottom-right corner while the composer shows (the Star
     * Ask). The primary Session layout seats it; a host that seats only `content` leaves it out.
     */
    corner?: React.ReactNode;
    /** The Session's machine run for its queued message; the transcript's pending block draws it above that message. */
    managedRun?: SessionManagedRunPresentation | null;
    /** Why the Session refused a queued message, with its step; the transcript's pending block says it under that message. */
    deliveryFailure?: SessionDeliveryFailureLine | null;
}>;

export type SessionComposerRenderer = (composer: SessionComposerModel) => React.ReactNode;
