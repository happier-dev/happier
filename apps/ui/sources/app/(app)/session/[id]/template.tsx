import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { BotTemplateEditor } from '@/components/sessions/bots/templates/BotTemplateEditor';
import { BotTemplateAddressUnavailable } from '@/components/sessions/bots/templates/BotTemplateAddressUnavailable';

export function WorkspaceRouteBody() {
    const { id, artifactId, serverId } = useLocalSearchParams<{ id?: string; artifactId?: string; serverId?: string }>();
    return artifactId && serverId ? <BotTemplateEditor artifactId={artifactId} serverId={serverId} sourceSessionId={id} presentation="page" />
        : <BotTemplateAddressUnavailable />;
}

export default function BotTemplateEditorRoute() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
