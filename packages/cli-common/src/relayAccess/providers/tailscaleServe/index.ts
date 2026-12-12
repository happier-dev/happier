import type { RelayAccessProvider } from '../../types.js';
import { createTailscaleRelayAccessProvider } from '../tailscale/provider.js';
import { prepareTemporaryTailscaleServe } from './temporary.js';

export const tailscaleServeRelayAccessProvider: RelayAccessProvider = {
    ...createTailscaleRelayAccessProvider('private'),
    prepareTemporary: prepareTemporaryTailscaleServe,
};
