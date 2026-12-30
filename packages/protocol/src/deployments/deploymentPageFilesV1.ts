import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentPageEditRevisionV1Schema, type DeploymentPageEditRevisionV1 } from './deploymentPageEditsV1.js';

import {
    deploymentPageFileBase, deploymentPageFileExtensions, deploymentPageFileName,
    type DeploymentPageFileScope,
} from './deploymentPageFileAddressesV1.js';
export { deploymentPageFileContentType, deploymentPageFileName, DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1 } from './deploymentPageFileAddressesV1.js';

const { 'application/json': revisionExtension, ...fileTypes } = deploymentPageFileExtensions;

export type DeploymentPageFileMediaTypeV1 = keyof typeof fileTypes;
export const DeploymentPageFileMediaTypeV1Schema = lazyZodSchema(() => z.enum(Object.keys(fileTypes) as DeploymentPageFileMediaTypeV1[]));

export const DeploymentPageDraftFileV1Schema = lazyZodSchema(() => z.strictObject({
    contentType: DeploymentPageFileMediaTypeV1Schema,
    bytesBase64: z.string().check(z.base64()),
}));
export type DeploymentPageDraftFileV1 = z.infer<typeof DeploymentPageDraftFileV1Schema>;

export const DeploymentPageDraftV1Schema = lazyZodSchema(() => z.strictObject({
    revision: DeploymentPageEditRevisionV1Schema,
    files: z.array(DeploymentPageDraftFileV1Schema),
}));
export type DeploymentPageDraftV1 = z.infer<typeof DeploymentPageDraftV1Schema>;

export const DeploymentPageVersionDraftV1Schema = lazyZodSchema(() => z.strictObject({
    versionId: z.string().check(z.minLength(1)),
    draft: DeploymentPageDraftV1Schema,
}));

export class DeploymentPagePreparationError extends Error {}

const revisionType = 'application/json';
const servedFileTypes = { ...fileTypes, [revisionType]: revisionExtension } as const;

type PreparedFile = { address: string; contentType: keyof typeof servedFileTypes; bytesBase64: string };

function assetName(type: keyof typeof servedFileTypes, bytes: Uint8Array) {
    return `${bytesToHex(sha256(bytes))}.${servedFileTypes[type]}`;
}

export function deploymentPageFileAddress(input: DeploymentPageFileScope & { file: DeploymentPageDraftFileV1 }): string {
    return new URL(assetName(input.file.contentType, decodeBase64(input.file.bytesBase64)), deploymentPageFileBase(input)).href;
}

/** Visit only asset references. Links and other authored values keep their original meaning. */
export function mapDeploymentPageRevisionAssets(
    revision: DeploymentPageEditRevisionV1,
    map: (address: string, type: 'text/css' | 'text/javascript' | 'image') => string,
): DeploymentPageEditRevisionV1 {
    return {
        ...revision,
        ...(revision.css ? { css: map(revision.css, 'text/css') } : {}),
        ...(revision.script ? { script: map(revision.script, 'text/javascript') } : {}),
        edits: revision.edits.map(edit => {
            if (edit.kind === 'image') return { ...edit, src: map(edit.src, 'image') };
            if (edit.kind === 'insert' && edit.part.kind === 'image') {
                return { ...edit, part: { ...edit.part, src: map(edit.part.src, 'image') } };
            }
            return edit;
        }),
    };
}

export function prepareDeploymentPageFiles(input: DeploymentPageFileScope & { draft: DeploymentPageDraftV1 }) {
    const draft = DeploymentPageDraftV1Schema.parse(input.draft);
    const files = new Map<string, PreparedFile>();
    const base = deploymentPageFileBase(input);
    for (const file of draft.files) {
        const bytes = decodeBase64(file.bytesBase64);
        const address = new URL(assetName(file.contentType, bytes), base).href;
        files.set(address, { address, contentType: file.contentType, bytesBase64: encodeBase64(bytes) });
    }
    const { revision } = draft;
    const named = new Map<string, PreparedFile>();
    mapDeploymentPageRevisionAssets(revision, (address, type) => {
        if (type !== 'image' || deploymentPageFileName(address, input)) {
            const file = files.get(address);
            if (!file || (type === 'image' ? !file.contentType.startsWith('image/') : file.contentType !== type)) {
                throw new DeploymentPagePreparationError('Page must name its prepared asset');
            }
            named.set(address, file);
        }
        return address;
    });
    const bytes = utf8ToBytes(JSON.stringify(revision));
    const address = new URL(assetName(revisionType, bytes), base).href;
    named.set(address, { address, contentType: revisionType, bytesBase64: encodeBase64(bytes) });
    return { address, files: [...named.values()] };
}
