/**
 * GENERATED FILE CONTRACT (PS-04)
 *
 * This file is emitted by:
 * - `apps/cli/scripts/build-owned/generateBundledPluginEntries.ts`
 */

import type { AgentDefinition } from '../definitions/agentDefinition.js';

type BundledAgentDefinition = AgentDefinition;

export const BUNDLED_AGENT_NATIVE_HOME_ENVIRONMENT_KEYS: readonly string[] = Object.freeze([
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GEMINI_HOME",
  "HOME",
  "PI_CODING_AGENT_DIR",
  "QWEN_HOME",
  "XDG_DATA_HOME"
]);

export const BUNDLED_AGENT_DEFINITION_IDS: readonly string[] = Object.freeze([
  "antigravity",
  "auggie",
  "claude",
  "codebuddy",
  "codex",
  "copilot",
  "cursor",
  "custom-acp",
  "devin",
  "droid",
  "fx",
  "gemini",
  "grok",
  "kilo",
  "kimi",
  "kiro",
  "muse",
  "ohMyPi",
  "opencode",
  "pi",
  "qwen",
  "coderabbit",
  "deepsec",
  "roborev",
  "clawpatch",
]);

const _BUNDLED_AGENT_DEFINITIONS_BY_ID = ({
  "antigravity": Object.freeze(({
  "acpRegistryIds": [
    "antigravity-acp"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "acp",
            "--login"
          ],
          "kind": "primary",
          "target": "provider_cli"
        }
      ],
      "machineLoginKey": "antigravity-cli",
      "support": "login_terminal"
    },
    "displayName": "Antigravity CLI",
    "executable": {
      "binaryName": "agy",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://antigravity.google/docs/cli-install",
      "githubReleaseRepo": "google-antigravity/antigravity-cli",
      "guideUrl": "https://antigravity.google/docs/cli-install",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://antigravity.google/cli/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://antigravity.google/cli/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "irm https://antigravity.google/cli/install.ps1 | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      },
      "nativeUpdate": {
        "args": [
          "update"
        ],
        "installPaths": [
          ".local/bin/agy",
          "AppData/Local/agy/bin"
        ]
      }
    }
  },
  "core": {
    "accountSlashCommands": [
      "/login",
      "/logout"
    ],
    "backendDefinition": false,
    "cliSubcommand": "antigravity",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "agy",
    "flavorAliases": [
      "agy"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "antigravity",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "promptSlashCommandsRunAnywhere": [
      "add-dir",
      "agents",
      "artifact",
      "browser",
      "btw",
      "changelog",
      "clear",
      "codesearch",
      "compact",
      "config",
      "context",
      "copy",
      "credits",
      "diff",
      "effort",
      "fast",
      "fork",
      "goal",
      "help",
      "hooks",
      "keybindings",
      "learn",
      "login",
      "logout",
      "mcp",
      "model",
      "new",
      "open",
      "permissions",
      "plan",
      "planning",
      "plugin",
      "plugins",
      "projects",
      "quota",
      "record",
      "remote-control",
      "rename",
      "resume",
      "rewind",
      "search",
      "settings",
      "skills",
      "swarm",
      "tasks",
      "teamwork",
      "teamwork-preview",
      "theme",
      "thinking",
      "title",
      "usage",
      "voice"
    ],
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "antigravitySessionId"
    },
    "runtimeInput": {
      "inFlightSteerReplyBoundary": "usage_report",
      "inFlightSteerSupported": true,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      },
      "usageLimitRecovery": {
        "checkNow": "supported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".gemini",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".agent",
            "skills"
          ]
        ],
        "user": [
          [
            ".gemini",
            "config",
            "skills"
          ],
          [
            ".gemini",
            "antigravity-cli",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "enablementCompatibilityBackendIds": [
    "antigravity-localharness",
    "antigravity-terminal"
  ],
  "id": "antigravity",
  "ownedBackendIds": [
    "antigravity"
  ],
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan"
    ],
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes",
  "settingsBackendId": "antigravity"
}) as const),
  "auggie": Object.freeze(({
  "acpRegistryIds": [
    "auggie"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "AUGMENT_SESSION_AUTH"
      ],
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        }
      ],
      "missingCredentialState": "unknown",
      "support": "login_terminal"
    },
    "displayName": "Auggie CLI",
    "executable": {
      "binaryName": "auggie",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://augmentcode.com",
      "managed": {
        "binaryName": "auggie",
        "kind": "managed_package",
        "packageName": "@augmentcode/auggie"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "auggie",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "auggie",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "auggie",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "auggieSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "materialization": "copy",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".augment",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".augment",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "auggie",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "claude": Object.freeze(({
  "acpRegistryIds": [
    "claude-acp"
  ],
  "cli": {
    "auth": {
      "credentialPaths": [
        "~/.claude/.credentials.json",
        "~/.claude/.claude.json"
      ],
      "environmentVariables": [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN"
      ],
      "loginLaunches": [
        {
          "args": [],
          "initialInput": "/login\r",
          "kind": "primary"
        }
      ],
      "machineLoginKey": "claude-code",
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "Claude Code CLI",
    "executable": {
      "acceptsJavaScriptFileOverride": true,
      "binaryName": "claude",
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "known-user-first-runnable"
    },
    "install": {
      "docsUrl": "https://claude.ai",
      "guideUrl": "https://code.claude.com/docs/en/setup",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://claude.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://claude.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "irm https://claude.ai/install.ps1 | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      },
      "nativeUpdate": {
        "args": [
          "update"
        ],
        "installPaths": [
          ".local/share/claude",
          ".local/bin/claude.exe"
        ]
      },
      "npmPackageName": "@anthropic-ai/claude-code",
      "recommendationOrder": 10
    }
  },
  "core": {
    "cliSubcommand": "claude",
    "cloudConnect": {
      "status": "wired",
      "vendorKey": "anthropic"
    },
    "connectedServices": {
      "providerStateSharing": {
        "config": {
          "modes": [
            "linked",
            "copied",
            "isolated"
          ],
          "supported": true
        },
        "state": {
          "modes": [
            "isolated",
            "shared"
          ],
          "sharedStatePrivacyRiskAcknowledgementRequired": true,
          "supported": true
        }
      },
      "supportedServiceIds": [
        "claude-subscription",
        "anthropic"
      ]
    },
    "detectKey": "claude",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "supported"
    },
    "id": "claude",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeContinuityProofField": "claudeTranscriptPath",
      "vendorResumeIdField": "claudeSessionId"
    },
    "runtimeInput": {
      "inFlightSteerReplyBoundary": "final_message",
      "inFlightSteerSupported": true,
      "terminalPromptInjectionSupported": true
    },
    "runtimeKinds": {
      "byKind": {
        "agentSdk": {
          "kind": "agentSdk",
          "overrides": {
            "sessionCapabilities": {
              "compaction": {
                "events": true,
                "idle": {
                  "defaultEnabled": true,
                  "defaultMinContextTokens": 200000,
                  "mode": "host"
                },
                "manual": true
              }
            }
          }
        },
        "unifiedTerminal": {
          "kind": "unifiedTerminal",
          "overrides": {
            "sessionCapabilities": {
              "compaction": {
                "events": true,
                "idle": {
                  "defaultEnabled": true,
                  "defaultMinContextTokens": 200000,
                  "mode": "native",
                  "nativeHonorsMinimum": true
                },
                "manual": true
              },
              "sessionFork": {
                "conversation": "unsupported",
                "fromMessage": "unsupported"
              }
            },
            "tools": {
              "nativeCodeMode": true
            }
          }
        }
      },
      "defaultKind": "agentSdk"
    },
    "sessionCapabilities": {
      "compaction": {
        "events": true,
        "idle": {
          "defaultEnabled": true,
          "defaultMinContextTokens": 200000,
          "mode": "native",
          "nativeHonorsMinimum": true
        },
        "manual": true
      },
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "unsupported"
      },
      "usageLimitRecovery": {
        "checkNow": "unsupported"
      },
      "usageReporting": "supported"
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "supported",
      "nativeDisable": "supported",
      "nativeRoots": {
        "project": [
          [
            ".claude",
            "skills"
          ]
        ],
        "user": [
          [
            ".claude",
            "skills"
          ]
        ]
      },
      "usageEvidence": "reported"
    },
    "structuredOutput": {
      "formats": [
        "json"
      ]
    },
    "tools": {
      "delivery": "native_mcp",
      "mcpToolCallIdMetaKey": "claudecode/toolUseId",
      "mcpToolControl": {
        "approval": "host",
        "off": "hidden"
      },
      "nativeCodeMode": false,
      "noTools": true,
      "support": "supported"
    }
  },
  "id": "claude",
  "modelConfig": {
    "allowedModes": [
      "claude-fable-5-2",
      "claude-fable-5-1",
      "claude-opus-5-6",
      "claude-opus-5-5",
      "claude-opus-5",
      "claude-sonnet-5-6",
      "claude-sonnet-5-5",
      "claude-sonnet-5",
      "claude-fable-5",
      "claude-mythos-5",
      "claude-opus-4-8",
      "claude-opus-4-7",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-5-5",
      "claude-haiku-4-5",
      "claude-opus-4-5",
      "claude-sonnet-4-5"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "dynamicProbeControl": {
      "accountSettingId": "claudeDynamicModelProbeEnabled",
      "environmentVariable": "HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED"
    },
    "nativeCatalogObservation": {
      "connectedServiceId": "claude-subscription",
      "nativeTarget": {
        "credentialSources": [
          {
            "headers": [
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "kind": "environment",
            "variable": "ANTHROPIC_AUTH_TOKEN"
          },
          {
            "headers": [
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "kind": "environment",
            "variable": "ANTHROPIC_OAUTH_TOKEN"
          },
          {
            "headers": [
              {
                "format": "raw",
                "name": "x-api-key"
              }
            ],
            "kind": "environment",
            "variable": "ANTHROPIC_API_KEY"
          },
          {
            "fileId": "settings.json",
            "headers": [
              {
                "format": "raw",
                "name": "x-api-key"
              },
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "jsonPath": [
              "apiKeyHelper"
            ],
            "kind": "jsonCommand",
            "maxCredentialLength": 16384,
            "requiredSettingSource": "user"
          },
          {
            "headers": [
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "kind": "environment",
            "variable": "CLAUDE_CODE_OAUTH_TOKEN"
          },
          {
            "fileId": ".credentials.json",
            "headers": [
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "jsonPath": [
              "jwt"
            ],
            "kind": "jsonFile",
            "pinnedEndpoint": {
              "certificatePinsPath": [
                "gatewayTrust"
              ],
              "expiresAtPath": [
                "expiresAt"
              ],
              "signInPath": [
                "enterpriseGateway"
              ],
              "urlPath": [
                "url"
              ]
            }
          },
          {
            "defaultEndpointOnly": true,
            "fileId": ".credentials.json",
            "headers": [
              {
                "format": "bearer",
                "name": "authorization"
              }
            ],
            "jsonPath": [
              "claudeAiOauth",
              "accessToken"
            ],
            "kind": "jsonFile"
          }
        ],
        "endpointEnvironmentVariable": "ANTHROPIC_BASE_URL"
      },
      "providerLocalId": "anthropic",
      "purpose": "model_upstream"
    },
    "nonAcpApplyScope": "next_prompt",
    "staticModels": [
      {
        "contextWindowTokens": 1000000,
        "id": "claude-fable-5-2",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Fable 5.2",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-fable-5-2"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Claude model for demanding reasoning and long-running agentic work.",
        "id": "claude-fable-5-1",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Fable 5.1",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-fable-5-1"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "id": "claude-opus-5-6",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Opus 5.6",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-5-6"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Opus model for long-running agentic coding and knowledge work.",
        "id": "claude-opus-5-5",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Opus 5.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-5-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Prior Opus model for complex coding and reasoning tasks.",
        "id": "claude-opus-5",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Opus 5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "id": "claude-sonnet-5-6",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Sonnet 5.6",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-sonnet-5-6"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "id": "claude-sonnet-5-5",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Sonnet 5.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-sonnet-5-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Balanced Claude model for coding, agentic work, editing, and analysis.",
        "id": "claude-sonnet-5",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Sonnet 5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-sonnet-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Prior Fable model for demanding coding and reasoning tasks.",
        "id": "claude-fable-5",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Fable 5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-fable-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Limited-availability Claude model for approved Project Glasswing customers.",
        "id": "claude-mythos-5",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Mythos 5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-mythos-5"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Earlier Opus model for complex coding and reasoning tasks.",
        "id": "claude-opus-4-8",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Opus 4.8",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-4-8"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "description": "Prior highest-capability Claude model for hard coding and reasoning tasks.",
        "id": "claude-opus-4-7",
        "modelOptions": [
          {
            "currentValue": "xhigh",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Opus 4.7",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-4-7"
        }
      },
      {
        "contextWindowTokens": 200000,
        "description": "Highest-capability Claude model for the hardest coding and reasoning tasks.",
        "extendedContextModelId": "claude-opus-4-6[1m]",
        "id": "claude-opus-4-6",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          }
        ],
        "name": "Opus 4.6",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-4-6"
        }
      },
      {
        "contextWindowTokens": 200000,
        "description": "Balanced Claude model for everyday coding, editing, and analysis.",
        "extendedContextModelId": "claude-sonnet-4-6[1m]",
        "id": "claude-sonnet-4-6",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          }
        ],
        "name": "Sonnet 4.6",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-sonnet-4-6"
        }
      },
      {
        "contextWindowTokens": 1000000,
        "costTier": "low",
        "description": "Claude Haiku model for lighter tasks and lower-latency replies.",
        "id": "claude-haiku-5-5",
        "modelOptions": [
          {
            "currentValue": "medium",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              },
              {
                "name": "XHigh",
                "value": "xhigh"
              },
              {
                "name": "Max",
                "value": "max"
              }
            ],
            "type": "select"
          },
          {
            "currentValue": "false",
            "description": "Maximum coding effort. Forces XHigh Thinking effort while enabled.",
            "id": "ultracode",
            "name": "Ultracode",
            "overridesWhenOn": {
              "forcedValue": "xhigh",
              "optionIds": [
                "reasoning_effort"
              ]
            },
            "type": "boolean"
          }
        ],
        "name": "Haiku 5.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-haiku-5-5"
        }
      },
      {
        "aliases": [
          "claude-haiku-4-5-20251001"
        ],
        "costTier": "low",
        "description": "Fastest Claude option for lighter tasks and lower-latency replies.",
        "id": "claude-haiku-4-5",
        "name": "Haiku 4.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-haiku-4-5"
        }
      },
      {
        "description": "Prior Opus generation alias for compatibility with existing Claude setups.",
        "id": "claude-opus-4-5",
        "modelOptions": [
          {
            "currentValue": "high",
            "id": "reasoning_effort",
            "name": "Thinking",
            "options": [
              {
                "name": "Low",
                "value": "low"
              },
              {
                "name": "Medium",
                "value": "medium"
              },
              {
                "name": "High",
                "value": "high"
              }
            ],
            "type": "select"
          }
        ],
        "name": "Opus 4.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-opus-4-5"
        }
      },
      {
        "description": "Prior Sonnet generation alias for compatibility with existing Claude setups.",
        "id": "claude-sonnet-4-5",
        "name": "Sonnet 4.5",
        "upstreamRef": {
          "vendor": "anthropic",
          "vendorModelId": "claude-sonnet-4-5"
        }
      }
    ],
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "nativePermissionModes": {
    "acceptEdits": "acceptEdits",
    "auto": "auto",
    "bypassPermissions": "bypassPermissions",
    "default": "default",
    "dontAsk": "dontAsk",
    "plan": "plan",
    "read-only": "plan",
    "safe-yolo": "auto",
    "yolo": "bypassPermissions"
  },
  "nativeUsageAccounting": {
    "replayPublication": "transcriptRecord"
  },
  "releasedOutputTranscriptRecordReader": {
    "nonTranscriptRecordTypes": [
      "file-history-snapshot",
      "change",
      "queue-operation",
      "rate_limit_event",
      "attachment",
      "last-prompt",
      "mode",
      "pr-link",
      "tool_progress",
      "command_lifecycle"
    ]
  },
  "requestCoverage": {
    "equivalentCompletedReasons": [
      "Local permission bridge stopped"
    ],
    "equivalentCompletedStatuses": [
      "canceled"
    ],
    "equivalentSources": [
      "claude_local_permission_bridge"
    ]
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "provider-native",
    "semantics": "agent-modes",
    "source": "provider-native"
  },
  "sessionModesKind": "staticAgentModes"
}) as const),
  "codebuddy": Object.freeze(({
  "acpRegistryIds": [
    "codebuddy-code"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "CODEBUDDY_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [],
          "initialInput": "/login\r",
          "kind": "primary"
        }
      ],
      "missingCredentialState": "unknown",
      "support": "login_terminal"
    },
    "displayName": "CodeBuddy Code CLI",
    "executable": {
      "binaryName": "codebuddy",
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://www.codebuddy.ai/docs/cli/acp",
      "guideUrl": "https://www.codebuddy.ai/docs/cli/quickstart",
      "managed": {
        "binaryName": "codebuddy",
        "kind": "managed_package",
        "packageName": "@tencent-ai/codebuddy-code"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "codebuddy",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "codebuddy",
    "flavorAliases": [
      "codebuddy-code"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "codebuddy",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "media": {
      "acceptsImageInput": "experimental",
      "emitsSessionMedia": "supported",
      "nativeImageGeneration": "unsupported"
    },
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "codebuddySessionId"
    },
    "runtimeInput": {
      "inFlightSteerSupported": false,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".codebuddy",
            "skills"
          ]
        ],
        "user": [
          [
            ".codebuddy",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "codebuddy",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "acpModelSetMethod": "config_option",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan"
    ],
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "codex": Object.freeze(({
  "acpRegistryIds": [
    "codex-acp"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "OPENAI_API_KEY",
        "CODEX_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        },
        {
          "args": [
            "login",
            "--device-auth"
          ],
          "kind": "device_code"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "commandPolicy": {
      "daemonAutostartDefault": "preferLocalTui"
    },
    "displayName": "OpenAI Codex CLI",
    "executable": {
      "binaryName": "codex",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://github.com/openai/codex",
      "guideUrl": null,
      "managed": {
        "archiveEntriesByPlatform": {
          "darwin": [
            {
              "archivePath": "bin/codex",
              "destinationPath": "bin/codex"
            },
            {
              "archivePath": "bin/codex-code-mode-host",
              "destinationPath": "bin/codex-code-mode-host"
            }
          ],
          "linux": [
            {
              "archivePath": "bin/codex",
              "destinationPath": "bin/codex"
            },
            {
              "archivePath": "bin/codex-code-mode-host",
              "destinationPath": "bin/codex-code-mode-host"
            },
            {
              "archivePath": "codex-resources/bwrap",
              "destinationPath": "codex-resources/bwrap"
            }
          ],
          "win32": [
            {
              "archivePath": "bin/codex.exe",
              "destinationPath": "bin/codex.exe"
            },
            {
              "archivePath": "bin/codex-code-mode-host.exe",
              "destinationPath": "bin/codex-code-mode-host.exe"
            },
            {
              "archivePath": "codex-resources/codex-command-runner.exe",
              "destinationPath": "codex-resources/codex-command-runner.exe"
            },
            {
              "archivePath": "codex-resources/codex-windows-sandbox-setup.exe",
              "destinationPath": "codex-resources/codex-windows-sandbox-setup.exe"
            }
          ]
        },
        "archiveExtractionLimits": {
          "maxFileBytes": 402653184
        },
        "assetNameByPlatform": {
          "darwin": {
            "arm64": "codex-package-aarch64-apple-darwin.tar.gz",
            "x64": "codex-package-x86_64-apple-darwin.tar.gz"
          },
          "linux": {
            "arm64": "codex-package-aarch64-unknown-linux-musl.tar.gz",
            "x64": "codex-package-x86_64-unknown-linux-musl.tar.gz"
          },
          "win32": {
            "arm64": "codex-package-aarch64-pc-windows-msvc.tar.gz",
            "x64": "codex-package-x86_64-pc-windows-msvc.tar.gz"
          }
        },
        "binaryName": "codex",
        "githubRepo": "openai/codex",
        "kind": "github_release_binary"
      },
      "manual": {
        "kind": "command"
      },
      "nativeUpdate": {
        "args": [
          "update"
        ],
        "installPaths": [
          ".codex/packages/standalone"
        ]
      },
      "npmPackageName": "@openai/codex",
      "recommendationOrder": 20
    }
  },
  "commandPolicy": {
    "daemonAutostartDefault": "preferLocalTui"
  },
  "core": {
    "cliSubcommand": "codex",
    "cloudConnect": {
      "status": "wired",
      "vendorKey": "openai"
    },
    "connectedServices": {
      "providerStateSharing": {
        "config": {
          "modes": [
            "linked",
            "copied",
            "isolated"
          ],
          "supported": true
        },
        "state": {
          "modes": [
            "isolated",
            "shared"
          ],
          "sharedStatePrivacyRiskAcknowledgementRequired": true,
          "supported": true
        }
      },
      "supportedServiceIds": [
        "openai-codex",
        "openai"
      ]
    },
    "detectKey": "codex",
    "flavorAliases": [
      "codex-acp",
      "codex-mcp",
      "openai",
      "gpt"
    ],
    "handoff": {
      "requiresExplicitSessionId": true,
      "vendorStateTransfer": "experimental"
    },
    "id": "codex",
    "localControl": {
      "attachStrategy": "provider_attach",
      "remoteWritable": true,
      "supported": true,
      "topology": "shared"
    },
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "experimental",
      "vendorResumeIdField": "codexSessionId"
    },
    "runtimeKinds": {
      "byKind": {
        "acp": {
          "kind": "acp",
          "overrides": {
            "localControl": null,
            "sessionCapabilities": {
              "compaction": null,
              "sessionFork": {
                "conversation": "unsupported",
                "fromMessage": "unsupported"
              },
              "sessionRollback": {
                "conversation": "unsupported"
              },
              "usageLimitRecovery": {
                "checkNow": "unsupported",
                "consumeResetCredit": "unsupported"
              },
              "usageReporting": "unsupported"
            },
            "tools": {
              "nativeCodeMode": false
            }
          }
        },
        "appServer": {
          "kind": "appServer"
        },
        "mcp": {
          "kind": "mcp",
          "overrides": {
            "handoff": {
              "vendorStateTransfer": "unsupported"
            },
            "localControl": null,
            "resume": {
              "vendorResume": "unsupported"
            },
            "sessionCapabilities": {
              "compaction": null,
              "sessionFork": {
                "conversation": "unsupported",
                "fromMessage": "unsupported"
              },
              "sessionRollback": {
                "conversation": "unsupported"
              },
              "usageLimitRecovery": {
                "checkNow": "unsupported",
                "consumeResetCredit": "unsupported"
              },
              "usageReporting": "unsupported"
            },
            "tools": {
              "nativeCodeMode": false
            }
          }
        }
      },
      "defaultKind": "appServer"
    },
    "sessionCapabilities": {
      "compaction": {
        "events": true,
        "idle": {
          "defaultEnabled": false,
          "defaultMinContextTokens": 180000,
          "mode": "host"
        },
        "manual": true
      },
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "supported"
      },
      "usageLimitRecovery": {
        "checkNow": "supported",
        "consumeResetCredit": "supported"
      },
      "usageReporting": "supported"
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "supported",
      "nativeDisable": "supported",
      "nativeRoots": {
        "plugin": [
          [
            ".codex",
            "plugins",
            "cache",
            "*",
            "{plugin}",
            "*",
            "skills"
          ]
        ],
        "project": [
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".agents",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ]
        ]
      },
      "usageEvidence": "reported"
    },
    "structuredOutput": {
      "formats": [
        "json"
      ]
    },
    "tools": {
      "delivery": "native_mcp",
      "mcpToolCallIdMetaKey": "callId",
      "mcpToolControl": {
        "approval": "host",
        "off": "hidden"
      },
      "nativeCodeMode": true,
      "noTools": true,
      "support": "supported"
    }
  },
  "id": "codex",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": true
  },
  "nativeUsageAccounting": {
    "projectOpaqueRuntimeIdentity": false,
    "publication": "response",
    "source": "bound"
  },
  "releasedExternalTranscriptResetCursors": [
    {
      "kind": "codexForwardStreamVector",
      "versions": [
        4,
        5,
        6,
        7
      ]
    },
    {
      "kind": "codexBackwardStreamVector",
      "versions": [
        3,
        4,
        5,
        6,
        7
      ]
    }
  ],
  "releasedFlatSessionMetadataRuntimeDescriptorReader": {
    "generatedReader": {
      "backendModeKey": "backendMode",
      "fields": [
        {
          "key": "backendMode",
          "kind": "runtimeKind",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "providerSessionId",
          "kind": "opaqueIdentifier",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "appServerEndpoint",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "appServerTransport",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "home",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "connectedServiceId",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "connectedServiceProfileId",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "connectedServiceGroupId",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "homePath",
          "kind": "trimmedString",
          "runtimeHandle": "whenPresent"
        }
      ],
      "legacy": {
        "fields": [
          {
            "key": "backendMode",
            "kind": "runtimeKind",
            "runtimeHandle": "whenPresent",
            "sourceKey": "codexBackendMode"
          },
          {
            "key": "providerSessionId",
            "kind": "opaqueIdentifier",
            "runtimeHandle": "whenPresent",
            "sourceKey": "codexSessionId"
          },
          {
            "key": "appServerEndpoint",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "appServerTransport",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "home",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "connectedServiceId",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "connectedServiceProfileId",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "connectedServiceGroupId",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          },
          {
            "key": "homePath",
            "kind": "trimmedString",
            "runtimeHandle": "whenPresent"
          }
        ],
        "requireRuntimeKind": true
      },
      "providerId": "codex",
      "runtimeKind": {
        "aliases": [
          {
            "input": "acp",
            "runtimeKind": "acp"
          },
          {
            "input": "appServer",
            "runtimeKind": "appServer"
          },
          {
            "input": "mcp",
            "runtimeKind": "mcp"
          },
          {
            "input": "mcp_resume",
            "runtimeKind": "acp"
          }
        ]
      }
    },
    "kind": "providerRuntimeDescriptorReader",
    "providerId": "codex"
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "metadata-gating",
    "semantics": "policy-presets",
    "source": "acp"
  },
  "sessionModesKind": "acpPolicyPresets"
}) as const),
  "copilot": Object.freeze(({
  "acpRegistryIds": [
    "github-copilot-cli"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "COPILOT_GITHUB_TOKEN",
        "GH_TOKEN",
        "GITHUB_TOKEN"
      ],
      "githubCliFallback": {
        "hostEnvironmentVariables": [
          "COPILOT_GH_HOST",
          "GH_HOST"
        ]
      },
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        }
      ],
      "missingCredentialState": "unknown",
      "nativeLoginRecord": {
        "accountsField": "loggedInUsers",
        "filename": "config.json",
        "loginField": "login",
        "nativeHome": {
          "defaultRelativePath": ".copilot",
          "environmentKey": "COPILOT_HOME"
        }
      },
      "support": "login_terminal"
    },
    "displayName": "GitHub Copilot CLI",
    "executable": {
      "binaryName": "copilot",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
      "guideUrl": null,
      "managed": {
        "binaryName": "copilot",
        "kind": "managed_package",
        "packageName": "@github/copilot"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "copilot",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "copilot",
    "flavorAliases": [
      "github-copilot",
      "copilot-cli"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "copilot",
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "copilotSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      },
      "usageLimitRecovery": {
        "activeOnly": true,
        "checkNow": "supported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".github",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ]
        ],
        "user": [
          [
            ".copilot",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "copilot",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "planModeId": "https://agentclientprotocol.com/protocol/session-modes#plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "cursor": Object.freeze(({
  "acpRegistryIds": [
    "cursor"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "CURSOR_API_KEY"
      ],
      "loginLaunches": [],
      "nonInteractiveStatusProbe": true,
      "support": "status_only"
    },
    "displayName": "Cursor Agent CLI",
    "executable": {
      "alternativeBinaryFallbackEnabledEnvVar": "HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED",
      "alternativeBinaryNames": [
        "agent"
      ],
      "binaryName": "cursor-agent",
      "knownEnvironmentBinDirs": [
        {
          "envVar": "LOCALAPPDATA",
          "relativeDir": "cursor-agent"
        }
      ],
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "programPathSetting": "cursorBinaryPath",
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://cursor.com/docs/cli",
      "guideUrl": "https://cursor.com/docs/cli/installation",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://cursor.com/install | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://cursor.com/install | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "irm 'https://cursor.com/install?win32=true' | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      },
      "nativeUpdate": {
        "args": [
          "update",
          "--channel",
          "cursor"
        ],
        "installPaths": [
          ".local/share/cursor-agent",
          "AppData/Local/cursor-agent"
        ]
      },
      "stableVersionEndpoint": {
        "url": "https://cursor.com/install",
        "versionPattern": "https://downloads\\.cursor\\.com/lab/([^/]+)/"
      }
    }
  },
  "core": {
    "cliSubcommand": "cursor",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "cursor-agent",
    "flavorAliases": [
      "cursor-agent"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "cursor",
    "localControl": {
      "attachStrategy": "unsupported",
      "supported": true,
      "topology": "exclusive"
    },
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "experimentalResumePolicy": "runtime_checked",
      "vendorResume": "experimental",
      "vendorResumeIdField": "cursorSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".agents",
            "skills"
          ],
          [
            ".cursor",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ]
        ],
        "user": [
          [
            ".agents",
            "skills"
          ],
          [
            ".cursor",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "cursor",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "composer-2.5-fast"
    ],
    "defaultMode": "composer-2.5-fast",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "staticModels": [
      {
        "description": "Cursor Composer 2.5 fast model, discovered dynamically when the Cursor CLI is available.",
        "id": "composer-2.5-fast",
        "name": "Composer 2.5 Fast",
        "upstreamRef": {
          "vendor": "cursor",
          "vendorModelId": "composer-2.5"
        }
      }
    ],
    "supportsFreeform": false,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "custom-acp": Object.freeze(({
  "core": {
    "cliSubcommand": "custom-acp",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "custom-acp",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "custom-acp",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "acpSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported"
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "custom-acp",
  "modelConfig": {
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "devin": Object.freeze(({
  "acpRegistryIds": [
    "devin"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "auth",
            "login"
          ],
          "kind": "primary"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "Devin CLI",
    "executable": {
      "binaryName": "devin",
      "knownEnvironmentBinDirs": [
        {
          "envVar": "LOCALAPPDATA",
          "relativeDir": "devin/cli/bin"
        }
      ],
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://docs.devin.ai/work-with-devin/devin-cli",
      "guideUrl": "https://docs.devin.ai/work-with-devin/devin-cli",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-o",
                "pipefail",
                "-c",
                "curl -fsSL https://cli.devin.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-o",
                "pipefail",
                "-c",
                "curl -fsSL https://cli.devin.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Invoke-RestMethod https://static.devin.ai/cli/setup.ps1 | Invoke-Expression"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "devin",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "devin",
    "flavorAliases": [
      "devin-cli"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "devin",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "devinSessionId"
    },
    "runtimeInput": {
      "inFlightSteerSupported": false,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".devin",
            "skills"
          ],
          [
            ".cognition",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".windsurf",
            "skills"
          ]
        ],
        "user": [
          [
            ".config",
            "devin",
            "skills"
          ],
          [
            ".config",
            "cognition",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "supported"
    }
  },
  "id": "devin",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": false,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "modePermissionModes": {
      "bypass": "yolo",
      "smart": "safe-yolo"
    },
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "droid": Object.freeze(({
  "acpRegistryIds": [
    "factory-droid"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "FACTORY_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [],
          "initialInput": "/login",
          "kind": "primary"
        }
      ],
      "missingCredentialState": "unknown",
      "support": "login_terminal"
    },
    "displayName": "Factory Droid CLI",
    "executable": {
      "binaryName": "droid",
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://docs.factory.ai/droid-cli/cli-reference",
      "guideUrl": "https://docs.factory.ai/droid-cli/overview",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://app.factory.ai/cli | sh"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://app.factory.ai/cli | sh"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "Invoke-RestMethod https://app.factory.ai/cli/windows | Invoke-Expression"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "droid",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "droid",
    "flavorAliases": [
      "factory",
      "factory-droid"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "droid",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "droidSessionId"
    },
    "runtimeInput": {
      "inFlightSteerSupported": false,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".factory",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".agent",
            "skills"
          ]
        ],
        "user": [
          [
            ".factory",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".agent",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "supported"
    }
  },
  "id": "droid",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "modePermissionModes": {
      "auto-high": "yolo",
      "auto-low": "safe-yolo",
      "auto-medium": "yolo"
    },
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "fx": Object.freeze(({
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "FX CLI",
    "executable": {
      "binaryName": "fx",
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://github.com/vercel-labs/fx",
      "guideUrl": "https://github.com/vercel-labs/fx",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://fx.sh/setup.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://fx.sh/setup.sh | bash"
              ],
              "cmd": "bash"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "fx",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "fx",
    "flavorAliases": [
      "vercel-fx"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "fx",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "fxSessionId"
    },
    "runtimeInput": {
      "inFlightSteerSupported": true,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".fx",
            "skills"
          ],
          [
            "skills"
          ],
          [
            ".opencode",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".claw",
            "skills"
          ]
        ],
        "user": [
          [
            ".fx",
            "skills"
          ],
          [
            ".config",
            "opencode",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".claw",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "supported"
    }
  },
  "id": "fx",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "conversationStaysWithProvider": true,
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": false,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "full-access"
    ],
    "modePermissionModes": {
      "full-access": "yolo"
    },
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "gemini": Object.freeze(({
  "acpRegistryIds": [
    "gemini"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GENAI_USE_VERTEXAI"
      ],
      "loginLaunches": [],
      "support": "unsupported"
    },
    "displayName": "Google Gemini CLI",
    "executable": {
      "binaryName": "gemini",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://goo.gle/gemini-cli-auth-docs",
      "guideUrl": null,
      "managed": {
        "binaryName": "gemini",
        "kind": "managed_package",
        "packageName": "@google/gemini-cli"
      },
      "manual": {
        "kind": "command"
      },
      "recommendationOrder": 30
    }
  },
  "core": {
    "cliSubcommand": "gemini",
    "cloudConnect": {
      "status": "wired",
      "vendorKey": "gemini"
    },
    "connectedServices": {
      "supportedServiceIds": [
        "gemini"
      ]
    },
    "detectKey": "gemini",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "gemini",
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "geminiSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      },
      "usageLimitRecovery": {
        "checkNow": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "supported",
      "nativeRoots": {
        "project": [
          [
            ".gemini",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".gemini",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "mcpToolControl": {
        "approval": "host",
        "off": "blocked"
      },
      "noTools": true,
      "support": "supported"
    }
  },
  "id": "gemini",
  "modelConfig": {
    "acpApplyBehavior": "restart_session",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3-flash-preview",
      "gemini-3-pro-preview",
      "gemini-3.1-pro-preview"
    ],
    "defaultMode": "gemini-2.5-pro",
    "dynamicProbe": "static-only",
    "freeformModelIdPrefixes": [
      "gemini-",
      "models/gemini-",
      "publishers/google/models/gemini-"
    ],
    "nonAcpApplyScope": "next_prompt",
    "staticModels": [
      {
        "description": "Best for complex reasoning, coding, and longer-running tasks.",
        "id": "gemini-2.5-pro",
        "name": "Gemini 2.5 Pro",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-2.5-pro"
        }
      },
      {
        "description": "Fast, balanced Gemini model for general-purpose work.",
        "id": "gemini-2.5-flash",
        "name": "Gemini 2.5 Flash",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-2.5-flash"
        }
      },
      {
        "description": "Lowest-latency Gemini 2.5 option for lightweight prompts.",
        "id": "gemini-2.5-flash-lite",
        "name": "Gemini 2.5 Flash Lite",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-2.5-flash-lite"
        }
      },
      {
        "description": "Preview flash model from the Gemini 3 generation.",
        "id": "gemini-3-flash-preview",
        "name": "Gemini 3 Flash Preview",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-3-flash-preview"
        }
      },
      {
        "description": "Preview pro model with stronger reasoning and coding depth.",
        "id": "gemini-3-pro-preview",
        "name": "Gemini 3 Pro Preview",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-3-pro-preview"
        }
      },
      {
        "description": "Latest Gemini 3.1 preview with the strongest reasoning in this static list.",
        "id": "gemini-3.1-pro-preview",
        "name": "Gemini 3.1 Pro Preview",
        "upstreamRef": {
          "vendor": "google",
          "vendorModelId": "gemini-3.1-pro-preview"
        }
      }
    ],
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan"
    ],
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "grok": Object.freeze(({
  "acpRegistryIds": [
    "grok-build"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "XAI_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        },
        {
          "args": [
            "login",
            "--device-auth"
          ],
          "kind": "device_code"
        }
      ],
      "missingCredentialState": "unknown",
      "support": "login_terminal"
    },
    "displayName": "Grok",
    "executable": {
      "binaryName": "grok",
      "knownUserBinDirSuffixes": [
        ".grok/bin",
        ".local/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://x.ai",
      "guideUrl": "https://docs.grok.com/build/overview",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://x.ai/cli/unified/install.sh | GROK_CHANNEL=stable bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://x.ai/cli/unified/install.sh | GROK_CHANNEL=stable bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "$env:GROK_CHANNEL = 'stable'; irm https://x.ai/cli/unified/install.ps1 | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      },
      "nativeUpdate": {
        "installPaths": [
          ".grok"
        ],
        "recipe": true
      },
      "stableVersionEndpoint": {
        "url": "https://x.ai/cli/unified/latest"
      }
    }
  },
  "core": {
    "cliSubcommand": "grok",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "grok",
    "flavorAliases": [
      "grok-build",
      "grok-cli"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "grok",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "grokSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "supported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".grok",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".cursor",
            "skills"
          ]
        ],
        "user": [
          [
            ".grok",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".cursor",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "grok",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "allowedModes": [],
    "defaultMode": null,
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan",
      "ask"
    ],
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "kilo": Object.freeze(({
  "acpRegistryIds": [
    "kilo"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [],
          "initialInput": "/connect\r",
          "kind": "primary"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "Kilo CLI",
    "executable": {
      "binaryName": "kilo",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://kilo.ai/docs/cli",
      "guideUrl": null,
      "managed": {
        "binaryName": "kilo",
        "kind": "managed_package",
        "packageName": "@kilocode/cli"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "kilo",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "kilo",
    "flavorAliases": [
      "kilocode"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "kilo",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "kiloSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".agents",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".kilo",
            "skills"
          ],
          [
            ".kilocode",
            "skills"
          ]
        ],
        "user": [
          [
            ".agents",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".kilo",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "mcpToolControl": {
        "approval": "host",
        "off": "blocked"
      },
      "support": "experimental"
    }
  },
  "id": "kilo",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "kimi": Object.freeze(({
  "acpRegistryIds": [
    "kimi"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        }
      ],
      "support": "login_terminal"
    },
    "displayName": "Kimi Code CLI",
    "executable": {
      "binaryName": "kimi",
      "knownUserBinDirSuffixes": [
        ".local/bin",
        ".kimi-code/bin"
      ],
      "sourcePreference": "system-first",
      "systemCommandResolutionStrategy": "path-first"
    },
    "install": {
      "docsUrl": "https://moonshotai.github.io/kimi-code/",
      "guideUrl": "https://moonshotai.github.io/kimi-code/docs/en/reference/kimi-command.html",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-lc",
                "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "Invoke-RestMethod https://code.kimi.com/kimi-code/install.ps1 | Invoke-Expression"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "kimi",
    "cloudConnect": null,
    "connectedServices": {
      "providerStateSharing": {
        "config": {
          "modes": [
            "linked",
            "copied",
            "isolated"
          ],
          "supported": true
        },
        "state": {
          "modes": [
            "isolated",
            "shared"
          ],
          "sharedStatePrivacyRiskAcknowledgementRequired": true,
          "supported": true
        }
      },
      "supportedServiceIds": [
        "kimi-code"
      ]
    },
    "detectKey": "kimi",
    "flavorAliases": [
      "kimi-cli"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "kimi",
    "localControl": {
      "attachStrategy": "terminal_host",
      "supported": true,
      "topology": "exclusive"
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "kimiSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".agents",
            "skills"
          ],
          [
            ".kimi",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ]
        ],
        "user": [
          [
            ".config",
            "agents",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ],
          [
            ".kimi",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".codex",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "kimi",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": false,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan"
    ],
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "kiro": Object.freeze(({
  "cli": {
    "auth": {
      "environmentVariables": [
        "KIRO_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        },
        {
          "args": [
            "login",
            "--use-device-flow"
          ],
          "kind": "device_code"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "Kiro CLI",
    "executable": {
      "binaryName": "kiro-cli",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://kiro.dev/docs/cli/acp/",
      "managed": null,
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "kiro",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "kiro-cli",
    "flavorAliases": [
      "kiro-cli"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "kiro",
    "localControl": {
      "attachStrategy": "unsupported",
      "supported": true,
      "topology": "exclusive"
    },
    "resume": {
      "vendorResume": "experimental",
      "vendorResumeIdField": "kiroSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".kiro",
            "skills"
          ]
        ],
        "user": [
          [
            ".kiro",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "supported"
    }
  },
  "id": "kiro",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "static-only",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "muse": Object.freeze(({
  "cli": {
    "auth": {
      "credentialPaths": [
        "~/.config/muse/auth.json"
      ],
      "environmentVariables": [
        "META_API_KEY"
      ],
      "loginLaunches": [
        {
          "args": [
            "login"
          ],
          "kind": "primary"
        }
      ],
      "support": "login_terminal"
    },
    "displayName": "Muse CLI",
    "executable": {
      "binaryName": "muse",
      "knownEnvironmentBinDirs": [
        {
          "envVar": "MUSE_INSTALL_DIR",
          "relativeDir": "."
        },
        {
          "envVar": "LOCALAPPDATA",
          "relativeDir": "Programs/muse"
        }
      ],
      "knownUserBinDirSuffixes": [
        ".local/bin",
        "AppData/Local/Programs/muse"
      ],
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": null,
      "guideUrl": "https://dev.meta.ai/",
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-c",
                "curl -fsSL https://dev.meta.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "linux": [
            {
              "args": [
                "-c",
                "curl -fsSL https://dev.meta.ai/install.sh | bash"
              ],
              "cmd": "bash"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-Command",
                "irm https://dev.meta.ai/install.ps1 | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "muse",
    "cloudConnect": null,
    "connectedServices": {
      "supportedServiceIds": [
        "muse-account"
      ]
    },
    "detectKey": "muse",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "muse",
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported"
    },
    "runtimeInput": {
      "inFlightSteerSupported": true,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "compaction": {
        "events": true,
        "manual": true
      },
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      },
      "usageReporting": "supported"
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "tools": {
      "delivery": "native_mcp",
      "noTools": false,
      "support": "supported"
    }
  },
  "id": "muse",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": false,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "ohMyPi": Object.freeze(({
  "cli": {
    "auth": {
      "environmentVariables": [
        "OPENAI_CODEX_OAUTH_TOKEN",
        "OPENAI_API_KEY",
        "ANTHROPIC_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "KIMI_API_KEY",
        "XAI_OAUTH_TOKEN",
        "XAI_API_KEY",
        "MUSE_CODE_CREDENTIAL",
        "META_API_KEY",
        "COPILOT_GITHUB_TOKEN"
      ],
      "loginLaunches": [],
      "machineLoginKey": "oh-my-pi",
      "missingCredentialState": "unknown",
      "support": "manual_only"
    },
    "displayName": "oh-my-pi CLI",
    "executable": {
      "acceptsJavaScriptFileOverride": true,
      "binaryName": "omp",
      "knownUserBinDirSuffixes": [
        ".bun/bin"
      ],
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://github.com/can1357/oh-my-pi",
      "guideUrl": "https://github.com/can1357/oh-my-pi#via-bun-recommended",
      "managed": {
        "binaryName": "omp",
        "githubRepo": "can1357/oh-my-pi",
        "kind": "github_release_binary"
      },
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "install",
                "-g",
                "@oh-my-pi/pi-coding-agent"
              ],
              "cmd": "bun"
            }
          ],
          "linux": [
            {
              "args": [
                "install",
                "-g",
                "@oh-my-pi/pi-coding-agent"
              ],
              "cmd": "bun"
            }
          ],
          "win32": [
            {
              "args": [
                "install",
                "-g",
                "@oh-my-pi/pi-coding-agent"
              ],
              "cmd": "bun"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "ohMyPi",
    "cloudConnect": null,
    "connectedServices": {
      "supportedServiceIds": [
        "openai-codex",
        "openai",
        "claude-subscription",
        "anthropic",
        "gemini-account",
        "kimi-code",
        "xai",
        "muse-account",
        "github-account"
      ]
    },
    "detectKey": "omp",
    "flavorAliases": [
      "oh-my-pi",
      "omp"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "ohMyPi",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "ohMyPiSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "supported"
    }
  },
  "id": "ohMyPi",
  "modelConfig": {
    "acpApplyBehavior": "set_model",
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "opencode": Object.freeze(({
  "acpRegistryIds": [
    "opencode"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "auth",
            "login"
          ],
          "kind": "primary"
        }
      ],
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "OpenCode CLI",
    "executable": {
      "binaryName": "opencode",
      "knownUserBinDirSuffixes": [
        ".opencode/bin",
        ".local/bin",
        "AppData/Roaming/npm"
      ],
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://opencode.ai",
      "guideUrl": "https://dev.opencode.ai/v2/docs/",
      "managed": {
        "allowBuild": true,
        "binaryName": "opencode",
        "kind": "managed_package",
        "packageName": "@opencode/cli"
      },
      "manual": {
        "kind": "command"
      },
      "nativeUpdate": {
        "args": [
          "upgrade"
        ],
        "installPaths": [
          ".opencode/bin"
        ]
      },
      "npmPackageName": "opencode-ai",
      "recommendationOrder": 40
    }
  },
  "commandSurface": {
    "allowTmux": true,
    "rootHelpDescription": "Start OpenCode CLI",
    "rootHelpLabel": "happier opencode"
  },
  "core": {
    "cliSubcommand": "opencode",
    "cloudConnect": null,
    "connectedServices": {
      "supportedServiceIds": [
        "happier.agent.claude/claude-subscription",
        "happier.agent.codex/openai-codex",
        "happier.voice.openai/openai",
        "happier.agent.claude/anthropic",
        "happier.agent.kimi/kimi-code",
        "happier.agent.grok/xai",
        "happier.agent.gemini/gemini-account",
        "happier.scm.forge.github/github-account"
      ]
    },
    "detectKey": "opencode",
    "flavorAliases": [
      "open-code"
    ],
    "handoff": {
      "vendorStateTransfer": "supported"
    },
    "id": "opencode",
    "localControl": {
      "attachStrategy": "provider_attach",
      "remoteWritable": true,
      "supported": true,
      "topology": "shared"
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "opencodeSessionId"
    },
    "runtimeKinds": {
      "byKind": {
        "acp": {
          "kind": "acp",
          "overrides": {
            "localControl": null,
            "sessionCapabilities": {
              "compaction": null,
              "sessionFork": {
                "conversation": "supported",
                "fromMessage": "unsupported"
              },
              "sessionRollback": {
                "conversation": "unsupported"
              },
              "usageLimitRecovery": {
                "checkNow": "unsupported"
              }
            },
            "sessionStorage": {
              "direct": false
            }
          }
        },
        "server": {
          "kind": "server"
        }
      },
      "defaultKind": "server"
    },
    "sessionCapabilities": {
      "compaction": {
        "events": true,
        "idle": {
          "defaultEnabled": false,
          "defaultMinContextTokens": 100000,
          "mode": "host"
        },
        "manual": true
      },
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "supported"
      },
      "usageLimitRecovery": {
        "checkNow": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": true,
      "persisted": true
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".opencode",
            "skills"
          ],
          [
            ".opencode",
            "skill"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".config",
            "opencode",
            "skills"
          ],
          [
            ".claude",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "noTools": true,
      "support": "supported"
    }
  },
  "id": "opencode",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "releasedFlatSessionMetadataRuntimeDescriptorReader": {
    "generatedReader": {
      "backendModeKey": "backendMode",
      "fields": [
        {
          "key": "backendMode",
          "kind": "runtimeKind",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "providerSessionId",
          "kind": "opaqueIdentifier",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "serverBaseUrl",
          "kind": "loopbackHttpOrigin",
          "runtimeHandle": "whenPresent"
        },
        {
          "key": "serverBaseUrlExplicit",
          "kind": "booleanTrue",
          "requiresField": "serverBaseUrl",
          "runtimeHandle": "booleanTrue"
        }
      ],
      "legacy": {
        "defaultRuntimeKindWhenAnyFieldPresent": "server",
        "fields": [
          {
            "key": "backendMode",
            "kind": "runtimeKind",
            "runtimeHandle": "whenPresent",
            "sourceKey": "opencodeBackendMode"
          },
          {
            "key": "providerSessionId",
            "kind": "opaqueIdentifier",
            "runtimeHandle": "whenPresent",
            "sourceKey": "opencodeSessionId"
          },
          {
            "key": "serverBaseUrl",
            "kind": "loopbackHttpOrigin",
            "runtimeHandle": "whenPresent",
            "sourceKey": "opencodeServerBaseUrl"
          },
          {
            "key": "serverBaseUrlExplicit",
            "kind": "booleanTrue",
            "requiresField": "serverBaseUrl",
            "runtimeHandle": "booleanTrue",
            "sourceKey": "opencodeServerBaseUrlExplicit"
          }
        ]
      },
      "providerId": "opencode",
      "runtimeKind": {
        "aliases": [
          {
            "input": "server",
            "runtimeKind": "server"
          },
          {
            "input": "acp",
            "runtimeKind": "acp"
          }
        ],
        "caseInsensitive": true
      }
    },
    "kind": "providerRuntimeDescriptorReader",
    "providerId": "opencode"
  },
  "sessionModeDescriptor": {
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "pi": Object.freeze(({
  "acpRegistryIds": [
    "pi-acp"
  ],
  "cli": {
    "auth": {
      "environmentVariables": [
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "KIMI_API_KEY",
        "XAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "COPILOT_GITHUB_TOKEN",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "AI_GATEWAY_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_OAUTH_TOKEN",
        "ANT_LING_API_KEY",
        "AZURE_OPENAI_API_KEY",
        "BASETEN_API_KEY",
        "CEREBRAS_API_KEY",
        "CLOUDFLARE_API_KEY",
        "DEEPSEEK_API_KEY",
        "FIREWORKS_API_KEY",
        "GOOGLE_CLOUD_API_KEY",
        "GROQ_API_KEY",
        "HF_TOKEN",
        "META_API_KEY",
        "MINIMAX_API_KEY",
        "MINIMAX_CN_API_KEY",
        "MISTRAL_API_KEY",
        "MOONSHOT_API_KEY",
        "NVIDIA_API_KEY",
        "OPENCODE_API_KEY",
        "OPENROUTER_API_KEY",
        "QWEN_TOKEN_PLAN_API_KEY",
        "QWEN_TOKEN_PLAN_CN_API_KEY",
        "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
        "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
        "QWEN_TOKEN_PLAN_TEAM_API_KEY",
        "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
        "RADIUS_API_KEY",
        "TOGETHER_API_KEY",
        "TYPESAFE_API_KEY",
        "XIAOMI_API_KEY",
        "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
        "XIAOMI_TOKEN_PLAN_CN_API_KEY",
        "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
        "ZAI_API_KEY",
        "ZAI_CODING_CN_API_KEY"
      ],
      "loginLaunches": [],
      "missingCredentialState": "unknown",
      "support": "status_only"
    },
    "commandPolicy": {
      "sessionFlags": [
        "-c",
        "--continue"
      ]
    },
    "displayName": "Pi Coding Agent CLI",
    "executable": {
      "binaryName": "pi",
      "knownEnvironmentBinDirs": [
        {
          "envVar": "PI_CODING_AGENT_DIR",
          "relativeDir": "bin"
        }
      ],
      "knownUserBinDirSuffixes": [
        ".pi/agent/bin"
      ],
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": null,
      "guideUrl": "https://github.com/badlogic/pi-mono",
      "managed": {
        "binaryName": "pi",
        "kind": "managed_package",
        "packageName": "@earendil-works/pi-coding-agent"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "pi",
    "cloudConnect": null,
    "connectedServices": {
      "providerStateSharing": {
        "config": {
          "modes": [
            "isolated"
          ],
          "supported": false,
          "unavailableReason": "not_implemented"
        },
        "state": {
          "modes": [
            "isolated",
            "shared"
          ],
          "sharedStatePrivacyRiskAcknowledgementRequired": true,
          "supported": true
        }
      },
      "supportedServiceIds": [
        "claude-subscription",
        "openai-codex",
        "openai",
        "anthropic",
        "kimi-code",
        "xai",
        "gemini-account",
        "github-account"
      ]
    },
    "detectKey": "pi",
    "flavorAliases": [
      "pi-coding-agent"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "pi",
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "piSessionId"
    },
    "runtimeInput": {
      "inFlightSteerSupported": true,
      "terminalPromptInjectionSupported": false
    },
    "sessionCapabilities": {
      "compaction": {
        "events": true,
        "idle": {
          "defaultEnabled": false,
          "defaultMinContextTokens": 100000,
          "mode": "host"
        },
        "manual": true
      },
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "supported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "supported"
      },
      "usageLimitRecovery": {
        "checkNow": "unsupported"
      },
      "usageReporting": "supported"
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported",
      "nativeRoots": {
        "project": [
          [
            ".pi",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".pi",
            "agent",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_extension",
      "mcpToolControl": {
        "approval": "host",
        "off": "hidden"
      },
      "noTools": false,
      "support": "experimental"
    }
  },
  "id": "pi",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "qwen": Object.freeze(({
  "acpRegistryIds": [
    "qwen-code"
  ],
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [],
          "initialInput": "/auth\r",
          "kind": "primary"
        }
      ],
      "support": "login_terminal"
    },
    "displayName": "Qwen CLI",
    "executable": {
      "binaryName": "qwen",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": null,
      "guideUrl": "https://qwenlm.github.io/qwen-code-docs/",
      "managed": {
        "binaryName": "qwen",
        "kind": "managed_package",
        "packageName": "@qwen-code/qwen-code"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "qwen",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "qwen",
    "flavorAliases": [
      "qwen-code"
    ],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "qwen",
    "nativeSandbox": {
      "off": true
    },
    "resume": {
      "vendorResume": "supported",
      "vendorResumeIdField": "qwenSessionId"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "supported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "supported",
      "sessionRollback": {
        "conversation": "supported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": true
    },
    "skills": {
      "delivery": "session_dir",
      "liveReload": "unsupported",
      "nativeDisable": "supported",
      "nativeRoots": {
        "project": [
          [
            ".qwen",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ],
        "user": [
          [
            ".qwen",
            "skills"
          ],
          [
            ".agents",
            "skills"
          ]
        ]
      }
    },
    "tools": {
      "delivery": "native_mcp",
      "support": "experimental"
    }
  },
  "id": "qwen",
  "modelConfig": {
    "acpModelConfigOptionId": "model",
    "allowedModes": [
      "default"
    ],
    "defaultMode": "default",
    "dynamicProbe": "auto",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "agentModeIds": [
      "plan",
      "auto"
    ],
    "modePermissionModes": {
      "auto": "safe-yolo"
    },
    "planModeId": "plan",
    "runtimeSwitch": "acp-setSessionMode",
    "semantics": "agent-modes",
    "source": "acp"
  },
  "sessionModesKind": "acpAgentModes"
}) as const),
  "coderabbit": Object.freeze(({
  "cli": {
    "auth": {
      "loginLaunches": [
        {
          "args": [
            "auth",
            "login"
          ],
          "kind": "primary"
        }
      ],
      "missingCredentialState": "unknown",
      "nonInteractiveStatusProbe": true,
      "support": "login_terminal"
    },
    "displayName": "CodeRabbit",
    "executable": {
      "binaryName": "coderabbit",
      "knownEnvironmentBinDirs": [
        {
          "envVar": "LOCALAPPDATA",
          "relativeDir": "Programs/coderabbit"
        }
      ],
      "knownUserBinDirSuffixes": [
        ".local/bin"
      ],
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": "https://docs.coderabbit.ai/cli",
      "guideUrl": "https://docs.coderabbit.ai/cli",
      "managed": null,
      "manual": {
        "kind": "vendor_recipe",
        "recipes": {
          "darwin": [
            {
              "args": [
                "-c",
                "installer=$(curl -fsSL https://cli.coderabbit.ai/install.sh) && printf \"%s\\n\" \"$installer\" | CR_CLI_SKIP_LOGIN=1 sh"
              ],
              "cmd": "sh"
            }
          ],
          "linux": [
            {
              "args": [
                "-c",
                "installer=$(curl -fsSL https://cli.coderabbit.ai/install.sh) && printf \"%s\\n\" \"$installer\" | CR_CLI_SKIP_LOGIN=1 sh"
              ],
              "cmd": "sh"
            }
          ],
          "win32": [
            {
              "args": [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "$env:CR_CLI_SKIP_LOGIN = '1'; irm https://cli.coderabbit.ai/install.ps1 | iex"
              ],
              "cmd": "powershell.exe"
            }
          ]
        }
      }
    }
  },
  "core": {
    "cliSubcommand": "coderabbit",
    "cloudConnect": null,
    "connectedServices": {
      "supportedServiceIds": [
        "coderabbit-account"
      ]
    },
    "detectKey": "coderabbit",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "coderabbit",
    "resume": {
      "vendorResume": "unsupported"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": false
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported"
    },
    "tools": {
      "delivery": "unsupported",
      "support": "unsupported"
    }
  },
  "id": "coderabbit",
  "modelConfig": {
    "allowedModes": [
      "review"
    ],
    "defaultMode": "review",
    "dynamicProbe": "static-only",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": false
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "deepsec": Object.freeze(({
  "cli": {
    "auth": {
      "environmentVariables": [
        "AI_GATEWAY_API_KEY"
      ],
      "loginLaunches": [],
      "missingCredentialState": "unknown",
      "support": "status_only"
    },
    "displayName": "DeepSec",
    "executable": {
      "binaryName": "deepsec",
      "knownUserBinDirSuffixes": null,
      "sourcePreference": "system-first"
    },
    "install": {
      "docsUrl": null,
      "guideUrl": "https://github.com/vercel-labs/deepsec",
      "managed": {
        "binaryName": "deepsec",
        "kind": "managed_package",
        "packageName": "deepsec"
      },
      "manual": {
        "kind": "command"
      }
    }
  },
  "core": {
    "cliSubcommand": "deepsec",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "deepsec",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "deepsec",
    "resume": {
      "vendorResume": "unsupported"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": false
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported"
    },
    "tools": {
      "delivery": "unsupported",
      "support": "unsupported"
    }
  },
  "id": "deepsec",
  "modelConfig": {
    "allowedModes": [
      "review",
      "repository_security_audit"
    ],
    "defaultMode": "review",
    "dynamicProbe": "static-only",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": false
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "roborev": Object.freeze(({
  "core": {
    "cliSubcommand": "roborev",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "roborev",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "roborev",
    "resume": {
      "vendorResume": "unsupported"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": false
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported"
    },
    "tools": {
      "delivery": "unsupported",
      "support": "unsupported"
    }
  },
  "id": "roborev",
  "modelConfig": {
    "allowedModes": [
      "review"
    ],
    "defaultMode": "review",
    "dynamicProbe": "static-only",
    "nonAcpApplyScope": "next_prompt",
    "supportsFreeform": true,
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
  "clawpatch": Object.freeze(({
  "core": {
    "cliSubcommand": "clawpatch",
    "cloudConnect": null,
    "connectedServices": null,
    "detectKey": "clawpatch",
    "flavorAliases": [],
    "handoff": {
      "vendorStateTransfer": "unsupported"
    },
    "id": "clawpatch",
    "resume": {
      "vendorResume": "unsupported"
    },
    "sessionCapabilities": {
      "sessionFork": {
        "conversation": "unsupported",
        "fromMessage": "unsupported"
      },
      "sessionListing": "unsupported",
      "sessionRollback": {
        "conversation": "unsupported"
      }
    },
    "sessionStorage": {
      "direct": false,
      "persisted": false
    },
    "skills": {
      "delivery": "none",
      "liveReload": "unsupported",
      "nativeDisable": "unsupported"
    },
    "tools": {
      "delivery": "unsupported",
      "support": "unsupported"
    }
  },
  "id": "clawpatch",
  "modelConfig": {
    "allowedModes": [
      "review"
    ],
    "defaultMode": "review",
    "dynamicProbe": "static-only",
    "nonAcpApplyScope": "next_prompt",
    "supportsSelection": true
  },
  "sessionModeDescriptor": {
    "runtimeSwitch": "none",
    "semantics": "none",
    "source": "none"
  },
  "sessionModesKind": "none"
}) as const),
}) as const satisfies Readonly<Record<string, BundledAgentDefinition>>;

export const BUNDLED_AGENT_DEFINITIONS_BY_ID: Readonly<Record<string, BundledAgentDefinition>> = Object.freeze(_BUNDLED_AGENT_DEFINITIONS_BY_ID);

// Canonical generated aggregate exports (avoid "*families*" naming).
export const bundledAgentDefinitionIds = BUNDLED_AGENT_DEFINITION_IDS;
export const bundledAgentDefinitions = BUNDLED_AGENT_DEFINITIONS_BY_ID;
