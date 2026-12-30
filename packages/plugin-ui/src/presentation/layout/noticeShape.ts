import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import type { HappierPortableStyle } from '../portableTypes.js';

/**
 * The corner and cast shadow of a notice floating over a page, the App's own and a plugin's alike (Agents at Work lab,
 * `.bpgv`). It stands further off the page than a menu, so it does not take a step of the elevation ladder. One shadow
 * for light and dark: a dark page swallows most of it, and the floating border and rim draw the outline there.
 */
export const HAPPIER_NOTICE_SHAPE = Object.freeze({
  borderRadius: HAPPIER_RADIUS_V1.xl,
  boxShadow: '0 14px 36px rgba(20, 12, 4, 0.18)',
}) satisfies HappierPortableStyle;
