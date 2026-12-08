import { PluginUiHostApiClientError } from './clientError.js';
import {
    readPluginUiHostApiClientBootstrap,
    type PluginUiHostApiClientBootstrap,
} from './clientBootstrap.js';
import {
    awaitHostedWebPluginUiHostApiClientBootstrap,
    installHostedWebPluginUiHostApiClientBootstrap,
    isHostedWebAccountDataCapabilityKnown,
    readHostedWebAccountDataTransport,
    type AwaitHostedWebPluginUiHostApiClientBootstrapOptions,
    type HostedWebAccountDataTransport,
    type HostedWebPluginUiClientRealm,
} from './hostedWebClientBootstrapCore.js';

export {
    awaitHostedWebPluginUiHostApiClientBootstrap,
    installHostedWebPluginUiHostApiClientBootstrap,
    isHostedWebAccountDataCapabilityKnown,
    readHostedWebAccountDataTransport,
    type AwaitHostedWebPluginUiHostApiClientBootstrapOptions,
    type HostedWebAccountDataTransport,
    type HostedWebPluginUiClientRealm,
};

export function awaitHostedWebPluginUiHostApiClientBootstrapFromCurrentRealm(
    options: AwaitHostedWebPluginUiHostApiClientBootstrapOptions = {},
): Promise<PluginUiHostApiClientBootstrap> {
    const realm = Reflect.get(globalThis, 'window');
    if (!realm || typeof realm !== 'object') {
        const bootstrap = readPluginUiHostApiClientBootstrap();
        return bootstrap
            ? Promise.resolve(bootstrap)
            : Promise.reject(new PluginUiHostApiClientError(
                'ui_host_bootstrap_missing',
                'The hosted plugin UI was loaded outside a Happier hosted-web surface.',
            ));
    }
    const addEventListener = Reflect.get(realm, 'addEventListener');
    const removeEventListener = Reflect.get(realm, 'removeEventListener');
    if (typeof addEventListener !== 'function' || typeof removeEventListener !== 'function') {
        const bootstrap = readPluginUiHostApiClientBootstrap();
        return bootstrap
            ? Promise.resolve(bootstrap)
            : Promise.reject(new PluginUiHostApiClientError(
                'ui_host_bootstrap_missing',
                'The hosted plugin UI was loaded outside a Happier hosted-web surface.',
            ));
    }
    return awaitHostedWebPluginUiHostApiClientBootstrap(
        realm as HostedWebPluginUiClientRealm,
        options,
    );
}
