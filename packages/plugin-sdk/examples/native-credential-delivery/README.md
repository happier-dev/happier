# Native credential delivery

A machine provider that lets a Team share a model key without putting it in the sandbox. The controller's computer gives the real key to the sandbox vendor. The sandbox only holds a random placeholder, and the vendor swaps it for the key on matching requests, outside the sandbox.

The vendor here is made up (`api.sandboxes.example.test`), so installing the package shows how it is wired but creates no real sandbox.

## What to copy

- `nativeCredentialDelivery` on the machine provider names the daemon Action that sets the vendor's rules. Leave it out if your vendor can't match a placeholder per request or would change the endpoint.
- `apply-native-credentials` receives the complete set of bindings for one sandbox. Replace all your rules with that set. A binding that is no longer in it loses its key, and an empty set removes every rule.
- `context.services.machineProvisioners.materializeNativeCredentialHeaders({ bindingKey })` returns the real headers for a binding of this call. Any other key is refused. Use the headers for the vendor request only. Never return, log or store them.
- Check the sandbox first: refuse if it is gone, if its name differs, or if another tool wrote its rules.
- Open every binding before the first write, so a refusal changes nothing.
- Return `confirmed` only when the vendor lists the rules you sent. After a failed or lost answer return `unknown`. The host then sends the complete set again later.
- Never pass on the vendor's error text. It may repeat your request, key included.
- If your vendor returns header values when you read its rules, don't log or return that answer from another Action. Happier hides the key only in the call that received it.

Your plugin also needs a way to sign in to the vendor. This example leaves that out. Declare a Connected Account for it, and read your vendor's own check in `check` before you report delivery as supported.

## Limits

Requests sent this way don't pass through Happier, so its request and spending limits don't apply. The vendor holds the real key. If the controller is offline when a share ends, the rule stays until it reconnects. Revoke the key at its issuer to stop it at once. If the model provider repeats the key in its own answer, that answer reaches the sandbox.

## Try it

```sh
hdev plugins dev typecheck .
hdev plugins test .
hdev plugins dev build .
```

The tests use `test/standInVendor.mjs`, a small vendor in memory. It shows which header leaves the sandbox and which one arrives at the model provider.
