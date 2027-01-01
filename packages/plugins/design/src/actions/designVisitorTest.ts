import { DEPLOYMENT_PAGE_EDITOR_VERSION_IDS_V1 } from '@happier-dev/plugin-sdk/protocol';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import { designId } from '../artifacts/designMarkup.js';
import { frameIdsUnder } from '../ui/editor/designWorkProjection.js';
import { DesignPanelVisitorTestSchema, type DesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { DESIGN_ACTION_IDS as ids, DESIGN_PLUGIN_ID, designActionName } from './designActionIds.js';
import { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';

/** Another round leaves the version it is compared with where it is. */
export const pageVersionIds = (kept: string | undefined) => DEPLOYMENT_PAGE_EDITOR_VERSION_IDS_V1.filter(id => id !== kept);

export const designVisitorTestSelection = DesignPanelVisitorTestSchema.extend({
    versions: z.array(z.strictObject({ versionId: designId, selection: DesignPinnedFrameSchema })).min(1)
        .refine(versions => new Set(versions.map(({ versionId }) => versionId)).size === versions.length),
}).refine(value => value.reach !== 'page' ||
    value.versions.every(({ versionId }, index) => versionId === pageVersionIds(value.comparisonVersionId)[index]));
export type DesignVisitorTestSelection = z.infer<typeof designVisitorTestSelection>;

export const designVisitorTestAttachment = designVisitorTestSelection.safeExtend({ intent: z.literal('visitor_test') });

export function prepareDesignVisitorTestHandoff(selection: DesignVisitorTestSelection, sessionId: string, panelRunId?: string) {
    // Parse into schema order before making the key so cached and freshly read revisions produce the same identity.
    const visitorTest = designVisitorTestSelection.parse(selection.reach === 'page' ? {
        ...selection,
        versions: selection.versions.map((version, index) => ({ ...version, versionId: pageVersionIds(selection.comparisonVersionId)[index] })),
    } : selection);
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

const livePageVisitorTest = DesignPanelVisitorTestSchema.pick({
    key: true, environment: true, comparisonVersionId: true, pageAddress: true,
}).required().extend({ reach: z.literal('page') });
export type DesignLivePageVisitorTest = Readonly<z.infer<typeof livePageVisitorTest>>;

export const designLivePageRoundAttachment = z.strictObject({
    intent: z.literal('draw_another_page_round'),
    visitorTest: livePageVisitorTest,
});

export function prepareDesignLivePageRoundAttachment(visitorTest: DesignLivePageVisitorTest, instanceId: string) {
    const value = { intent: 'draw_another_page_round', visitorTest } as const;
    return {
        v: 1, instanceId, value,
        attachment: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_MIX_ATTACHMENT_ID },
        key: computeCanonicalDomainSeparatedDigest('design.visitor-test.attachment.v1', [JSON.stringify(value)]),
        presentation: { label: 'Design selection', typeLabel: 'Design selection', icon: 'preview' },
    } as const;
}

export const designLivePageRoundInstruction = [
    'Use the attached visitorTest. Find its exact Environment and key through deployment.version.list and read its private draft artifact. Read the ordered entries of comparisonVersionId in draft.pageEditor.versions for the attached pageAddress. The public page shows the original. Use the picture, if attached, as a visual reference for the saved version.',
    `Draw new alternatives for that page in Design. Call ${designActionName(ids.panelStart)} in this Session, using those entries to describe the comparison and passing the attached visitorTest unchanged as visitorTest. Work on the other version IDs only.`,
    'Keep the comparison version, its earlier round, and its reading intact. Leave the new visitor test unstarted. Do not publish, deploy, or change serving.',
].join('\n\n');

export function visitorTestImplementMessage(visitorTest: DesignVisitorTestSelection) {
    const value = { intent: 'visitor_test' as const, ...visitorTest };
    const selection = {
        value,
        key: computeCanonicalDomainSeparatedDigest('design.visitor-test.attachment.v1', [JSON.stringify(value)]),
        presentation: { label: 'Design selection', icon: 'preview' as const },
    };
    const pageAddress = visitorTest.pageAddress ? JSON.stringify(visitorTest.pageAddress) : 'the exact Page address named in the visitor-test instructions in this Session';
    return {
        text: (visitorTest.reach === 'page' ? [
            `Open each exact Design revision through ${designActionName(ids.read)} using its attached ref and revision. Use its selected frame.`,
            `Reopen the private draft for key ${JSON.stringify(visitorTest.key)} in the attached Environment. Use ${pageAddress} as draft.pageEditor.pageAddress and scope the changes to thisPage.`,
            ...(visitorTest.comparisonVersionId ? [`This is another round of the same test. Leave version ${JSON.stringify(visitorTest.comparisonVersionId)}, which the new designs are compared with, exactly as it is in draft.pageEditor.versions. The attached designs take the place of the other earlier versions.`] : []),
            'Put the changes for each selected design into draft.pageEditor.versions under its attached version ID, in attachment order, with entries ordered as they are to be applied. Use the entry schema exposed by the Save Action for text, styles, pictures, links, order, new parts, CSS or scripts. Omit by on new entries; the host credits the calling Agent.',
            'Keep what the page sends to its server the same. If a design needs server behavior, new data, sign-in or rights, explain why and ask whether that design should go with the next release.',
            'Merge the Session ID and each version’s exact Design ref, revision and frameId (and saved build number when available) into the draft links. Keep existing words, choices and other links. Save through deployment.version.save with the opened expectedRevision (null for a new draft). If it reports a conflict, reopen, merge and retry.',
            'Save the private draft only. Do not change the checkout, open a pull request, set serving, publish, deploy or start the test.',
        ] : [
            'Build the selected designs for this visitor test in this Session’s checkout.',
            `Open each exact Design revision through ${designActionName(ids.read)} using its attached ref and revision. Use its selected frame.`,
            `Choose the version through one Analytics variant(${JSON.stringify(visitorTest.key)}, original) call and keep the original as the fallback.`,
            visitorTest.comparisonVersionId
                ? `This is another round of the same test. Open the version record of the attached Environment and this key and add the attached candidates to it through deployment.version.save with the opened expectedRevision. Keep its original version, its rules, its earlier results and version ${JSON.stringify(visitorTest.comparisonVersionId)}, which the new candidates are compared with. Reuse the existing variant(...) call. Leave the round unstarted.`
                : 'Save the version record for the attached Environment through deployment.version.save using "original" as the original version ID and the attached IDs for the candidates. On the first serving save pass an empty rules list so the Home installs the original fallback. Leave the test unstarted.',
            `When a design is built, open that version at the size of its frame, take its picture and look at it next to the design. Keep the two with ${designActionName(ids.builtSave)} for that Design and exact revision, and use the returned number as the saved build number of this version. If you can’t open a version, say so and leave its number out.`,
            'Open an ordinary pull request. Do not deploy the code or start the test.',
            'As each reference becomes available, reopen the private draft for this Environment and key. Merge the Session ID, pull request URL and provider ID, each version’s exact Design ref, revision and frameId (and saved build number when available), or the release receipt ID into its links. Keep the existing words, choices, and other links. Save it with deployment.version.save and the opened expectedRevision, omitting serving and using the Home’s private draft Artifact path. If it reports a conflict, reopen, merge, and save again.',
        ]).join('\n\n'),
        attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value: selection }] as const,
    };
}
