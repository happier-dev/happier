import * as React from 'react';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { useManagedMachineName } from '@/components/approvals/approvalReferenceReading';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

import type { AppFeaturePictureChoice } from './appMapDraft';
import { AppMapKeepSheet, keepSheetChrome } from './AppMapKeepSheet';
import { AppMapOutcome } from './AppMapOutcome';
import type { AppMapItem } from './AppMapPicture';
import type { AppMapFeature, createAppMapProposal, ExistingAppFeaturePage } from './appMapProposal';
import type { AppMapFile, AppMapWriter, AppMapWriteResult, AppMapWriteWay } from './appMapWriter';

/** What the map would change in the project: the one way from the editor into its files, and the page that says it is done. */
export function useAppMapKeep({ appName, canKeep, items, lifetime, onReadAgain, pages, pictureBytes, proposal, scope, writer }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    scope: WorkspaceScopeBase | null;
    writer: AppMapWriter | null;
    /** The project's own pages are read, so what would be replaced is known. */
    canKeep: boolean;
    appName: string;
    pages: readonly ExistingAppFeaturePage[];
    proposal: ReturnType<typeof createAppMapProposal>;
    items: readonly AppMapItem[];
    /** Reads the project again after it changed meanwhile; the corrections stay. */
    onReadAgain?: () => void;
    /** The picture a page was given here; an editor of saved pages has none to give. */
    pictureBytes?: (feature: AppMapFeature, cover: AppFeaturePictureChoice, signal: AbortSignal) => Promise<Uint8Array | null>;
}>): Readonly<{ changes: boolean; keep: () => void; outcome: React.ReactNode }> {
    const [written, setWritten] = React.useState<Extract<AppMapWriteResult, { kind: 'committed' | 'pull_request' }> | null>(null);
    const managedName = useManagedMachineName(scope?.serverId ?? null, scope?.workspace?.managedId ?? null);
    const machineName = useServerScopedMachineLabel(scope?.serverId, scope?.workspace ? null : scope?.machineId);
    const counts = { pages: proposal.pagesToWrite.length, pictures: proposal.pagesToWrite.filter(({ cover }) => cover !== undefined).length };
    const write = async (way: AppMapWriteWay, signal: AbortSignal): Promise<AppMapWriteResult> => {
        if (!writer || !canKeep || signal.aborted || !lifetime.isCurrent()) return { kind: 'not_run' };
        const before = new Map(pages.map(({ page, text }) => [`${APP_FEATURE_PAGE_FOLDER}/${page.name}.md`, text]));
        const files: AppMapFile[] = proposal.filesToRemove.map(path => ({ path, content: null, previousText: before.get(path) }));
        for (const { cover, page, previousText, text } of proposal.pagesToWrite) {
            files.push({ path: `${APP_FEATURE_PAGE_FOLDER}/${page.name}.md`, content: text, ...(previousText === undefined ? {} : { previousText }) });
            if (!cover) continue;
            const png = await pictureBytes?.(proposal.features.find(feature => feature.page.name === page.name)!, cover, signal).catch(() => null);
            // A picture that can't be made stops everything before the first file is written.
            if (!png) return { kind: 'refused', message: t('appMap.pictureGone', { title: page.title }) };
            files.push({ path: `${APP_FEATURE_PAGE_FOLDER}/${page.name}.png`, content: png });
        }
        return writer.write({ way, title: t('appMap.commitTitle', { app: appName }), files }, signal);
    };
    const keep = useEventCallback(() => {
        if (!writer || !canKeep) return;
        let writing = false;
        Modal.show({ component: AppMapKeepSheet, chrome: keepSheetChrome(counts), onDismissRequest: () => !writing, props: {
            pages: proposal.pagesToWrite.map(({ page, previousText, text }) => ({ name: page.name, title: page.title, text, previousText, words: page.worksWhen, notReached: page.notReached !== undefined,
                picture: items.find(item => item.page.name === page.name)?.picture ?? null })),
            pictures: counts.pictures, removed: proposal.filesToRemove, writer, machine: (scope?.workspace ? managedName : machineName) || null, write, onWritten: setWritten, onReadAgain, onWriting: (next: boolean) => { writing = next; } } });
    });
    let outcome: React.ReactNode = null;
    if (written) {
        const fan = proposal.pagesToWrite.flatMap(({ page: { name } }) => items.find(item => item.page.name === name && item.page.picture)?.picture ?? []);
        outcome = written.kind === 'committed'
            ? <AppMapOutcome testID="app-map:committed" title={t('appMap.canDo', { app: appName })} headline={t('appMap.committed', { branch: written.branch, repository: writer?.repository ?? appName })} line={t('appMap.committedLine', counts)} pictures={fan} />
            : <AppMapOutcome testID="app-map:pull-request" title={t('appMap.canDo', { app: appName })} headline={written.number === null ? t('reviewTests.howToTry.opened', { number: null }) : t('appMap.waiting', { number: written.number })} line={t('appMap.waitingLine', counts)} pictures={fan}
                action={writer ? { title: t('appMap.openPullRequest'), onPress: () => writer.openUrl(written.url) } : undefined} />;
    }
    return { changes: proposal.pagesToWrite.length + proposal.filesToRemove.length > 0, keep, outcome };
}
