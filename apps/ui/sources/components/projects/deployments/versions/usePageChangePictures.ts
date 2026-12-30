import { useMemo } from 'react';

import { preparePageEditorPreviewRules } from '@/sync/domains/browser/pageEdits/previewDelivery';
import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentPagePictureQueue } from './useDeploymentPagePictures';

export type PageChangePictureTarget = Readonly<{
    environmentId: string;
    key: string;
    revision: number;
    pageAddress: string;
    id: string;
    /** Today uses the installed page without any preview rules. */
    entries: readonly PageEditorEntry[] | null;
}>;

export function pageChangePictureId({ environmentId, key, revision, pageAddress, id, entries }: PageChangePictureTarget): string {
    return JSON.stringify(entries === null ? [environmentId, pageAddress] : [environmentId, pageAddress, key, revision, id]);
}

/** One queue for the visible versions. The tags picture also is Today, once for every change on the same page. */
export function usePageChangePictures(
    lifetime: ServerAccountScopeLifetime | null,
    machineId: string | null,
    targets: readonly PageChangePictureTarget[],
) {
    const { ids, capture } = useMemo(() => {
        const requests = new Map<string, PageChangePictureTarget>();
        for (const target of targets) {
            const today = { ...target, entries: null };
            requests.set(pageChangePictureId(today), today);
            if (target.entries !== null) requests.set(pageChangePictureId(target), target);
        }
        const capture: Parameters<typeof useDeploymentPagePictureQueue>[4] = (id, results) => {
            const target = requests.get(id);
            if (!target) return null;
            const { pageAddress, environmentId, entries } = target;
            if (entries === null) return { url: pageAddress, pageEditor: { kind: 'tags' } };
            const tags = results?.get(pageChangePictureId({ ...target, entries: null }))?.installedTags;
            if (!tags?.length) return null;
            const rules = preparePageEditorPreviewRules({ tags, environmentId, pageAddress, forPicture: true, entries });
            return rules ? { url: pageAddress, pageEditor: { kind: 'version', rules } } : null;
        };
        return { ids: [...requests.keys()], capture };
    }, [targets]);
    return useDeploymentPagePictureQueue(lifetime, machineId, null, ids, capture);
}
