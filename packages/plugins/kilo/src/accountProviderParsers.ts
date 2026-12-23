import type { PluginAccountApi } from '@happier-dev/plugin-sdk';

import { KILO_BALANCE_PARSER_ID, parseKiloProfileBalance } from './provider/usage.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;
export const usageParsers = { [KILO_BALANCE_PARSER_ID]: parseKiloProfileBalance };

export function activate(api: PluginAccountApi) {
  api.providers.registerUsageParser('kilo-gateway', KILO_BALANCE_PARSER_ID, parseKiloProfileBalance);
}
