import * as React from 'react';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useOpenPageEditor } from '@/components/browser/pageEditor/openPageEditor';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { eventMeaning } from './EventRow';
import { openAddEvent } from './openAddEvent';
import { deploymentTestCheckGoal, openDeploymentTestCheck } from './openDeploymentTestCheck';
import { openFlagAgentSession } from './openFlagAgentSession';
import { presentPageEditorOpening } from './presentPageEditorOpening';
import type { DeploymentEventView } from './useDeploymentEvents';

/** Opens New Session for an agent that writes or repairs an event in the code. */
export async function askAgentForEvent(lifetime: ServerAccountScopeLifetime, projectSourceId: string, prompt: string): Promise<boolean> {
    const opened = await openFlagAgentSession(lifetime, { projectSourceId, prompt, sendsEvent: true }).catch(() => null);
    if (opened && opened.status !== 'refused') return true;
    Modal.alert(t('visitorVersions.partOfCodeRefused'), t('visitorVersions.partOfCodeAway'));
    return false;
}

/** Adds an event on the live page or in the code, and points again at one whose part is gone. */
export function useAddEvent(lifetime: ServerAccountScopeLifetime, { projectSourceId, environmentId }: Readonly<{ projectSourceId: string; environmentId: string }>) {
    const openEditor = useOpenPageEditor(lifetime);
    const router = useRouter();
    const { serverId } = lifetime.scope;
    return React.useMemo(() => {
        const open = async (address: string, event: Readonly<{ name?: string; key?: string }>) => {
            presentPageEditorOpening(await openEditor({ projectSourceId, environmentId, address, event }), (id) => router.pushRetainingCurrent(buildApprovalHref(id, serverId)));
        };
        const askAgent = (prompt: string) => askAgentForEvent(lifetime, projectSourceId, prompt);
        return {
            add: (address: string) => openAddEvent({
                onPoint: (sentence) => void open(address, sentence ? { name: sentence } : {}),
                onLetAgent: (sentence) => askAgent(t('visitorVersions.countOnServerPrompt', { sentence })),
            }),
            pointAgain: (event: DeploymentEventView) => {
                const { missing, place } = event;
                if (missing && place) void open(missing.address, { key: place.key, name: eventMeaning(event) ?? event.name });
            },
            tellMe: async (event: DeploymentEventView) => {
                const goal = deploymentTestCheckGoal({ kind: 'frequency', step: { event: event.name } }, {
                    serverId: getServerProfileById(serverId)?.serverIdentityId ?? serverId, environmentId, title: eventMeaning(event), nowMs: Date.now(),
                });
                const opened = goal && await openDeploymentTestCheck(lifetime, { environmentId, mayChange: true }, goal);
                if (opened?.status !== 'opened') Modal.alert(t('visitorVersions.tellMe'), t('visitorVersions.unavailable'));
            },
            makePartOfCode: (event: DeploymentEventView) => {
                if (event.missing) void askAgent(t('visitorVersions.countInCodePrompt', { meaning: eventMeaning(event) ?? event.name, name: event.name, address: event.missing.address }));
            },
        };
    }, [environmentId, lifetime, openEditor, projectSourceId, router, serverId]);
}
