import type { VoiceProviderSettingField } from '../../plugins/contributions/voiceProviders.js';
import { VoiceProviderIdSchema } from '../realtime/index.js';
import { z } from '../../zodRuntimePolicy.js';

/**
 * Speech-provider ids are an open, validated domain. Runtime admission is owned
 * by the active voice registry, so an unknown or disabled id remains inert.
 */
export const VoiceLocalSpeechProviderIdSchema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => typeof value === 'string' ? value.trim() : value), z.union([
    z.enum(['device', 'local_neural']),
    VoiceProviderIdSchema,
  ]));

/** This endpoint edit needs the host's origin and machine consent. */
export function readSpeechEndpointConsentFieldId(fields: readonly VoiceProviderSettingField[]): 'baseUrl' | null {
  return fields.some(field => field.id === 'baseUrl')
    && fields.some(field => field.id === 'insecureLocalOriginConsent' && field.presentation?.hidden === true)
    && fields.some(field => field.id === 'insecureLocalConsentMachineId' && field.presentation?.hidden === true)
    ? 'baseUrl' : null;
}
