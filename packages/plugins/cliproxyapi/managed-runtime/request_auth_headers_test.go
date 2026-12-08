package managedruntime

import (
	"context"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

// The daemon transport is the genuine process boundary. Exercise its decoder
// with wire material rather than injecting an already parsed broker result.
func TestHTTPBrokerAcceptsCompleteNonBearerRequestAuthMaterial(t *testing.T) {
	for _, headers := range []string{`{"x-goog-api-key":"fake-key"}`, `{"authorization":"Basic fake-session"}`, `{}`} {
		t.Run(headers, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "capability.json")
			writeCapabilityV2(t, path, testCapability(25), 32123)
			broker, err := NewHTTPBroker(HTTPBrokerConfig{CapabilityPath: path})
			if err != nil {
				t.Fatal(err)
			}
			broker.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"ok":true,"value":{"headers":` + headers + `,"facts":{"projectId":"fake-project","usingApi":false,"attempt":1},"credentialContext":{"account":{"service":{"pluginId":"happier.plugin.fixture","localId":"account"},"accountId":"selected"},"credentialRevision":"csr_abcdefghijklmnopqrstuv"}}}`))}, nil
			})
			material, err := broker.LookupRequestAuth(context.Background(), QualifiedPurpose{Consumer: ContributionIdentity{PluginID: "happier.plugin.cliproxyapi", LocalID: "gateway"}, Purpose: "fixture-upstream"})
			if err != nil {
				t.Fatalf("complete request material refused: %v", err)
			}
			if material.Facts["projectId"] != "fake-project" || material.Facts["usingApi"] != false || material.Facts["attempt"] != float64(1) {
				t.Fatal("request-local scalar facts were lost at the process boundary")
			}
			capture := &captureRoundTripper{}
			entry := testLeaseAuthEntry("codex", ProviderCodex, "openai-upstream")
			provider, err := newLeaseRoundTripperProvider([]AuthEntry{entry}, &sequenceBroker{leases: []RequestAuthHeaders{material}}, capture)
			if err != nil {
				t.Fatal(err)
			}
			transport := provider.RoundTripperFor(&coreauth.Auth{ID: entry.ID, Provider: string(entry.Provider)})
			request, _ := http.NewRequest(http.MethodPost, "https://upstream.invalid/v1/responses", nil)
			request.Header.Set("Authorization", "Bearer stale-sentinel")
			if _, err := transport.RoundTrip(request); err != nil {
				t.Fatal(err)
			}
			actual := capture.requests()[0].Header
			if material.Headers["x-goog-api-key"] != "" {
				if actual.Get("x-goog-api-key") != "fake-key" || actual.Get("Authorization") != "" {
					t.Fatal("key-only material gained a Bearer credential")
				}
			} else if actual.Get("Authorization") != material.Headers["authorization"] {
				t.Fatal("request-auth material was rewritten or gained a credential")
			}
		})
	}
}

func TestHTTPBrokerRejectsStructuredExecutorFacts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "capability.json")
	writeCapabilityV2(t, path, testCapability(25), 32123)
	broker, err := NewHTTPBroker(HTTPBrokerConfig{CapabilityPath: path})
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []any{nil, []string{"nested"}, map[string]string{"nested": "value"}} {
		material := validLease("fake-key", nil)
		material.Facts["invalid"] = value
		broker.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			return brokerSuccessEnvelope(material)
		})
		if _, err := broker.LookupRequestAuth(context.Background(), testPurpose("openai-upstream")); err == nil {
			t.Fatal("structured fact crossed the request-auth process boundary")
		}
	}
}

func TestRequestAuthTransportChecksTheDeclaredOriginListOnEveryRequest(t *testing.T) {
	for _, test := range []struct {
		name, url, hostOverride string
		allowed, emptyAllowlist bool
	}{
		{name: "HTTP scheme", url: "http://first.invalid"},
		{name: "wrong port", url: "https://second.invalid:9443"},
		{name: "userinfo", url: "https://user@first.invalid"},
		{name: "look-alike host", url: "https://first.invalid.example"},
		{name: "different HTTP authority", url: "https://first.invalid", hostOverride: "second.invalid:8443"},
		{name: "empty allowlist", url: "https://first.invalid", emptyAllowlist: true},
		{name: "declared origin", url: "https://first.invalid", allowed: true},
		{name: "case variant with declared port", url: "https://SECOND.invalid:8443", allowed: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			entry := testLeaseAuthEntry("codex", ProviderCodex, "openai-upstream")
			entry.AllowedHTTPSOrigins = nil
			if !test.emptyAllowlist {
				entry.AllowedHTTPSOrigins = []string{"https://first.invalid", "https://second.invalid:8443"}
			}
			broker := &sequenceBroker{leases: []RequestAuthHeaders{validLease("fixture", nil)}}
			capture := &captureRoundTripper{}
			provider, err := newLeaseRoundTripperProvider([]AuthEntry{entry}, broker, capture)
			if err != nil {
				t.Fatal(err)
			}
			transport := provider.RoundTripperFor(&coreauth.Auth{ID: entry.ID, Provider: string(entry.Provider)})
			request, err := http.NewRequest(http.MethodPost, test.url+"/inference", nil)
			if err != nil {
				t.Fatal(err)
			}
			if test.hostOverride != "" {
				request.Host = test.hostOverride
			}
			response, err := transport.RoundTrip(request)
			if response != nil {
				defer response.Body.Close()
			}
			lookups, upstream := len(broker.purposes()), len(capture.requests())
			if !test.allowed {
				if err == nil || lookups != 0 || upstream != 0 {
					t.Fatalf("expected refusal before broker lookup or upstream request, got error %v, %d lookups, %d requests", err, lookups, upstream)
				}
				return
			}
			if err != nil || response == nil || response.StatusCode != http.StatusOK || lookups != 1 || upstream != 1 {
				t.Fatalf("expected allowed request to borrow once and reach upstream, got error %v, %d lookups, %d requests", err, lookups, upstream)
			}
		})
	}
}
