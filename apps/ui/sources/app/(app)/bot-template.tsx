import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { BotTemplateEditor } from '@/components/sessions/bots/templates/BotTemplateEditor';
import { BotTemplateRecipientScreen } from '@/components/sessions/bots/templates/BotTemplateRecipientScreen';
import { readBotTemplateRecipientRoute } from '@/components/sessions/bots/templates/botTemplateRecipientDestination';
import { BotTemplateAddressUnavailable } from '@/components/sessions/bots/templates/BotTemplateAddressUnavailable';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ source?: string; serverId?: string; sessionRef?: string; draft?: string }>();
    if (params.draft && params.serverId) return <BotTemplateEditor artifactId={params.draft} serverId={params.serverId} presentation="page" />;
    const destination = readBotTemplateRecipientRoute(params);
    return destination ? <BotTemplateRecipientScreen {...destination} />
        : <BotTemplateAddressUnavailable />;
}

export default function BotTemplateRecipientRoute() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
