/**
 * Test topology for the pi-style driver: the upstream agent-loop test
 * prerequisites, this driver in place of the upstream loop, and a scripted
 * mock model route.
 */

import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentLoopCycle, { type Config } from '../lib/index.js'
import { MockAdapter } from './mock-adapter.ts'

export const MOCK_ROUTE: AgentOptions = { provider: 'mock', model: 'mock' }

export interface HarnessOptions {
  readonly adapter: MockAdapter
  /** Directory for the JSONL persistence backend; omitted keeps sessions in memory. */
  readonly persistenceRoot?: string
  readonly config?: Partial<Config>
}

/** Mount every prerequisite, then this driver, then the mock route. */
export async function mountHarness(options: HarnessOptions): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  // The backend mounts before the driver so teardown unwinds the driver first.
  if (options.persistenceRoot !== undefined) {
    await ctx.plugin(JsonlSessionPersistence, { root: options.persistenceRoot })
  }
  await ctx.plugin(AgentLoopCycle, { maxParallelToolCalls: 10, ...options.config })
  ctx.llm.registerAdapter(['mock'], options.adapter)
  return ctx
}

export async function createAgent(
  ctx: Context,
  id: string,
  agentOptions: AgentOptions = MOCK_ROUTE,
): Promise<AgentHandle> {
  return await ctx.agents.create({ sessionId: id as SessionId, agentOptions })
}

/** Resolve once the agent reports `idle` after the current activity. */
export function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

export function text(message: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } })
}

export function send(agent: Agent, message: string): void {
  agent.followup(text(message))
}

export function events(agent: Agent): readonly SessionEvent[] {
  return agent.session.snapshotEvents()
}

export function eventTypes(agent: Agent): string[] {
  return events(agent).map(event => event.type)
}

/** Text of every `user/message` on the surface, in order. */
export function userTexts(agent: Agent): string[] {
  return events(agent)
    .flatMap(event => event.type === 'user/message' ? event.data.content : [])
    .flatMap(block => block.type === 'text' ? [block.text] : [])
}

/** `turn/end` reasons in order. */
export function turnEndReasons(agent: Agent): unknown[] {
  return events(agent)
    .filter(event => event.type === 'turn/end')
    .map(event => event.type === 'turn/end' ? event.data.reason : undefined)
}

/** Text of every committed `assistant/message`, in order. */
export function assistantTexts(agent: Agent): string[] {
  return events(agent)
    .filter(event => event.type === 'assistant/message')
    .map(event => event.type === 'assistant/message'
      ? event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      : '')
}
