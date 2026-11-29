/** @moduleRealm browser */
import { installHostedWebPluginUiHostApiClientBootstrap, type HostedWebPluginUiClientRealm } from './hostedWebClientBootstrapCore.js';

// Browser MessagePort callbacks expose richer events than the portable realm
// contract; the bootstrap reads only its validated transport fields.
installHostedWebPluginUiHostApiClientBootstrap(window as unknown as HostedWebPluginUiClientRealm, { callerPresentation: true });
