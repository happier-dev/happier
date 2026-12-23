# `@happier-dev/deployment-protocol`

Versioned, validator-neutral facts shared by Happier deployment targets and
consumer plugins. Import the deployment contract from
`@happier-dev/deployment-protocol/v1`. The base entry also includes PostgreSQL
role guard SQL used by deployment providers. Credential-free fixtures are
available from `@happier-dev/deployment-protocol/testing/v1`.

The package composes with the public `@happier-dev/plugin-sdk/protocol` seam.
Use the Environment, Receipt, Domain and Target Link header schemas to parse
deployment metadata. Normalized Target and Target Link schemas preserve role
references and ordered Machine membership. Environment and Receipt record
schemas preserve the existing plain and sealed content envelopes. The
Environment, Receipt, Domain and Target Link Artifact readers
validate the identity, revision, kind and body of the opened Artifact supplied
by the host. Both surfaces use the canonical Protocol parsers.

Host runtime, stored-content transports and secret grants belong to the host
deployment and Protocol owners. The read controller and host presentation
projections live in `@happier-dev/deployments`. The shared
`deploymentReceiptTitleV1` formats an admitted Receipt and its revision label
for host pages or plugin evidence. It uses canonical English copy by default
and accepts the host’s localized copy when available.

Reviewed provider variable sync opens eligible Saved Secrets through the invocation
service before reading provider metadata. A custody refusal reports the variable
key and typed cause before the host stores either artifact or sends a provider
request. Keep theirs releases ownership in every sync result. The host retains
no new artifacts on refusal, and the Variables editor keeps the draft and its
choices. Choose the current revision when a binding still names a rotated secret.
Individual provider write failures can still leave other acknowledged changes
applied. Worker destination activation runs after Save. A custody refusal there
leaves the destinations disabled and reports their failures with the saved revision.

## Evolving the ABI

This is unreleased 0.3 developer-preview source. Follow the
[SDK protocol evolution doctrine](../../docs/compatibility.md#sdk-protocol-evolution)
for changes to the published contract.
