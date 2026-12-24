/**
 * pi-style tool authoring on top of the standard `defineTool`: a tool is a
 * name, a description, a parameter schema and an `execute` that returns
 * content blocks directly. The generated definition keeps the full upstream
 * pipeline (policy, approval, guards, logging, UI replay).
 *
 * @module @dsh-cycle/tool-kit/simple-tool
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferArgs, InferValue, ParameterSchemaSpec, ToolDefinition, ToolRunContext, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** One text content block, as pi tools return. */
export interface SimpleTextBlock {
  type: 'text'
  text: string
}

/** What a pi-style `execute` returns. */
export interface SimpleToolResult {
  content: SimpleTextBlock[]
  /** Report an ordinary tool failure; the turn continues with an error result. */
  isError?: boolean
}

/** pi execution modes: `sequential` tools never run beside sibling calls, `parallel` ones may. */
export type SimpleExecutionMode = 'sequential' | 'parallel'

/** pi-style tool declaration. */
export interface SimpleTool<S extends ParameterSchemaSpec = ParameterSchemaSpec> {
  name: string
  description: string
  parameters: S
  /** Parallel by default, like pi; declare `sequential` for tools that mutate shared state. */
  executionMode?: SimpleExecutionMode
  /** Cooperative execution timeout; omitted means no tool-owned timeout. */
  timeoutMs?: number
  execute(args: InferArgs<S>, exec: ToolRunContext): SimpleToolResult | Promise<SimpleToolResult>
}

/** Output value every simple tool persists: the content blocks it returned. */
export type SimpleToolOutput = InferValue<typeof SIMPLE_OUTPUT_SCHEMA>

/** Failure code carried by every `isError` result a simple tool returns. */
export const SIMPLE_TOOL_ERROR = 'SIMPLE_TOOL_ERROR'

/** The single output contract of a simple tool; the value is the content itself. */
const SIMPLE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    content: {
      type: 'array',
      required: true,
      description: 'Content blocks returned to the model.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: { type: 'string', required: true, enum: ['text'] },
          text: { type: 'string', required: true },
        },
      },
    },
  },
} as const satisfies ValueSchemaSpec

/**
 * Declare a pi-style tool as a standard `ToolDefinition`.
 * @param tool - name, description, parameter schema, execution mode and the pi-style `execute`.
 * @returns the definition to pass to `ctx.tools.register()`.
 */
export function defineSimpleTool<S extends ParameterSchemaSpec>(tool: SimpleTool<S>): ToolDefinition {
  const executionMode: SimpleExecutionMode = tool.executionMode ?? 'parallel'
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    ...tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs },
    output: {
      schema: SIMPLE_OUTPUT_SCHEMA,
      render: (_args, value): ContentBlock[] => value.content,
    },
    isConcurrencySafe: () => executionMode === 'parallel',
    async execute(args, exec) {
      const result = await tool.execute(args, exec)
      if (result.isError === true) {
        const text = result.content.map(block => block.text).join('\n')
        throw new HarnessError(text.length > 0 ? text : `tool "${tool.name}" failed`, SIMPLE_TOOL_ERROR)
      }
      return { content: result.content }
    },
  })
}

/** Annotation fields every JSON Schema node may carry; copied verbatim. */
interface JsonSchemaAnnotations {
  description?: string
  title?: string
  default?: JsonValue
  examples?: JsonValue
}

/** A JSON Schema object as emitted by typebox, zod-to-json-schema or hand-written. */
export interface JsonSchemaObject extends JsonSchemaAnnotations {
  type: 'object'
  properties?: Record<string, JsonSchemaValue>
  required?: readonly string[]
  additionalProperties?: boolean
}

/** The JSON Schema subset {@link jsonSchema} converts. */
export type JsonSchemaValue =
  | ({ type: 'string'; enum?: readonly string[]; const?: string } & JsonSchemaAnnotations)
  | ({ type: 'number'; enum?: readonly number[]; const?: number } & JsonSchemaAnnotations)
  | ({ type: 'integer'; enum?: readonly number[]; const?: number } & JsonSchemaAnnotations)
  | ({ type: 'boolean'; enum?: readonly boolean[]; const?: boolean } & JsonSchemaAnnotations)
  | ({ type: 'null'; enum?: readonly null[]; const?: null } & JsonSchemaAnnotations)
  | ({ type: 'array'; items?: JsonSchemaValue } & JsonSchemaAnnotations)
  | JsonSchemaObject
  | ({ oneOf: readonly [JsonSchemaValue, JsonSchemaValue, ...JsonSchemaValue[]] } & JsonSchemaAnnotations)

type ParameterPropertySpec = ParameterSchemaSpec[string]

const ANNOTATIONS = ['description', 'title', 'default', 'examples'] as const

function annotations(schema: object): JsonSchemaAnnotations {
  const out: Record<string, JsonValue | undefined> = {}
  for (const key of ANNOTATIONS) {
    if (Object.hasOwn(schema, key)) out[key] = Reflect.get(schema, key) as JsonValue
  }
  return out
}

/** Convert one JSON Schema node into a dsh value schema spec. */
function convertValue(schema: JsonSchemaValue): ParameterPropertySpec {
  if ('oneOf' in schema) {
    const [first, second, ...rest] = schema.oneOf.map(convertValue)
    if (first === undefined || second === undefined) throw new TypeError('jsonSchema(): oneOf needs at least two branches')
    return { ...annotations(schema), oneOf: [first, second, ...rest] }
  }
  switch (schema.type) {
    case 'string':
      return { ...annotations(schema), type: 'string', ...schema.enum === undefined ? {} : { enum: schema.enum }, ...schema.const === undefined ? {} : { const: schema.const } }
    case 'number':
      return { ...annotations(schema), type: 'number', ...schema.enum === undefined ? {} : { enum: schema.enum }, ...schema.const === undefined ? {} : { const: schema.const } }
    case 'integer':
      return { ...annotations(schema), type: 'integer', ...schema.enum === undefined ? {} : { enum: schema.enum }, ...schema.const === undefined ? {} : { const: schema.const } }
    case 'boolean':
      return { ...annotations(schema), type: 'boolean', ...schema.enum === undefined ? {} : { enum: schema.enum }, ...schema.const === undefined ? {} : { const: schema.const } }
    case 'null':
      return { ...annotations(schema), type: 'null', ...schema.enum === undefined ? {} : { enum: schema.enum }, ...schema.const === undefined ? {} : { const: schema.const } }
    case 'array':
      return {
        ...annotations(schema),
        type: 'array',
        ...schema.items === undefined ? {} : { items: convertValue(schema.items) },
      }
    case 'object':
      return {
        ...annotations(schema),
        type: 'object',
        additionalProperties: schema.additionalProperties ?? false,
        ...schema.properties === undefined ? {} : { properties: convertProperties(schema) },
      }
    default:
      throw new TypeError(`jsonSchema(): unsupported node ${JSON.stringify(schema)}`)
  }
}

/** Convert an object node's properties, folding its `required` list into per-property flags. */
function convertProperties(schema: JsonSchemaObject): ParameterSchemaSpec {
  const required = new Set(schema.required ?? [])
  const spec: Record<string, ParameterPropertySpec> = {}
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    const converted = convertValue(property)
    spec[key] = required.has(key) ? { ...converted, required: true } : converted
  }
  return spec as ParameterSchemaSpec
}

/**
 * Convert a JSON Schema object (for example typebox output) into the dsh
 * parameter spec `defineTool` and {@link defineSimpleTool} accept.
 * @param schema - an object node whose `required` entries mark required properties.
 * @returns the equivalent `ParameterSchemaSpec`.
 * @throws when a node uses a construct outside the supported subset.
 */
export function jsonSchema(schema: JsonSchemaObject): ParameterSchemaSpec {
  if (schema.type !== 'object') throw new TypeError('jsonSchema(): the parameter schema must be an object node')
  return convertProperties(schema)
}
