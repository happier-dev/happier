# Runtime-Mode Parity Bench

The bench pins the actions and status returned by the CLI's `resolvePendingQueueHandoff` resolver. The session loop in `apps/cli/src/agent/runtime/session/loop/lifecycle.ts` uses that resolver before materializing pending input.

Each `pin-only` row supplies queue inputs and labels the scenario with fixture metadata. The assertions cover queue decisions and status. Session startup, switch requests, and published Agent state are covered through the runtime paths that own them.

## Normalization

`_normalize.ts` masks volatile timestamps and UUIDs, sorts object keys and arrays, and removes `hostRecoveryNoise`.

## Adding Rows

Add a `RuntimeModeParityScenario` in `scenarios.ts` with an explicit expected queue decision and status.

## Run the Bench

```sh
apps/stack/bin/hstack-exec -- pnpm --dir packages/tests exec vitest run suites/runtime-unification/runtimeModeParity/parity.test.ts suites/runtime-unification/runtimeModeParity/_normalize.test.ts
```
