/**
 * pi-style tool kit: {@link defineSimpleTool} for authoring and a per-agent
 * visible-tool allow list applied through the standard `ctx.tools.restrict()`.
 *
 * @module @dsh-cycle/tool-kit
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

export { defineSimpleTool, jsonSchema, SIMPLE_TOOL_ERROR } from './simple-tool.ts'
export type {
  JsonSchemaObject,
  JsonSchemaValue,
  SimpleExecutionMode,
  SimpleTextBlock,
  SimpleTool,
  SimpleToolOutput,
  SimpleToolResult,
} from './simple-tool.ts'

/** Plugin configuration. */
export interface Config {
  /** Inherited tool names that stay visible to every agent; every other inherited tool is hidden. */
  allow?: string[]
  /** Inherited tool names hidden from every agent. */
  deny?: string[]
}

const profileConfig = z.object({
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
})

/**
 * Hides tools from the model without unloading their plugins, so runtime
 * services, UI and subagent completion notices keep working.
 */
export class ToolKit extends Service {
  static inject = ['tools', 'agents']

  static Config: z<{ allow?: string[]; deny?: string[] }, Config> = profileConfig

  readonly config: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'toolKitCycle')
    this.config = config
  }

  protected async [Service.init](): Promise<void> {
    const allow = this.config.allow ?? []
    const deny = this.config.deny ?? []
    if (allow.length === 0 && deny.length === 0) return
    const filter = { ...allow.length > 0 ? { allow } : {}, ...deny.length > 0 ? { deny } : {} }
    // `agent/created` is serial and awaited before creation resolves, so the
    // restriction is in place before the agent's first step captures its tools.
    this.ctx.on('agent/created', ({ agent }) => {
      agent.ctx.tools.restrict(filter)
    })
  }
}

export default ToolKit
