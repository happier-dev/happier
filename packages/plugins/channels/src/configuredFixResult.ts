import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { embedProtocolJsonSchema, ProtocolValidationError, type PluginJsonSchema, type ProtocolJsonValue,
    type ProtocolSchemaInput, type ProtocolSchemaOutput,
    type ProtocolSchemaSafeParseResult } from '@happier-dev/plugin-sdk/protocol';
import { ActionFailureCauseV1ProtocolSchema, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { SessionIdSchema, type SessionMessageSendResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/sessions';
import { SessionPullRequestConfiguredFixInputV1Schema } from '@happier-dev/channels-protocol/v1';

type LiveResult = ProtocolSchemaInput<typeof SessionMessageSendResultV1ProtocolSchema>;
type LiveFanout = Extract<LiveResult, { kind: 'fanout' }>;
type LiveLeaf = LiveFanout['results'][number];
type LiveFailure = Extract<LiveLeaf['result'], { ok: false }>;
type LiveSingle = Exclude<LiveResult, LiveFanout>;
export type PersistedConfiguredFixFailure = Omit<LiveFailure, 'failureCause'> & {
    cause?: LiveFailure['failureCause'];
};
type PersistedResultDto = Exclude<LiveResult, LiveFanout> | {
    kind: 'fanout';
    results: { target: LiveLeaf['target']; result: Exclude<LiveLeaf['result'], LiveFailure> | PersistedConfiguredFixFailure }[];
};
export type PersistedConfiguredFixResult = PersistedResultDto & ProtocolJsonValue;

// The Send schema projects the same cause for held single results and fanout leaves.
// The refused account is private to the person who asked, so stored rows never name it.
const { $schema: _causeDialect, ...liveCauseSchema } = ActionFailureCauseV1ProtocolSchema.jsonSchema;
const heldFailureCauseSchema: PluginJsonSchema = {
    ...liveCauseSchema,
    anyOf: liveCauseSchema.anyOf?.map((branch) => {
        const { connectedAccountTarget: _privateTarget, ...properties } = branch.properties ?? {};
        return { ...branch, properties };
    }),
};
// The Session owner validated this failure when it answered. Copying its reason lists into stored rows would
// need a new Collection version for every reason added to them.
const startFailureSchema: PluginJsonSchema = {
    type: 'object', required: ['kind'], properties: { kind: { type: 'string' } }, additionalProperties: true,
};

/** Retained v19/fqhCh result document with the optional held Send cause.
 * Project only the live receipt fields stored here, and preserve retained phases. */
const RESULT_SCHEMA: PluginJsonSchema = {
  "anyOf": [
    {
      "anyOf": [
        {
          "oneOf": [
            {
              "oneOf": [
                {
                  "type": "object",
                  "required": [
                    "localId",
                    "status"
                  ],
                  "properties": {
                    "status": {
                      "type": "string",
                      "const": "accepted"
                    },
                    "localId": {
                      "type": "string"
                    },
                    "startFailure": startFailureSchema
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "localId",
                    "status"
                  ],
                  "properties": {
                    "status": {
                      "type": "string",
                      "const": "alreadyAccepted"
                    },
                    "localId": {
                      "type": "string"
                    },
                    "startFailure": startFailureSchema
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "code",
                    "status"
                  ],
                  "properties": {
                    "code": {
                      "enum": [
                        "model_not_granted",
                        "permission_mode_not_granted",
                        "session_input_archived",
                        "session_input_cancelled",
                        "session_input_encryption_mode_mismatch",
                        "session_input_idempotency_conflict",
                        "session_input_invalid",
                        "session_input_muted",
                        "session_input_permission_ceiling_rejected",
                        "session_input_source_authority_mismatch",
                        "session_input_storage_unavailable",
                        "session_input_target_unavailable",
                        "session_input_target_update_required",
                        "session_input_unauthorized",
                        "session_input_untrusted_assertion"
                      ],
                      "type": "string"
                    },
                    "status": {
                      "type": "string",
                      "const": "rejected"
                    }
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "code",
                    "localId",
                    "status"
                  ],
                  "properties": {
                    "code": {
                      "type": "string"
                    },
                    "status": {
                      "type": "string",
                      "const": "outcomeUnknown"
                    },
                    "localId": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              ]
            },
            {
              "type": "object",
              "required": [
                "code",
                "localId",
                "status"
              ],
              "properties": {
                "code": {
                  "enum": [
                    "autonomous_check_in",
                    "session_input_target_unavailable"
                  ],
                  "type": "string"
                },
                "status": {
                  "type": "string",
                  "const": "held"
                },
                "failureCause": heldFailureCauseSchema,
                "localId": {
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          ]
        },
        {
          "type": "object",
          "required": [
            "localId",
            "outcome",
            "status"
          ],
          "properties": {
            "status": {
              "type": "string",
              "const": "replied"
            },
            "localId": {
              "type": "string"
            },
            "outcome": {
              "anyOf": [
                {
                  "type": "object",
                  "required": [
                    "kind",
                    "messageRef",
                    "text"
                  ],
                  "properties": {
                    "kind": {
                      "type": "string",
                      "const": "answer"
                    },
                    "text": {
                      "type": "string"
                    },
                    "messageRef": {
                      "type": "object",
                      "required": [
                        "kind",
                        "messageId",
                        "session"
                      ],
                      "properties": {
                        "kind": {
                          "type": "string",
                          "const": "session"
                        },
                        "session": {
                          "type": "object",
                          "required": [
                            "serverId",
                            "sessionId"
                          ],
                          "properties": {
                            "serverId": {
                              "type": "string",
                              "minLength": 1
                            },
                            "sessionId": {
                              "type": "string",
                              "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                              "maxLength": 191,
                              "minLength": 1
                            }
                          },
                          "additionalProperties": false
                        },
                        "messageId": {
                          "type": "string",
                          "minLength": 1
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "kind",
                    "publicationRef"
                  ],
                  "properties": {
                    "kind": {
                      "type": "string",
                      "const": "answer"
                    },
                    "publicationRef": {
                      "oneOf": [
                        {
                          "type": "object",
                          "required": [
                            "kind",
                            "messageId",
                            "session"
                          ],
                          "properties": {
                            "kind": {
                              "type": "string",
                              "const": "session"
                            },
                            "session": {
                              "type": "object",
                              "required": [
                                "serverId",
                                "sessionId"
                              ],
                              "properties": {
                                "serverId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "sessionId": {
                                  "type": "string",
                                  "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                  "maxLength": 191,
                                  "minLength": 1
                                }
                              },
                              "additionalProperties": false
                            },
                            "messageId": {
                              "type": "string",
                              "minLength": 1
                            }
                          },
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "required": [
                            "discussion",
                            "kind",
                            "messageId"
                          ],
                          "properties": {
                            "kind": {
                              "type": "string",
                              "const": "discussion"
                            },
                            "messageId": {
                              "type": "string",
                              "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                              "maxLength": 191,
                              "minLength": 1
                            },
                            "discussion": {
                              "type": "object",
                              "required": [
                                "discussionId",
                                "serverId"
                              ],
                              "properties": {
                                "serverId": {
                                  "type": "string",
                                  "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                  "minLength": 1
                                },
                                "discussionId": {
                                  "type": "string",
                                  "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                  "maxLength": 191,
                                  "minLength": 1
                                }
                              },
                              "additionalProperties": false
                            }
                          },
                          "additionalProperties": false
                        }
                      ]
                    }
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "kind",
                    "messageRef",
                    "partialText"
                  ],
                  "properties": {
                    "kind": {
                      "type": "string",
                      "const": "cancelled"
                    },
                    "messageRef": {
                      "type": "object",
                      "required": [
                        "kind",
                        "messageId",
                        "session"
                      ],
                      "properties": {
                        "kind": {
                          "type": "string",
                          "const": "session"
                        },
                        "session": {
                          "type": "object",
                          "required": [
                            "serverId",
                            "sessionId"
                          ],
                          "properties": {
                            "serverId": {
                              "type": "string",
                              "minLength": 1
                            },
                            "sessionId": {
                              "type": "string",
                              "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                              "maxLength": 191,
                              "minLength": 1
                            }
                          },
                          "additionalProperties": false
                        },
                        "messageId": {
                          "type": "string",
                          "minLength": 1
                        }
                      },
                      "additionalProperties": false
                    },
                    "partialText": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "required": [
                    "kind"
                  ],
                  "properties": {
                    "kind": {
                      "enum": [
                        "cancelled",
                        "declined",
                        "failed",
                        "pass",
                        "terminal_no_result"
                      ],
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              ]
            },
            "inputMessageRef": {
              "type": "object",
              "required": [
                "kind",
                "messageId",
                "session"
              ],
              "properties": {
                "kind": {
                  "type": "string",
                  "const": "session"
                },
                "session": {
                  "type": "object",
                  "required": [
                    "serverId",
                    "sessionId"
                  ],
                  "properties": {
                    "serverId": {
                      "type": "string",
                      "minLength": 1
                    },
                    "sessionId": {
                      "type": "string",
                      "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                      "maxLength": 191,
                      "minLength": 1
                    }
                  },
                  "additionalProperties": false
                },
                "messageId": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "additionalProperties": false
            }
          },
          "additionalProperties": false
        },
        {
          "type": "object",
          "required": [
            "code",
            "localId",
            "status"
          ],
          "properties": {
            "code": {
              "type": "string",
              "const": "session_input_turn_failed"
            },
            "status": {
              "type": "string",
              "const": "failed"
            },
            "localId": {
              "type": "string"
            }
          },
          "additionalProperties": false
        },
        {
          "type": "object",
          "required": [
            "code",
            "localId",
            "status"
          ],
          "properties": {
            "code": {
              "type": "string",
              "const": "session_input_turn_cancelled"
            },
            "status": {
              "type": "string",
              "const": "cancelled"
            },
            "localId": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      ]
    },
    {
      "type": "object",
      "required": [
        "kind",
        "results"
      ],
      "properties": {
        "kind": {
          "type": "string",
          "const": "fanout"
        },
        "results": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "result",
              "target"
            ],
            "properties": {
              "result": {
                "anyOf": [
                  {
                    "type": "object",
                    "required": [
                      "ok",
                      "result"
                    ],
                    "properties": {
                      "ok": {
                        "type": "boolean",
                        "const": true
                      },
                      "result": {
                        "anyOf": [
                          {
                            "oneOf": [
                              {
                                "oneOf": [
                                  {
                                    "type": "object",
                                    "required": [
                                      "localId",
                                      "status"
                                    ],
                                    "properties": {
                                      "status": {
                                        "type": "string",
                                        "const": "accepted"
                                      },
                                      "localId": {
                                        "type": "string"
                                      },
                                      "startFailure": startFailureSchema
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "localId",
                                      "status"
                                    ],
                                    "properties": {
                                      "status": {
                                        "type": "string",
                                        "const": "alreadyAccepted"
                                      },
                                      "localId": {
                                        "type": "string"
                                      },
                                      "startFailure": startFailureSchema
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "code",
                                      "status"
                                    ],
                                    "properties": {
                                      "code": {
                                        "enum": [
                                          "model_not_granted",
                                          "permission_mode_not_granted",
                                          "session_input_archived",
                                          "session_input_cancelled",
                                          "session_input_encryption_mode_mismatch",
                                          "session_input_idempotency_conflict",
                                          "session_input_invalid",
                                          "session_input_muted",
                                          "session_input_permission_ceiling_rejected",
                                          "session_input_source_authority_mismatch",
                                          "session_input_storage_unavailable",
                                          "session_input_target_unavailable",
                                          "session_input_target_update_required",
                                          "session_input_unauthorized",
                                          "session_input_untrusted_assertion"
                                        ],
                                        "type": "string"
                                      },
                                      "status": {
                                        "type": "string",
                                        "const": "rejected"
                                      }
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "code",
                                      "localId",
                                      "status"
                                    ],
                                    "properties": {
                                      "code": {
                                        "type": "string"
                                      },
                                      "status": {
                                        "type": "string",
                                        "const": "outcomeUnknown"
                                      },
                                      "localId": {
                                        "type": "string"
                                      }
                                    },
                                    "additionalProperties": false
                                  }
                                ]
                              },
                              {
                                "type": "object",
                                "required": [
                                  "code",
                                  "localId",
                                  "status"
                                ],
                                "properties": {
                                  "code": {
                                    "enum": [
                                      "autonomous_check_in",
                                      "session_input_target_unavailable"
                                    ],
                                    "type": "string"
                                  },
                                  "status": {
                                    "type": "string",
                                    "const": "held"
                                  },
                                  "failureCause": heldFailureCauseSchema,
                                  "localId": {
                                    "type": "string"
                                  }
                                },
                                "additionalProperties": false
                              }
                            ]
                          },
                          {
                            "type": "object",
                            "required": [
                              "localId",
                              "outcome",
                              "status"
                            ],
                            "properties": {
                              "status": {
                                "type": "string",
                                "const": "replied"
                              },
                              "localId": {
                                "type": "string"
                              },
                              "outcome": {
                                "anyOf": [
                                  {
                                    "type": "object",
                                    "required": [
                                      "kind",
                                      "messageRef",
                                      "text"
                                    ],
                                    "properties": {
                                      "kind": {
                                        "type": "string",
                                        "const": "answer"
                                      },
                                      "text": {
                                        "type": "string"
                                      },
                                      "messageRef": {
                                        "type": "object",
                                        "required": [
                                          "kind",
                                          "messageId",
                                          "session"
                                        ],
                                        "properties": {
                                          "kind": {
                                            "type": "string",
                                            "const": "session"
                                          },
                                          "session": {
                                            "type": "object",
                                            "required": [
                                              "serverId",
                                              "sessionId"
                                            ],
                                            "properties": {
                                              "serverId": {
                                                "type": "string",
                                                "minLength": 1
                                              },
                                              "sessionId": {
                                                "type": "string",
                                                "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                "maxLength": 191,
                                                "minLength": 1
                                              }
                                            },
                                            "additionalProperties": false
                                          },
                                          "messageId": {
                                            "type": "string",
                                            "minLength": 1
                                          }
                                        },
                                        "additionalProperties": false
                                      }
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "kind",
                                      "publicationRef"
                                    ],
                                    "properties": {
                                      "kind": {
                                        "type": "string",
                                        "const": "answer"
                                      },
                                      "publicationRef": {
                                        "oneOf": [
                                          {
                                            "type": "object",
                                            "required": [
                                              "kind",
                                              "messageId",
                                              "session"
                                            ],
                                            "properties": {
                                              "kind": {
                                                "type": "string",
                                                "const": "session"
                                              },
                                              "session": {
                                                "type": "object",
                                                "required": [
                                                  "serverId",
                                                  "sessionId"
                                                ],
                                                "properties": {
                                                  "serverId": {
                                                    "type": "string",
                                                    "minLength": 1
                                                  },
                                                  "sessionId": {
                                                    "type": "string",
                                                    "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                    "maxLength": 191,
                                                    "minLength": 1
                                                  }
                                                },
                                                "additionalProperties": false
                                              },
                                              "messageId": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            },
                                            "additionalProperties": false
                                          },
                                          {
                                            "type": "object",
                                            "required": [
                                              "discussion",
                                              "kind",
                                              "messageId"
                                            ],
                                            "properties": {
                                              "kind": {
                                                "type": "string",
                                                "const": "discussion"
                                              },
                                              "messageId": {
                                                "type": "string",
                                                "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                "maxLength": 191,
                                                "minLength": 1
                                              },
                                              "discussion": {
                                                "type": "object",
                                                "required": [
                                                  "discussionId",
                                                  "serverId"
                                                ],
                                                "properties": {
                                                  "serverId": {
                                                    "type": "string",
                                                    "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                    "minLength": 1
                                                  },
                                                  "discussionId": {
                                                    "type": "string",
                                                    "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                    "maxLength": 191,
                                                    "minLength": 1
                                                  }
                                                },
                                                "additionalProperties": false
                                              }
                                            },
                                            "additionalProperties": false
                                          }
                                        ]
                                      }
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "kind",
                                      "messageRef",
                                      "partialText"
                                    ],
                                    "properties": {
                                      "kind": {
                                        "type": "string",
                                        "const": "cancelled"
                                      },
                                      "messageRef": {
                                        "type": "object",
                                        "required": [
                                          "kind",
                                          "messageId",
                                          "session"
                                        ],
                                        "properties": {
                                          "kind": {
                                            "type": "string",
                                            "const": "session"
                                          },
                                          "session": {
                                            "type": "object",
                                            "required": [
                                              "serverId",
                                              "sessionId"
                                            ],
                                            "properties": {
                                              "serverId": {
                                                "type": "string",
                                                "minLength": 1
                                              },
                                              "sessionId": {
                                                "type": "string",
                                                "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                                "maxLength": 191,
                                                "minLength": 1
                                              }
                                            },
                                            "additionalProperties": false
                                          },
                                          "messageId": {
                                            "type": "string",
                                            "minLength": 1
                                          }
                                        },
                                        "additionalProperties": false
                                      },
                                      "partialText": {
                                        "type": "string"
                                      }
                                    },
                                    "additionalProperties": false
                                  },
                                  {
                                    "type": "object",
                                    "required": [
                                      "kind"
                                    ],
                                    "properties": {
                                      "kind": {
                                        "enum": [
                                          "cancelled",
                                          "declined",
                                          "failed",
                                          "pass",
                                          "terminal_no_result"
                                        ],
                                        "type": "string"
                                      }
                                    },
                                    "additionalProperties": false
                                  }
                                ]
                              },
                              "inputMessageRef": {
                                "type": "object",
                                "required": [
                                  "kind",
                                  "messageId",
                                  "session"
                                ],
                                "properties": {
                                  "kind": {
                                    "type": "string",
                                    "const": "session"
                                  },
                                  "session": {
                                    "type": "object",
                                    "required": [
                                      "serverId",
                                      "sessionId"
                                    ],
                                    "properties": {
                                      "serverId": {
                                        "type": "string",
                                        "minLength": 1
                                      },
                                      "sessionId": {
                                        "type": "string",
                                        "pattern": "^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])",
                                        "maxLength": 191,
                                        "minLength": 1
                                      }
                                    },
                                    "additionalProperties": false
                                  },
                                  "messageId": {
                                    "type": "string",
                                    "minLength": 1
                                  }
                                },
                                "additionalProperties": false
                              }
                            },
                            "additionalProperties": false
                          },
                          {
                            "type": "object",
                            "required": [
                              "code",
                              "localId",
                              "status"
                            ],
                            "properties": {
                              "code": {
                                "type": "string",
                                "const": "session_input_turn_failed"
                              },
                              "status": {
                                "type": "string",
                                "const": "failed"
                              },
                              "localId": {
                                "type": "string"
                              }
                            },
                            "additionalProperties": false
                          },
                          {
                            "type": "object",
                            "required": [
                              "code",
                              "localId",
                              "status"
                            ],
                            "properties": {
                              "code": {
                                "type": "string",
                                "const": "session_input_turn_cancelled"
                              },
                              "status": {
                                "type": "string",
                                "const": "cancelled"
                              },
                              "localId": {
                                "type": "string"
                              }
                            },
                            "additionalProperties": false
                          }
                        ]
                      }
                    },
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "required": [
                      "error",
                      "errorCode",
                      "ok"
                    ],
                    "properties": {
                      "ok": {
                        "type": "boolean",
                        "const": false
                      },
                      "cause": {
                        "type": "object",
                        "required": [
                          "errorClass",
                          "errorCode",
                          "httpStatus",
                          "phase"
                        ],
                        "properties": {
                          "phase": { "type": "string" },
                          "errorCode": {
                            "anyOf": [
                              {
                                "type": "string"
                              },
                              {
                                "type": "null"
                              }
                            ]
                          },
                          "errorClass": {
                            "enum": [
                              "$ZodError",
                              "AbortError",
                              "AxiosError",
                              "Error",
                              "HttpStatusError",
                              "JsonRpcApplicationError",
                              "ManagedMachineControllerError",
                              "ManagedMachineError",
                              "PrismaClientInitializationError",
                              "PrismaClientKnownRequestError",
                              "PrismaClientUnknownRequestError",
                              "PrismaClientValidationError",
                              "RangeError",
                              "RpcError",
                              "SyntaxError",
                              "TransactionAcquisitionUnavailableError",
                              "TransactionConflictExhaustedError",
                              "TransactionDeadlineExceededError",
                              "TypeError",
                              "UnknownThrownValue",
                              "ZodError"
                            ],
                            "type": "string"
                          },
                          "httpStatus": {
                            "anyOf": [
                              {
                                "type": "integer",
                                "maximum": 599,
                                "minimum": 100
                              },
                              {
                                "type": "null"
                              }
                            ]
                          }
                        },
                        "additionalProperties": false
                      },
                      "error": {
                        "type": "string",
                        "minLength": 1
                      },
                      "details": {},
                      "errorCode": {
                        "type": "string",
                        "minLength": 1
                      },
                      "effectAttempted": {
                        "type": "boolean"
                      },
                      "goalControlFailure": {
                        "type": "object",
                        "required": [
                          "phase"
                        ],
                        "properties": {
                          "phase": {
                            "enum": [
                              "host_publication_rejected",
                              "missing_matching_publication",
                              "native_effect",
                              "provider_completion",
                              "tail_drain"
                            ],
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "additionalProperties": false
                  }
                ]
              },
              "target": {
                "type": "object",
                "required": [
                  "serverId",
                  "sessionId"
                ],
                "properties": {
                  "serverId": {
                    "type": "string",
                    "minLength": 1
                  },
                  "sessionId": {
                    "type": "string",
                    "minLength": 1
                  }
                },
                "additionalProperties": false
              }
            },
            "additionalProperties": false
          }
        }
      },
      "additionalProperties": false
    }
  ]
};

// The enclosing composable object previously embedded its child's projection
// without the document dialect. Retain that exact v19 document structure.
const { $schema: _requestDialect, ...actionRequestSchema } = SessionPullRequestConfiguredFixInputV1Schema.jsonSchema;
const { $schema: _sessionIdDialect, ...sessionIdSchema } = SessionIdSchema.jsonSchema;
// The Action resolves selectors before custody is written. Persist the exact
// Session ID so edits to selector filters only affect Action admission.
const requestSchema: PluginJsonSchema = {
    ...actionRequestSchema,
    properties: { ...actionRequestSchema.properties, sessionId: sessionIdSchema },
};
const jsonSchema: PluginJsonSchema = {
    $schema: 'http://json-schema.org/draft-07/schema#', type: 'object',
    properties: { kind: { const: 'configuredFix' },
        request: embedProtocolJsonSchema(requestSchema, ['properties', 'request']), result: RESULT_SCHEMA },
    required: ['kind', 'request'], additionalProperties: false,
};
type ConfiguredFixCustody = {
    kind: 'configuredFix';
    request: ProtocolSchemaOutput<typeof SessionPullRequestConfiguredFixInputV1Schema> & { sessionId: string };
    result?: PersistedConfiguredFixResult;
};
const validateCustody = compilePluginJsonSchema(jsonSchema);
function isConfiguredFixCustody(value: unknown): value is ConfiguredFixCustody {
    return isValidPluginJsonSchemaValue(validateCustody, value);
}
function safeParse(value: unknown): ProtocolSchemaSafeParseResult<ConfiguredFixCustody> {
    return isConfiguredFixCustody(value) ? { success: true, data: value } : {
        success: false, error: new ProtocolValidationError([
            { code: 'invalid_json_value', path: [], message: 'Invalid stored configured Fix custody.' },
        ]),
    };
}
export const SessionPullRequestConfiguredFixCustodySchema = {
    jsonSchema, safeParse,
    parse(value: unknown): ConfiguredFixCustody {
        const parsed = safeParse(value);
        if (!parsed.success) throw parsed.error;
        return parsed.data;
    },
};

function storedCause(cause: unknown): unknown {
    if (typeof cause !== 'object' || cause === null || !('connectedAccountTarget' in cause)) return cause;
    const { connectedAccountTarget: _privateTarget, ...stored } = cause;
    return stored;
}

function storedSingle<T extends LiveSingle>(result: T): T {
    return 'failureCause' in result && result.failureCause !== undefined
        ? { ...result, failureCause: storedCause(result.failureCause) } : result;
}

export function persistConfiguredFixResult(parsed: ProtocolSchemaOutput<typeof SessionMessageSendResultV1ProtocolSchema>): PersistedConfiguredFixResult {
    const result: LiveResult = parsed;
    const persisted: PersistedResultDto = !('kind' in result) ? storedSingle(result) : { kind: result.kind, results: result.results.map(({ target, result: leaf }) => {
        if (leaf.ok) return { target, result: { ...leaf, result: storedSingle(leaf.result) } };
        const { failureCause, ...failure } = leaf;
        return { target, result: { ...failure, ...(failureCause === undefined ? {} : { cause: storedCause(failureCause) }) } };
    }) };
    // Renaming one key preserves the live parser's strict-JSON guarantee.
    return persisted as PersistedConfiguredFixResult;
}

export function restoreConfiguredFixResult(parsed: PersistedConfiguredFixResult): ProtocolSchemaOutput<typeof SessionMessageSendResultV1ProtocolSchema> {
    const result: PersistedResultDto = parsed;
    const live: LiveResult = !('kind' in result) ? result : { kind: result.kind, results: result.results.map(({ target, result: leaf }) => {
        if (leaf.ok) return { target, result: leaf };
        const { cause, ...failure } = leaf;
        return { target, result: { ...failure, ...(cause === undefined ? {} : {
            failureCause: projectActionFailureCauseV1({ failureCause: cause }),
        }) } };
    }) };
    // Restore the wire failure cause through the host's runtime classification.
    return live as ProtocolSchemaOutput<typeof SessionMessageSendResultV1ProtocolSchema>;
}

/** Fanout uncertainty belongs to its accepted leaves, not to the wrapper. */
export function isConfiguredFixResultUncertain(result: LiveResult): boolean {
    return 'kind' in result
        ? result.results.some(({ result: leaf }) => leaf.ok && leaf.result.status === 'outcomeUnknown')
        : result.status === 'outcomeUnknown';
}
