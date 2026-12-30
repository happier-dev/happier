import { z } from 'zod/mini';

const nonEmptyString = z.string().check(z.refine(value => value.trim().length > 0));
const draftScope = z.strictObject({ serverId: nonEmptyString, accountId: nonEmptyString });

export const TeamSignInDraftIntentSchema = z.strictObject({
    kind: z.literal('newSessionTeamSignIn'),
    draftId: nonEmptyString,
    draftScope,
    scope: draftScope,
    teamId: nonEmptyString,
});

export type TeamSignInDraftIntent = Readonly<z.infer<typeof TeamSignInDraftIntentSchema>>;
