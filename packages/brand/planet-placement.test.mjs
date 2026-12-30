import test from 'node:test';
import assert from 'node:assert/strict';
import { horizonPlanetGeometry, interpolatePlanetPose, sheetPlanetGeometry, welcomePlanetPose } from './planet-placement.mjs';

test('Horizon follows the composer in a tall pane without enlarging the desktop planet', () => {
  for (const height of [900, 1400, 2400]) {
    const planet = horizonPlanetGeometry({ width: 2400, height }, { composerTop: 420 });
    assert.equal(planet.R, 1300);
    assert.equal(planet.cx, 1200);
    assert.equal(planet.cy - planet.R, 430);
    assert.equal(planet.halo.top, 0);
  }
});

test('a media band sets the Horizon limb and radius independently of its pane', () => {
  const planet = horizonPlanetGeometry({ width: 1440, height: 420 }, { limb: 120, radius: 600 });
  assert.equal(planet.R, 600);
  assert.equal(planet.cy - planet.R, 120);
});

test('the sheet planet shows the same share at the foot of a short and a tall sheet', () => {
  for (const height of [192, 420, 900]) {
    assert.equal(height - sheetPlanetGeometry({ width: 560, height }).limb, 108);
    assert.equal(height - sheetPlanetGeometry({ width: 390, height }, { phone: true }).limb, 112);
  }
  const { cx, cy, R, limb } = sheetPlanetGeometry({ width: 560, height: 192 });
  assert.equal(cx, 280);
  assert.equal(cy - R, limb);
});

test('the Welcome pose samples continuously and lands on the exact step pose', () => {
  const pane = { width: 1440, height: 900 };
  const welcome = welcomePlanetPose('welcome', pane);
  const night = welcomePlanetPose('night', pane);
  assert.deepEqual(interpolatePlanetPose(welcome, night, 0), welcome);
  assert.deepEqual(interpolatePlanetPose(welcome, night, 1), night);
  const early = interpolatePlanetPose(welcome, night, 0.25);
  assert.equal(early.limb, welcome.limb + (night.limb - welcome.limb) * 0.25);
  assert.equal(early.cy - early.R, early.limb);
  assert.ok(early.reveal > night.reveal && early.reveal < 1);
  assert.ok(early.spin > welcome.spin && early.spin < night.spin);
});

test('the pose travels from Welcome to Home without leaving its start or overshooting its place', () => {
  const from = welcomePlanetPose('welcome', { width: 1440, height: 900 });
  const to = horizonPlanetGeometry({ width: 1180, height: 860 }, { composerTop: 420 });
  assert.equal(interpolatePlanetPose(from, to, 0), from);
  assert.equal(interpolatePlanetPose(from, to, 1), to);
  let previous = from.cy - from.R;
  const down = to.cy - to.R > previous;
  for (let progress = 0.1; progress < 1; progress += 0.1) {
    const pose = interpolatePlanetPose(from, to, progress);
    assert.ok(Math.abs(pose.cx - (from.cx + (to.cx - from.cx) * progress)) < 1e-9);
    assert.ok(Math.abs(pose.R - (from.R + (to.R - from.R) * progress)) < 1e-9);
    assert.ok(down ? pose.limb > previous : pose.limb < previous);
    previous = pose.limb;
  }
});

test('the signed-out step limb clears the Approve ways at the first-launch desktop size', () => {
  const firstLaunch = { width: 1224, height: 765 };
  const short = welcomePlanetPose('deep', firstLaunch);
  assert.ok(short.limb > 618, 'the rendered ways row ends at y=618');
  assert.equal(short.limb, welcomePlanetPose('deeper', firstLaunch).limb);
  assert.equal(welcomePlanetPose('deep', { width: 1440, height: 900 }).limb, 684);
  assert.ok(welcomePlanetPose('deep', { width: 390, height: 844 }, { phone: true }).limb > 401);
});

test('the planet starts below the content over it in a low window and keeps its share in a taller one', () => {
  const low = { width: 1280, height: 577 };
  const share = welcomePlanetPose('welcome', low);
  const clear = welcomePlanetPose('welcome', low, { minLimb: 460 });
  assert.equal(clear.limb, 460);
  assert.equal(clear.cy - clear.R, 460);
  assert.equal(clear.R, share.R);
  assert.equal(clear.cx, share.cx);
  // With no height left the body leaves the window at the bottom.
  assert.ok(welcomePlanetPose('welcome', { width: 1280, height: 400 }, { minLimb: 470 }).limb > 400);
  const normal = { width: 1440, height: 900 };
  assert.deepEqual(welcomePlanetPose('welcome', normal, { minLimb: 595 }), welcomePlanetPose('welcome', normal));
});
