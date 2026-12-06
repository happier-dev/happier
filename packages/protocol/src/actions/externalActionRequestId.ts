import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1 } from './externalActionLimits.js';

export const ExternalActionRequestIdV1Schema = lazyZodSchema(() => z.string().check(
  z.minLength(1),
  maxCodeUnits(EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1),
  z.refine(value => value.trim() === value, 'requestId must not have outer whitespace'),
));
