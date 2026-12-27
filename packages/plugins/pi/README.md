# Pi Agent plugin

This package owns Happier's Pi Agent integration.

## Native Provider credentials

Launch profiles can supply a Saved Secret through a native Pi Provider credential variable. Pi launch readiness, environment projection, and Provider credential isolation consume the same keys from Pi's API-key registry and Happier's Connected Account declarations.

When updating the upstream registry version, update the pinned `pi-ai-native-auth-registry` development dependency and run `node scripts/generateNativeProviderAuthEnv.mjs` from this package. The generator reads the installed Pi registry. Regenerate the bundled declaration with the standard publication tooling. Pi still owns validation of credentials and any additional Provider configuration.

## Connected-account compatibility

Connected-account OAuth uses Pi's complete Provider registration seam and requires
`@earendil-works/pi-coding-agent` version `0.81.0` or newer. Happier probes the selected `pi`
executable before launch and returns the typed
`pi_request_auth_version_unsupported` refusal when the version is older or unreadable.

The boundary is deliberate: immutable `0.81.0`, `0.81.1`, `0.82.0`, and `0.82.1` artifacts expose complete
Provider registration, while `0.80.10` and `0.74.2` do not. No released Happier stable or preview
artifact shipped the former Pi OAuth broker, so there is no supported legacy adapter.

For supported versions, the generated Pi extension performs a fresh local request-auth lookup before
each independent upstream attempt. Pi receives neither provider refresh tokens nor ambient OAuth
credentials, and it keeps no cross-request token cache. API keys and Claude setup tokens remain direct
`auth.json` entries.

The generated extension reports structured HTTP evidence and recognized native terminal signatures
to Connected Accounts. The exact terminal formats in
`src/agent/auth/services/requestAuth/terminalEvidence.ts` supplement HTTP evidence. Arbitrary
assistant text does not authorize credential recovery.

The native `AgentSession` matrix must resolve compatible SDK/core pairs. In particular, the
`0.81.0` SDK supplies `Agent`'s `streamFunction` option, which core `0.81.0` accepts;
core `0.81.1` expects `streamFn` despite satisfying the SDK's declared `^0.81.0` range.
A mismatched test installation fails before the first Provider request and supplies no
request-auth behavior evidence.

Provider transport retries stay disabled. Pi receives the original Provider error and applies its
whole-turn retry setting. Pi can retry after partial text, so users may see repeated text.
The request-auth extension can send one more request after a 401 with a fresh token or after
account exhaustion with an alternate account, before output from the refused request has
escaped. The replay reuses any tool results already in the request. A Stop during reporting
delivers a cancellation with the original Provider message.
