package managedruntime

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	sdkapi "github.com/router-for-me/CLIProxyAPI/v8/sdk/api"
	cliproxy "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	sdkconfig "github.com/router-for-me/CLIProxyAPI/v8/sdk/config"
	sdktranslator "github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
)

type CatalogModel struct {
	ID                         string   `json:"id"`
	Provider                   Provider `json:"provider"`
	DisplayName                string   `json:"displayName,omitempty"`
	AccountEntitlementVerified bool     `json:"accountEntitlementVerified"`
	Source                     string   `json:"source"`
}

type Gateway struct {
	config      Config
	service     *cliproxy.Service
	coreManager *coreauth.Manager
	consumers   *consumerAccessOwner
	runMu       sync.Mutex
	running     bool
}

func NewGateway(
	config Config,
	runtimeIdentity RuntimeIdentity,
	broker RequestAuthBroker,
	upstream http.RoundTripper,
) (*Gateway, error) {
	return newGateway(config, runtimeIdentity, broker, upstream, nil)
}

func newGatewayForConformance(
	config Config,
	runtimeIdentity RuntimeIdentity,
	broker RequestAuthBroker,
	upstream http.RoundTripper,
	mutateAuth func(*coreauth.Auth),
) (*Gateway, error) {
	return newGateway(config, runtimeIdentity, broker, upstream, mutateAuth)
}

func newGateway(
	config Config,
	runtimeIdentity RuntimeIdentity,
	broker RequestAuthBroker,
	upstream http.RoundTripper,
	mutateAuth func(*coreauth.Auth),
) (*Gateway, error) {
	if err := config.Validate(); err != nil {
		return nil, err
	}
	routes, err := servingRoutesForProtocols(
		config.Protocols,
		config.ModelListEnabled,
	)
	if err != nil {
		return nil, err
	}
	if config.ConsumerAccessPath != "" {
		routes[Route{Method: http.MethodPost, Path: ConsumerAccessSettlementPath}] = struct{}{}
	}
	leaseProvider, err := newLeaseRoundTripperProvider(config.AuthEntries, broker, upstream)
	if err != nil {
		return nil, err
	}
	leaseProvider.consumerAccessRequired = config.ConsumerAccessPath != ""

	var selector coreauth.Selector = &coreauth.RoundRobinSelector{}
	if config.ConsumerAccessPath != "" {
		entries := make(map[string]AuthEntry, len(config.AuthEntries))
		for _, entry := range config.AuthEntries {
			entries[entry.ID] = entry
		}
		selector = &consumerAdmissionSelector{entries: entries, delegate: selector}
	}
	manager := coreauth.NewManager(nil, selector, nil)
	manager.SetCooldownStateStore(nil)
	manager.SetRetryConfig(0, 0, 1)
	for _, entry := range config.AuthEntries {
		auth := managedRuntimeAuth(entry)
		if mutateAuth != nil {
			mutateAuth(auth)
		}
		if _, errRegister := manager.Register(coreauth.WithSkipPersist(context.Background()), auth); errRegister != nil {
			return nil, fmt.Errorf("register managed auth entry %q: %w", entry.ID, errRegister)
		}
	}

	upstreamConfig := managedSDKConfig(config)
	downstreamAuth := StrictDownstreamBearerMiddleware(config.DownstreamBearer)
	var consumers *consumerAccessOwner
	if config.ConsumerAccessPath != "" {
		consumers = newConsumerAccessOwner(config, manager)
		downstreamAuth = consumers.middleware()
	}
	var modelsRegisteredLatch atomic.Bool
	middleware := []gin.HandlerFunc{
		StrictServingMiddleware(routes),
		downstreamAuth,
		ManagedHealthIdentityMiddleware(
			managedHealthIdentity(config, runtimeIdentity),
			func() bool {
				if modelsRegisteredLatch.Load() {
					return true
				}
				if managedUpstreamsReady(config, manager) {
					modelsRegisteredLatch.Store(true)
					return true
				}
				return false
			},
		),
	}
	middleware = append(middleware, managedWireMiddleware(config.RuntimeDir, config.WireProjection))
	service, err := cliproxy.NewBuilder().
		WithConfig(upstreamConfig).
		WithHooks(cliproxy.Hooks{OnBeforeStart: func(*sdkconfig.Config) {
			// SDK startup has started auto-refresh. Managed entries are sentinels
			// and the broker owns credential refresh for every request lease.
			manager.StopAutoRefresh()
			// The SDK installs its empty dynamic-plugin host during startup. The
			// managed service owns codecs and has no dynamic plugins/config watcher.
			sdktranslator.SetPluginHooks(mcpNamespaceTranslation{})
		}}).
		WithConfigPath(filepath.Join(config.RuntimeDir, "managed-config-not-persisted.yaml")).
		WithCoreAuthManager(manager).
		WithTokenClientProvider(emptyTokenClientProvider{}).
		WithAPIKeyClientProvider(emptyAPIKeyClientProvider{}).
		WithWatcherFactory(func(string, string, func(*sdkconfig.Config)) (*cliproxy.WatcherWrapper, error) {
			return &cliproxy.WatcherWrapper{}, nil
		}).
		WithServerOptions(sdkapi.WithMiddleware(middleware...)).
		Build()
	if err != nil {
		return nil, fmt.Errorf("build pinned CLIProxyAPI service: %w", err)
	}

	// Builder.Build installs its default provider unconditionally. The Happier
	// provider must therefore be installed after Build so it is the final
	// effective transport used after executor request shaping.
	manager.SetRoundTripperProvider(leaseProvider)
	manager.SetCooldownStateStore(nil)
	manager.SetRetryConfig(0, 0, 1)

	return &Gateway{
		config:      config,
		service:     service,
		coreManager: manager,
		consumers:   consumers,
	}, nil
}

func managedUpstreamsReady(config Config, manager *coreauth.Manager) bool {
	for _, entry := range config.AuthEntries {
		family, _ := managedFamilyForProvider(entry.Provider)
		if family.ObservedCatalog {
			// The executor is ready before any consumer arrives. The source's
			// admitted observation supplies its model IDs at consumer admission.
			if _, ready := manager.Executor(string(entry.Provider)); !ready {
				return false
			}
			continue
		}
		models := cliproxy.GlobalModelRegistry().GetAvailableModelsByProvider(string(entry.Provider))
		if config.ConsumerAccessPath != "" && family.StaticCatalog {
			models = managedCompatibilityModels(entry)
		}
		if len(models) == 0 {
			return false
		}
	}
	return true
}

func (g *Gateway) Run(ctx context.Context) error {
	if g == nil || g.service == nil {
		return fmt.Errorf("managed gateway is not initialized")
	}
	g.runMu.Lock()
	if g.running {
		g.runMu.Unlock()
		return fmt.Errorf("managed gateway is already running")
	}
	g.running = true
	g.runMu.Unlock()
	defer func() {
		if g.consumers != nil {
			g.consumers.mu.Lock()
			g.consumers.models.close()
			g.consumers.mu.Unlock()
		}
		for _, entry := range g.config.AuthEntries {
			cliproxy.GlobalModelRegistry().UnregisterClient(entry.ID)
		}
		g.runMu.Lock()
		g.running = false
		g.runMu.Unlock()
	}()
	return g.service.Run(ctx)
}

func (g *Gateway) Catalog() []CatalogModel {
	if g == nil {
		return nil
	}
	models := make([]CatalogModel, 0)
	for _, entry := range g.config.AuthEntries {
		for _, model := range managedCompatibilityModels(entry) {
			if model == nil || model.ID == "" {
				continue
			}
			models = append(models, CatalogModel{
				ID:                         model.ID,
				Provider:                   entry.Provider,
				DisplayName:                model.DisplayName,
				AccountEntitlementVerified: false,
				Source:                     "cliproxyapi-sdk-static-compatibility",
			})
		}
	}
	sort.Slice(models, func(i, j int) bool {
		if models[i].Provider != models[j].Provider {
			return models[i].Provider < models[j].Provider
		}
		return models[i].ID < models[j].ID
	})
	return models
}

func managedSDKConfig(config Config) *sdkconfig.Config {
	cfg := &sdkconfig.Config{
		SDKConfig: sdkconfig.SDKConfig{
			APIKeys: config.DownstreamBearerValues(),
		},
		Host:                          config.Host,
		Port:                          config.Port,
		AuthDir:                       filepath.Join(config.RuntimeDir, "auth"),
		CommercialMode:                true,
		DisableCooling:                true,
		SaveCooldownStatus:            false,
		TransientErrorCooldownSeconds: -1,
		AuthAutoRefreshWorkers:        1,
		RequestRetry:                  0,
		MaxRetryCredentials:           1,
		MaxRetryInterval:              0,
		WebsocketAuth:                 true,
		DisableClaudeCloakMode:        true,
		RemoteManagement: sdkconfig.RemoteManagement{
			SecretKey:              "",
			AllowRemote:            false,
			DisableControlPanel:    true,
			DisableAutoUpdatePanel: true,
		},
	}
	// The daemon owns persistent identity and credentials; the SDK is an in-memory executor.
	cfg.KVStore.Disabled = true
	cfg.Routing.Strategy = "round-robin"
	cfg.Routing.SessionAffinity = false
	cfg.Codex.DisableCodexCloaking = true
	return cfg
}

func (c Config) DownstreamBearerValues() []string {
	return []string{c.DownstreamBearer}
}

func managedRuntimeAuth(entry AuthEntry) *coreauth.Auth {
	attributes := map[string]string{
		coreauth.AttributeAuthKind:      coreauth.AuthKindOAuth,
		coreauth.AttributeRuntimeOnly:   "true",
		coreauth.AttributeSourceBackend: coreauth.AuthSourceMemory,
	}
	family, _ := managedFamilyForProvider(entry.Provider)
	for key, value := range family.SeedAttributes {
		attributes[key] = value
	}
	metadata := map[string]any{
		// A rejected lease must not poison the unrelated registration sentinel.
		// The broker owns refresh and the next request borrows the current lease.
		"request_scoped_errors": []any{map[string]any{
			"status": http.StatusUnauthorized, "match-regexr": []string{"(?s).*"},
			"action": coreauth.RequestScopedActionStop,
		}},
	}
	for key, value := range family.SeedMetadata {
		metadata[key] = value
	}
	for fact, name := range family.FactAttributes {
		if value, exists := entry.Facts[fact]; exists {
			attributes[name] = fmt.Sprint(value)
		}
	}
	for fact, name := range family.FactMetadata {
		if value, exists := entry.Facts[fact]; exists {
			metadata[name] = value
		}
	}
	return &coreauth.Auth{
		ID:         entry.ID,
		Provider:   string(entry.Provider),
		Status:     coreauth.StatusActive,
		Attributes: attributes,
		Metadata:   metadata,
		Runtime:    neverRefreshRuntime{},
	}
}

type neverRefreshRuntime struct{}

func (neverRefreshRuntime) ShouldRefresh(time.Time, *coreauth.Auth) bool {
	return false
}

type emptyTokenClientProvider struct{}

func (emptyTokenClientProvider) Load(context.Context, *sdkconfig.Config) (*cliproxy.TokenClientResult, error) {
	return &cliproxy.TokenClientResult{}, nil
}

type emptyAPIKeyClientProvider struct{}

func (emptyAPIKeyClientProvider) Load(context.Context, *sdkconfig.Config) (*cliproxy.APIKeyClientResult, error) {
	return &cliproxy.APIKeyClientResult{}, nil
}
