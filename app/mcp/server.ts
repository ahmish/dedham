import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { IANAZone } from 'luxon'
import { z } from 'zod'
import { createMeetup, findMeetupById, meetupView } from '#services/meetup_service'
import { joinNames } from '#services/meetup_text'

/**
 * The organiser's assistant talks to the service through these tools.
 * Inputs are structured and strictly validated; the service never
 * interprets free text. Every result carries a plain-language summary
 * the assistant can relay as is.
 */

const name = z.string().trim().min(1).max(80)
const isoWithOffset = z.iso.datetime({ offset: true })

const time = z
  .object({
    timezone: z
      .string()
      .max(64)
      .refine(
        (zone) => IANAZone.isValidZone(zone),
        'Must be an IANA time zone, e.g. America/New_York'
      )
      .describe("The organiser's IANA time zone, e.g. America/New_York"),
    start: isoWithOffset.optional().describe('Agreed start time, ISO 8601 with offset'),
    window: z
      .object({ earliest: isoWithOffset, latest: isoWithOffset })
      .strict()
      .refine((w) => Date.parse(w.latest) > Date.parse(w.earliest), 'latest must be after earliest')
      .optional()
      .describe('A rough window when no time is agreed, e.g. next Tuesday afternoon'),
  })
  .strict()
  .refine((t) => Boolean(t.start) !== Boolean(t.window), 'Give exactly one of start or window')

function result(data: object): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function failure(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] }
}

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: 'meetup-agent', version: '0.1.0' })

  server.registerTool(
    'create_meetup',
    {
      title: 'Create a meetup',
      description:
        'Start planning a coffee meetup between the organiser (the person you are helping) and the people they invite. ' +
        'Returns a shared link; give it to the organiser to post in their chat with the invitees. ' +
        'The service later proposes a fair place once everyone has said where they are coming from.',
      inputSchema: {
        intent: z.enum(['coffee']).default('coffee'),
        title: name.optional().describe('Short title; defaults to "Coffee with <names>"'),
        organiser_name: name.describe("The organiser's full name"),
        invitees: z
          .array(z.object({ full_name: name }).strict())
          .min(1)
          .max(24)
          .describe('The people invited, not including the organiser'),
        time,
      },
    },
    async (input) => {
      const meetup = await createMeetup({
        intent: input.intent,
        title: input.title,
        organiserName: input.organiser_name,
        invitees: input.invitees.map((invitee) => ({ fullName: invitee.full_name })),
        time: input.time,
      })
      const view = meetupView(meetup)
      const guests = joinNames(input.invitees.map((invitee) => invitee.full_name.split(' ')[0]))
      return result({
        ...view,
        summary: `${view.title} is set up for ${view.time_label}. Share this link with ${guests}: ${view.link_url}`,
      })
    }
  )

  server.registerTool(
    'get_meetup',
    {
      title: 'Get a meetup',
      description:
        "Read a meetup's status: who has responded, who we are waiting on, and (later) the proposed place.",
      inputSchema: { meetup_id: z.string().max(64) },
      annotations: { readOnlyHint: true },
    },
    async ({ meetup_id: meetupId }) => {
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      return result(meetupView(meetup))
    }
  )

  return server
}
