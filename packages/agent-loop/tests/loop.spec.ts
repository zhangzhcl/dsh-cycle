/**
 * Behavior of the pi-style driver: durable event sequences, tool round trips,
 * steering, follow-ups, cancellation, rejection, failures, resume and disposal.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { assistantTexts, createAgent, eventTypes, events, mountHarness, send, text, turnEndReasons, userTexts, waitForIdle } from './harness.ts'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cycle-'))
  dirs.push(dir)
  return dir
}

process.on('exit', () => { for (const dir of dirs.splice(0)) void rm(dir, { recursive: true, force: true }) })

function echoTool(name: string, onExecute?: () => void) {
  return defineTool({
    name,
    description: `test tool ${name}`,
    parameters: { value: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      onExecute?.()
      return `${name}:${args.value}`
    },
  })
}

describe('pi-style agent loop', () => {
  it('runs one text turn and logs the durable sequence the UI and resume paths read', async () => {
    const adapter = new MockAdapter([textResponse('hello there')])
    const ctx = await mountHarness({ adapter })
    try {
      const { agent } = await createAgent(ctx, 'text-turn')
      send(agent, 'hi')
      await waitForIdle(ctx, agent)

      assert.deepEqual(assistantTexts(agent), ['hello there'])
      assert.deepEqual(turnEndReasons(agent), [{ kind: 'completed' }])
      const types = eventTypes(agent)
      const seq = (type: string): number => types.indexOf(type)
      for (const required of ['agent/inbox/spliced', 'turn/start', 'step/start', 'system/message', 'user/message', 'request/header', 'assistant/message', 'step/end', 'turn/end']) {
        assert.ok(types.includes(required), `missing ${required} in ${types.join(', ')}`)
      }
      assert.ok(seq('turn/start') < seq('step/start'))
      assert.ok(seq('step/start') < seq('system/message'))
      assert.ok(seq('system/message') < seq('user/message'))
      assert.ok(seq('user/message') < seq('request/header'))
      assert.ok(seq('request/header') < seq('assistant/message'))
      assert.ok(seq('assistant/message') < seq('step/end'))
      assert.ok(seq('step/end') < seq('turn/end'))
      assert.deepEqual(userTexts(agent), ['hi'])

      const request = adapter.requests[0]
      assert.ok(request)
      assert.equal(request.messages[0]?.role, 'system')
      assert.ok(JSON.stringify(request.messages).includes('hi'))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('runs a tool round trip through ctx.tools.execute and shows the result to the next request', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('c1', 'echo', { value: 'a' }),
      toolCallResponse('c2', 'echo', { value: 'b' }),
      textResponse('done'),
    ])
    const ctx = await mountHarness({ adapter })
    try {
      ctx.tools.register(echoTool('echo'))
      const { agent } = await createAgent(ctx, 'tools')
      send(agent, 'go')
      await waitForIdle(ctx, agent)

      const types = eventTypes(agent)
      const callIndex = types.indexOf('tool/call')
      const resultIndex = types.indexOf('tool/result')
      assert.ok(callIndex > types.indexOf('step/start') && callIndex < resultIndex, types.join(', '))
      assert.equal(types.filter(type => type === 'tool/call').length, 2)
      assert.equal(types.filter(type => type === 'tool/result').length, 2)
      assert.equal(types.filter(type => type === 'step/start').length, 3)
      assert.deepEqual(turnEndReasons(agent), [{ kind: 'completed' }])
      // Two tool-call-only assistant messages precede the final text message.
      assert.deepEqual(assistantTexts(agent), ['', '', 'done'])

      const second = adapter.requests[1]
      assert.ok(second)
      const toolMessages = second.messages.filter(message => message.role === 'tool')
      assert.equal(toolMessages.length, 1)
      assert.ok(JSON.stringify(toolMessages[0]).includes('echo:a'))
      const third = adapter.requests[2]
      assert.equal(third?.messages.filter(message => message.role === 'tool').length, 2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('enters steering at the next step boundary and the following request sees it', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('c1', 'echo', { value: 'x' }),
      textResponse('addressed the steering'),
    ])
    const ctx = await mountHarness({ adapter })
    try {
      let agent!: Agent
      ctx.tools.register(echoTool('echo', () => { agent.steer(text('change of plans')) }))
      agent = (await createAgent(ctx, 'steer')).agent
      send(agent, 'start')
      await waitForIdle(ctx, agent)

      assert.ok(userTexts(agent).includes('change of plans'))
      const steeringSeq = events(agent).find(event => event.type === 'user/message' && JSON.stringify(event.data.content).includes('change of plans'))?.seq
      const secondStepStart = events(agent).filter(event => event.type === 'step/start')[1]?.seq
      assert.ok(steeringSeq !== undefined && secondStepStart !== undefined && steeringSeq > secondStepStart)
      assert.ok(JSON.stringify(adapter.requests[1]?.messages).includes('change of plans'))
      assert.deepEqual(turnEndReasons(agent), [{ kind: 'completed' }])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('opens a second turn for a follow-up and keeps turn numbering', async () => {
    const adapter = new MockAdapter([textResponse('first'), textResponse('second')])
    const ctx = await mountHarness({ adapter })
    try {
      const { agent } = await createAgent(ctx, 'followup')
      send(agent, 'one')
      await waitForIdle(ctx, agent)
      send(agent, 'two')
      await waitForIdle(ctx, agent)

      const starts = events(agent).filter(event => event.type === 'turn/start')
      assert.deepEqual(starts.map(event => event.type === 'turn/start' ? event.data.turn : 0), [1, 2])
      assert.deepEqual(assistantTexts(agent), ['first', 'second'])
      assert.deepEqual(userTexts(agent), ['one', 'two'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('cancel mid-stream keeps the streamed prefix as an interrupted message and ends the turn as aborted', async () => {
    const adapter = new MockAdapter(['hang', textResponse('after')])
    const ctx = await mountHarness({ adapter })
    try {
      const { agent } = await createAgent(ctx, 'cancel')
      send(agent, 'go')
      await new Promise(resolve => setTimeout(resolve, 30))
      agent.cancel({ kind: 'user' })
      await waitForIdle(ctx, agent)

      assert.deepEqual(assistantTexts(agent), ['partial'])
      const message = events(agent).find(event => event.type === 'assistant/message')
      assert.equal(message?.type === 'assistant/message' ? message.data.interrupted : undefined, true)
      assert.deepEqual(turnEndReasons(agent), [{ kind: 'aborted', reason: { kind: 'user' } }])

      // The agent is usable again after cancellation.
      send(agent, 'again')
      await waitForIdle(ctx, agent)
      assert.deepEqual(assistantTexts(agent), ['partial', 'after'])
      assert.equal(turnEndReasons(agent).length, 2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('closes the turn as blocked without a step when agent/pre-step rejects', async () => {
    const adapter = new MockAdapter([textResponse('never')])
    const ctx = await mountHarness({ adapter })
    try {
      ctx.on('agent/pre-step', async () => ({ kind: 'reject' as const }))
      const { agent } = await createAgent(ctx, 'reject')
      send(agent, 'nope')
      await waitForIdle(ctx, agent)

      assert.deepEqual(turnEndReasons(agent), [{ kind: 'blocked' }])
      assert.ok(!eventTypes(agent).includes('step/start'))
      assert.equal(adapter.requests.length, 0)
      assert.equal(agent.status, 'idle')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('lets a deprecated agent/request listener adjust request controls but not the model route', async () => {
    const adapter = new MockAdapter([textResponse('ok')])
    const ctx = await mountHarness({ adapter })
    try {
      ctx.on('agent/request', async (_payload, next) => ({ ...await next(), maxTokens: 4321 }))
      const { agent } = await createAgent(ctx, 'request-hook')
      send(agent, 'go')
      await waitForIdle(ctx, agent)
      assert.equal(adapter.requests[0]?.maxTokens, 4321)
      assert.deepEqual(turnEndReasons(agent), [{ kind: 'completed' }])
    } finally {
      await ctx.fiber.dispose()
    }

    const rejecting = new MockAdapter([textResponse('never')])
    const ctx2 = await mountHarness({ adapter: rejecting })
    try {
      ctx2.on('agent/request', async (_payload, next) => ({ ...await next(), provider: 'other-provider' }))
      const { agent } = await createAgent(ctx2, 'request-hook-route')
      send(agent, 'go')
      await waitForIdle(ctx2, agent)
      const [reason] = turnEndReasons(agent) as [{ kind: string; error?: { message: string } }]
      assert.equal(reason.kind, 'error')
      assert.match(reason.error?.message ?? '', /agent\/request proposed/)
      assert.equal(rejecting.requests.length, 0)
    } finally {
      await ctx2.fiber.dispose()
    }
  })

  it('ends the turn with an error and reports it when the model stream fails', async () => {
    const adapter = new MockAdapter([])
    const ctx = await mountHarness({ adapter })
    try {
      const errors: unknown[] = []
      ctx.on('agent/error', ({ error }) => { errors.push(error) })
      const { agent } = await createAgent(ctx, 'failure')
      send(agent, 'go')
      await waitForIdle(ctx, agent)

      const [reason] = turnEndReasons(agent) as [{ kind: string; error?: { message: string } }]
      assert.equal(reason.kind, 'error')
      assert.match(reason.error?.message ?? '', /script exhausted/)
      assert.equal(errors.length, 1)
      assert.ok(eventTypes(agent).includes('assistant/attempt'))
      assert.equal(agent.status, 'idle')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('resumes a persisted session, keeps its history and continues turn numbering', async () => {
    const root = await tempDir()
    const first = new MockAdapter([textResponse('first answer')])
    const ctx = await mountHarness({ adapter: first, persistenceRoot: root })
    const { agent, dispose } = await createAgent(ctx, 'persisted')
    send(agent, 'remember this')
    await waitForIdle(ctx, agent)
    await dispose()
    assert.equal(ctx.agents.get(agent.id), undefined)
    await ctx.fiber.dispose()

    const second = new MockAdapter([textResponse('second answer')])
    const resumedCtx = await mountHarness({ adapter: second, persistenceRoot: root })
    try {
      const handle = await resumedCtx.agents.resume({ resumeSessionId: agent.id })
      send(handle.agent, 'continue')
      await waitForIdle(resumedCtx, handle.agent)

      const types = eventTypes(handle.agent)
      assert.equal(types.filter(type => type === 'turn/start').length, 2)
      assert.deepEqual(assistantTexts(handle.agent), ['first answer', 'second answer'])
      assert.deepEqual(userTexts(handle.agent), ['remember this', 'continue'])
      assert.ok(types.includes('request/header'))
      assert.ok(JSON.stringify(second.requests[0]?.messages).includes('remember this'))
      await handle.dispose()
    } finally {
      await resumedCtx.fiber.dispose()
    }
  })

  it('dispose drains the live agent and removes it from the registry', async () => {
    const adapter = new MockAdapter([textResponse('x')])
    const ctx = await mountHarness({ adapter })
    const { agent, dispose } = await createAgent(ctx, 'dispose')
    send(agent, 'go')
    await waitForIdle(ctx, agent)
    await dispose()
    assert.equal(ctx.agents.get(agent.id), undefined)
    assert.equal(resumedAgentCount(ctx), 0)
    await ctx.fiber.dispose()
  })

  it('forks from a turn boundary and continues the inherited history', async () => {
    const root = await tempDir()
    const adapter = new MockAdapter([textResponse('parent answer'), textResponse('child answer')])
    const ctx = await mountHarness({ adapter, persistenceRoot: root })
    try {
      const parent = await createAgent(ctx, 'fork-parent')
      send(parent.agent, 'parent prompt')
      await waitForIdle(ctx, parent.agent)
      const turnEndSeq = events(parent.agent).filter(event => event.type === 'turn/end').at(-1)?.seq
      assert.ok(turnEndSeq !== undefined)

      const data = await parent.agent.session.readonlyView().fork('fork-child' as SessionId, { at: turnEndSeq })
      const child = await ctx.agents.createFromData(data)
      send(child.agent, 'child prompt')
      await waitForIdle(ctx, child.agent)

      assert.ok(userTexts(child.agent).includes('parent prompt'))
      assert.ok(userTexts(child.agent).includes('child prompt'))
      assert.deepEqual(assistantTexts(child.agent).at(-1), 'child answer')
      assert.ok(JSON.stringify(adapter.requests[1]?.messages).includes('parent answer'))
      const childTurns = events(child.agent).filter(event => event.type === 'turn/start').map(event => event.data.turn)
      assert.deepEqual(childTurns, [1, 2])
      assert.deepEqual(turnEndReasons(child.agent).at(-1), { kind: 'completed' })
      await child.dispose()
      await parent.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

function resumedAgentCount(ctx: { agents: { list(): unknown[] } }): number {
  return ctx.agents.list().length
}

