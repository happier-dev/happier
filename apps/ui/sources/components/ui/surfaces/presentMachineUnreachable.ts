import { t } from '@/text';
import { formatLastSeen } from '@/utils/sessions/sessionUtils';

/** Machine outage copy shared by the retained-content line and unavailable card. */
export function presentMachineUnreachable({ name, lastSeenAt }: Readonly<{
    name?: string | null;
    lastSeenAt?: number | null;
}>): Readonly<{ cause: string; lastSeen?: string }> {
    return {
        cause: name
            ? t('projects.checkouts.outOfReach', { machine: name })
            : t('terminalEmbedded.errors.machineUnreachable'),
        lastSeen: lastSeenAt != null && lastSeenAt > 0
            ? t('projects.checkouts.lastSeen', { when: formatLastSeen(lastSeenAt) })
            : undefined,
    };
}
