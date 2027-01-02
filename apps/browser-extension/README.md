# Happier Browser Bridge Extension

Thin, zero-host-permission MV3 browser extension for connecting a user's everyday browser to the local Happier daemon via OS-authenticated Native Messaging (`dev.happier.browser`).

Open the capture menu with the toolbar button or its browser shortcut (suggested **Ctrl+Shift+Y**, **Alt+Shift+Y** in Firefox on Linux, **Command+Shift+Y** on macOS). Choose the capture mode and destination in the menu. Console capture includes failed requests visible to the page. It includes earlier console messages only for tabs already attached to a Happier group. If Happier sees no console errors or failed requests on the page, it leaves your draft unchanged.

Choosing an element closes the menu once the page picker is ready. After the click, the page shows the daemon's success or failure response in a dismissible status message.

## Security & Architecture Guarantees

- **Zero host permissions:** Neither `manifest.json` (Chromium) nor `manifest.firefox.json` (Firefox) requests `<all_urls>` or `*://*/*`. No background `content_scripts` are injected into web pages.
- **Zero E2EE keys in browser storage:** Session encryption stays with Happier. On-demand capture masks sensitive fields before sending the payload to the local daemon. The daemon applies the shared text masker and its URL and header redaction before delivery.
- **Per-session tab-group sandbox (`happier · <session>`):** Automated tabs live inside a visible Chromium tab group with Chrome's native debugging infobar and a closed-ShadowRoot `"Happier"` agent pointer (CSP-safe via `adoptedStyleSheets`). Pointer internals run in an isolated JavaScript world, separate from the page's scripts.
- **Tab ownership (`mine`):** Closing a Happier view removes only tabs opened by Happier (`mine = true`). Existing user tabs dragged into the group or attached via `attachTab` (`mine = false`) are only detached and ungrouped—never closed.
- **Ending browser commands:** Clicking **Cancel** in Chrome's debugging bar revokes debugger access and ends in-flight commands with `user_revoked`. Moving a tab out of its group ends that tab's in-flight commands with `debugger_detached` as soon as it leaves. This also applies when another Happier group refuses the move and Chrome returns the tab to its original group. Leaving Happier's groups clears the pointer. After Chrome’s **Cancel**, the pointer may remain until navigation or reload.
- **Zero idle cost:** `chrome.alarms` keepalive is registered only while at least one tab has an active debugger attachment and cleared immediately when the last tab detaches.
- **Connected until you disconnect:** A Chromium browser stays connected after its menu closes, so an Agent can ask for a tab, and connects again when the browser starts. After a lost connection it tries once more a minute later. **Disconnect** in the menu ends this until you press **Reconnect**; your tab groups stay. To share a tab you moved into a group while disconnected, drag it out and back in after reconnecting. Firefox only captures, so it connects while its menu is in use.

The daemon, active-tab capture and native WebView presence check use the field rules in `packages/protocol/src/browser/context/sensitiveFieldRule.ts`. The daemon and active-tab capture also share the text masker in `packages/protocol/src/browser/context/textMasking.ts`. The daemon and Chromium extension also share the CDP rule in `packages/protocol/src/browser/policy/extensionCdpPolicy.ts`. Both apply it at their own boundary. After editing a rule, run `node apps/browser-extension/generateBrowserRules.mjs` to update the standalone extension and the native capture probe. Add `--check` to verify the generated copies.

## Loading Unpacked

### Chromium (Chrome, Edge, Brave, Vivaldi, Arc, Chromium)
1. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** pointing to `apps/browser-extension/`. The `key` in its manifest gives it the same ID on every computer.
2. In the app, open the computer's **Settings** tab, then **Your browser**, and press **Connect your browser**, or paste the popup's setup command in a terminal. Then press **Connect** in the popup.

### Firefox (Capture-Only Mode)
1. Copy `manifest.firefox.json` over `manifest.json` in a temporary packaging directory.
2. Load as a temporary add-on in `about:debugging#/runtime/this-firefox`.
3. Use the popup's setup command, then press **Connect**. The installer selects Firefox native-host registration from the add-on ID when no browser target is specified.

In unreleased 0.3, the daemon offers automation only when the extension's hello
explicitly reports CDP support. A capture-only peer remains connected and can
send captures without becoming an automation target.
