import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';

import { t } from '@/text';

import type { BrowserTabGroupStatus } from '../../../../../browser-extension/tabGroupStatus.js';

export { readBrowserTabGroupStatus, type BrowserTabGroupStatus } from '../../../../../browser-extension/tabGroupStatus.js';

/** The Session's name as its group carries it: Chrome shows "happier · Auth refactor", Happier drops its own name. */
export function presentBrowserTabGroupName(title: string): string {
    return title.replace(/^happier · /, '');
}

function presentStep(step: NonNullable<BrowserBridgeTabGroupSummaryV1['lastStep']>): string {
    if (step.kind === 'click' && step.target) return t('browserPresence.clickTarget', { target: step.target });
    return t(step.kind === 'open' ? 'browserPresence.doing.navigate' : `browserPresence.doing.${step.kind}`);
}

/** "3 tabs · Clicking “Sign in”": how many tabs, then the one thing worth knowing about them. `stepAge` words the last step's age. */
export function presentBrowserTabGroupActivity(group: BrowserBridgeTabGroupSummaryV1, status: BrowserTabGroupStatus, stepAge: string): string {
    const skipped = group.skippedTabs ?? [];
    const activity = status === 'paused' ? t('browserPresence.tabGroups.waiting')
        : status === 'skipped' ? (skipped.length === 1
            ? t('browserPresence.tabGroups.skipped', { tab: skipped[0]!.title })
            : t('browserPresence.tabGroups.skippedCount', { count: skipped.length }))
            : !group.lastStep ? null
                : status === 'working' ? presentStep(group.lastStep) : t('browserPresence.tabGroups.lastStep', { time: stepAge });
    return [t('browserPresence.tabGroups.tabCount', { count: group.tabCount }), activity].filter(Boolean).join(' · ');
}
