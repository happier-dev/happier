import type { SessionAttentionStanding } from '@happier-dev/protocol/sessions/organization/standings';
import type { SessionAddress } from '../sessionAddress';
import { buildSessionOrganizationSessionKey } from './keys';

export function readSessionSnooze(standings: Readonly<Record<string, SessionAttentionStanding>>,
    address: SessionAddress, nowMs: number): number | null {
    const remindAt = standings[buildSessionOrganizationSessionKey(address.serverId, address.sessionId)]?.remindAt;
    return typeof remindAt === 'number' && remindAt > nowMs ? remindAt : null;
}
