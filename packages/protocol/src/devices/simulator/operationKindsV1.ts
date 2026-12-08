import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const SimulatorDeviceHardwareButtonV1Schema = lazyZodSchema(() => z.enum(['home', 'back', 'recents']));
export type SimulatorDeviceHardwareButtonV1 = z.infer<typeof SimulatorDeviceHardwareButtonV1Schema>;

export const SIMULATOR_DEVICE_OPERATION_KINDS_V1 = [
  'accessibility_snapshot',
  'accessibility_press',
  'boot',
  'power_off',
  'app_launch',
  'app_terminate',
  'open_url',
  'screenshot',
  'appearance_set',
  'text_size_set',
  'location_set',
  'location_clear',
  'permission_set',
  'push',
  'hardware',
  'rotate',
] as const;

export type SimulatorDeviceOperationKindV1 = typeof SIMULATOR_DEVICE_OPERATION_KINDS_V1[number];
export const SimulatorDeviceOperationKindV1Schema = lazyZodSchema(() => z.enum(SIMULATOR_DEVICE_OPERATION_KINDS_V1));
