import type { DaemonPersonTerminalPresentationV1 } from '@happier-dev/protocol/daemon/terminal';
import type { SessionTerminalTrustNoticeContent } from '@/components/sessions/terminal/strip/SessionTerminalTrustNotice';
import { t } from '@/text';

/** Says which rights an open terminal has, from what its Machine reported when it opened. */
export function describePersonTerminalAuthority(shell: DaemonPersonTerminalPresentationV1): SessionTerminalTrustNoticeContent {
    if (shell.placement === 'member' || shell.placement === 'sharedAgent') {
        return { lead: t(shell.placement === 'member' ? 'machines.terminals.authority.member' : 'machines.terminals.authority.sharedAgent'),
            detail: t('machines.terminals.authority.separateHostRights') };
    }
    const known = shell.hostPower === 'administrator' || shell.hostPower === 'ordinary';
    const rights = shell.hostPower === 'administrator'
        ? t(shell.freshness === 'current' ? 'machines.terminals.authority.administrator' : 'machines.terminals.authority.lastReportedAdministrator')
        : shell.hostPower === 'ordinary'
            ? t(shell.freshness === 'current' ? 'machines.terminals.authority.ordinary' : 'machines.terminals.authority.lastReportedOrdinary')
            : t('machines.terminals.authority.unknown');
    if (shell.placement === 'serviceHost') return { lead: t('machines.terminals.authority.serviceHost', { rights }),
        detail: t('machines.terminals.authority.serviceDetail') };
    return { lead: rights, detail: t(known ? 'machines.terminals.authority.hostDetail' : 'machines.terminals.authority.unknownDetail') };
}
