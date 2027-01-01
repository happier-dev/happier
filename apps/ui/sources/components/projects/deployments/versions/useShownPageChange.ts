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
import { pageChangeSource, usePageChange } from './usePageChange';
import { changeTitle } from './versionWords';

/** A version that lies over the live page: what it changes, the way back to the page and into the code. Null for a change in the code. */
export function useShownPageChange(lifetime: ServerAccountScopeLifetime, { projectSourceId, change, version, onOpenApproval }: Readonly<{
    projectSourceId: string;
    change: Pick<DeploymentChangeView, 'key' | 'title'>;
    version: DeploymentVersionView;
    onOpenApproval: (approvalId: string) => void;
}>): FlagPageChange | null {
    const { environmentId, key } = version;
    const selected = pageChangeSource(projectSourceId, version);
    const { revision } = selected ?? {};
    const source = React.useMemo(() => revision === undefined ? null : { projectSourceId, environmentId, key, revision }, [environmentId, key, projectSourceId, revision]);
    const read = usePageChange(lifetime, source);
    const ready = read?.status === 'ready' ? read : null;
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
        return { entries: entries ?? [], ...(again ? { again } : {}), ...(pageAddress && entries && onChange && onLook ? { onChange, onLook, onMakePartOfCode } : {}) };
    }, [again, entries, onChange, onLook, onMakePartOfCode, pageAddress, source]);
}
