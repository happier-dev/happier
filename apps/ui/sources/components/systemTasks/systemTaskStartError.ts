import { t } from '@/text';

export function readSystemTaskStartErrorMessage(error: unknown): string | null {
    const message = (error instanceof Error ? error.message : typeof error === 'string' ? error : '').trim();
    if (message.startsWith('Unable to resolve bundled hsetup executor. Checked:')) {
        return `${t('settings.desktopSetupHelperMissing')}\n${message}`;
    }
    return message || null;
}

export function isSystemTaskBridgeUnavailableError(error: unknown): boolean {
    const message = readSystemTaskStartErrorMessage(error)?.toLowerCase();
    if (!message) {
        return false;
    }
    return (
        message === 'system_tasks_unavailable'
        || message === 'system task bridge unavailable'
        || message === 'system tasks are not available in this build yet.'
    );
}
