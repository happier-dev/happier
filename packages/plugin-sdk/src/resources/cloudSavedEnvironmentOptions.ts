import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { PluginError } from '../errors.js';
import type { JsonValue, PluginContributionRef } from '../identity.js';
import type { CloudSavedEnvironmentListV1Schema } from '../protocol/cloudSavedEnvironment.js';
import { defineProtocolJsonValue } from '../protocol/protocolFacade.js';
import type { PluginDynamicResourceInvocationOptionsV1, PluginDynamicResourceRuntime } from '../services/resources.js';

const failureDetails = defineProtocolJsonValue();

/** Project an Agent's saved-environment Action into the standard input-options Resource. */
export function createCloudSavedEnvironmentOptionsResource(
    action: PluginContributionRef,
    missingCredentialMessage: string,
    projectQuery?: (query: PluginDynamicResourceInvocationOptionsV1['query']) => Record<string, JsonValue>,
): PluginDynamicResourceRuntime {
    return {
        async read({ query, signal, readAction }) {
            const credential = QualifiedConnectedAccountRefSchema.safeParse(query?.draftInput?.credentialRef);
            if (!credential.success) throw new PluginError({
                code: 'missing_option_dependency',
                message: missingCredentialMessage,
                details: { requiredDraftPath: 'credentialRef' },
            });
            const result = await readAction(action, {
                ...projectQuery?.(query),
                credentialRef: credential.data,
                ...(query?.query ? { query: query.query } : {}),
            }, { signal });
            if (!result.ok) {
                const details = failureDetails.safeParse(result.details);
                throw new PluginError({
                    code: result.errorCode,
                    message: result.error,
                    ...(details.success ? { details: details.data } : {}),
                    effectAttempted: result.effectAttempted,
                });
            }
            // The Action executor already validated this output with the shared schema.
            const page = result.result as ReturnType<typeof CloudSavedEnvironmentListV1Schema.parse>;
            return JSON.stringify({
                options: page.items.map(item => ({
                    value: item,
                    label: item.name,
                    ...(item.repository ? { description: item.repository } : {}),
                })),
                ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
            });
        },
        observe: () => ({ dispose() {} }),
    };
}
