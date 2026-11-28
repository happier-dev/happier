import * as React from 'react';
import type { CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { SessionActionTarget } from '@/components/sessions/actions/sessionActionTypes';
import { useSession } from '@/sync/domains/state/storage';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const SessionHeaderActionMenu = React.lazy(async () => ({
    default: (await import('@/components/sessions/actions/SessionHeaderActionMenu')).SessionHeaderActionMenu,
}));

/** The Header menu owns every command and editor, even when the list supplies its target. */
export function SessionListActionCommands(props: Readonly<{
    targets: readonly SessionActionTarget[];
    commandPalettePresentation: Readonly<{ presented: boolean; modalId?: string | null }>;
    setCommandPalettePresented: NonNullable<CurrentUiContextLocalCommand['setCommandPalettePresented']>;
}>): React.ReactNode {
    const addresses = React.useMemo(() => props.targets.flatMap(target => {
        const address = normalizeSessionAddress(target.serverId, target.sessionId);
        return address ? [address] : [];
    }), [props.targets]);
    useSessionContentDemand(addresses, { tag: 'sessionList.actionCommands', hydrate: 'viewport', contentDemand: 'session' });
    return <React.Suspense fallback={null}>{props.targets.map(target => <SessionRowCommands key={JSON.stringify([target.serverId, target.sessionId])}
        target={target} commandPalettePresentation={props.commandPalettePresentation}
        setCommandPalettePresented={props.setCommandPalettePresented} />)}</React.Suspense>;
}

function SessionRowCommands(props: Readonly<{
    target: SessionActionTarget;
    commandPalettePresentation: Readonly<{ presented: boolean; modalId?: string | null }>;
    setCommandPalettePresented: NonNullable<CurrentUiContextLocalCommand['setCommandPalettePresented']>;
}>): React.ReactNode {
    const session = useSession(props.target.sessionId, props.target.serverId);
    const { binding } = useServerCredentialAccountScopeBinding(props.target.serverId);
    if (!session || !binding) return null;
    return <SessionHeaderActionMenu sessionId={props.target.sessionId} session={session} commandsOnly
        commandPalettePresentation={props.commandPalettePresentation}
        actionAccountLifetime={binding} onCommandPalettePresented={props.setCommandPalettePresented} />;
}
