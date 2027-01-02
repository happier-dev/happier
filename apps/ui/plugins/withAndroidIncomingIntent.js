const { withMainActivity } = require('@expo/config-plugins');

const CLASS = /^class MainActivity : ReactActivity\(\) \{$/m;
const ON_CREATE = /^  override fun onCreate\(savedInstanceState: Bundle\?\) \{$/gm;
const CREATE_WITH_HISTORY_GUARD = `  override fun onCreate(savedInstanceState: Bundle?) {
    val launch = intent
    val fromHistory = (launch.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if ((fromHistory || savedInstanceState != null) &&
        (launch.action == Intent.ACTION_VIEW || launch.action == NfcAdapter.ACTION_NDEF_DISCOVERED)) {
      // A reopened task can carry the link that originally opened it.
      setIntent(Intent(launch).setDataAndType(null, launch.type))
    }`;
const ON_NEW_INTENT = `  override fun onNewIntent(intent: Intent) {
    // React drops new intents before a context exists, so retain the link for the initial URL read.
    if (intent.data != null &&
        (intent.action == Intent.ACTION_VIEW || intent.action == NfcAdapter.ACTION_NDEF_DISCOVERED) &&
        getReactHost()?.currentReactContext == null) {
      setIntent(intent)
    }
    super.onNewIntent(intent)
  }`;

function applyIncomingIntent(contents) {
  const unknown = () => new Error('Unrecognized Expo MainActivity template: expected one Kotlin onCreate and no conflicting onNewIntent');
  const imports = ['import android.content.Intent', 'import android.nfc.NfcAdapter'];
  const bundleImport = 'import android.os.Bundle';
  if (!CLASS.test(contents) || (contents.match(ON_CREATE) ?? []).length !== 1 || !contents.includes(bundleImport)) {
    throw unknown();
  }
  const newIntentMethods = contents.match(/\bfun\s+onNewIntent\s*\(/g) ?? [];
  if (newIntentMethods.length === 1 && contents.includes(ON_NEW_INTENT) && contents.includes(CREATE_WITH_HISTORY_GUARD)
      && imports.every((line) => contents.split('\n').includes(line))) {
    return contents;
  }
  if (newIntentMethods.length !== 0 || contents.includes(CREATE_WITH_HISTORY_GUARD)) {
    throw unknown();
  }
  const missingImports = imports.filter((line) => !contents.split('\n').includes(line));
  return contents
    .replace(bundleImport, [...missingImports, bundleImport].join('\n'))
    .replace(ON_CREATE, `${ON_NEW_INTENT}\n\n${CREATE_WITH_HISTORY_GUARD}`);
}

const withAndroidIncomingIntent = (config) => withMainActivity(config, (activity) => {
  if (activity.modResults.language !== 'kt') {
    throw new Error('withAndroidIncomingIntent supports the Kotlin MainActivity template only');
  }
  activity.modResults.contents = applyIncomingIntent(activity.modResults.contents);
  return activity;
});

module.exports = withAndroidIncomingIntent;
