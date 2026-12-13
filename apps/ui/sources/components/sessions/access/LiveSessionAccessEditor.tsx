import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import * as React from 'react';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionCollaborationHandoff } from '@/components/sessions/collaboration/sessionCollaborationIntent';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { SessionAccessEditor } from './SessionAccessEditor';
import { UnboundSessionHomeScopeCard } from './UnboundSessionHomeScopeCard';
import { useLiveSessionAccessEditorController } from './useLiveSessionAccessEditorController';
import { useStorage } from '@/sync/domains/state/storage';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import type { SessionAccessEditorPresentation } from './sessionAccessEditorTypes';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';

function ScopedEditor(props: Readonly<{scope:ServerAccountScope;sessionId:string;presentation:SessionAccessEditorPresentation;onRequestClose?:()=>void;onOpenFullSurface?:(handoff:SessionCollaborationHandoff)=>void;testID?:string}>) {
    // The composer host holds no exact snapshot; the canonical Home-scoped row is
    // its projection of this Session. A missing row leaves the layout unknown.
    const rowScope = React.useMemo(() => {
        const serverId = props.scope.serverId;
        const keys = new Set<string>([serverId]);
        const canonical = resolveServerProfileScopeIdForIdentifier(serverId);
        if (canonical) keys.add(canonical);
        for (const profile of listServerProfiles()) {
            if (areServerProfileIdentifiersEquivalent(profile.id, serverId)) {
                keys.add(profile.id);
                if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
                for (const legacyId of profile.legacyServerIds ?? []) {
                    if (legacyId) keys.add(legacyId);
                }
            }
        }
        return { sessionListRowsByServerId: [...keys] };
    }, [props.scope.serverId]);
    const metadataLayoutVersion=useStorage((state)=>{
        const row=readSessionListRowForServerId(state.sessionListRowsByServerId,props.scope.serverId,props.sessionId);
        return row?readSessionMetadataLayoutVersion(row.metadataLayoutVersion):null;
    }, rowScope);
    const controller=useLiveSessionAccessEditorController({scope:props.scope,sessionId:props.sessionId,metadataLayoutVersion});
    const session = useSessionViewShellSession(props.sessionId, props.scope.serverId);
    return <SessionAccessEditor {...controller} presentation={props.presentation} onRequestClose={props.onRequestClose}
        templateSource={session ? { session, serverId: props.scope.serverId } : undefined}
        onOpenFullSurface={props.onOpenFullSurface} linkPath={buildScopedSessionRouteHref({sessionId:props.sessionId})} testID={props.testID}/>;
}

const RECHECKING = Object.freeze({ kind: 'resolving' } as const);

/** Lazy composer host; exact Account resolution starts only when its popover mounts. */
export function LiveSessionAccessEditor(props:Readonly<{target:SessionAddress;presentation:SessionAccessEditorPresentation;onRequestClose?:()=>void;onOpenFullSurface?:(handoff:SessionCollaborationHandoff)=>void;testID?:string}>) {
    const {displayBinding,resolution}=useServerCredentialAccountScopeDisplayBinding(props.target.serverId);
    if(!displayBinding){
        // A bound Account whose lifetime is not yet shown is still being rechecked, so it reads as resolving.
        return <UnboundSessionHomeScopeCard resolution={resolution.kind==='bound'?RECHECKING:resolution} serverId={props.target.serverId} testIDPrefix="session-access-editor"/>;
    }
    const {scope}=displayBinding;
    const editorKey = JSON.stringify([
        scope.accountId,
        sessionAddressKey({ serverId: scope.serverId, sessionId: props.target.sessionId }),
    ]);
    return <ScopedEditor key={editorKey} scope={scope} sessionId={props.target.sessionId} presentation={props.presentation}
        onRequestClose={props.onRequestClose} onOpenFullSurface={props.onOpenFullSurface} testID={props.testID}/>;
}
