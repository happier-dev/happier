import { updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import type { SessionClientPort } from '@/api/session/sessionClientPort';
import type { Metadata } from '@/api/types';

import type { SDKMetadata } from './metadataExtractor';

type CommandCatalog = Pick<Metadata, 'slashCommands' | 'slashCommandDetails'>;
type ModelCatalog = Pick<Metadata, 'sessionModelsV1' | 'acpSessionModelsV1'>;

export function createClaudeSDKMetadataPublisher(session: Pick<SessionClientPort, 'updateMetadata'>) {
    let hasLiveCommands = false;

    return {
        publishProbe(metadata: SDKMetadata): void {
            updateMetadataBestEffort(session, (current) => {
                const commands = hasLiveCommands ? undefined : metadata.slashCommands;
                if (!commands && !metadata.tools) return current;
                return {
                    ...current,
                    ...(metadata.tools ? { tools: metadata.tools } : {}),
                    ...(commands ? { slashCommands: commands, slashCommandDetails: undefined } : {}),
                };
            }, '[claude]', 'sdk_metadata');
        },
        publishLive(catalog: CommandCatalog, updateModels: (current: Metadata) => ModelCatalog | null): void {
            // An empty live catalog is authoritative too. A probe may finish after the live process has initialized.
            if (catalog.slashCommands) hasLiveCommands = true;
            updateMetadataBestEffort(session, (current) => ({
                ...current,
                ...catalog,
                ...updateModels(current),
            }), '[remote]', 'capabilities_update');
        },
    };
}
