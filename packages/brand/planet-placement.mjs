import { PLANET_SAMPLER } from './planet.mjs';

const { REST_SPIN } = PLANET_SAMPLER;

// The pane height where Home's hero stops growing.
export const HOME_HERO_FULL_PANE_HEIGHT = 1000;

const HORIZON_HALO = { top: 0, left: 0.7, right: 0.7, bottom: 1 };
const WELCOME_HALO = { ...HORIZON_HALO, top: 0.35 };
const normalizeLight = (light) => {
  const length = Math.hypot(...light);
  return light.map(value => value / length);
};
const WELCOME_TEAM_LIGHT = normalizeLight([0.62, -0.55, 0.56]);
const WELCOME_POSES = {
  welcome: [0.72, 0.665, 0],
  welcomeDim: [0.72, 0.665, 0],
  deep: [0.84, 0.76, 0.35],
  deeper: [0.88, 0.82, 0.7],
  night: [0.8, 0.72, 0.5],
  place: [0.72, 0.665, 2.1],
  team: [0.74, 0.68, -0.9],
};

export function horizonPlanetGeometry(pane, { phone = false, composerTop, limb, radius } = {}) {
  const R = radius ?? (phone ? 0.92 * pane.width : Math.min(1300, 0.6 * pane.width));
  const horizon = limb ?? (composerTop !== undefined ? composerTop + 10 : pane.height * (phone ? 0.34 : 0.49));
  return { R, cx: pane.width / 2, cy: horizon + R, rotate: -1.5, halo: HORIZON_HALO, limb: horizon };
}

/** The Project's Corner pose, composed in the full frame before the header crops it. */
export function projectPlanetGeometry(pane, { phone = false } = {}) {
  const R = phone ? 0.38 * pane.width : 0.34 * Math.min(pane.height, HOME_HERO_FULL_PANE_HEIGHT);
  return {
    R, cx: pane.width - (phone ? 0.36 : 0.25) * R, cy: (phone ? 0.38 : 0.5) * R, rotate: -1.5,
    halo: { top: 1, left: 1, right: 1, bottom: phone ? 0.6 : 0.8 },
  };
}

/** The planet rising at the foot of a question's sheet: how much of it shows, and its thin halo, are the connect lab's. */
export function sheetPlanetGeometry(sheet, { phone = false } = {}) {
  const R = (phone ? 1.04 : 0.94) * sheet.width;
  const limb = sheet.height - (phone ? 112 : 108);
  return { R, cx: sheet.width / 2, cy: limb + R, rotate: -1.5, halo: { top: phone ? 0.04 : 0.14, left: 0.5, right: 0.5, bottom: 1 }, limb, spin: 1.65 };
}

export function welcomePlanetPose(state, pane, { phone = false, minLimb = 0 } = {}) {
  const [phoneLimb, desktopLimb, spin] = WELCOME_POSES[state];
  const R = phone ? 0.95 * pane.width : Math.min(0.42 * pane.width, 0.7 * pane.height);
  // The tall desktop step's fixed-height content needs the deeper limb at first launch (765 px)
  // and as the window shrinks. The normal deep pose takes over when the window has room.
  const share = state === 'deep' && !phone
    ? Math.max(pane.height * desktopLimb, 765 * WELCOME_POSES.deeper[1])
    : pane.height * (phone ? phoneLimb : desktopLimb);
  // A low window's column reaches past that share: the body then starts below the measured column, out of the window
  // when no height is left.
  const limb = Math.max(share, minLimb);
  return {
    R, cx: pane.width / 2, cy: limb + R, rotate: -1.5, halo: WELCOME_HALO, limb, spin: 1.65 + spin,
    ...(state === 'welcomeDim' && { dim: 0.45, reveal: 0.55 }),
    ...(state === 'night' && { reveal: 0.14, glow: 1.25 }),
    ...(state === 'team' && { light: WELCOME_TEAM_LIGHT }),
  };
}

// Sample the one planet on its way between two poses in the same coordinates. The caller's timeline supplies the eased
// progress.
export function interpolatePlanetPose(from, to, progress) {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const mix = (a, b) => a + (b - a) * progress;
  const R = mix(from.R, to.R);
  const limb = mix(from.cy - from.R, to.cy - to.R);
  const pose = {
    ...to,
    R,
    cx: mix(from.cx, to.cx),
    cy: limb + R,
    limb,
    halo: {
      top: mix(from.halo.top, to.halo.top), left: mix(from.halo.left, to.halo.left),
      right: mix(from.halo.right, to.halo.right), bottom: mix(from.halo.bottom, to.halo.bottom),
    },
    spin: mix(from.spin ?? REST_SPIN, to.spin ?? REST_SPIN),
    reveal: mix(from.reveal ?? 1, to.reveal ?? 1),
    dim: mix(from.dim ?? 1, to.dim ?? 1),
    glow: mix(from.glow ?? 1, to.glow ?? 1),
  };
  if (from.light || to.light) {
    const a = from.light ?? PLANET_SAMPLER.lightForReveal(from.reveal ?? 1);
    const b = to.light ?? PLANET_SAMPLER.lightForReveal(to.reveal ?? 1);
    pose.light = normalizeLight(a.map((value, i) => mix(value, b[i])));
  }
  return pose;
}
