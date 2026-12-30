import * as React from 'react';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { useUnistyles } from 'react-native-unistyles';

import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { useSessionSelector } from '@/sync/store/hooks';

import type { Consultation } from './askSomebodyTypes';

/** Whose face stands for who was asked. */
export type AdviserFace = Readonly<{ serverId: string; accountId?: string; sessionId?: string }>;

export function readAdviserFace({ adviser, scope: { serverId }, route }: Pick<Consultation, 'adviser' | 'scope' | 'route'>): AdviserFace {
    if (adviser.kind === 'person') return { serverId, accountId: adviser.accountId };
    const sessionId = adviser.kind === 'asker' ? adviser.sessionId : adviser.kind === 'session' || adviser.kind === 'bot' ? adviser.selection.session.sessionId
        : route?.kind === 'discussion' ? route.adviserSessionId : undefined;
    return { serverId, ...(sessionId ? { sessionId } : {}) };
}

/** The face of who was asked: a person's picture, or the mark of the agent that reads it. */
export function AdviserMark({ person, serverId, accountId, sessionId, size = 20 }: Partial<AdviserFace> & Readonly<{ person: boolean; size?: number }>) {
    const { theme } = useUnistyles();
    if (person && serverId && accountId) return <PersonFace serverId={serverId} accountId={accountId} size={size} />;
    if (!person && sessionId) return <SessionFace serverId={serverId ?? null} sessionId={sessionId} size={size} />;
    return <Icon name={person ? 'user-circle' : 'sparkle'} size={size} color={theme.colors.text.secondary} />;
}

function PersonFace({ serverId, accountId, size }: Readonly<{ serverId: string; accountId: string; size: number }>) {
    const accounts = useHomeAccountProfiles(serverId, React.useMemo(() => [accountId], [accountId]));
    return <Avatar id={accountId} imageUrl={accounts.get(accountId)?.profile?.avatarUrl ?? null} size={size} />;
}

/** The mark of the agent that works in a Session. */
export function SessionFace({ serverId, sessionId, size = 20 }: Readonly<{ serverId: string | null; sessionId: string; size?: number }>) {
    const agentId = useSessionSelector(sessionId, serverId, session => resolveAgentIdFromSessionMetadata(session?.metadata ?? null));
    return <SessionAgentCatalogIdentityIcon agentId={agentId ?? ''} machineId={null} serverId={serverId} size={size} />;
}
