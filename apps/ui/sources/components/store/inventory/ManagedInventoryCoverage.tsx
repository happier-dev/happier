import * as React from 'react';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import type { ManagedInventorySectionsState } from './ManagedInventorySections';
import { inventoryFamilyDiagnosticCode, partialInventoryCoverageState } from './inventoryCoverage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import type { BrowserExtensionInventoryFailure } from '../catalog/storeBrowserExtensions';

/** The kinds lead the line, so the list starts a sentence ("Software, MCP servers and skills"), not mid-sentence. */
function lineTitle(entries: readonly { kind: string }[]): string {
    const list = joinList(entries.map(entry => entry.kind));
    return list.charAt(0).toLocaleUpperCase() + list.slice(1);
}

/**
 * Family facts survive regrouping, retained rows and an empty filtered result. No reads happen here.
 * One quiet line per state naming its kinds ("apps, MCP servers and skills · Some of these haven't loaded yet."): a line
 * or a titled group per kind would stack the same sentence (STORE-UI-R2), and a titled group would read as a Kind
 * section inside the Machine and Project groupings (STORE-ACCEPT). Partial reads don't need the person, so the line
 * stays in the quiet unavailable ink, and the page header leaves the "may not be everything" sentence to this line.
 */
export function ManagedInventoryCoverage(props: Readonly<{
    families: ManagedInventorySectionsState['families'];
    testIDPrefix: string;
    /** This surface's sections show their own Next/All for a paged family (Installed), so a page needs no line here. */
    sectionsPage?: boolean;
}>): React.ReactNode {
    const partial: { kind: string; retry: (() => unknown) | undefined }[] = [];
    const incomplete: { kind: string; code: string | undefined; retry: (() => unknown) | undefined }[] = [];
    const failed: { kind: string; code: string | undefined; retry: (() => unknown) | undefined }[] = [];
    const offline = new Set<string>();
    for (const { kind, result } of props.families) {
        let coverage = result.coverage;
        if (typeof coverage !== 'object') continue;
        const entry = { kind: kind === 'configuredBackup' ? t('projects.deployments.sectionBackups')
            : kind === 'theme' ? t('themeStore.title') : t(`capabilities.store.kindSentenceNames.${kind}`),
            retry: typeof result.continuation === 'function' ? result.continuation as () => unknown : undefined };
        if (kind === 'browserExtension') {
            const facts = 'unavailable' in coverage ? coverage.unavailable : coverage.partial;
            if (Array.isArray(facts)) {
                const remaining = (facts as readonly BrowserExtensionInventoryFailure[]).filter(failure => {
                    const reason = failure.reason.kind === 'action'
                        ? resolveMachineAvailabilityReasonCopy(failure.reason.offline, failure.machineName) : null;
                    if (reason) offline.add(reason);
                    return !reason;
                });
                if (remaining.length === 0) continue;
                coverage = 'unavailable' in coverage ? { unavailable: remaining } : { partial: remaining };
            }
        }
        if (!('unavailable' in coverage)) {
            // A page whose section shows its own Next/All says nothing more here; a settled short read is not "loading".
            const state = partialInventoryCoverageState(coverage.partial);
            if (state === 'arriving') partial.push(entry);
            else if (state === 'incomplete' || !props.sectionsPage) incomplete.push({ ...entry, code: inventoryFamilyDiagnosticCode(coverage) });
            continue;
        }
        failed.push({ ...entry, code: inventoryFamilyDiagnosticCode(coverage) });
    }
    const retryAction = (entries: typeof partial, state: string) => {
        const retries = entries.flatMap(entry => entry.retry ? [entry.retry] : []);
        return retries.length > 0 ? { label: t('capabilities.store.retry'), testID: `${props.testIDPrefix}.coverage.${state}.retry`, onPress: () => {
            for (const retry of retries) fireAndForget(Promise.resolve(retry()), { tag: 'ManagedInventoryCoverage.retry' });
        } } : undefined;
    };
    const lines = [
        offline.size > 0 ? <SurfaceStateCard key="offline" testID={`${props.testIDPrefix}.coverage.offline`} size="line"
            kind="unavailable" title={lineTitle([{ kind: t('capabilities.store.kindSentenceNames.browserExtension') }])}
            reason={[...offline].join(' ')} /> : null,
        // Still arriving is not an outage: the pending glyph, and nothing to retry yet.
        partial.length > 0 ? <SurfaceStateCard key="partial" testID={`${props.testIDPrefix}.coverage.partial`} size="line"
            kind="loading" title={lineTitle(partial)} reason={t('storeInstalled.sectionPartial')} /> : null,
        incomplete.length > 0 ? <SurfaceStateCard key="incomplete" testID={`${props.testIDPrefix}.coverage.incomplete`} size="line"
            kind="unavailable" title={lineTitle(incomplete)} reason={t('storeInstalled.sectionIncomplete')}
            diagnosticCode={[...new Set(incomplete.flatMap(entry => entry.code ? [entry.code] : []))].join(', ') || undefined}
            action={retryAction(incomplete, 'incomplete')} /> : null,
        failed.length > 0 ? <SurfaceStateCard key="unavailable" testID={`${props.testIDPrefix}.coverage.unavailable`} size="line"
            kind="unavailable" title={lineTitle(failed)}
            reason={t('storeInstalled.sectionUnavailable')}
            // Each failed kind keeps its own native reason for support, said once per distinct code.
            diagnosticCode={[...new Set(failed.flatMap(entry => entry.code ? [entry.code] : []))].join(', ') || undefined}
            action={retryAction(failed, 'unavailable')} /> : null,
    ].filter(Boolean);
    return lines.length ? <ItemGroup surface="none">{lines}</ItemGroup> : null;
}
