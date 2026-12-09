/**
 * ELEVN — Lightweight AI Explanation Provider Boundary
 *
 * Isolates upstream LLM SDK details (`src/lib/groq.ts`) behind a single
 * deterministic-first interface so application services never couple directly
 * to `groq-sdk`. Groq remains the sole live provider; additional providers
 * require explicit future approval and configuration.
 */

import {
  classifyGroqError,
  getGroqClient,
  GROQ_DEFAULT_TIMEOUT_MS,
  isGroqConfigured,
  runWithGroqTimeout,
  type ClassifiedGroqError,
} from '@/lib/groq';

export type AIProviderCapability =
  | 'explanation'
  | 'structured_json'
  | 'report_narrative';

export interface AIChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIProviderCompletionRequest {
  operation: string;
  messages: AIChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  responseFormat?: 'text' | 'json_object';
  timeoutMs?: number;
  model?: string;
}

export interface AIProviderCompletionResult {
  providerId: string;
  modelUsed: string;
  content: string;
}

export interface AIProviderHealthStatus {
  providerId: string;
  configured: boolean;
  defaultModel: string;
  supportedCapabilities: readonly AIProviderCapability[];
}

export interface AIExplanationProvider {
  readonly providerId: string;
  readonly defaultModel: string;
  readonly supportedCapabilities: readonly AIProviderCapability[];
  isConfigured(): boolean;
  healthStatus(): AIProviderHealthStatus;
  classifyError(err: unknown): ClassifiedGroqError;
  generateCompletion(request: AIProviderCompletionRequest): Promise<AIProviderCompletionResult>;
}

export const DEFAULT_GROQ_MODEL_ID = 'openai/gpt-oss-120b';

export class GroqAIExplanationProvider implements AIExplanationProvider {
  readonly providerId = 'groq';
  readonly defaultModel = DEFAULT_GROQ_MODEL_ID;
  readonly supportedCapabilities: readonly AIProviderCapability[] = [
    'explanation',
    'structured_json',
    'report_narrative',
  ] as const;

  isConfigured(): boolean {
    return isGroqConfigured();
  }

  healthStatus(): AIProviderHealthStatus {
    return {
      providerId: this.providerId,
      configured: this.isConfigured(),
      defaultModel: this.defaultModel,
      supportedCapabilities: this.supportedCapabilities,
    };
  }

  classifyError(err: unknown): ClassifiedGroqError {
    return classifyGroqError(err);
  }

  async generateCompletion(
    request: AIProviderCompletionRequest
  ): Promise<AIProviderCompletionResult> {
    const groq = getGroqClient();
    const model = request.model ?? this.defaultModel;
    const completion = await runWithGroqTimeout(
      request.operation,
      () =>
        groq.chat.completions.create({
          model,
          messages: request.messages,
          temperature: request.temperature ?? 0.2,
          ...(request.maxTokens != null ? { max_tokens: request.maxTokens } : {}),
          ...(request.topP != null ? { top_p: request.topP } : {}),
          ...(request.responseFormat === 'json_object'
            ? { response_format: { type: 'json_object' as const } }
            : {}),
        }),
      request.timeoutMs ?? GROQ_DEFAULT_TIMEOUT_MS
    );

    const content = completion?.choices?.[0]?.message?.content?.trim() ?? '';
    return {
      providerId: this.providerId,
      modelUsed: model,
      content,
    };
  }
}

export interface LegacyGroqClientLike {
  chat: {
    completions: {
      create(args: {
        model: string;
        messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
        temperature?: number;
        max_tokens?: number;
        top_p?: number;
        response_format?: { type: 'json_object' };
      }): Promise<{ choices?: Array<{ message?: { content?: string | null } }> }>;
    };
  };
}

/**
 * Adapts a test stub matching the minimal Groq SDK client shape into AIExplanationProvider
 * cleanly so legacy test suites remain 100% compatible.
 */
export function wrapLegacyGroqClient(client: LegacyGroqClientLike): AIExplanationProvider {
  return {
    providerId: 'groq-test-override',
    defaultModel: DEFAULT_GROQ_MODEL_ID,
    supportedCapabilities: ['explanation', 'structured_json', 'report_narrative'],
    isConfigured: () => true,
    healthStatus: () => ({
      providerId: 'groq-test-override',
      configured: true,
      defaultModel: DEFAULT_GROQ_MODEL_ID,
      supportedCapabilities: ['explanation', 'structured_json', 'report_narrative'],
    }),
    classifyError: classifyGroqError,
    async generateCompletion(request) {
      const completion = await runWithGroqTimeout(
        request.operation,
        () =>
          client.chat.completions.create({
            model: request.model ?? DEFAULT_GROQ_MODEL_ID,
            messages: request.messages,
            temperature: request.temperature ?? 0.2,
            ...(request.maxTokens != null ? { max_tokens: request.maxTokens } : {}),
            ...(request.topP != null ? { top_p: request.topP } : {}),
            ...(request.responseFormat === 'json_object'
              ? { response_format: { type: 'json_object' as const } }
              : {}),
          }),
        request.timeoutMs ?? GROQ_DEFAULT_TIMEOUT_MS
      );
      return {
        providerId: 'groq-test-override',
        modelUsed: request.model ?? DEFAULT_GROQ_MODEL_ID,
        content: completion?.choices?.[0]?.message?.content?.trim() ?? '',
      };
    },
  };
}

let _defaultProvider: AIExplanationProvider | null = null;

export function getDefaultAIProvider(): AIExplanationProvider {
  if (!_defaultProvider) {
    _defaultProvider = new GroqAIExplanationProvider();
  }
  return _defaultProvider;
}

export function resolveAIExplanationProvider(options?: {
  providerOverride?: AIExplanationProvider;
  legacyClientOverride?: LegacyGroqClientLike;
}): AIExplanationProvider {
  if (options?.providerOverride) return options.providerOverride;
  if (options?.legacyClientOverride) return wrapLegacyGroqClient(options.legacyClientOverride);
  return getDefaultAIProvider();
}
