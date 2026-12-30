import type { Site, SiteTriggers, TriggerKind } from './sites.js';

export function wantsTrigger(site: Site, kind: TriggerKind) {
    return kind === 'deploy' ? site.crawlAfterDeploy : site.syncGscDaily;
}

export function matchesSiteTriggerPlacement(site: Site, kind: TriggerKind, ref: SiteTriggers[TriggerKind],
    placementKind: 'cloud' | 'machine'): boolean {
    if (!wantsTrigger(site, kind)) return ref === undefined;
    return ref !== undefined && (ref.placementKind ?? 'machine') === placementKind;
}
