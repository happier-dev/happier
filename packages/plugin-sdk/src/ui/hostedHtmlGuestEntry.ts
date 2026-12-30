/** @moduleRealm browser */
import { installHostedWebPluginUiHostApiClientBootstrap, type HostedWebPluginUiClientRealm } from './hostedWebClientBootstrapCore.js';

// Browser MessagePort callbacks expose richer events than the portable realm
// contract; the bootstrap reads only its validated transport fields.
// The consuming document builder may place a private responder inside this
// bootstrap's lexical scope. It is never registered in the author's Host API.
declare const __happierAnswerPrivateHtmlHostMessage: ((message: unknown, reply: (message: unknown) => void) => unknown) | undefined;

installHostedWebPluginUiHostApiClientBootstrap(window as unknown as HostedWebPluginUiClientRealm, {
    callerPresentation: true,
    ...(typeof __happierAnswerPrivateHtmlHostMessage === 'function'
        ? { answerPrivateHostMessage: __happierAnswerPrivateHtmlHostMessage }
        : {}),
});
