# CLIProxyAPI SDK follow-up

At SDK v8.0.80, `sdk/cliproxy/service_lifecycle.go` starts credential
auto-refresh before the startup hook. The managed gateway stops that worker in
its hook because Connected Services refreshes the credentials borrowed through
the broker.

At the next SDK pin bump, check for upstream options to skip the one-minute
Antigravity model refresh ticker in managed mode and replace the unconditional
100 ms startup sleep with listener readiness. Retest the managed model catalog
and startup readiness if the new pin changes either path.
