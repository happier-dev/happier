import { AccountEncryptionModeSchema } from '../../features/payload/capabilities/encryptionCapabilities.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SessionTeamCredentialBindingIntentV1Schema } from '../../teams/credentials/sessionBindingIntentV1.js';
import { z } from '../../zodRuntimePolicy.js';

export const SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1 = 'x-happier-session-launch-witness';

// Older Homes ignore this optional header and the accepted Workspace publisher
// will classify the Session after birth as usual.
export const SESSION_BIRTH_PROJECT_HEADER_V1 = 'x-happier-session-birth-project';

export function readSessionBirthProjectHeaderV1(value: unknown): string | null | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        const key: unknown = JSON.parse(decodeURIComponent(value));
        return key === null || typeof key === 'string' && key.trim() ? key : undefined;
    } catch {
        return undefined;
    }
}

export const SessionBirthLaunchWitnessV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    accountEncryptionMode: AccountEncryptionModeSchema,
    acceptedTeamCredentialBinding: z.nullable(SessionTeamCredentialBindingIntentV1Schema),
    projectKey: z.nullable(z.string()),
    pendingExecutionRunIds: z.array(z.string().check(z.minLength(1))),
}));

export type SessionBirthLaunchWitnessV1 = z.infer<typeof SessionBirthLaunchWitnessV1Schema>;
