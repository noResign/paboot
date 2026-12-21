/**
 * Central configuration for the builtin runtime. Everything is optional in
 * `<dataDir>/builtin.json`; these defaults are the product settings and should
 * be enough for normal use. No environment variables.
 */
export interface BuiltinRuntimeConfig {
  version: 1;
  /**
   * Daemon-wide security posture. `local` is the single-user machine profile;
   * `server-strict` restricts all runtimes and path access for deployment.
   */
  securityProfile: 'local' | 'server-strict';
  /** Whether `permissionMode=bypass` is honored while `securityProfile=local`. */
  allowLocalBypass: boolean;
  /** Whether `permissionMode=bypass` is honored while `securityProfile=server-strict`. */
  allowServerBypass: boolean;
  context: {
    /** Window used when the provider catalogue has no contextWindow. */
    fallbackWindowTokens: number;
    /** Fraction of the model window reserved for the system prompt. */
    systemPromptRatio: number;
    maxSystemPromptTokens: number;
    /** Fraction of the model window reserved for the runtime-context channel. */
    runtimeContextRatio: number;
    maxRuntimeContextTokens: number;
    /** Automatic history compaction once the context nears the window. */
    compaction: {
      enabled: boolean;
      /** Trigger when the last model call's context usage reaches this window share. */
      triggerAt: number;
      /** Keep roughly this share of the window as verbatim recent history. */
      keepRecentRatio: number;
      /** Skip summarizing when the compactable prefix is smaller than this. */
      minCompactTokens: number;
      /** Cap for the generated summary itself. */
      maxSummaryTokens: number;
      /** Replace oversized old tool results before resorting to a summary. */
      pruneOldToolResults: boolean;
      /** Skip the summary when pruning alone gets usage under this window share. */
      toolResultPruneTarget: number;
      /** Only tool results larger than this are pruned. */
      toolResultKeepBytes: number;
    };
  };
  projectDocs: {
    /** Share of the runtime-context budget project docs may occupy. */
    shareOfRuntimeContext: number;
    maxTokens: number;
    /** Per-file I/O safety cap (bytes), independent of the token budget. */
    maxFileBytes: number;
  };
  tools: {
    /** Every tool result is truncated to this many tokens before it is stored/broadcast. */
    maxResultTokens: number;
    read: {
      maxFileBytes: number;
      defaultLimit: number;
      maxLimit: number;
      maxLineChars: number;
    };
    write: {
      maxFileBytes: number;
    };
    edit: {
      maxFileBytes: number;
    };
    bash: {
      defaultTimeoutMs: number;
      maxTimeoutMs: number;
      maxOutputBytes: number;
      /** Extra env vars passed to shell commands (default: none beyond the base set). */
      envAllow: string[];
    };
    spill: {
      retentionDays: number;
    };
    grep: {
      maxResults: number;
      maxFileBytes: number;
      maxLineChars: number;
    };
    glob: {
      maxResults: number;
    };
  };
  skills: {
    maxFileBytes: number;
    catalogDescriptionChars: number;
  };
  web: {
    fetch: {
      enabled: boolean;
      /** `auto` uses the provider-hosted fetch whenever the model provider has a key. */
      provider: 'auto' | 'provider' | 'http';
      timeoutMs: number;
      /** Override the web API base; defaults to `<provider origin>/v1/tools`. */
      baseUrl: string | null;
    };
    search: {
      enabled: boolean;
      timeoutMs: number;
      /** Override the web API base; defaults to `<provider origin>/v1/tools`. */
      baseUrl: string | null;
    };
  };
  agent: {
    /**
     * Hard ceiling per run. `null` = no ceiling: a long refactor legitimately
     * needs hundreds of steps, and the loop already has real guards (doom-loop
     * detection, context compaction, permission prompts, user cancel). Set a
     * number here to clamp a deployment.
     */
    maxSteps: number | null;
    maxToolCalls: number | null;
  };
}

export const DEFAULT_BUILTIN_CONFIG: BuiltinRuntimeConfig = {
  version: 1,
  securityProfile: 'local',
  allowLocalBypass: true,
  allowServerBypass: false,
  context: {
    fallbackWindowTokens: 128_000,
    systemPromptRatio: 0.04,
    maxSystemPromptTokens: 8_000,
    runtimeContextRatio: 0.1,
    maxRuntimeContextTokens: 24_000,
    compaction: {
      enabled: true,
      triggerAt: 0.8,
      keepRecentRatio: 0.4,
      minCompactTokens: 4_000,
      maxSummaryTokens: 1_024,
      pruneOldToolResults: true,
      toolResultPruneTarget: 0.6,
      toolResultKeepBytes: 8_192,
    },
  },
  projectDocs: {
    shareOfRuntimeContext: 0.5,
    maxTokens: 16_000,
    maxFileBytes: 32 * 1024,
  },
  tools: {
    maxResultTokens: 8_000,
    read: {
      maxFileBytes: 8 * 1024 * 1024,
      defaultLimit: 2_000,
      maxLimit: 2_000,
      maxLineChars: 4_000,
    },
    write: {
      maxFileBytes: 8 * 1024 * 1024,
    },
    edit: {
      maxFileBytes: 8 * 1024 * 1024,
    },
    bash: {
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 600_000,
      maxOutputBytes: 32 * 1024,
      envAllow: [],
    },
    spill: {
      retentionDays: 7,
    },
    grep: {
      maxResults: 1_000,
      maxFileBytes: 8 * 1024 * 1024,
      maxLineChars: 500,
    },
    glob: {
      maxResults: 2_000,
    },
  },
  skills: {
    maxFileBytes: 256 * 1024,
    catalogDescriptionChars: 500,
  },
  web: {
    fetch: {
      enabled: true,
      provider: 'auto',
      timeoutMs: 15_000,
      baseUrl: null,
    },
    search: {
      enabled: true,
      timeoutMs: 15_000,
      baseUrl: null,
    },
  },
  agent: {
    // 1000 steps is large enough for big refactors while still acting as a
    // circuit-breaker against runaway API-key loops; tool calls stay uncapped
    // so parallel read batches never hit an artificial limit early. Both knobs
    // accept `null` / `0` in `builtin.json` to lift the cap completely.
    maxSteps: 1_000,
    maxToolCalls: null,
  },
};
