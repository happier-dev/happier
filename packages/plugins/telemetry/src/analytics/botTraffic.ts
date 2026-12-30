import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import type { ProtocolSchemaInput } from '@happier-dev/plugin-sdk/protocol';
import type { AnalyticsWindow } from './types.js';

const { hostedInput, result, maximumPageSize } = TELEMETRY_ANALYTICS_SCHEMAS_V1.botTraffic;

export const botVisitEvent = '$bot_visit';
export const botTrafficDayMs = 86_400_000;
export const botTrafficPageSize = maximumPageSize;
export const productEventPredicate = `name != '${botVisitEvent}'`;

export type BotTrafficQuery = Pick<AnalyticsWindow, 'partition' | 'since' | 'until' | 'signal'>
    & Pick<ProtocolSchemaInput<typeof hostedInput>, 'limit' | 'offset'>;
export type BotTrafficRow = ReturnType<typeof result.parse>['rows'][number];

export function projectBotTrafficPage(rows: readonly BotTrafficRow[], limit: number) {
    return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
