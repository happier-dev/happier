package managedruntime

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
)

// Muse accepts discovered functions in the top-level tools catalog. The SDK's
// Responses translation can also carry them in additional_tools history items.
func normalizeMetaResponsesInput(request *http.Request) {
	if request.GetBody == nil {
		return
	}
	body, err := request.GetBody()
	if err != nil {
		return
	}
	defer body.Close()
	var payload wireObject
	if json.NewDecoder(body).Decode(&payload) != nil {
		return
	}
	var input []json.RawMessage
	if json.Unmarshal(payload["input"], &input) != nil {
		return
	}

	var discovered []json.RawMessage
	changed := false
	items := input[:0]
	for _, raw := range input {
		var tag struct{ Type string }
		_ = json.Unmarshal(raw, &tag)
		switch tag.Type {
		case "additional_tools":
			var item struct{ Tools []json.RawMessage }
			_ = json.Unmarshal(raw, &item)
			discovered = append(discovered, item.Tools...)
			changed = true
			continue
		case "reasoning":
			var item wireObject
			if json.Unmarshal(raw, &item) == nil && string(item["content"]) == "null" {
				delete(item, "content")
				raw = encodeWire(item)
				changed = true
			}
		}
		items = append(items, raw)
	}
	if !changed {
		return
	}
	if len(discovered) != 0 {
		var tools []json.RawMessage
		if declared := payload["tools"]; declared != nil && json.Unmarshal(declared, &tools) != nil {
			return
		}
		payload["tools"] = encodeWire(mergeMetaDiscoveredTools(tools, discovered))
	}
	payload["input"] = encodeWire(items)
	encoded := encodeWire(payload)
	_ = request.Body.Close()
	request.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(encoded)), nil
	}
	request.Body, _ = request.GetBody()
	request.ContentLength = int64(len(encoded))
}

func mergeMetaDiscoveredTools(declared, discovered []json.RawMessage) []json.RawMessage {
	type toolKey struct{ kind, name string }
	promoted := make(map[toolKey]json.RawMessage)
	order := make([]toolKey, 0, len(discovered))
	for _, raw := range discovered {
		var tool wireObject
		if json.Unmarshal(raw, &tool) != nil {
			continue
		}
		key := toolKey{textField(tool, "type"), textField(tool, "name")}
		if key.kind == "" || key.name == "" || promoted[key] != nil {
			continue
		}
		delete(tool, "defer_loading")
		promoted[key] = encodeWire(tool)
		order = append(order, key)
	}

	// Prefer an eager top-level definition. A deferred declaration can be
	// a placeholder, so the complete discovery replaces it.
	eager := make(map[toolKey]bool)
	for _, raw := range declared {
		var tool wireObject
		_ = json.Unmarshal(raw, &tool)
		key := toolKey{textField(tool, "type"), textField(tool, "name")}
		if promoted[key] != nil && !eager[key] && string(tool["defer_loading"]) != "true" {
			promoted[key] = raw
			eager[key] = true
		}
	}

	tools := declared[:0]
	for _, raw := range declared {
		var tool wireObject
		_ = json.Unmarshal(raw, &tool)
		key := toolKey{textField(tool, "type"), textField(tool, "name")}
		if replacement, found := promoted[key]; found {
			if replacement == nil {
				continue
			}
			raw = replacement
			promoted[key] = nil
		}
		tools = append(tools, raw)
	}
	for _, key := range order {
		if tool := promoted[key]; tool != nil {
			tools = append(tools, tool)
		}
	}
	return tools
}
