import * as React from 'react';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';

import { getAgentUiConfig } from '@/agents/registry/registryUi';
import { HappierBrandMark, type HostCatalogMark } from '@/components/ui/media/HappierBrandMark';

/** The mark of an Agent a person added: its registry logo where it has one, else the custom Agent mark. */
export function ConfiguredAgentMark(props: Readonly<{
    title: string;
    /** The Account catalog's admitted mark for this definition. */
    mark?: HostCatalogMark;
    pixelSize: number;
}>): React.ReactElement {
    const hasLogo = props.mark !== undefined && Boolean(props.mark.light ?? props.mark.dark ?? props.mark.bytes);
    return <HappierBrandMark
        brand={hasLogo ? props.mark! : { displayName: props.title, ...getAgentUiConfig(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.localId).brandArtwork }}
        pixelSize={props.pixelSize}
        externallyLabelled
    />;
}
