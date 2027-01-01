import { createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { z } from 'zod/mini';

const SettingsVersionSchema = z.number().check(z.int(), z.nonnegative());
export const AccountSettingsHistoryRestoreResultSchema = createAnswerReadSchema(z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('applied'), settingsVersion: SettingsVersionSchema }),
    z.strictObject({ status: z.literal('unchanged'), settingsVersion: SettingsVersionSchema }),
    z.strictObject({ status: z.literal('conflict'), currentSettingsVersion: SettingsVersionSchema }),
    z.strictObject({ status: z.literal('outcomeUnknown'), lastKnownSettingsVersion: SettingsVersionSchema }),
]));
export type AccountSettingsHistoryRestoreResult = Readonly<z.infer<typeof AccountSettingsHistoryRestoreResultSchema>>;
