import type { HttpContext } from '@adonisjs/core/http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { DateTime } from 'luxon'
import { buildMcpServer } from '#mcp/server'
import { mcpSecretMatches } from '#mcp/secret'

/**
 * Tool explorer: a hidden page, behind the MCP secret, for calling every
 * MCP tool by hand and seeing exactly what it returns. It talks to the
 * real MCP server through an in-process client, so validation and
 * behaviour are what an assistant gets. The tools are listed from the
 * server, so a new tool shows up here without changes.
 */

interface ToolInfo {
  name: string
  title?: string
  description?: string
  inputSchema: JsonSchema
}

interface JsonSchema {
  type?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  enum?: unknown[]
  const?: unknown
  default?: unknown
  items?: JsonSchema
  anyOf?: JsonSchema[]
}

/** Remembers the last meetup a tool returned, to fill in the next example. */
const MEETUP_COOKIE = 'agent_meetup_id'

/** The same afternoon next week in New York, as ISO with offset. */
function nextTuesdayAt(hour: number): string {
  return DateTime.now()
    .setZone('America/New_York')
    .plus({ weeks: 1 })
    .set({ weekday: 2, hour, minute: 0, second: 0, millisecond: 0 })
    .toISO({ suppressMilliseconds: true })!
}

/** Ready-to-run arguments for the tools we know, so each is one click from working. */
function exampleFor(tool: ToolInfo, meetupId: string): unknown {
  const id = meetupId || '<meetup_id from create_meetup>'
  switch (tool.name) {
    case 'create_meetup':
      return {
        intent: 'coffee',
        organiser_name: 'Ahmed Abdalla',
        invitees: [{ full_name: 'Sara Khan' }, { full_name: 'Dev Patel' }],
        time: {
          timezone: 'America/New_York',
          window: { earliest: nextTuesdayAt(14), latest: nextTuesdayAt(17) },
        },
      }
    case 'get_meetup':
      return { meetup_id: id }
    case 'respond_to_proposal':
      return { meetup_id: id, response: 'confirm' }
    case 'update_meetup':
      return {
        meetup_id: id,
        time: { timezone: 'America/New_York', start: nextTuesdayAt(17) },
      }
    default:
      return fromSchema(tool.inputSchema, meetupId)
  }
}

/** Placeholder arguments from a tool's input schema: its required fields, typed. */
function fromSchema(schema: JsonSchema, meetupId: string, name = ''): unknown {
  if (schema.const !== undefined) return schema.const
  if (schema.enum?.length) return schema.enum[0]
  if (schema.default !== undefined) return schema.default
  if (schema.anyOf?.length) return fromSchema(schema.anyOf[0], meetupId, name)
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        (schema.required ?? []).map((key) => [
          key,
          fromSchema(schema.properties?.[key] ?? {}, meetupId, key),
        ])
      )
    case 'array':
      return [fromSchema(schema.items ?? {}, meetupId)]
    case 'number':
    case 'integer':
      return 0
    case 'boolean':
      return false
    default:
      return name === 'meetup_id' && meetupId ? meetupId : ''
  }
}

/** Connects an in-process client to a fresh MCP server for one request. */
async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const server = buildMcpServer()
  const client = new Client({ name: 'tool-explorer', version: '0.1.0' })
  await server.connect(serverSide)
  await client.connect(clientSide)
  try {
    return await run(client)
  } finally {
    await client.close()
    await server.close()
  }
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2)

export default class AgentConsoleController {
  /** The explorer, with one tool selected (?tool=…) and its example arguments. */
  async show({ params, request, response, view }: HttpContext) {
    if (!mcpSecretMatches(String(params.secret))) return response.notFound()
    const tools = await withClient(async (client) => {
      const listed = await client.listTools()
      return listed.tools
    })
    const tool = this.pick(tools as ToolInfo[], String(request.input('tool', '')))
    const meetupId = String(request.cookie(MEETUP_COOKIE) ?? '')
    return view.render('pages/agent_console', {
      ...this.viewData(String(params.secret), tools as ToolInfo[], tool),
      args: pretty(exampleFor(tool, meetupId)),
      meetupId,
    })
  }

  /** Calls the selected tool with the arguments as typed, and shows what came back. */
  async run({ params, request, response, view }: HttpContext) {
    if (!mcpSecretMatches(String(params.secret))) return response.notFound()
    const argsText = String(request.input('arguments') ?? '').slice(0, 20_000)
    const secret = String(params.secret)

    return withClient(async (client) => {
      const listed = await client.listTools()
      const tools = listed.tools as ToolInfo[]
      const tool = this.pick(tools, String(request.input('tool', '')))
      let meetupId = String(request.cookie(MEETUP_COOKIE) ?? '')
      const page = (outcome: object) =>
        view.render('pages/agent_console', {
          ...this.viewData(secret, tools, tool),
          args: argsText,
          meetupId,
          outcome,
        })

      let args: unknown
      try {
        args = JSON.parse(argsText || '{}')
      } catch (error) {
        return page({
          isError: true,
          code: 'invalid_json',
          summary: `The arguments aren't valid JSON: ${(error as Error).message}`,
        })
      }

      const result = await client.callTool({
        name: tool.name,
        arguments: args as Record<string, unknown>,
      })
      const [first] = (result.content ?? []) as { type: string; text?: string }[]
      let body: Record<string, any>
      try {
        body = JSON.parse(first?.text ?? '{}')
      } catch {
        body = { message: first?.text }
      }

      const returnedId = body.meetup?.meetup_id
      if (typeof returnedId === 'string' && returnedId !== meetupId) {
        meetupId = returnedId
        response.cookie(MEETUP_COOKIE, meetupId, { httpOnly: true, sameSite: 'strict' })
      }
      return page({
        isError: Boolean(result.isError),
        code: body.code,
        summary: body.summary ?? body.message,
        linkUrl: body.meetup?.link_url,
        request: pretty({ name: tool.name, arguments: args }),
        response: pretty(body),
      })
    })
  }

  private pick(tools: ToolInfo[], name: string): ToolInfo {
    return tools.find((tool) => tool.name === name) ?? tools[0]
  }

  private viewData(secret: string, tools: ToolInfo[], tool: ToolInfo) {
    return {
      secret,
      tools: tools.map((t) => ({ name: t.name, title: t.title ?? t.name })),
      tool: {
        name: tool.name,
        title: tool.title ?? tool.name,
        description: tool.description ?? '',
        schema: pretty(tool.inputSchema),
      },
    }
  }
}
