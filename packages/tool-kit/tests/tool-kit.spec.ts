/**
 * tool-kit behavior: the pi-style tool contract, JSON Schema conversion, and
 * the per-agent visible-tool filter applied through the standard registry.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import ToolKit, { defineSimpleTool, jsonSchema } from '../lib/index.js'
import { createAgent, mountHarness, send, waitForIdle } from '../../agent-loop-pi/tests/harness.ts'
import { MockAdapter, textResponse } from '../../agent-loop-pi/tests/mock-adapter.ts'

const noExec = {} as ToolRunContext

describe('defineSimpleTool', () => {
  it('produces a standard definition whose execute returns its content blocks', async () => {
    const definition = defineSimpleTool({
      name: 'write',
      description: 'Write a file',
      parameters: { path: { type: 'string', required: true, description: 'Target path' } },
      async execute(args) {
        return { content: [{ type: 'text', text: `wrote ${args.path}` }] }
      },
    })
    assert.equal(definition.name, 'write')
    assert.equal(definition.description, 'Write a file')
    assert.deepEqual(definition.parameters, {
      type: 'object',
      properties: { path: { type: 'string', description: 'Target path' } },
      required: ['path'],
    })
    assert.equal(definition.isConcurrencySafe?.({ path: 'a.txt' }), true)
    const value = await definition.execute({ path: 'a.txt' }, noExec) as { content: { type: 'text'; text: string }[] }
    assert.deepEqual(value, { content: [{ type: 'text', text: 'wrote a.txt' }] })
    assert.deepEqual(definition.output.render({ path: 'a.txt' }, value), [{ type: 'text', text: 'wrote a.txt' }])
  })

  it('maps executionMode, timeout and isError onto the standard contract', async () => {
    const definition = defineSimpleTool({
      name: 'risky',
      description: '',
      parameters: {},
      executionMode: 'sequential',
      timeoutMs: 250,
      execute: () => ({ content: [{ type: 'text', text: 'boom' }], isError: true }),
    })
    assert.equal(definition.isConcurrencySafe?.({}), false)
    assert.equal(definition.timeoutMs, 250)
    await assert.rejects(
      () => definition.execute({}, noExec),
      (error: unknown) => error instanceof HarnessError && error.code === 'SIMPLE_TOOL_ERROR' && error.message === 'boom',
    )
  })

  it('rejects arguments that violate the parameter schema', async () => {
    const definition = defineSimpleTool({
      name: 'typed',
      description: '',
      parameters: { count: { type: 'integer', required: true } },
      execute: () => ({ content: [] }),
    })
    await assert.rejects(() => definition.execute({ count: 'many' }, noExec))
  })
})

describe('jsonSchema', () => {
  it('converts a JSON Schema object and folds its required list into per-property flags', () => {
    const spec = jsonSchema({
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path' },
        lines: { type: 'integer', enum: [1, 5, 10] },
        nested: { type: 'object', properties: { deep: { type: 'boolean' } }, required: ['deep'] },
        list: { type: 'array', items: { type: 'string' } },
      },
      required: ['path'],
    })
    assert.deepEqual(spec, {
      path: { type: 'string', description: 'Path', required: true },
      lines: { type: 'integer', enum: [1, 5, 10] },
      nested: {
        type: 'object',
        additionalProperties: false,
        properties: { deep: { type: 'boolean', required: true } },
      },
      list: { type: 'array', items: { type: 'string' } },
    })
  })

  it('rejects nodes outside the supported subset', () => {
    assert.throws(() => jsonSchema({ type: 'object', properties: { ref: { $ref: '#/x' } as never } }), /unsupported/)
    assert.throws(() => jsonSchema({ type: 'string' } as never), /must be an object/)
  })
})

describe('ToolKit', () => {
  it('hides denied tools from the model while keeping them registered', async () => {
    const adapter = new MockAdapter([textResponse('ok')])
    const ctx = await mountHarness({ adapter })
    try {
      await ctx.plugin(ToolKit, { deny: ['noise'] })
      ctx.tools.register(defineSimpleTool({ name: 'noise', description: 'noisy', parameters: {}, execute: () => ({ content: [] }) }))
      ctx.tools.register(defineSimpleTool({ name: 'keep', description: 'useful', parameters: {}, execute: () => ({ content: [] }) }))
      const { agent } = await createAgent(ctx, 'tool-kit')
      const visible = ctx.tools.getAll(agent).map(tool => tool.name)
      assert.ok(visible.includes('keep'))
      assert.ok(!visible.includes('noise'))

      send(agent, 'go')
      await waitForIdle(ctx, agent)
      const offered = (adapter.requests[0]?.tools ?? []).map(tool => tool.name)
      assert.ok(offered.includes('keep'))
      assert.ok(!offered.includes('noise'))
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
