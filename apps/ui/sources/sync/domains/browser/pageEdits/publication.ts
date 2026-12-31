import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DeploymentPageEditRevisionV1Schema, type DeploymentPageEditRevisionV1 } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import {
    deploymentPageFileAddress, DeploymentPagePreparationError, prepareDeploymentPageFiles, type DeploymentPageDraftFileV1,
} from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import {
    deploymentVersionOriginalRuleV1, type DeploymentVersionSaveInputV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { projectDeploymentVersionAudienceRules } from '../../../../components/projects/deployments/versions/deploymentVersionAudienceRules';

import { pageEditorEffectTarget } from './draft';
import type { PageEditorRecordDraft } from './record';
import type { PageEditorPublishInput, PageEditorVersionId } from './types';

const today = { id: 'today', value: { kind: 'text', text: '' } } as const;

export function preparePageEditorPage(input: {
    homeUrl: string;
    environmentId: string;
    draft: PageEditorRecordDraft;
    versionId: PageEditorVersionId;
}) {
    const { homeUrl, environmentId, draft, versionId } = input;
    const version = draft.versions.find(candidate => candidate.id === versionId);
    if (!version) return null;
    const edits: DeploymentPageEditRevisionV1['edits'] = [];
    const events: DeploymentPageEditRevisionV1['events'] = [];
    const styles: string[] = [];
    const scripts: { start: string; cleanup: string }[] = [];
    for (const entry of version.entries) {
        if (entry.hidden) continue;
        // The visitor format has no device-scoped effects. Publishing one would widen it to every device.
        if (entry.device !== 'both') return null;
        const { id, payload } = entry;
        switch (payload.kind) {
            case 'css':
                if (payload.text.trim()) styles.push(payload.text);
                break;
            case 'script':
                if (payload.start.trim() || payload.cleanup.trim()) scripts.push(payload);
                break;
            case 'event':
                events.push({ ...payload.rule, id });
                break;
            default:
                edits.push({ ...payload, id, target: pageEditorEffectTarget({ ...entry, payload }) });
        }
    }

    const files: DeploymentPageDraftFileV1[] = [];
    const scope = { homeUrl, environmentId };
    function asset(contentType: DeploymentPageDraftFileV1['contentType'], text: string) {
        const file = { contentType, bytesBase64: encodeBase64(new TextEncoder().encode(text)) };
        files.push(file);
        return deploymentPageFileAddress({ ...scope, file });
    }
    function scriptBody(kind: 'start' | 'cleanup', ordered: typeof scripts) {
        return ordered.map(script => `await (async () => {\n${script[kind]}\n})();`).join('\n');
    }
    try {
        const page = new URL(draft.pageAddress);
        const path = draft.where === 'thisPage' ? page.pathname : draft.where.pattern;
        const revision = DeploymentPageEditRevisionV1Schema.safeParse({
            v: 1, paths: [path], edits, events,
            ...(styles.length ? { css: asset('text/css', styles.join('\n')) } : {}),
            ...(scripts.length ? { script: asset('text/javascript',
                `export async function start({ document, signal }) {\n${scriptBody('start', scripts)}\n}\n` +
                `export async function cleanup({ document, signal }) {\n${scriptBody('cleanup', [...scripts].reverse())}\n}\n`) } : {}),
        });
        if (!revision.success) return null;
        const pageDraft = { revision: revision.data, files };
        const prepared = prepareDeploymentPageFiles({ ...scope, draft: pageDraft });
        return { versionId, origin: page.origin, pageFiles: [{ versionId, draft: pageDraft }], prepared };
    } catch (error) {
        if (error instanceof DeploymentPagePreparationError || error instanceof TypeError) return null;
        throw error;
    }
}

/** A comparison takes every version somebody made; anything else puts one of them on the page. */
export function preparePageEditorPages({ compareWithToday, ...input }: Parameters<typeof preparePageEditorPage>[0] & Pick<PageEditorPublishInput, 'compareWithToday'>) {
    const pages = input.draft.versions
        .filter(({ id, entries }) => id === input.versionId || (compareWithToday && entries.some(entry => !entry.hidden)))
        .map(({ id }) => preparePageEditorPage({ ...input, versionId: id }));
    return pages.length && pages.every(page => page !== null) ? pages : null;
}

type Publication = NonNullable<DeploymentVersionSaveInputV1['serving']>;
type AudienceSelection = Pick<PageEditorPublishInput, 'audience' | 'share' | 'compareWithToday'>;

function publicationRules(
    current: Publication | null,
    proposed: Pick<Publication, 'originalVersionId' | 'versions'>,
    versionId: PageEditorVersionId,
    { audience, share, compareWithToday }: AudienceSelection,
): Publication['rules'] {
    if (compareWithToday) {
        if (!current) return [];
        const oldValues = new Map(current.versions.map(({ id, value }) => [id, value]));
        const stillPublished = new Set(proposed.versions.filter(({ id, value }) => sameStrictJsonValue(value, oldValues.get(id)))
            .map(({ id }) => id));
        return current.rules.length && current.rules.every(rule => stillPublished.has(rule.versionId))
            ? current.rules
            : [deploymentVersionOriginalRuleV1(proposed.originalVersionId)];
    }
    if (audience === 'unchanged') {
        return current?.rules.map(rule => rule.versionId === current.originalVersionId ? rule : { ...rule, versionId }) ?? [];
    }
    return projectDeploymentVersionAudienceRules([], versionId, {
        us: audience === 'onlyUs', people: [], groups: [],
        share: audience === 'everybody' ? 100 : share ?? 0,
    });
}

export function preparePageEditorServing(input: AudienceSelection & {
    pages: NonNullable<ReturnType<typeof preparePageEditorPages>>;
    versionId: PageEditorVersionId;
    current: Publication | null;
} & ({ domainId: string } | { deploymentId: string })) {
    const { pages, versionId, current } = input;
    const { origin } = pages[0]!;
    const proposed = {
        originalVersionId: today.id,
        versions: [today, ...pages.map(page => ({ id: page.versionId, value: { kind: 'page' as const, address: page.prepared.address } }))],
    };
    return {
        serving: {
            ...proposed,
            allowedOrigins: [origin], rules: publicationRules(current, proposed, versionId, input),
        },
        pageFiles: pages.flatMap(page => page.pageFiles),
        originDomains: ['deploymentId' in input ? { origin, deploymentId: input.deploymentId } : { origin, domainId: input.domainId }],
    };
}
