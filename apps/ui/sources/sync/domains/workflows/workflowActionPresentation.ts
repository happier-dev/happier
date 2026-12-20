import type { IconName } from '@/components/ui/icons/Icon';
export { resolveActionTitle as resolveWorkflowActionTitle } from '@/text/actionTitles';

export function resolveHostActionIcon(id: string): IconName {
    if (id === 'notifications.notify_me') return 'bell';
    if (id === 'webhooks.call') return 'globe';
    if (id === 'machines.command.run') return 'terminal';
    if (id.startsWith('review.')) return 'shield-check';
    if (id.startsWith('session.') || id.startsWith('sessions.')) return 'chat-circle';
    if (id.startsWith('project.') || id.startsWith('workspace.')) return 'folder';
    if (id.startsWith('settings.')) return 'gear';
    if (id.startsWith('artifacts.') || id.startsWith('prompt_doc.')) return 'file-text';
    return 'lightning';
}
