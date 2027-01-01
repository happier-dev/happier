import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { CaptureChoicePanel } from '@/components/discussions/DiscussionPatternCapturePanel';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { draftBotTemplateFromSession } from '@/components/sessions/bots/templates/botTemplateDraftActions';
import { usePresentBotTemplate } from '@/components/sessions/bots/templates/openBotTemplate';
import type { PopoverAnchor } from '@/components/ui/popover';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { readSessionCaptureRequestMessageId } from './sessionCaptureRequestRef';
import { useSessionCaptureChoices } from './useSessionCaptureChoices';
import { useSessionWorkflowCapture } from './useSessionWorkflowCapture';

/**
 * Save as Bot template (Use again in a Session's ⋯): its setup and, as rules still turned off, what the person asked
 * and chose here. It opens beside the Session as a private draft; no Bot and no schedule comes of it.
 */
export function SessionBotTemplateCapture({ sessionId, serverId, title, accountLifetime, readable, open, ...panel }: Readonly<{
    sessionId: string;
    serverId: string;
    title: string;
    accountLifetime: ServerAccountScopeLifetime;
    /** What happened here is read by Workflows; without them the setup alone goes in. */
    readable: boolean;
    open: boolean;
    anchor?: PopoverAnchor;
    onClose: () => void;
}>) {
    const session = React.useMemo(() => ({ sessionId, serverId }), [serverId, sessionId]);
    const capture = useSessionWorkflowCapture({ session, accountLifetime });
    const { groups, state } = useSessionCaptureChoices({ capture, serverId, accountLifetime, open: open && readable });
    const { execute } = useMountedActionExecution(serverId);
    const present = usePresentBotTemplate(sessionId, serverId);
    // Only the person's own words can become a rule: one plain list, without a title or who answered them.
    const requests = groups.filter(group => group.id === 'request')
        .map(group => ({ id: group.id, items: group.items.map(item => ({ id: item.id, title: item.title })) }));
    return (
        <CaptureChoicePanel
            {...panel}
            open={open}
            copy={{
                icon: BOTS_GLYPH,
                title: t('botTemplates.saveAs'),
                subtitle: t('workflows.start.capture.subtitle', { title }),
                choose: `${t('botTemplates.saveAsChoose')} ${t('botTemplates.saveAsStays')}`,
                emptyTitle: t('botTemplates.saveAsOnlySetup'),
                empty: t('botTemplates.saveAsStays'),
            }}
            groups={requests}
            state={readable ? state : undefined}
            openEditor={async ids => {
                const messageIds = ids.flatMap(id => readSessionCaptureRequestMessageId(id) ?? []);
                const result = await draftBotTemplateFromSession(execute, { sessionId, serverId, messageIds });
                if (!result.ok) return result.errorCode === 'session_transcript_content_unavailable' ? t('botTemplates.saveAsMessageGone')
                    : resolveActionExecutionErrorMessage(result, t('botTemplates.saveAsFailed'), { closedCodesOnly: true });
                await present({ ...result.address, presentation: 'pane' });
                return null;
            }}
        />
    );
}
