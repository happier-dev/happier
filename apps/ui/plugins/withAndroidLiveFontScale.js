const { AndroidConfig, withAndroidManifest } = require('@expo/config-plugins');

// React Native applies a system text-size change to the running app (enableFontScaleChangesUpdatingLayout).
// The Expo template does not declare fontScale, so Android recreates the Activity instead, which
// remounts the app at Home and closes the open Session.
function applyLiveFontScale(androidManifest) {
  const attributes = AndroidConfig.Manifest.getMainActivityOrThrow(androidManifest).$;
  const changes = (attributes['android:configChanges'] ?? '').split('|').filter(Boolean);
  if (!changes.includes('fontScale')) attributes['android:configChanges'] = [...changes, 'fontScale'].join('|');
  return androidManifest;
}

const withAndroidLiveFontScale = (config) => withAndroidManifest(config, (manifest) => {
  manifest.modResults = applyLiveFontScale(manifest.modResults);
  return manifest;
});

withAndroidLiveFontScale.applyLiveFontScale = applyLiveFontScale;
module.exports = withAndroidLiveFontScale;
