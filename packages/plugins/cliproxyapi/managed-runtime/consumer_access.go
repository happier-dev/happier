package managedruntime

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	cliproxyexecutor "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/executor"
)

const ConsumerAccessSettlementPath = "/_happier/consumer-access/settle"

// Consumer access is a private projection of the host's existing admitted
// request-auth subjects, not credential material or a second subject selector.
type consumerAccess struct {
	Token          string               `json:"token"`
	CapabilityPath string               `json:"capabilityPath"`
	Purposes       []QualifiedPurpose   `json:"purposes"`
	ModelCatalogs  []sourceModelCatalog `json:"modelCatalogs,omitempty"`
	AuthFacts      []sourceAuthFacts    `json:"authFacts,omitempty"`
}

type sourceAuthFacts struct {
	Purpose QualifiedPurpose `json:"purpose"`
	Facts   map[string]any   `json:"facts"`
}

func (a consumerAccess) authFacts(purpose QualifiedPurpose) (map[string]any, bool) {
	for _, source := range a.AuthFacts {
		if source.Purpose == purpose {
			return source.Facts, true
		}
	}
	return nil, false
}

type consumerAccessDocument struct {
	V         int              `json:"v"`
	Consumers []consumerAccess `json:"consumers"`
}

type consumerRequestScope struct {
	path   string
	access consumerAccess
}

type consumerRequestScopeKey struct{}

func validConsumerToken(token string) bool {
	decoded, err := base64.RawURLEncoding.DecodeString(token)
	return err == nil && len(decoded) == 32 && base64.RawURLEncoding.EncodeToString(decoded) == token
}

func decodeConsumerAccess(data []byte) ([]consumerAccess, error) {
	var document consumerAccessDocument
	if err := decodeStrictJSON(data, &document); err != nil || document.V != 1 || document.Consumers == nil {
		return nil, fmt.Errorf("consumer access document is invalid")
	}
	seen := make(map[string]struct{}, len(document.Consumers))
	for _, consumer := range document.Consumers {
		if !validConsumerToken(consumer.Token) || !filepath.IsAbs(consumer.CapabilityPath) ||
			consumer.CapabilityPath != filepath.Clean(consumer.CapabilityPath) || strings.ContainsRune(consumer.CapabilityPath, '\x00') || len(consumer.Purposes) == 0 {
			return nil, fmt.Errorf("consumer access document is invalid")
		}
		if _, exists := seen[consumer.Token]; exists {
			return nil, fmt.Errorf("consumer access document is invalid")
		}
		seen[consumer.Token] = struct{}{}
		purposes := make(map[QualifiedPurpose]struct{}, len(consumer.Purposes))
		for _, purpose := range consumer.Purposes {
			if purpose.validate() != nil {
				return nil, fmt.Errorf("consumer access document is invalid")
			}
			if _, exists := purposes[purpose]; exists {
				return nil, fmt.Errorf("consumer access document is invalid")
			}
			purposes[purpose] = struct{}{}
		}
		if err := consumer.validateModelCatalogs(); err != nil {
			return nil, err
		}
		factsSeen := make(map[QualifiedPurpose]struct{}, len(consumer.AuthFacts))
		for _, source := range consumer.AuthFacts {
			if !consumer.admits(source.Purpose) || validateRequestAuthFacts(source.Facts) != nil {
				return nil, fmt.Errorf("consumer auth facts are invalid")
			}
			if _, duplicate := factsSeen[source.Purpose]; duplicate {
				return nil, fmt.Errorf("consumer auth facts purpose is duplicated")
			}
			factsSeen[source.Purpose] = struct{}{}
		}
	}
	return document.Consumers, nil
}

func findConsumer(consumers []consumerAccess, token string) (consumerAccess, bool) {
	for _, consumer := range consumers {
		if subtle.ConstantTimeCompare([]byte(token), []byte(consumer.Token)) == 1 {
			return consumer, true
		}
	}
	return consumerAccess{}, false
}

func (a consumerAccess) admits(purpose QualifiedPurpose) bool {
	for _, admitted := range a.Purposes {
		if admitted == purpose {
			return true
		}
	}
	return false
}

func requestConsumerScope(ctx context.Context) (consumerRequestScope, bool) {
	if scope, ok := ctx.Value(consumerRequestScopeKey{}).(consumerRequestScope); ok {
		return scope, true
	}
	// Pinned SDK v8.0.61 creates its execution context separately and carries
	// the original request in this documented-by-source gin context slot.
	if c, ok := ctx.Value("gin").(*gin.Context); ok && c != nil && c.Request != nil {
		scope, ok := c.Request.Context().Value(consumerRequestScopeKey{}).(consumerRequestScope)
		return scope, ok
	}
	return consumerRequestScope{}, false
}

type consumerInflightRequest struct {
	cancel    context.CancelFunc
	done      chan struct{}
	openEnded bool
}

type consumerAccessOwner struct {
	path           string
	physicalBearer string
	entries        []AuthEntry
	mu             sync.Mutex
	inflight       map[string]map[*consumerInflightRequest]struct{}
	models         *consumerModelRegistrations
	// Protected by mu, which also orders admission with settlement.
	accessSnapshot privateFileSnapshot
	consumerAccess []consumerAccess
}

func newConsumerAccessOwner(config Config, manager *coreauth.Manager) *consumerAccessOwner {
	return &consumerAccessOwner{path: config.ConsumerAccessPath, physicalBearer: config.DownstreamBearer, entries: config.AuthEntries,
		models:   &consumerModelRegistrations{entries: config.AuthEntries, manager: manager, registered: make(map[string]consumerModelRegistration)},
		inflight: make(map[string]map[*consumerInflightRequest]struct{})}
}

// The host publishes its census by atomic replacement. Inspect the live path
// on every admission or settlement so replacement withdraws the old authority.
func (o *consumerAccessOwner) readConsumerAccess() ([]consumerAccess, error) {
	snapshot, err := inspectPrivateFile(o.path)
	if err == nil && o.accessSnapshot.path != nil &&
		os.SameFile(snapshot.parent, o.accessSnapshot.parent) &&
		os.SameFile(snapshot.path, o.accessSnapshot.path) &&
		snapshot.path.ModTime().Equal(o.accessSnapshot.path.ModTime()) &&
		snapshot.path.Size() == o.accessSnapshot.path.Size() {
		return o.consumerAccess, nil
	}

	o.accessSnapshot = privateFileSnapshot{}
	o.consumerAccess = nil
	if err != nil {
		return nil, err
	}
	data, err := readInspectedPrivateFile(o.path, snapshot, 0)
	if err != nil {
		return nil, err
	}
	consumers, err := decodeConsumerAccess(data)
	if err != nil {
		return nil, err
	}
	o.accessSnapshot = snapshot
	o.consumerAccess = consumers
	return consumers, nil
}

func exactBearer(request *http.Request) (string, bool) {
	if request == nil || hasAlternateDownstreamCredentialSource(request) {
		return "", false
	}
	values := request.Header.Values("Authorization")
	if len(values) != 1 || !strings.HasPrefix(values[0], "Bearer ") {
		return "", false
	}
	token := strings.TrimPrefix(values[0], "Bearer ")
	return token, token != "" && !strings.ContainsAny(token, " \t\r\n")
}

func (o *consumerAccessOwner) middleware() gin.HandlerFunc {
	health := StrictDownstreamBearerMiddleware(o.physicalBearer)
	return func(c *gin.Context) {
		if c.Request.URL.Path == "/healthz" {
			health(c)
			return
		}
		if c.Request.URL.Path == ConsumerAccessSettlementPath {
			o.settle(c)
			return
		}
		token, ok := exactBearer(c.Request)
		if !ok {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		// Admission and settlement share this lock so a request cannot enroll
		// after a released consumer has been observed fully settled.
		o.mu.Lock()
		consumers, err := o.readConsumerAccess()
		if err != nil {
			o.mu.Unlock()
			c.AbortWithStatus(http.StatusServiceUnavailable)
			return
		}
		access, admitted := findConsumer(consumers, token)
		if !admitted {
			o.mu.Unlock()
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		if err := o.models.install(access); err != nil {
			o.mu.Unlock()
			c.AbortWithStatus(http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithCancel(c.Request.Context())
		active := &consumerInflightRequest{cancel: cancel, done: make(chan struct{}),
			openEnded: c.Request.Method == http.MethodGet && websocket.IsWebSocketUpgrade(c.Request)}
		if o.inflight[token] == nil {
			o.inflight[token] = make(map[*consumerInflightRequest]struct{})
		}
		o.inflight[token][active] = struct{}{}
		o.mu.Unlock()
		defer func() {
			cancel()
			o.mu.Lock()
			delete(o.inflight[token], active)
			if len(o.inflight[token]) == 0 {
				delete(o.inflight, token)
			}
			close(active.done)
			o.mu.Unlock()
		}()
		ctx = context.WithValue(ctx, consumerRequestScopeKey{}, consumerRequestScope{path: o.path, access: access})
		c.Request = c.Request.WithContext(ctx)
		if c.Request.Method == http.MethodGet && c.Request.URL.Path == "/v1/models" {
			c.AbortWithStatusJSON(http.StatusOK, gin.H{"object": "list", "data": consumerModelList(access, o.entries)})
			return
		}
		// The SDK's static API-key parser remains intact. Only authenticated
		// requests reach it, using the physical key internally; the consumer's
		// authority stays attached to the exact original request context.
		c.Request.Header = c.Request.Header.Clone()
		c.Request.Header.Set("Authorization", "Bearer "+o.physicalBearer)
		c.Next()
	}
}

func (o *consumerAccessOwner) settle(c *gin.Context) {
	token, ok := exactBearer(c.Request)
	if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(o.physicalBearer)) != 1 {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	var input struct {
		Token string `json:"token"`
	}
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || !validConsumerToken(input.Token) || decoder.Decode(&struct{}{}) != io.EOF {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	o.mu.Lock()
	consumers, err := o.readConsumerAccess()
	if err != nil {
		o.mu.Unlock()
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	if _, retained := findConsumer(consumers, input.Token); retained {
		o.mu.Unlock()
		c.AbortWithStatus(http.StatusConflict)
		return
	}
	pending := make([]*consumerInflightRequest, 0, len(o.inflight[input.Token]))
	for active := range o.inflight[input.Token] {
		pending = append(pending, active)
		// Generated SSE is finite admitted work. Only an open-ended
		// interactive connection closes when the consumer is withdrawn.
		if active.openEnded {
			active.cancel()
		}
	}
	o.mu.Unlock()
	for _, active := range pending {
		select {
		case <-active.done:
		case <-c.Request.Context().Done():
			c.Abort()
			return
		}
	}
	o.mu.Lock()
	o.models.release(input.Token)
	o.mu.Unlock()
	c.AbortWithStatusJSON(http.StatusOK, gin.H{"ok": true})
}

// This is admission filtering over SDK candidates, not pool or credential
// selection. The pinned SDK retains its real single-entry-per-family selector.
type consumerAdmissionSelector struct {
	entries  map[string]AuthEntry
	delegate coreauth.Selector
}

func (s *consumerAdmissionSelector) Pick(ctx context.Context, provider, model string, opts cliproxyexecutor.Options, auths []*coreauth.Auth) (*coreauth.Auth, error) {
	scope, ok := requestConsumerScope(ctx)
	if !ok {
		return nil, fmt.Errorf("consumer access is required")
	}
	access := scope.access
	admitted := make([]*coreauth.Auth, 0, len(auths))
	for _, auth := range auths {
		if auth == nil {
			continue
		}
		entry, ok := managedEntryForAuth(s.entries, auth)
		if ok && entry.Provider == Provider(auth.Provider) && consumerAdmitsAuth(access, entry, auth) {
			admitted = append(admitted, auth)
		}
	}
	return s.delegate.Pick(ctx, provider, model, opts, admitted)
}
