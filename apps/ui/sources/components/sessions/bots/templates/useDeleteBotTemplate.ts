import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { clearUiSessionTemplateDraftRef, readUiBotTemplateAuthorDraft } from '@/sync/ops/actions/botTemplateActionDeps';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { readSessionTemplateDraftRef, type SessionBotTemplateSource } from './openBotTemplate';
import { useBotTemplateDraftIsGone } from './useBotTemplateFollowOffer';

/** The Bot's existing menu addresses its private draft; Artifact admission owns deletion. */
export function useDeleteBotTemplate(session: SessionBotTemplateSource, serverId: string | null, presented: boolean) {
    const ref = serverId && session.access?.role === 'owner' && readSessionBotV1(session.metadata?.bot)?.kind === 'bot'
        ? readSessionTemplateDraftRef(session, serverId) : null;
    const gone = useBotTemplateDraftIsGone(presented ? ref : null);
    const remove = useDeleteBotTemplateDraft(ref ? { ...ref, sessionId: session.id } : null);
    return gone ? null : remove;
}

/**
 * Deletes one owner-held template draft (the Bot menu and the template page's own ⋯ share it): confirm, read the
 * current revision, `artifact.delete`, then clear the Bot's address of it. Null when there is nothing the owner may
 * delete. A page that exists only for this template passes `returnTo`, its Bot, and lands there; the Bot's own menu
 * stays where it is.
 */
export function useDeleteBotTemplateDraft(ref: Readonly<{ serverId: string; artifactId: string; sessionId: string }> | null,
    returnTo?: BotTemplateSourceSessionRefV1) {
    const actions = useMountedActionExecution(ref?.serverId ?? null);
    const router = useRouter();
    const serverId = ref?.serverId ?? null;
    const artifactId = ref?.artifactId ?? null;
    const sessionId = ref?.sessionId ?? null;
    const returnHref = returnTo ? buildScopedSessionRouteHref({ sessionId: returnTo.sessionId, serverId: returnTo.serverId }) : null;
    const remove = React.useCallback(async () => {
        if (!serverId || !artifactId || !sessionId || !actions.binding) return;
        const confirmed = await Modal.confirm(t('botTemplates.deleteTemplate'), t('botTemplates.deleteTemplateDescription'), {
            confirmText: t('common.delete'), destructive: true,
        });
        if (!confirmed || !actions.isCurrent()) return;
        const expectedAccountId = actions.binding.scope.accountId;
        const clearAddress = () => clearUiSessionTemplateDraftRef({ serverId, sessionId, artifactId, expectedAccountId });
        try {
            const current = await readUiBotTemplateAuthorDraft({ serverId, artifactId, expectedAccountId }, actions.getSignal())
                .catch((error: unknown) => {
                    if (readActionErrorCodeV1(error) === 'artifact_not_found') return null;
                    throw error;
                });
            if (current) {
                const result = await actions.execute('artifact.delete', { artifactId, expectedRevision: current.revision }, { confirmed: true });
                // Clearing the address after a successful delete is best effort.
                if (result.ok && ArtifactActionOutputSchemasV1['artifact.delete'].safeParse(result.result).success) await clearAddress().catch(() => {});
                if (!actions.isCurrent()) return;
                if (!result.ok) throw result;
            } else {
                // Deleted elsewhere: only the Bot's address of it is left.
                await clearAddress();
                if (!actions.isCurrent()) return;
            }
            if (returnHref) router.replace(returnHref);
        } catch (error) {
            if (actions.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('artifacts.deleteError')));
        }
    }, [serverId, artifactId, sessionId, actions.binding, actions.execute, actions.getSignal, actions.isCurrent, router, returnHref]);
    return serverId && artifactId ? remove : null;
}
