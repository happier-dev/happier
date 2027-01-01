import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { frameIdsUnder } from '../ui/editor/designWorkProjection.js';
import type { DesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { designVisitorTestSelection, type DesignVisitorTestSelection } from './designVisitorTest.js';

export function prepareSavedDesignVisitorTest(
    environment: DesignPanelVisitorTest['environment'],
    artifact: Readonly<{ artifactId: string; revision: ArtifactRevisionV1; header: Readonly<Record<string, unknown>>; body: unknown }>,
    bytes?: Uint8Array,
): DesignVisitorTestSelection | null {
    const { serverId, projectSourceId, environmentId } = environment;
    const { work } = decodeDesignWorkContent(artifact, bytes, { includeAssets: false });
    const [frameId] = work.roots.flatMap(root => frameIdsUnder(work, root));
    const frame = frameId === undefined ? undefined : work.frames[frameId];
    if (!frame) return null;
    // Without the Home's ID: a device may know the same Home by an ID of its own.
    const key = computeCanonicalDomainSeparatedDigest('design.visitor-test.saved-design.v1', [
        projectSourceId, environmentId, artifact.artifactId,
    ]);
    return designVisitorTestSelection.parse({
        // The key stands in the person's code: short, and still one per Design in this Environment.
        key: `design_${key.slice(0, 12)}`,
        environment,
        versions: [{ versionId: 'design-1', selection: {
            ref: { serverId, artifactId: artifact.artifactId }, revision: artifact.revision,
            frameId: frame.frameId, frameRevision: frame.frameRevision,
        } }],
    });
}
