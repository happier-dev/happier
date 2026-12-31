import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
    RemoteWorkspaceAgentSpecimen,
    type RemoteWorkspaceAgentSpecimenScene,
} from '@/components/dev/sessions/RemoteWorkspaceAgentSpecimen';

const SCENES: readonly RemoteWorkspaceAgentSpecimenScene[] = ['workspace', 'controller', 'ssh', 'offline', 'refusal', 'long',
    'unavailable', 'chip', 'copy-sandbox', 'copy-shared', 'copy-new', 'copy-existing'];

/** Dev-only: remote workspace placement and Agent readiness under the composer. */
export default function RemoteWorkspaceAgentDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <RemoteWorkspaceAgentSpecimen scene={SCENES.find(value => value === params.scene) ?? 'workspace'} />;
}
