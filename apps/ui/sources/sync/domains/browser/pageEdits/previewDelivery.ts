import { PAGE_EDITOR_PICTURE_KEY } from '@happier-dev/protocol/browser/control/pageEditorPicture';
import type { BrowserPreparedAnswerV1, BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import {
    deploymentPageEnvironmentFromAnswer, deploymentPageFileBase, deploymentPageFileHeaders, deploymentPageFileName,
} from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { preparePageEditorPage } from './publication';
import type { PageEditorEntry } from './types';

const service = { id: 'page-editor', name: 'Page editor', mode: 'answers', unanswered: 'pass' } as const;

export function emptyPageEditorRequestRules(origin: string): BrowserRequestRulesV1 {
    return { v: 1, services: [{ ...service, origins: [origin] }] };
}

export { pageEditorInstalledTagsExpression } from '@happier-dev/protocol/browser/control/pageEditorPicture';

export function preparePageEditorPreviewRules(input: {
    tags: readonly (readonly [string, string])[];
    environmentId: string;
    pageAddress: string;
    entries: readonly PageEditorEntry[];
    forPicture?: true;
}): BrowserRequestRulesV1 | null {
    const { environmentId, pageAddress } = input;
    for (const [endpoint, script] of input.tags) {
        try {
            const answer = new URL(endpoint);
            const assetOrigin = new URL(script).origin;
            if (!['http:', 'https:'].includes(answer.protocol) || answer.username || answer.password
                || !/^https?:\/\//u.test(assetOrigin) || deploymentPageEnvironmentFromAnswer(endpoint) !== environmentId) continue;
            const answerPath = DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1.replace(':environmentId', encodeURIComponent(environmentId));
            if (!answer.pathname.endsWith(answerPath)) continue;
            const homeUrl = answer.origin + answer.pathname.slice(0, -answerPath.length);
            const versionId = 'a';
            const entries = input.forPicture ? input.entries.filter(entry => entry.device !== 'phones') : input.entries;
            const page = preparePageEditorPage({ homeUrl, environmentId, versionId, draft: {
                name: null, pageAddress, where: 'thisPage',
                versions: [{ id: versionId, entries: entries.map(entry => ({ ...entry, device: 'both' })) }],
            } });
            if (!page) return null;
            const assetScope = { homeUrl: assetOrigin === answer.origin ? homeUrl : assetOrigin, environmentId };
            const byOrigin = new Map<string, BrowserPreparedAnswerV1[]>();
            function add(url: URL, response: Omit<BrowserPreparedAnswerV1, 'path' | 'query' | 'status'>) {
                const answers = byOrigin.get(url.origin) ?? [];
                answers.push({ ...response, path: url.pathname, query: url.search.slice(1), status: 200 });
                byOrigin.set(url.origin, answers);
            }
            const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, no-store' };
            add(answer, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                body: { encoding: 'utf8', data: JSON.stringify({ versions: [{
                    key: input.forPicture ? PAGE_EDITOR_PICTURE_KEY : service.id, revision: 1, versionId, value: { kind: 'page', address: page.prepared.address },
                }] }) } });
            for (const file of page.prepared.files) {
                const filename = deploymentPageFileName(file.address, { homeUrl, environmentId });
                if (!filename) return null;
                add(new URL(filename, deploymentPageFileBase(assetScope)), { method: 'GET',
                    headers: { ...deploymentPageFileHeaders, ...headers, 'Content-Type': file.contentType },
                    body: { encoding: 'base64', data: file.bytesBase64 } });
            }
            return { v: 1, services: [...byOrigin].map(([origin, answers]) => ({
                ...service, id: origin, origins: [origin], answers,
            })) };
        } catch {
            // A malformed tag cannot identify this environment's delivery.
        }
    }
    return null;
}
