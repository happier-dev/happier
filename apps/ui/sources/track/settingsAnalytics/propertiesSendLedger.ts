import {
    loadAnalyticsPropertiesSent,
    saveAnalyticsPropertiesSent,
    type AnalyticsPropertiesScope,
} from '@/sync/domains/state/analyticsSendState';

import { diffAnalyticsProperties } from './diffAnalyticsSnapshot';
import type { SettingsAnalyticsPropertyValue } from './types';

// PostHog keeps person and group properties, so a launch sends only what changed since this device
// last sent them, and the whole snapshot at most once a day per subject (owner request: identify
// and groupidentify were re-sent on every launch and settings change).
const FULL_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Dispatch the properties for this subject, then record what was handed to the transport.
 *
 * A snapshot may leave out a property whose value is not known yet; PostHog keeps the value last
 * sent for it, so the record keeps it too and an unchanged value is not sent again once known.
 */
export function sendAnalyticsProperties(
    scope: AnalyticsPropertiesScope,
    subject: string,
    properties: Record<string, SettingsAnalyticsPropertyValue>,
    send: (properties: Record<string, SettingsAnalyticsPropertyValue>) => void,
): boolean {
    const now = Date.now();
    const sent = loadAnalyticsPropertiesSent(scope);
    const sentForSubject = sent?.subject === subject ? sent : null;
    if (!sentForSubject || now - sentForSubject.fullSentAtMs >= FULL_SNAPSHOT_INTERVAL_MS) {
        send(properties);
        saveAnalyticsPropertiesSent(scope, {
            subject,
            fullSentAtMs: now,
            properties: { ...sentForSubject?.properties, ...properties },
        });
        return true;
    }
    const changed = diffAnalyticsProperties(sentForSubject.properties, properties);
    if (!changed) return false;
    send(changed);
    saveAnalyticsPropertiesSent(scope, { ...sentForSubject, properties: { ...sentForSubject.properties, ...changed } });
    return true;
}
