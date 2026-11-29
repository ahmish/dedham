import type { HttpContext } from '@adonisjs/core/http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { DateTime } from 'luxon'
import { buildMcpServer } from '#mcp/server'
import { mcpSecretMatches } from '#mcp/secret'
import { INTENTS } from '#services/meetup_service'

/** The form, as strings, exactly as the console shows and posts it. */
interface ConsoleForm {
  intent: string
  title: string
  organiser_name: string
  invitees: string
  timezone: string
  time_mode: 'start' | 'window'
  start: string
  window_earliest: string
  window_latest: string
  origin_address: string
  venue_preference: string
}

/** A demo meetup next Tuesday afternoon, so a fresh one is one click away. */
function defaultForm(): ConsoleForm {
  const tuesday = DateTime.now()
    .setZone('America/New_York')
    .plus({ weeks: 1 })
    .set({ weekday: 2 })
    .toISODate()
  return {
    intent: 'coffee',
    title: '',
    organiser_name: 'Ahmed Abdalla',
    invitees: 'Sara Khan\nDev Patel',
    timezone: 'America/New_York',
    time_mode: 'window',
    start: `${tuesday}T16:00`,
    window_earliest: `${tuesday}T14:00`,
    window_latest: `${tuesday}T17:00`,
    origin_address: 'North Attleboro',
    venue_preference: '',
  }
}

function readForm(request: HttpContext['request']): ConsoleForm {
  // The body parser turns empty fields into null; keep them as ''.
  const field = (name: keyof ConsoleForm) => String(request.input(name) ?? '').slice(0, 2000)
  return {
    intent: field('intent'),
    title: field('title'),
    organiser_name: field('organiser_name'),
    invitees: field('invitees'),
    timezone: field('timezone'),
    time_mode: field('time_mode') === 'start' ? 'start' : 'window',
    start: field('start'),
    window_earliest: field('window_earliest'),
    window_latest: field('window_latest'),
    origin_address: field('origin_address'),
    venue_preference: field('venue_preference'),
  }
}

/** A datetime-local value ("2026-12-01T14:00") in the given zone, as ISO with offset. */
function withOffset(local: string, zone: string): string {
  return DateTime.fromISO(local, { zone }).toISO() ?? local
}

/**
 * The arguments an assistant would send to create_meetup. Deliberately
 * passes values through rather than checking them: the tool's own
 * validation is what this console exercises.
 */
function toolArguments(form: ConsoleForm) {
  const time =
    form.time_mode === 'start'
      ? { timezone: form.timezone, start: withOffset(form.start, form.timezone) }
      : {
          timezone: form.timezone,
          window: {
            earliest: withOffset(form.window_earliest, form.timezone),
            latest: withOffset(form.window_latest, form.timezone),
          },
        }

  return {
    intent: form.intent,
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    organiser_name: form.organiser_name,
    invitees: form.invitees
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((fullName) => ({ full_name: fullName })),
    time,
    ...(form.venue_preference.trim() ? { venue_preference: form.venue_preference.trim() } : {}),
    ...(form.origin_address.trim()
      ? { organiser_origin: { address: form.origin_address.trim() } }
      : {}),
  }
}

/**
 * Agent console: a hidden page that plays the organiser's assistant.
 * It calls create_meetup on the real MCP server through an in-process
 * MCP client, so the tool's validation and behaviour are exactly what an
 * assistant gets, and shows the request, the response and the new link.
 */
export default class AgentConsoleController {
  async show({ params, response, view }: HttpContext) {
    if (!mcpSecretMatches(String(params.secret))) return response.notFound()
    return view.render('pages/agent_console', this.viewData(String(params.secret), defaultForm()))
  }

  async run({ params, request, response, view }: HttpContext) {
    if (!mcpSecretMatches(String(params.secret))) return response.notFound()

    const form = readForm(request)
    const args = toolArguments(form)

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const server = buildMcpServer()
    const client = new Client({ name: 'agent-console', version: '0.1.0' })
    await server.connect(serverSide)
    await client.connect(clientSide)

    try {
      const result = await client.callTool({ name: 'create_meetup', arguments: args })
      const [first] = (result.content ?? []) as { type: string; text?: string }[]
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(first?.text ?? '{}')
      } catch {
        body = { message: first?.text }
      }

      return view.render('pages/agent_console', {
        ...this.viewData(String(params.secret), form),
        outcome: {
          isError: Boolean(result.isError),
          summary: (body.summary ?? body.message) as string | undefined,
          code: body.code as string | undefined,
          linkUrl: (body.meetup as { link_url?: string } | undefined)?.link_url,
          request: JSON.stringify({ name: 'create_meetup', arguments: args }, null, 2),
          response: JSON.stringify(body, null, 2),
        },
      })
    } finally {
      await client.close()
      await server.close()
    }
  }

  private viewData(secret: string, form: ConsoleForm) {
    return {
      secret,
      form,
      intents: INTENTS,
      timezones: [
        'America/New_York',
        'America/Chicago',
        'America/Denver',
        'America/Los_Angeles',
        'Europe/London',
      ],
    }
  }
}
