import { z } from '../zodRuntimePolicy.js';

/** The mark a secret, a platform target and a deployment carry; `environmentSecretMarkV1` makes it from the Environment's value. */
export const EnvironmentSecretMarkV1Schema = z.string().check(z.regex(/^[a-f0-9]{64}$/));
