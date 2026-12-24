/**
 * Dev-only keyless model route exercising the tool path of a driver. The first
 * call of a session emits one `read` tool call; once the history ends with a
 * tool result, every call answers with the configured text.
 *
 * @module @dsh-cycle/llm-mock-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'

export const MOCK_PROVIDER = 'mock-tools'
export const MOCK_MODEL = 'mock'

export const name = 'llm-mock-tools'
export const inject = ['llm']

export interface Config {
  /** Text returned once the tool result is in the history. */
  reply: string
  /** File the first call asks the `read` tool for. */
  filePath: string
}

export const Config: z<Config> = z.object({
  reply: z.string().min(1).default('dsh-cycle mock-tools: tool round trip complete.'),
  filePath: z.string().min(1).default('package.json'),
})

class MockToolsAdapter extends LlmAdapter {
  constructor(private readonly config: Config) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Mock (tools)' }
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MOCK_MODEL, name: 'Mock model (tools)', inputModalities: ['text'] }])
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    const last = options.messages.at(-1)
    if (last?.role === 'tool') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: this.config.reply }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: this.config.reply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const id = brandString<ToolCallId>('mock-call-1')
    const arguments_ = JSON.stringify({ file_path: this.config.filePath, limit: 1 })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: 'read', argumentsDelta: arguments_ }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'read', arguments: arguments_ } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

/** Register the mock route for this plugin's lifetime. */
export function apply(ctx: Context, config: Config): void {
  ctx.llm.registerAdapter([MOCK_PROVIDER], new MockToolsAdapter(config))
}
