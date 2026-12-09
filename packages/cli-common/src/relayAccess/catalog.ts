import type { AccessProviderContributionV1 } from '@happier-dev/protocol/plugins/contributions/catalog';
import {
    isValidPluginJsonSchemaValue,
    type PluginJsonSchemaValidator,
} from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import {
    parseRelayAccessConfigWithValidator,
    relayAccessProviderDescriptors,
    type AccessProviderCatalogEntry,
} from './descriptors.js';
import type { RelayAccessConfig } from './types.js';

export {
    relayAccessProviderDescriptors,
    relayAccessProviderIds,
    relayAccessProviderDescriptorsById,
    filterRelayAccessProviderDescriptors,
    getRelayAccessProviderDescriptor,
    parseBuiltinRelayAccessConfig,
    createBuiltinRelayAccessSelection,
    readBuiltinRelayAccessProviderId,
    type RelayAccessBuildPolicy,
    type AccessProviderCatalogEntry,
} from './descriptors.js';
export type { RelayAccessConfig, RelayAccessProviderDescriptor, RelayAccessProviderId, RelayAccessRemedyId } from './types.js';

const compiledConfigSchemaValidators = new WeakMap<object, PluginJsonSchemaValidator>();
function getCompiledConfigSchemaValidator(configSchema: AccessProviderContributionV1['configSchema']): PluginJsonSchemaValidator {
    let validator = compiledConfigSchemaValidators.get(configSchema);
    if (!validator) {
        validator = compilePluginJsonSchema(configSchema);
        compiledConfigSchemaValidators.set(configSchema, validator);
    }
    return validator;
}

/** Structural parsing and closed descriptor config admission have one boundary. */
export function parseRelayAccessConfig(
    value: unknown,
    catalog: readonly AccessProviderCatalogEntry[] = relayAccessProviderDescriptors,
): RelayAccessConfig | null {
    return parseRelayAccessConfigWithValidator(
        value,
        catalog,
        (configSchema, config) => isValidPluginJsonSchemaValue(getCompiledConfigSchemaValidator(configSchema), config),
    );
}
