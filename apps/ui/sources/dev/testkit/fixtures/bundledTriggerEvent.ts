import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
    type DaemonContributionRegistryProjectionAutomationEligibleEventV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';

import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';

const OCCURRENCE_ID = 'bundled-trigger-event';

/** The daemon projects declared text in plain English beside its translation key. */
function readDeclaredText(text: string | Readonly<{ fallback: string }>): string {
    return typeof text === 'string' ? text : text.fallback;
}

function readPlainText(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(readPlainText);
    if (value === null || typeof value !== 'object') return value;
    if ('fallback' in value && 'key' in value) return value.fallback;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, readPlainText(entry)]));
}

/** An Event as the Machine's trigger-event catalog lists it, from the shipped declaration of its plugin. */
export function readBundledTriggerEvent(manifestName: string, localId: string): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
        new URL(`../../../../../cli/assets/bundled-plugin-manifests/${manifestName}.json`, import.meta.url)));
    const event = manifest.contributes.events?.find((entry) => entry.id === localId);
    if (event?.kind !== 'event' || event.automation === undefined) throw new Error(`${manifestName} declares no trigger Event ${localId}`);
    const { setupActionRef } = event.automation.source;
    const setup = manifest.contributes.actions?.find((entry) => entry.id === setupActionRef.localId);
    if (setup === undefined) throw new Error(`${manifestName} declares no setup Action for ${localId}`);
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: {
            id: `${manifest.id}/${localId}`, identity: { pluginId: manifest.id, localId }, occurrenceId: OCCURRENCE_ID,
            sourceCustody: { kind: 'development', registeredRootId: 'bundled' },
            title: readDeclaredText(event.title), description: null,
            ...(typeof event.title === 'string' ? {} : { localizedPresentation: { title: event.title } }),
            ...(event.payloadSchema === undefined ? {} : { payloadSchema: event.payloadSchema }),
            automation: event.automation,
        },
        setupAction: {
            id: `${manifest.id}/${setupActionRef.localId}`, identity: setupActionRef, occurrenceId: OCCURRENCE_ID,
            title: readDeclaredText(setup.title), description: null,
            inputSchema: setup.inputSchema ?? { type: 'object' }, inputHints: readPlainText(setup.inputHints ?? null),
        },
    });
}
