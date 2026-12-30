import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import type { FlagPageChange } from './FlagAbout';
import { openFlagAgentSession } from './openFlagAgentSession';
import { openPartOfCode, partOfCodeWish } from './openPartOfCode';
import { servedChangeId } from './servedChange';
import { useChangeOnPage } from './useChangeOnPage';
import { useDeploymentPictureMachineId } from './useDeploymentPagePictures';
import { pageChangeSource, usePageChange } from './usePageChange';
import { usePageChangePictures } from './usePageChangePictures';
import { changeTitle } from './versionWords';

/** The pictures the page is photographed in; only their shape is used. */
const PICTURE = { width: 1280, height: 800 };

/** A version that lies over the live page: its pictures, what it changes, the way back to the page and into the code. Null for a change in the code. */
export function useShownPageChange(lifetime: ServerAccountScopeLifetime, { projectSourceId, change, version, visible, onOpenApproval }: Readonly<{
    projectSourceId: string;
    change: Pick<DeploymentChangeView, 'key' | 'title'>;
    version: DeploymentVersionView;
    visible: boolean;
    onOpenApproval: (approvalId: string) => void;
}>): Readonly<{ version: DeploymentVersionView; page: FlagPageChange }> | null {
    const { environmentId, key } = version;
    const selected = pageChangeSource(projectSourceId, version);
    const { revision } = selected ?? {};
    const source = React.useMemo(() => revision === undefined ? null : { projectSourceId, environmentId, key, revision }, [environmentId, key, projectSourceId, revision]);
    const read = usePageChange(lifetime, source);
    const ready = read?.status === 'ready' ? read : null;
    const pictures = usePageChangePictures(lifetime, useDeploymentPictureMachineId(lifetime.scope.serverId, projectSourceId), ready, visible);
    const served = servedChangeId(version.serving);
    const entries = ready?.versions.find((candidate) => candidate.id === served)?.entries;
    const pageAddress = ready?.pageAddress ?? null;
    const again = read?.status === 'unavailable' ? read.retry : undefined;
    const onChange = useChangeOnPage(lifetime, { projectSourceId, environmentId, key, address: pageAddress, onOpenApproval });
    const { us, people, groups, share } = version.audience;
    const onLook = useChangeOnPage(lifetime, { projectSourceId, environmentId, key, address: pageAddress, onOpenApproval,
        look: served ? { versionId: served, us, names: [...people.map((person) => person.name ?? person.id), ...groups.map((group) => group.name)], share } : undefined });
    const onMakePartOfCode = useEventCallback(() => {
        if (!pageAddress || !entries) return;
        const shown = entries.filter((entry) => !entry.hidden && entry.payload.kind !== 'event');
        openPartOfCode({ entries: shown, onStart: async () => {
            const opened = await openFlagAgentSession(lifetime, { projectSourceId, prompt: partOfCodeWish({ name: changeTitle(change), key, pageAddress, entries: shown }) });
            if (opened.status === 'refused') void Modal.alert(t('visitorVersions.partOfCodeRefused'), t('visitorVersions.partOfCodeAway'));
        } });
    });
    return React.useMemo(() => {
        if (!source) return null;
        const choices = version.choices.map((choice) => {
            const picture = choice.original ? pictures.today : pictures.versions.get(choice.id);
            return picture ? { ...choice, picture: { ...PICTURE, uri: picture.uri } } : choice;
        });
        return { version: { ...version, choices }, page: { entries: entries ?? [], ...(again ? { again } : {}), ...(pageAddress && entries && onChange && onLook ? { onChange, onLook, onMakePartOfCode } : {}) } };
    }, [again, entries, onChange, onLook, onMakePartOfCode, pageAddress, pictures, source, version]);
}
