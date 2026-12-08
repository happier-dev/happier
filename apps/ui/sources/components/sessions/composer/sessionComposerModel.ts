import type { SessionManagedRunPresentation } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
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
    /** The Session's machine run for its queued message; the transcript's pending block draws it above that message. */
    managedRun?: SessionManagedRunPresentation | null;
}>;

export type SessionComposerRenderer = (composer: SessionComposerModel) => React.ReactNode;
