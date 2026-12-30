import { useCallback, useMemo } from 'react';

import { preparePageEditorPreviewRules } from '@/sync/domains/browser/pageEdits/previewDelivery';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { deploymentPagePicture, useDeploymentPagePictureQueue } from './useDeploymentPagePictures';
import type { PageChangeVersion } from './usePageChange';

type PageChangePictureSelection = Readonly<{
    environmentId: string;
    key: string;
    revision: number;
    pageAddress: string;
    versions: readonly PageChangeVersion[];
}>;
type Picture = Readonly<{ uri: string }>;
const today = 'today';
const noPictures: readonly string[] = [];

function pictureOnly(picture: ReturnType<typeof deploymentPagePicture>): Picture | null {
    return picture ? { uri: picture.uri } : null;
}

type CaptureRequest = Parameters<typeof useDeploymentPagePictureQueue>[4];

export function usePageChangePictures(
    lifetime: ServerAccountScopeLifetime | null,
    machineId: string | null,
    change: PageChangePictureSelection | null,
    visible: boolean,
): Readonly<{ today: Picture | null; versions: ReadonlyMap<string, Picture | null> }> {
    const { environmentId, key, revision, pageAddress, versions } = change ?? {};
    const ids = useMemo(() => visible && versions ? [today, ...versions.map(version => version.id)] : noPictures, [visible, versions]);
    const capture = useCallback<CaptureRequest>((id, results) => {
        if (!pageAddress || !environmentId) return null;
        if (id === today) return { url: pageAddress, pageEditor: { kind: 'tags' } };
        const tags = results?.get(today)?.installedTags;
        const version = versions?.find(candidate => candidate.id === id);
        if (!tags?.length || !version) return null;
        const rules = preparePageEditorPreviewRules({
            tags, environmentId, pageAddress, forPicture: true, entries: version.entries,
        });
        return rules ? { url: pageAddress, pageEditor: { kind: 'version', rules } } : null;
    }, [environmentId, pageAddress, versions]);
    const results = useDeploymentPagePictureQueue(lifetime, machineId,
        change ? JSON.stringify([key, environmentId, pageAddress, revision]) : null, ids, capture);
    return useMemo(() => ({
        today: visible ? pictureOnly(deploymentPagePicture(results?.get(today))) : null,
        versions: new Map(versions?.map(({ id }) => [id, visible ? pictureOnly(deploymentPagePicture(results?.get(id))) : null])),
    }), [results, versions, visible]);
}
