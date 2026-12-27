import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { parseZaiCodingPlanQuota } from './provider/usage.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;
export const usageParsers = { 'zai-coding-plan-quota': parseZaiCodingPlanQuota };

export function activate(api: PluginAccountApi) {
  for (const [id, parse] of Object.entries(usageParsers)) api.providers.registerUsageParser('zai', id, parse);
}
