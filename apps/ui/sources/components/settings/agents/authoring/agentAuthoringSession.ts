import * as React from 'react';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';

import { buildNewSessionSeedRoute } from '@/components/sessions/new/newSessionSeedNavigation';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

/**
 * What the user asks an agent to do from Agents settings. The prompts live here, once: the
 * collection's "+" menu and the ACP backend editor both open these.
 */
export type AgentAuthoringIntent =
    /** Configure one custom ACP agent through the `agents.acp.backends.*` actions. */
    | 'configureAcpBackend'
    /** Add a new agent, choosing between an ACP backend and a plugin. */
    | 'addAgent'
    /** Draft a Crew with the user and create it through the ordinary Crew Action. */
    | 'createCrew';

const PROMPT_KEY = {
    configureAcpBackend: 'settingsAgents.authoring.configureAcpBackendPrompt',
    addAgent: 'settingsAgents.authoring.addAgentPrompt',
    createCrew: 'crews.describePrompt',
} as const satisfies Record<AgentAuthoringIntent, string>;

/**
 * The New Session seed for an authoring intent. It names the machine Agents manages when there
 * is one and never a folder, so New Session's own last-used machine and folder fill the rest and
 * the user can change both before sending.
 */
export function buildAgentAuthoringSessionSeed(input: Readonly<{
    intent: AgentAuthoringIntent;
    target: Readonly<{ serverId: string; machineId: string }> | null;
}>) {
    return {
        prompt: t(PROMPT_KEY[input.intent]),
        ...(input.target
            ? { placement: { kind: 'exactTarget' as const, serverId: input.target.serverId, machineId: input.target.machineId } }
            : {}),
    };
}

/** Opens the ordinary New Session composer seeded with an agent-authoring prompt. */
export function useOpenAgentAuthoringSession(
    target: Readonly<{ serverId: string; machineId: string }> | null,
    homeBinding?: ServerAccountScopeLifetime | null,
) {
    const router = useRouter();
    const activeScope = useActiveServerAccountScope();
    const scope = homeBinding === undefined ? activeScope : homeBinding?.scope;
    const currentRef = React.useRef({ scope, target });
    currentRef.current = { scope, target };
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    return React.useCallback((intent: AgentAuthoringIntent) => {
        if (!scope) return;
        const lifetime = homeBinding ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        return runGuardedNavigation(async () => {
            await openSessionAuthoringSeed({
                seed: buildAgentAuthoringSessionSeed({ intent, target }),
                scope,
                accountLifetime: lifetime,
                isCurrent: () => mountedRef.current && lifetime.isCurrent()
                    && areServerAccountScopesEqual(currentRef.current.scope, scope)
                    && currentRef.current.target?.serverId === target?.serverId
                    && currentRef.current.target?.machineId === target?.machineId,
                navigateToNewSession: route => {
                    if (homeBinding) {
                        router.push(buildNewSessionSeedRoute({ ...route, spawnServerId: route.spawnServerId ?? scope.serverId }, scope));
                        return;
                    }
                    const { draftId, machineId, directory, spawnServerId, worktree } = route;
                    router.push({
                        pathname: '/new',
                        params: buildNewSessionLaunchRouteParams({ draftId, machineId, directory, targetServerId: spawnServerId, worktree }),
                    } as never);
                },
            });
        });
    }, [homeBinding, router, scope, target]);
}
