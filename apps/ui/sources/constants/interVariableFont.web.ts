import type { FontSource } from 'expo-font';

/**
 * Web and desktop draw upright Inter from Inter 4's variable file (weight and optical-size axes),
 * so text can sit at 450 and large roles take Inter Display letterforms. It replaces the three
 * static upright faces there; italic stays on its static face.
 */
export const INTER_VARIABLE_FONT: (() => FontSource) | null = () => require('@/assets/fonts/InterVariable.ttf') as FontSource;
