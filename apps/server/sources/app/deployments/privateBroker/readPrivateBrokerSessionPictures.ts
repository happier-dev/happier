import { createHash } from 'node:crypto';

import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readBoundHomePictureUploadId } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { sniffSessionMediaImageMimeTypeV1 } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import type { AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';

import { readHomeCloudAgentInputPictures } from '@/app/session/cloud/homeCloudAgentCatalog';
import { projectVerifiedHomeSessionInputPicture } from '@/app/session/inputPictures/homeSessionInputPictures';
import type { readBrokerBinaryBody } from './privateBrokerBinaryBody';
import { brokerFailure } from './runPrivateBrokerOperation';

export async function readPrivateBrokerSessionPictures(
    ids: readonly string[] | undefined,
    body: ReturnType<typeof readBrokerBinaryBody> | undefined,
    identity: PluginContributionIdentityV1,
) {
    const invalid = brokerFailure('session_input_picture_invalid');
    if (!ids?.length) return body ? invalid : { ok: true as const };
    if (!body) return invalid;
    const limits = await readHomeCloudAgentInputPictures(identity);
    if (!limits || ids.length > limits.maxCount || new Set(ids).size !== ids.length) return invalid;

    const pictures = new Map<string, ReturnType<typeof projectVerifiedHomeSessionInputPicture>>();
    try {
        for (const id of ids) {
            const binding = readBoundHomePictureUploadId(id);
            if (!binding || binding.size > limits.maxFileBytes) return invalid;
            const bytes = await body.readPrefix(binding.size);
            const mimeType = sniffSessionMediaImageMimeTypeV1(bytes);
            if (!mimeType || binding.sha256 !== createHash('sha256').update(bytes).digest('base64url')) return invalid;
            pictures.set(id, projectVerifiedHomeSessionInputPicture({ bytes, mimeType }));
        }
        if (await body.read(1) !== null) return invalid;
    } catch {
        return invalid;
    }
    const readVerifiedImage: AgentSessionInputFilesService['readVerifiedImage'] = async input =>
        input.kind === 'localImage' && input.id === input.path ? pictures.get(input.id) ?? null : null;
    return {
        ok: true as const,
        structuredInput: { v: 1 as const, imageInputs: ids.map(id => ({ kind: 'localImage' as const, id, path: id })) },
        readVerifiedImage,
    };
}
