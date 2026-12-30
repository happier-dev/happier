import type { JsonValue, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { parsePluginHostActionInvocation, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';

/** Any Action by its name or its plugin's own id, from a running Action. The ordinary approval receipt comes back as it is. */
export function executeInContext({ services }: Readonly<{ services: Readonly<{ actions: Pick<PluginInvocationContext['services']['actions'], 'execute'> }> }>) {
    return async (action: string | PluginContributionRef, input: JsonValue, options?: ActionExecutionOptions): Promise<unknown> => {
        if (typeof action !== 'string') return await services.actions.execute(action, input, options);
        const request = parsePluginHostActionInvocation(action, input);
        return await services.actions.execute(request.actionId, request.input, options);
    };
}
