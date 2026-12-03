import type { ProviderSettings } from '../types/provider';

export type LlmProvider = Exclude<ProviderSettings['activeProvider'], 'offline'>;

export interface LlmUsage {
  provider: LlmProvider;
  inputTokens?: number;
  /** Provider-reported output. OpenAI and Azure include reasoning in this count. */
  outputTokens?: number;
  /** The cached subset of the reported input. */
  cachedInputTokens?: number;
  /** Gemini reports thoughts separately from candidate output. */
  thinkingTokens?: number;
}

export type LlmUsageCallback = (usage: Readonly<LlmUsage>) => void | Promise<void>;

export type LlmStage =
  | 'question_understanding'
  | 'transaction_understanding'
  | 'event_extraction'
  | 'image_extraction'
  | 'accounting_response'
  | 'conceptual_advisory'
  | 'grounded_synthesis'
  | 'claim_verification';

export type LlmStageUsageCallback = (stage: LlmStage, usage: Readonly<LlmUsage>) => void;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function readLlmUsage(provider: LlmProvider, metadata: unknown): LlmUsage | undefined {
  const data = asRecord(metadata);
  if (!data) return;
  const gemini = provider === 'gemini';
  const inputTokens = tokenCount(gemini ? data.promptTokenCount : data.prompt_tokens);
  const outputTokens = tokenCount(gemini ? data.candidatesTokenCount : data.completion_tokens);
  const cachedInputTokens = tokenCount(gemini ? data.cachedContentTokenCount : asRecord(data.prompt_tokens_details)?.cached_tokens);
  const thinkingTokens = tokenCount(gemini ? data.thoughtsTokenCount : asRecord(data.completion_tokens_details)?.reasoning_tokens);
  if ([inputTokens, outputTokens, cachedInputTokens, thinkingTokens].every(count => count === undefined)) return;
  return {
    provider,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(thinkingTokens === undefined ? {} : { thinkingTokens })
  };
}

export function emitLlmUsage(usage?: LlmUsage, onUsage?: LlmUsageCallback): void {
  if (!usage || !onUsage) return;
  try {
    void Promise.resolve(onUsage(Object.freeze(usage))).catch(() => undefined);
  } catch {
    // An optional telemetry observer cannot change the provider result.
  }
}
