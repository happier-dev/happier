import {
    LocalServicePublicPreviewAdmissionFailureV1Schema,
    LocalServicePublicPreviewCreateFailureV1Schema,
    LocalServicePublicPreviewAdmissionResponseV1Schema,
} from '@happier-dev/protocol/local/services/public/v1';

import { serverFetch } from '@/sync/http/client';
import { createServerRequestWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/** What the people-share landing shows; the server decided the admission once. */
export type LocalServicePublicPreviewAdmission =
    | Readonly<{ kind: 'admitted'; admissionUrl: string }>
    | Readonly<{ kind: 'no_access' }>
    // The share reaches this Account through a Team that asks for its own sign-in.
    | Readonly<{ kind: 'team_sign_in'; teamId: string }>
    // `reason` is set only when the Home itself no longer shares previews publicly; an expired or revoked link has none.
    | Readonly<{ kind: 'ended'; reason?: 'public_preview_disabled' }>
    | Readonly<{ kind: 'unavailable' }>;

/**
 * Ask the signed-in Account's Home for a one-use admission URL to a people share. Opening that
 * URL on the preview's own origin sets the viewer cookie; the URL itself is never stored.
 */
export async function requestLocalServicePublicPreviewAdmission(exposureId: string): Promise<LocalServicePublicPreviewAdmission> {
    let response: Response;
    try {
        // The link is usually the first thing a tab opens, before the app has connected to the Home.
        response = await createServerRequestWithServerScope({ activeRequest: serverFetch })(`/v1/local-services/public-admission/${encodeURIComponent(exposureId)}`, { method: 'POST' });
    } catch {
        return { kind: 'unavailable' };
    }
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
        const admitted = LocalServicePublicPreviewAdmissionResponseV1Schema.safeParse(payload);
        return admitted.success ? { kind: 'admitted', admissionUrl: admitted.data.admissionUrl } : { kind: 'unavailable' };
    }
    const refusal = LocalServicePublicPreviewAdmissionFailureV1Schema.safeParse(payload);
    if (!refusal.success) {
        // A Home with public previews turned off refuses with the create vocabulary; no retry can open the link.
        const disabled = LocalServicePublicPreviewCreateFailureV1Schema.safeParse(payload);
        return disabled.success && disabled.data.reasonCode === 'public_preview_disabled'
            ? { kind: 'ended', reason: 'public_preview_disabled' }
            : { kind: 'unavailable' };
    }
    switch (refusal.data.reasonCode) {
        case 'not_in_audience':
            return refusal.data.signInTeamId ? { kind: 'team_sign_in', teamId: refusal.data.signInTeamId } : { kind: 'no_access' };
        case 'not_people_share':
            return { kind: 'no_access' };
        case 'exposure_not_found':
        case 'expired':
        case 'revoked':
            return { kind: 'ended' };
        default:
            return { kind: 'unavailable' };
    }
}
