import { z } from '../../zodRuntimePolicy.js';

export const VoiceReadinessRoleSchema = z.enum([
  'dictation_stt',
  'conversation_stt',
  'conversation_tts',
  'vad',
  'endpointing',
  'realtime_conversation',
  'turn_control',
]);
export type VoiceReadinessRole = z.infer<typeof VoiceReadinessRoleSchema>;

export const VoiceReadinessRequirementSchema = z.enum([
  'server_feature',
  'execution_machine',
  'credential',
  'endpoint',
  'runtime',
  'model',
]);
export type VoiceReadinessRequirement = z.infer<typeof VoiceReadinessRequirementSchema>;

export const VoiceRuntimePlatformSchema = z.enum([
  'web',
  'ios',
  'android',
  'macos',
  'windows',
  'linux',
]);
export type VoiceRuntimePlatform = z.infer<typeof VoiceRuntimePlatformSchema>;
