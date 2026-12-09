import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
    RemoteWorkspaceAgentSpecimen,
    type RemoteWorkspaceAgentSpecimenScene,
} from '@/components/dev/sessions/RemoteWorkspaceAgentSpecimen';

const SCENES: readonly RemoteWorkspaceAgentSpecimenScene[] = ['workspace', 'controller', 'ssh', 'offline', 'refusal', 'long',
    'unavailable', 'chip'];

/** Dev-only: #890 "Run the agent" line under the composer. `?scene=workspace|controller|ssh|offline|refusal|long|unavailable|chip`. */
export default function RemoteWorkspaceAgentDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <RemoteWorkspaceAgentSpecimen scene={SCENES.find(value => value === params.scene) ?? 'workspace'} />;
}
