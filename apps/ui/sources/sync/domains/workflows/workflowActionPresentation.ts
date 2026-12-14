import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';
export { resolveActionTitle as resolveWorkflowActionTitle } from '@/text/actionTitles';

export function resolveHostActionIcon(id: string): IconName {
    if (id === 'notifications.notify_me') return 'bell';
    if (id.startsWith('review.')) return 'shield-check';
    if (id.startsWith('session.') || id.startsWith('sessions.')) return 'chat-circle';
    if (id.startsWith('project.') || id.startsWith('workspace.')) return 'folder';
    if (id.startsWith('settings.')) return 'gear';
    if (id.startsWith('artifacts.') || id.startsWith('prompt_doc.')) return 'file-text';
    return 'lightning';
}

/** Human outcomes for picker descriptions; the protocol retains its agent-facing contract. */
export function resolveWorkflowActionDescription(actionId: string, spec: Pick<ActionSpec, 'description'>): string | undefined {
    if (actionId === 'wait') return t('workflows.actionTitles.waitForWorkDescription');
    if (actionId === 'webhooks.call') return t('workflows.actionTitles.callWebhookDescription');
    if (actionId === 'machines.command.run') return t('workflows.actionTitles.runCommandDescription');
    return spec.description;
}
