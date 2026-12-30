import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { UiSurfaceNetworkPolicyV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createLazyDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { createSessionAccessClient } from '@/sync/api/session/sessionAccessApi';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { hasSamePublicLinkNetworkPolicy, type PublicLinkNetworkConsequence } from './PublicLinkNetworkChoice';
import { readPublicLinkWorkflowDisclosure } from './publicLinkEnvironment';
import { readArtifactPublicNetworkResource } from './documents/artifactPublicNetworkPreparation';
import type { PublicLinkApprovalRequest } from './publicLinkApprovalRequest';

/** What approving the link lets everyone who has it load and see. */
export type PublicLinkApprovalReading = Readonly<{
    /** Null when a Session's visuals couldn't all be checked: only a link with network access off may then be approved. */
    consequence: PublicLinkNetworkConsequence | null;
    /** The document's own policy, which must still hold when it is approved. */
    policy: UiSurfaceNetworkPolicyV1 | null;
    /** The environment and fixed values a Workflow's readers will see. */
    disclosures: readonly string[];
}>;

/** The person's answer to that reading, sent with their one Approve. */
export type PublicLinkApprovalReview = Readonly<{
    networkOff: boolean;
    reading: PublicLinkApprovalReading;
    /** The reading no longer holds: show the current one. */
    reread: () => void;
}>;

type ReadInput = Readonly<{
    request: PublicLinkApprovalRequest; scope: ServerAccountScope; isCurrent: () => boolean; signal: AbortSignal;
    account?: LazyActionAccountContext;
}>;

export async function readPublicLinkApproval(input: ReadInput): Promise<PublicLinkApprovalReading> {
    const { request, scope, isCurrent, signal, account } = input;
    const check = () => {
        signal.throwIfAborted();
        account?.assertCurrent();
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
    };
    check();
    if (request.kind === 'session') {
        const read = await createSessionAccessClient({ scope, sessionId: request.input.sessionId,
            availability: 'unavailable', isCurrent, signal }).readPublicVisualNetworkConsequence();
        check();
        return { consequence: read.status === 'ready' ? read : null, policy: null, disclosures: [] };
    }
    const result = await createLazyDefaultActionExecutor().execute('artifact.get', { artifactId: request.input.artifactId },
        { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId });
    check();
    if (!result.ok) throw new HappyError(result.error, false, { code: result.errorCode });
    const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(result.result).artifact;
    if (!opened) throw new HappyError(t('approvals.staleFailure'), true, { code: 'approval_stale' });
    const { policy } = await readArtifactPublicNetworkResource({ opened, scope, account, signal });
    check();
    const disclosure = readPublicLinkWorkflowDisclosure(opened);
    return {
        consequence: {
            visualCount: opened.header.kind === 'html' || opened.header.kind === 'widget-definition.v1' ? 1 : 0,
            networkVisualCount: policy.network === 'none' ? 0 : 1,
            policies: policy.network === 'none' ? [] : [policy],
        },
        policy,
        disclosures: [disclosure?.environment, disclosure?.fixedValues].filter((line): line is string => Boolean(line)),
    };
}

/**
 * Admits the reviewed choice at the press and returns the request narrowed to it, or undefined when it stays as asked.
 * A document that would now show or load something else is refused, and its current reading replaces the old one.
 */
export async function confirmPublicLinkApproval(input: ReadInput & Readonly<{
    review: PublicLinkApprovalReview;
}>): Promise<unknown> {
    const { request, review } = input;
    if (request.kind === 'artifact' && !review.networkOff) {
        const current = await readPublicLinkApproval(input);
        if (!current.policy || !review.reading.policy || !hasSamePublicLinkNetworkPolicy(review.reading.policy, current.policy)
            || current.disclosures.join('\n') !== review.reading.disclosures.join('\n')) {
            review.reread();
            throw new HappyError(t('approvals.staleFailure'), true, { code: 'approval_stale' });
        }
    }
    return review.networkOff && !request.input.networkOff ? { ...request.input, networkOff: true } : undefined;
}
