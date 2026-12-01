import type { FontSource } from 'expo-font';

/**
 * Inter's variable file, for platforms that can set a weight between the static faces.
 * Native keeps the static faces: React Native has no variable-axis control, and Android picks a
 * weight by face. Web and desktop resolve `interVariableFont.web.ts` instead.
 */
export const INTER_VARIABLE_FONT: (() => FontSource) | null = null;
