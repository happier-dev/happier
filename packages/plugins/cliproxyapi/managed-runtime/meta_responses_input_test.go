package managedruntime

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestManagedMetaAcceptsToolSearchAndReasoningReplay(t *testing.T) {
	// Minimized Claude Code 2.1.358 request after the native ToolSearch
	// returned a tool reference. The SDK generates the Responses history.
	const toolSearchReplay = `{
    "model":"muse-spark-1.3","max_tokens":64,"stream":true,
    "messages":[
      {"role":"user","content":"Find the fixture tool"},
      {"role":"assistant","content":[{"type":"tool_use","id":"call_fixture_ToolSearch","name":"ToolSearch","input":{"query":"select:mcp__fixture__read_fixture"}}]},
      {"role":"user","content":[{"type":"tool_result","tool_use_id":"call_fixture_ToolSearch","content":[{"type":"tool_reference","tool_name":"mcp__fixture__read_fixture"}]}]}
    ],
    "tools":[{"name":"mcp__fixture__read_fixture","description":"Read synthetic fixture","input_schema":{"type":"object","properties":{}},"defer_loading":true}]
  }`
	const reasoningReplay = `{
    "model":"muse-spark-1.3","stream":true,
    "input":[
      {"type":"message","role":"user","content":"Use the tool"},
      {"type":"reasoning","id":"rs_fixture","summary":[],"content":null},
      {"type":"function_call","call_id":"call_1","name":"fixture_tool","arguments":"{}"},
      {"type":"function_call_output","call_id":"call_1","output":"fixture-result"},
      {"type":"reasoning","id":"rs_keep","summary":[],"content":[]},
      {"type":"message","role":"assistant","content":[{"type":"output_text","text":"Done"}]},
      {"type":"additional_tools","tools":[
        {"type":"function","name":"fixture_tool","defer_loading":true,"parameters":{"type":"object","properties":{"value":{"type":"integer"}}}},
        {"type":"function","name":"fixture_tool","defer_loading":true,"parameters":{"type":"object","properties":{"value":{"type":"integer"}}}}
      ]}
    ],
    "tools":[
      {"type":"function","name":"fixture_tool","defer_loading":true,"parameters":{"type":"object","properties":{}}},
      {"type":"function","name":"other_tool","parameters":{"type":"object","properties":{}}}
    ]
  }`
	for _, tc := range []struct {
		name                              string
		protocol                          int
		request, function, callID, result string
	}{
		{"Claude ToolSearch", 0, toolSearchReplay, "mcp__fixture__read_fixture", "call_fixture_ToolSearch", `[{"type":"tool_reference","tool_name":"mcp__fixture__read_fixture"}]`},
		{"Responses reasoning and tool replay", 1, reasoningReplay, "fixture_tool", "call_1", "fixture-result"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			vendor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Input []wireObject
					Tools []wireObject
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					http.Error(w, "invalid body", http.StatusBadRequest)
					return
				}
				foundOutput := false
				var reasoningContent []string
				for index, item := range request.Input {
					switch textField(item, "type") {
					case "message", "function_call":
					case "function_call_output":
						foundOutput = foundOutput || (textField(item, "call_id") == tc.callID && textField(item, "output") == tc.result)
					case "reasoning":
						if string(item["content"]) == "null" {
							http.Error(w, fmt.Sprintf("input[%d] reasoning.content must be an array when present", index), http.StatusBadRequest)
							return
						}
						reasoningContent = append(reasoningContent, string(item["content"]))
					default:
						http.Error(w, fmt.Sprintf("input[%d] did not match any supported type: %s", index, textField(item, "type")), http.StatusBadRequest)
						return
					}
				}
				if !foundOutput {
					t.Error("tool output was lost")
				}
				if tc.protocol == 1 && (len(reasoningContent) != 2 || reasoningContent[0] != "" ||
					reasoningContent[1] != "[]") {
					t.Errorf("reasoning replay lost an item or non-null content: %q", reasoningContent)
				}
				foundTools := 0
				otherTool := false
				for _, tool := range request.Tools {
					name := textField(tool, "name")
					otherTool = otherTool || name == "other_tool"
					if name != tc.function {
						continue
					}
					foundTools++
					if textField(tool, "type") != "function" || string(tool["defer_loading"]) == "true" || !strings.Contains(string(tool["parameters"]), `"type":"object"`) {
						t.Errorf("expected a callable flat tool definition, received %s", encodeWire(tool))
					}
					if tc.protocol == 1 && !strings.Contains(string(tool["parameters"]), `"type":"integer"`) {
						t.Error("the discovered schema did not replace the deferred declaration")
					}
				}
				if foundTools != 1 {
					t.Errorf("callable tool count = %d, want 1", foundTools)
				}
				if tc.protocol == 1 && !otherTool {
					t.Error("unrelated tool was lost")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				stream := strings.ReplaceAll(crossProtocolToolStream(false), "fixture_tool", tc.function)
				_, _ = fmt.Fprint(w, strings.ReplaceAll(stream, `\"value\":\"ok\"`, `\"value\":12.0`))
			}))
			defer vendor.Close()
			vendorURL, err := url.Parse(vendor.URL)
			if err != nil {
				t.Fatal(err)
			}
			upstream := wireTransport(func(r *http.Request) (*http.Response, error) {
				redirected := r.Clone(r.Context())
				redirected.URL.Scheme, redirected.URL.Host = vendorURL.Scheme, vendorURL.Host
				return vendor.Client().Transport.RoundTrip(redirected)
			})
			protocol := metaProtocolCases()[tc.protocol]
			cfg := crossProtocolConfig(t, protocol)
			broker := &sequenceBroker{leases: []RequestAuthHeaders{validLease("meta-fixture-key", nil)}}
			gateway, err := NewGateway(cfg, testRuntimeIdentity(), broker, upstream)
			if err != nil {
				t.Fatal(err)
			}
			cancel, result := runGateway(t, gateway)
			defer stopGateway(t, cancel, result)
			_ = awaitManagedHealthIdentity(t, cfg)
			response := postJSON(t, cfg, protocol.path, tc.request)
			defer response.Body.Close()
			body := readResponse(t, response)
			if response.StatusCode != http.StatusOK || !strings.Contains(body, tc.function) {
				t.Fatalf("tool replay failed: %d %s", response.StatusCode, body)
			}
			if tc.protocol == 1 && (!strings.Contains(body, `\"value\":12}`) || strings.Contains(body, `\"value\":12.0`)) {
				t.Fatalf("argument did not use the discovered integer schema: %s", body)
			}
		})
	}
}
