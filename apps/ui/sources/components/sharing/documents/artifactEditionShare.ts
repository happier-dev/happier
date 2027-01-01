import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
    isActionOutcomeUnknownErrorCodeV1,
    parseActionExecuteFailure,
    projectUnexpectedActionFailureV1,
    readActionErrorCodeV1,
    type ActionExecuteFailure,
    type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactAccessErrorCodeV1Schema, ArtifactAccessGrantMutationResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { randomUUID } from '@/platform/randomUUID';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { sharePrincipalKey } from '../sharePrincipalPresentation';

export type EditionShareIntent = Readonly<{ recipients: readonly PrincipalRefV1[]; signedInLink: boolean }>;
/** Whether some of the people can open the copy. `perhaps`: the answer about the first of them was lost. */
export type EditionOpened = boolean | 'perhaps';
/**
 * `copied`: the private copy exists already, so another Share only gives the access that is missing.
 * `opened`: the Home gave it to some of the people before it stopped, at `stoppedAt`.
 */
export type EditionShareResult =
    | Readonly<{ kind: 'shared'; shareUrl?: string }>
    | Readonly<{ kind: 'refused' | 'unknown'; copied: boolean; opened: EditionOpened; stoppedAt?: PrincipalRefV1; failure: ActionExecuteFailure }>;

/**
 * Shares one kept version as a new private document of the sharing Account: the copy first, then who may open it.
 * Nothing is written before `share`. The window keeps this instance, so pressing Share again goes on with the same copy.
 */
export function createArtifactEditionShare(edition: Readonly<{
    artifactId: string;
    bodyVersion: number;
    /** The document as the window showed it: a later rename or change of kind never goes out unseen. */
    shown: Pick<DecryptedArtifact, 'title' | 'header' | 'rawHeader'>;
    copyId: string;
    scope: ServerAccountScope;
}>) {
    const { artifactId, bodyVersion, shown, copyId, scope } = edition;
    const uploadHandle = randomUUID();
    let issued: ArtifactPublicLinkIssuedV1 | undefined;
    const execute = createFrontDoorActionExecute(undefined, { onPublicLinkIssued: link => { issued = link; } });
    let copied = false;
    const granted = new Set<string>();
    let shareUrl: string | undefined;
    /** A link that may exist is never made a second time. */
    let unsettledLink: EditionShareResult | undefined;
    let inFlight: Promise<EditionShareResult> | undefined;

    async function run(intent: EditionShareIntent, signal?: AbortSignal): Promise<EditionShareResult> {
        const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal } as const;
        let linking = false;
        let granting = false;
        function fail(failure: ActionExecuteFailure): EditionShareResult {
            const linkMayExist = linking && failure.effectAttempted !== false
                && (failure.effectAttempted === true || LINK_MAY_EXIST.has(failure.errorCode));
            const kind = isActionOutcomeUnknownErrorCodeV1(failure.errorCode) || linkMayExist ? 'unknown' : 'refused';
            const grantMayExist = granting && failure.effectAttempted !== false && (failure.effectAttempted === true || !isDefiniteRefusal(failure.errorCode));
            const result = { kind, copied, opened: granted.size > 0 || grantMayExist && 'perhaps', failure } as const;
            // The copy's id and the grants repeat safely; a private link does not.
            if (linking && kind === 'unknown') unsettledLink = result;
            return result;
        }
        const refuse = (code: string) => fail({ ok: false, errorCode: code, error: code });
        function stopped(result: ActionExecuteResult): EditionShareResult | undefined {
            if (!result.ok) return fail(result);
            return ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success
                ? fail({ ok: false, errorCode: 'approval_required', error: 'approval_required', effectAttempted: false }) : undefined;
        }
        try {
            if (!copied) {
                let bytes: Uint8Array | undefined;
                let edition: ArtifactBodyEditionFactsV1 | undefined;
                const selected = await execute('artifact.get', { artifactId, revision: { bodyVersion } }, {
                    ...context, artifactBinaryTransfer: { opened: (id, value, facts) => {
                        if (id !== artifactId) return;
                        bytes = value;
                        edition = facts;
                    } },
                });
                const unread = stopped(selected);
                if (unread) return unread;
                const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(selected.ok && selected.result);
                if (!artifact) return refuse('artifact_revision_unavailable');
                // The right to share is the document's as it stands at this press, as for the whole document.
                if (!readArtifactAccessCapabilities(artifact).canShare) return refuse('artifact_access_forbidden');
                const { kind, mime } = shown.rawHeader ?? shown.header ?? {};
                const body = typeof artifact.body === 'string' ? artifact.body
                    : artifact.body && bytes ? { bytes, mime: artifact.body.mime,
                        ...edition } : null;
                if (body === null) return refuse('artifact_content_unavailable');
                // Its own words or bytes, and nothing of where the document came from.
                const header = { ...(shown.title ? { title: shown.title } : {}),
                    ...(typeof kind === 'string' ? { kind } : {}), ...(typeof mime === 'string' ? { mime } : {}) };
                const created = await execute('artifact.create', { artifactId: copyId, header,
                    ...(typeof body === 'string' ? { body } : { uploadHandle }),
                }, { ...context, ...(typeof body !== 'string' ? { artifactBinaryTransfer: {
                    consume: destination => destination.artifactId === copyId && destination.uploadHandle === uploadHandle ? body : undefined,
                } } : {}) });
                const stop = stopped(created);
                if (stop) return stop;
                ArtifactActionOutputSchemasV1['artifact.create'].parse(created.ok && created.result);
                copied = true;
            }
            for (const principal of intent.recipients) {
                const key = sharePrincipalKey(principal);
                if (granted.has(key)) continue;
                granting = true;
                const grant = await execute('artifact.access.grants.set', { artifactId: copyId, principal, accessLevel: 'view' }, context);
                const stop = stopped(grant);
                if (stop) return stop.kind === 'shared' ? stop : { ...stop, stoppedAt: principal };
                const { access } = ArtifactAccessGrantMutationResponseV1Schema.parse(grant.ok && grant.result);
                granting = false;
                if (access === null) return refuse('artifact_access_revoked');
                granted.add(key);
            }
            if (intent.signedInLink && !shareUrl) {
                if (unsettledLink) return unsettledLink;
                linking = true;
                const linked = await execute.confirmed('artifact.public_link.create', { artifactId: copyId, audience: 'signed_in' }, context);
                const stop = stopped(linked);
                if (stop) return stop;
                const { publicShare } = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(linked.ok && linked.result);
                if (issued?.shareId !== publicShare.id) return fail(projectUnexpectedActionFailureV1(null));
                shareUrl = issued.url;
            }
            return { kind: 'shared', ...(shareUrl ? { shareUrl } : {}) };
        } catch (error) {
            const carried = parseActionExecuteFailure(error) ?? (error instanceof Error ? parseActionExecuteFailure(error.cause) : null);
            const code = readActionErrorCodeV1(error);
            return carried ? fail(carried) : code ? refuse(code) : fail(projectUnexpectedActionFailureV1(null));
        }
    }

    return {
        share: (intent: EditionShareIntent, signal?: AbortSignal): Promise<EditionShareResult> =>
            inFlight ??= run(intent, signal).finally(() => { inFlight = undefined; }),
    };
}

/** The Home said no to this person. Everything else leaves open whether the access was written. */
const isDefiniteRefusal = (code: string) => code !== 'artifact_access_failed' && ArtifactAccessErrorCodeV1Schema.safeParse(code).success;

/** Refusals after which the link request may still have reached the Home. */
const LINK_MAY_EXIST = new Set(['public_share_subject_mismatch', 'public_link_delivery_unavailable', 'action_failed',
    'action_account_scope_changed', 'cancelled', 'action_cancelled']);
