import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import { designId } from '../artifacts/designMarkup.js';
import { frameIdsUnder } from '../ui/editor/designWorkProjection.js';
import { DesignPanelVisitorTestSchema, type DesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { DESIGN_ACTION_IDS as ids, designActionName } from './designActionIds.js';
import { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';

export const designVisitorTestSelection = DesignPanelVisitorTestSchema.extend({
    versions: z.array(z.strictObject({ versionId: designId, selection: DesignPinnedFrameSchema })).min(1)
        .refine(versions => new Set(versions.map(({ versionId }) => versionId)).size === versions.length),
});
export type DesignVisitorTestSelection = z.infer<typeof designVisitorTestSelection>;

export const designVisitorTestAttachment = designVisitorTestSelection.extend({ intent: z.literal('visitor_test') });

export function prepareDesignVisitorTestHandoff(selection: DesignVisitorTestSelection, sessionId: string, panelRunId?: string) {
    // Parse into schema order before making the key so cached and freshly read revisions produce the same identity.
    const visitorTest = designVisitorTestSelection.parse(selection);
    const idempotencyKey = computeCanonicalDomainSeparatedDigest('design.visitor-test.handoff.v1', [
        panelRunId ?? '', sessionId, JSON.stringify(visitorTest),
    ]);
    return { visitorTest, sessionId, idempotencyKey };
}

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

export function visitorTestImplementMessage(visitorTest: DesignVisitorTestSelection) {
    const value = { intent: 'visitor_test' as const, ...visitorTest };
    const selection = {
        value,
        key: computeCanonicalDomainSeparatedDigest('design.visitor-test.attachment.v1', [JSON.stringify(value)]),
        presentation: { label: 'Design selection', icon: 'preview' as const },
    };
    return {
        text: [
            'Build the selected designs for this visitor test in this Session’s checkout.',
            `Open each exact Design revision through ${designActionName(ids.read)} using its attached ref and revision. Use its selected frame.`,
            `Choose the version through one Analytics variant(${JSON.stringify(visitorTest.key)}, original) call and keep the original as the fallback.`,
            visitorTest.comparisonVersionId
                ? `This is another round of the same test. Open the version record of the attached Environment and this key and add the attached candidates to it through deployment.version.save with the opened expectedRevision. Keep its original version, its rules, its earlier results and version ${JSON.stringify(visitorTest.comparisonVersionId)}, which the new candidates are compared with. Reuse the existing variant(...) call. Leave the round unstarted.`
                : 'Save the version record for the attached Environment through deployment.version.save using "original" as the original version ID and the attached IDs for the candidates. On the first serving save pass an empty rules list so the Home installs the original fallback. Leave the test unstarted.',
            'Open an ordinary pull request. Do not deploy the code or start the test.',
            'As each reference becomes available, reopen the private draft for this Environment and key. Merge the Session ID, pull request URL and provider ID, each version’s exact Design ref, revision and frameId (and saved build number when available), or the release receipt ID into its links. Keep the existing words, choices, and other links. Save it with deployment.version.save and the opened expectedRevision, omitting serving and using the Home’s private draft Artifact path. If it reports a conflict, reopen, merge, and save again.',
        ].join('\n\n'),
        attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value: selection }] as const,
    };
}
