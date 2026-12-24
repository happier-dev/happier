# Checks on real devices and media

Recipes for what a normal test cannot show. How to run tests and land changes: [Testing and landing](testing.md).

## Voice and audio validation

The current 0.3 development QA seam is [`createVoiceQaController`](../apps/ui/sources/voice/qa/voiceQaController.ts), with default dependencies in [`voiceQaRuntimeDeps.ts`](../apps/ui/sources/voice/qa/voiceQaRuntimeDeps.ts). Text and media start modes are distinct; media delegates to the normal Voice lifecycle owner and binds the exact Home-qualified Session target. [`voiceQaDebugRuntime.ts`](../apps/ui/sources/voice/qa/voiceQaDebugRuntime.ts) defines the development/debug-runtime check. This is a development validation aid, not a second Voice runtime or a release-availability claim.

Choose the evidence boundary before running a canary:

- Text injection tests turn/tool routing and textual results; it does not prove microphone capture, speech recognition, output audio or acoustic interruption.
- A media run must prove that input audio has energy and reaches the selected active transport. A live/enabled track or elapsed microphone time is insufficient. Measure the input and observe the expected transcript/result; capture output evidence separately when claiming audible behavior.
- Browser fixture capture can use Chromium's file-backed fake microphone when the browser supports it. Verify the loaded browser's actual track rather than assuming the launch flag worked. Simulator/emulator loopback tools are environment-specific aids, not substitutes for real device acoustics.
- Exercise permissions, cancellation, interruption, transport loss and terminal cleanup through the normal host owner. Record the actual runtime, platform, account and exact Session binding; a debug route or a text canary alone does not close the normal-UI journey.
- Physical microphone/speaker quality, AEC, Bluetooth routes, native audio focus and background/lock behavior need their named device/release checks. Missing hardware evidence is reported explicitly and does not manufacture another feature-completion gate.

In current 0.3 development, start a remote fake-audio QA browser with `hstack dev-targets browser start <lane-session> --stack=<qa> --fake-audio=packages/tests/fixtures/voice/phrases/short-command.24k.wav`; the checked-in speech says “Open the project settings,” is copied into the worker-owned profile, and still requires microphone permission (bare `--fake-audio` supplies Chromium's synthetic device instead). Browser start reads the current UI URL from Stack info, including the current Home port for borrowed Expo. Use `--url=<qa-ui-url>` only to select an explicit diagnostic URL; it is preserved as supplied.

An approved Voice program may require a larger composed journey; use its current execution recipe for that work. Standing evidence rules live here, while program status and past host measurements remain in the program's evidence.

## UI native Sentry regression

The Android replay regression runs against the installed Sentry Gradle project and its production dependency graph. It wedges only the OS `MediaCodec` boundary, then verifies that the real replay cache can close without waiting for the encoder and cannot persist new segment metadata after closing.

From `apps/ui/android`, run through the checkout's `hstack-exec` with a configured Android SDK and JDK:

```sh
./gradlew -I ../tools/sentry/native-contract.init.gradle :sentry_react-native:testDebugUnitTest --tests io.sentry.android.replay.ReplayEncoderContractTest
```

Use `gradlew.bat` on Windows. This extends the vendor project's existing native unit-test task; it does not install an app or replace SDK dependencies for the test. The Sentry vendor patch includes the official profiler executor supplier adaptation needed by the updated Android SDK. Its replay close contract comes from [Sentry's encoder shutdown fix](https://github.com/getsentry/sentry-java/pull/5842).

## Native development-client load

Use the existing QA server and explicitly claim the simulator, emulator and a free
Metro port. Keep other stacks and Metros with their lifecycle owners. Run these
commands from the controller checkout; the app and APK paths refer to matching
native development builds on the Mac. Rebuild native dependencies through
`hstack mobile` when they change; a JavaScript reload cannot update a native build.

Start the canonical source UI preparation and Metro in one retained terminal:

```sh
./apps/stack/bin/hstack-exec --target=mac-host --cwd=apps/ui -- \
  env APP_ENV=development EXPO_PUBLIC_HAPPY_SERVER_URL="$QA_SERVER_URL" \
  node scripts/ensureWorkspacePackagesBuilt.mjs --expo start --dev-client \
  --host lan --port "$METRO_PORT" --scheme happier-dev
```

This runs in a copy of the checkout made at the start. Start it again to see later edits.
Commands with `adb` and `xcrun` run on the Mac directly, without a copy.

Development web and native requests include dynamic imports in one Metro graph
and evaluate them on demand. Lazy development chunks create separate overlapping
transitive graphs per entry; the live web trial stalled root and child requests
for several minutes. The canonical request rewrite keeps bundle, map and HMR
policy aligned. Production retains Expo's bundling mode.
Expo resolves the canonical web app entry for every development bundle, map and
HMR request, including chunk URLs retained by older tabs. Chunk responses keep
their module-only, non-executing options, so they reuse that graph without
reinstalling the runtime or running the app entry again.
Web translation payloads and Shiki grammars use registered Expo assets so their
unselected bodies stay outside the initial development response. English fallback
remains synchronous; the existing locale owner awaits the selected compiled
locale, including formatter functions, and retains its cache and explicit retry
behavior. Native translation loading keeps its synchronous adapter.
The source UI preparation child builds both asset inventories for the live or
captured UI project. Its existing Metro watcher refreshes changed inputs through
one queue and reuses unchanged producer inputs. Grammar and Plugin UI references
publish after Metro indexes their asset files. In current 0.3 development, locale
assets resolve from their canonical store on disk and pass their bytes to Metro's
transformer, including its cache hash. A non-watching CI Metro can therefore
consume a map another preparation publishes after its initial crawl.
The locale publisher keeps outgoing bundle
references for each running Metro that can still serve them. Retirement reclaims
a bundle on a later publication once Metro readers, the current map, and source
asset records and preparations have released it. Startup admission requires the
inventories and consumed files. Finite exports prepare them in the captured project before
Expo collects assets. Web translations are same-origin ES modules loaded through
native dynamic import, preserving callable formatters without string evaluation
or script Blobs. Native retains its existing compiled-asset adapter. Both
projections share the locale producer and retention owner; unselected locale
bodies remain outside the web entry bundle.
For stable native profiling, disable Fast Refresh in the React Native Dev Menu.
That pauses update application; explicit reloads remain separate.

Set `EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON` to
`{"syncPerformanceTelemetryEnabled":true}` before producing the bundle for a
phase capture. Read `ui.app.phase.*` in the existing `[sync-perf]` summaries
or the sync telemetry snapshot. Use a fresh JS launch for startup measurements.
The markers use one monotonic app clock:

- `js-start` is the app entry, `splash-hidden` is successful splash hide, and
  `rows-committed` is the first non-draft Session row layout commit.
- `session-content-painted` is the transcript owner's first paint.
- `socket-connected` is the admitted account socket. `sync-live` records a
  successful initial Session acquisition or durable feed catch-up.
- `app-background` and `app-active` record native AppState transitions.

Splash, row and content markers include Hermes allocated bytes and heap size
when available. Sampling does not request garbage collection. Use identical
instrumentation on both sides, and capture one transition per summary window
when deriving an interval from its phase timestamps.

For an iOS simulator measurement using bundled Release bytecode, run the
existing native profiling recipe against the owned simulator:

```sh
hstack mobile --prebuild --run-ios --no-metro --profiling-runtime --device="$IOS_UDID"
```

The recipe builds Release, verifies the embedded Hermes bytecode header before
installation, and launches the verified app by bundle ID. Capture the selected
source revision and bytecode version with the profiling result.

Install the matching builds without removing device data, then open the explicit
development-client URL. `IOS_APP`, `IOS_BUNDLE_ID`, `ANDROID_APK` and
`ANDROID_PACKAGE` identify those builds; `IOS_UDID` and `ANDROID_SERIAL` identify
the claimed devices. Terminate an already running iOS app by its bundle ID before
each cold-load observation.

```sh
./apps/stack/bin/hstack-exec --target=mac-host -- \
  xcrun simctl install "$IOS_UDID" "$IOS_APP"
./apps/stack/bin/hstack-exec --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" install -r "$ANDROID_APK"
./apps/stack/bin/hstack-exec --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" reverse "tcp:$METRO_PORT" "tcp:$METRO_PORT"
DEV_CLIENT_URL="happier-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A${METRO_PORT}"
./apps/stack/bin/hstack-exec --target=mac-host -- \
  xcrun simctl openurl "$IOS_UDID" "$DEV_CLIENT_URL"
./apps/stack/bin/hstack-exec --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" shell am force-stop "$ANDROID_PACKAGE"
./apps/stack/bin/hstack-exec --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" shell am start -W -a android.intent.action.VIEW \
  -d "$DEV_CLIENT_URL" -p "$ANDROID_PACKAGE"
```

The native intent owner sends Expo's launcher URL to the app root. `/status`
confirms the listener only: observe native bundling progress and the resulting
screen. Record launch-to-Home time twice per platform, the selected QA Home and
its connection state. An onboarding screen requires the existing approved QA
account/Home restore flow before it proves an authenticated Home load. Keep
credentials and recovery material out of tool output. If a missing-file error
survives completed source synchronization while the file exists, retain that
evidence and have the owner restart only that Metro; do not clear app data or
introduce another artifact generator. Restore borrowed device Home selections,
remove only the reverse mapping added above, and stop the owned Metro afterward.

### Replay hosted Widgets and Discussion Storage on iOS

Use Argent on the Mac with a phone-sized iOS development client and a disposable QA Home. Record the loaded App source and the selected Home's identity. Use fresh encrypted QA Accounts and keep their recovery material out of captures and logs.

**Granted Widget Viewer and reopen.** On the Home, use one disposable owner and a separate recipient. Create a private Board with an authored HTML Widget. In the guest bundle, initialize `createPluginUiHostApiClient` from the Plugin SDK and enable a **Read sessions** button when the client resolves. Have the button call `executeAction('session.list', { limit: 1 })` and display either success or the returned error code. Grant the recipient Viewer access to both the Board and the Widget Artifact through normal sharing. Restore the recipient in the iPhone app and open the Board from the Boards list. The Widget should render and the button should settle with `action_disabled`, the foreign-HTML Action audience decision. Return to the Boards list, reopen the same Board, and check the same outcome. Restore the owner and check that the same button succeeds. For the Board-only case, use a separate recipient with just the Board grant and verify that the Widget reports its private definition is unavailable.

**Discussion Storage page two and reopen.** Create a Discussion with 12 distinctly named attachments using the real composer or a signed streaming Discussion upload. Confirm the create succeeded and an attachment can be read back. Open that Discussion in the iPhone app on the same Home. Use the tab menu to open **Details**, then open **Storage**. Record the first 10 names, tap **Show more**, and verify the original 10 and exactly two more distinct names are present and **Show more** disappears. Go back to Details, reopen Storage for the same Discussion, and repeat the 10-to-12 check. Compare the names on the two completed pages. Capture the first page, completed page, and reopened completed page.

**Widget frame resize.** In a real `WidgetFrame`, mount an authored guest with a button counter and a body initially 232 points high. Increment the counter once, then resize the Widget viewport to 160 points. Inspect the bounds of the iOS WebView and confirm its height changed from 232 to 160 points and the counter still reads `1`. The browser case in `WebIframeEngine.browser.real.integration.test.ts` checks guest `innerHeight` and retained document identity for the same transition.

After collecting evidence, sign out, remove the disposable fixture, and stop the Argent server and any Metro or Home processes started for the replay.

## UI native Markdown regression

The Android Markdown contract runs against the installed enriched-markdown Gradle project with Robolectric native graphics. It checks paragraph span ordering, selection and buffer ownership, nested checkbox drawing and reflow, table measurement, and that bold, italic and code keep the fonts the app loaded in paragraphs, lists and headings. Its dense-text probe reports render, view adoption, layout construction, width scanning, and measurement-store timings; timing values have no uncalibrated pass/fail threshold.

From `apps/ui/android`, run through the checkout's `hstack-exec` with a configured Android SDK and JDK:

```sh
./gradlew -I ../tools/markdown/native-contract.init.gradle :react-native-enriched-markdown:testDebugUnitTest --tests com.swmansion.enriched.markdown.MarkdownLayoutContractTest
```

Use `gradlew.bat` on Windows. The vendor patch preserves the renderer's span index through measurement and view adoption, adapting [upstream's ordered no-copy buffer change](https://github.com/software-mansion/enriched-markdown/commit/7bcab4e4ac63bac876802b1603b058e0d625d765) to the 0.5.0 measurement and table consumers. This unit lane compiles the native module without installing an app; device validation still requires a client attributed to the current source.

