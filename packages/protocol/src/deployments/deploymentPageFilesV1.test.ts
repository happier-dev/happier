import { describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deploymentPageFileAddress, prepareDeploymentPageFiles } from './deploymentPageFilesV1.js';

const homeUrl = 'https://home.example.test';
const environmentId = 'preview:project/example';
const scope = { homeUrl, environmentId };
const css = { contentType: 'text/css' as const, bytesBase64: encodeBase64(new TextEncoder().encode('h1 { color: red }')) };
const picture = { contentType: 'image/png' as const, bytesBase64: encodeBase64(Uint8Array.of(0x89, 0x50, 0x4e, 0x47)) };

describe('Deployment page files', () => {
    it('does not make unused draft bytes part of the public revision', () => {
        const unused = { ...css, bytesBase64: 'dW51c2Vk' };
        const prepared = prepareDeploymentPageFiles({
            ...scope, draft: { revision: { v: 1, paths: ['/'], edits: [], events: [] }, files: [unused] },
        });
        expect(prepared.files.map(file => file.address)).toEqual([prepared.address]);
    });

    it('uses the future public address and original bytes when preparing a reopened draft', () => {
        const address = deploymentPageFileAddress({ ...scope, file: css });
        const draft = { revision: { v: 1 as const, paths: ['/'], edits: [], events: [], css: address }, files: [picture, css] };
        const preview = prepareDeploymentPageFiles({ ...scope, draft });
        const reopened = prepareDeploymentPageFiles({ ...scope, draft: JSON.parse(JSON.stringify(draft)) });
        expect(preview).toEqual(reopened);
        expect(preview.files.find(file => file.address === address)).toEqual({ address, ...css });
        const revision = preview.files.find(file => file.address === preview.address);
        expect(JSON.parse(new TextDecoder().decode(decodeBase64(revision!.bytesBase64)))).toEqual(draft.revision);
        expect(new URL(deploymentPageFileAddress({ ...scope, environmentId: 'other', file: css })).pathname)
            .not.toEqual(new URL(address).pathname);
    });

    it('rejects a CSS reference that does not name one of the prepared bytes', () => {
        const cssAddress = deploymentPageFileAddress({ ...scope, file: css });
        const draft = { revision: { v: 1 as const, paths: ['/'], edits: [], events: [], css: cssAddress }, files: [picture] };
        expect(() => prepareDeploymentPageFiles({ ...scope, draft })).toThrow();
    });
});
