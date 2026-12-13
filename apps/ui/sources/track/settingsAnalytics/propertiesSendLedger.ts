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
 * The properties to send now for this subject (null for none), recorded as sent.
 *
 * A snapshot may leave out a property whose value is not known yet; PostHog keeps the value last
 * sent for it, so the record keeps it too and an unchanged value is not sent again once known.
 */
export function takeAnalyticsPropertiesToSend(
    scope: AnalyticsPropertiesScope,
    subject: string,
    properties: Record<string, SettingsAnalyticsPropertyValue>,
): Record<string, SettingsAnalyticsPropertyValue> | null {
    const now = Date.now();
    const sent = loadAnalyticsPropertiesSent(scope);
    const sentForSubject = sent?.subject === subject ? sent : null;
    if (!sentForSubject || now - sentForSubject.fullSentAtMs >= FULL_SNAPSHOT_INTERVAL_MS) {
        saveAnalyticsPropertiesSent(scope, {
            subject,
            fullSentAtMs: now,
            properties: { ...sentForSubject?.properties, ...properties },
        });
        return properties;
    }
    const changed = diffAnalyticsProperties(sentForSubject.properties, properties);
    if (changed) {
        saveAnalyticsPropertiesSent(scope, { ...sentForSubject, properties: { ...sentForSubject.properties, ...changed } });
    }
    return changed;
}
