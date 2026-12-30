import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { sharePrincipalKey } from '../sharePrincipalPresentation';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
type Preview = Readonly<{
    initials: SessionInitialAccessDraftV1;
    take: { kind: 'allowed' } | { kind: 'refused'; reason: 'task_not_found' };
}>;
type Failure<F> = Readonly<{ kind: 'refused' | 'failed'; reason: string; session?: SessionAddress; failure?: ActionExecuteFailure | F }>;
export type VisibleTaskJoinPressResult<P, R, F = never> =
    | Failure<F>
    | { kind: 'audienceChanged'; preview: P }
    | { kind: 'entry'; session: SessionAddress; result: R };

export function buildVisibleTaskInitialAccess(
    taskOwnerAccountId: string, taskPrincipals: readonly PrincipalRefV1[], requesterAccountId: string,
): SessionInitialAccessDraftV1 {
    const seen = new Set([sharePrincipalKey({ kind: 'account', accountId: requesterAccountId })]);
    const grants: SessionInitialAccessDraftV1['grants'] = [];
    const grant = { accessLevel: 'view', canApprovePermissions: false } as const;
    for (const subject of [{ kind: 'account', accountId: taskOwnerAccountId } as const, ...taskPrincipals]) {
        const key = sharePrincipalKey(subject);
        if (seen.has(key)) continue;
        seen.add(key);
        switch (subject.kind) {
            case 'account': grants.push({ ...grant, subject }); break;
            case 'team': grants.push({ ...grant, subject }); break;
            case 'group': grants.push({ ...grant, subject }); break;
        }
    }
    return { grants };
}

export async function pressVisibleTaskJoin<P extends Preview, R, F = never>(input: Readonly<{
    shown: P;
    read(): Promise<{ kind: 'ready'; preview: P } | Failure<F>>;
    spawn(): Promise<{ kind: 'created'; session: SessionAddress } | Failure<F>>;
    entry(session: SessionAddress): Promise<R>;
    admitted?: boolean;
}>): Promise<VisibleTaskJoinPressResult<P, R, F>> {
    if (input.shown.take.kind === 'refused') return input.shown.take;
    if (!input.admitted) {
        const current = await input.read();
        if (current.kind !== 'ready') return current;
        if (current.preview.take.kind === 'refused') return current.preview.take;
        const shown = new Set(input.shown.initials.grants.map(({ subject }) => sharePrincipalKey(subject)));
        const currentGrants = current.preview.initials.grants;
        if (currentGrants.length !== shown.size || currentGrants.some(({ subject }) => !shown.has(sharePrincipalKey(subject)))) {
            return { kind: 'audienceChanged', preview: current.preview };
        }
    }
    const birth = await input.spawn();
    if (birth.kind !== 'created') return birth;
    return { kind: 'entry', session: birth.session, result: await input.entry(birth.session) };
}
