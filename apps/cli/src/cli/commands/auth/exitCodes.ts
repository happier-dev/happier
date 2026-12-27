/** How `auth login` tells its caller that a person refused in Happier; it has then said so itself (EX_NOPERM). */
export const AUTHENTICATION_DECLINED_EXIT_CODE = 77;

/** A sign-in that ended without one, already reported to the person. A command that runs a sign-in returns it as its own result. */
export type SignInFailure = Readonly<{ code: string; message?: string }>;
