import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { IANAZone } from 'luxon'
import { z } from 'zod'
import type Meetup from '#models/meetup'
import { INTENTS, createMeetup, findMeetupById, type StartingPoint } from '#services/meetup_service'
import { meetupState } from '#services/meetup_state'
import { askForSomethingElse, confirm } from '#services/agreement_service'
import { joinNames } from '#services/meetup_text'
import { geo } from '#services/geo/index'
import { GeoUnavailableError } from '#services/geo/types'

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

const startingPoint = z
  .object({
    address: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('Town, neighbourhood or address'),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine(
    (p) => Boolean(p.address) !== (p.latitude !== undefined && p.longitude !== undefined),
    'Give either an address or both latitude and longitude'
  )

type StartingPointInput = z.infer<typeof startingPoint>

/** Turns the assistant's structured starting point into a place, or explains why not. */
async function resolveStartingPoint(
  input: StartingPointInput
): Promise<StartingPoint | CallToolResult> {
  try {
    if (input.address) {
      const place = await geo().resolveAddress(input.address)
      if (!place) return failure('invalid_input', `Couldn't find "${input.address}".`)
      return { place }
    }
    const lat = input.latitude!
    const lng = input.longitude!
    return {
      place: { lat, lng, label: await geo().labelFor(lat, lng) },
    }
  } catch (error) {
    if (error instanceof GeoUnavailableError) {
      return failure('provider_unavailable', 'Address lookup is unavailable right now.')
    }
    throw error
  }
}

function result(data: object): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function failure(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] }
}

export function buildMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'meetup-agent', version: '0.1.0' },
    {
      instructions:
        'Meetup Agent plans in-person get-togethers between the person you are helping and other people: ' +
        'coffee, breakfast, lunch, dinner, drinks, or any other meetup. ' +
        'Use create_meetup whenever they want to meet up, get together, catch up or hang out with someone in person, ' +
        'and especially when they need a time or a fair place that suits everyone. ' +
        'It returns a link they share with the people invited; the service then gathers where everyone is coming from ' +
        'and proposes a place. Use get_meetup to check on a meetup you created, and respond_to_proposal ' +
        'when the organiser wants to confirm the proposed place or asks for somewhere closer, cheaper or just different.',
    }
  )

  server.registerTool(
    'create_meetup',
    {
      title: 'Create a meetup',
      description:
        'Plan any in-person meetup between the organiser (the person you are helping) and the people they invite: ' +
        'coffee, breakfast, lunch, dinner, drinks, or anything else (a walk, a study session, a playdate). ' +
        'Use it whenever they want to meet up, get together or catch up with someone, even if they only say ' +
        '"let\'s meet" or "find somewhere between us". ' +
        'Returns a shared link; give it to the organiser to post in their chat with the invitees. ' +
        'The service later proposes a fair place once everyone has said where they are coming from.',
      inputSchema: {
        intent: z
          .enum(INTENTS)
          .default('other')
          .describe(
            'What kind of meetup it is. Use "other" for anything not listed, and give it a title ' +
              '(e.g. "Walk with Sara"); defaults to "other"'
          ),
        title: name
          .optional()
          .describe(
            'Short title; defaults to "<Kind> with <names>", e.g. "Lunch with Ahmed and Sara"'
          ),
        organiser_name: name.describe("The organiser's full name"),
        invitees: z
          .array(z.object({ full_name: name }).strict())
          .min(1)
          .max(24)
          .describe('The people invited, not including the organiser'),
        time,
        organiser_origin: startingPoint
          .optional()
          .describe(
            "Where the organiser is coming from and how they'll travel. Ask them if you can't tell; " +
              'without it they add it on the shared page.'
          ),
      },
    },
    async (input) => {
      let organiserStartingPoint: StartingPoint | undefined
      if (input.organiser_origin) {
        const resolved = await resolveStartingPoint(input.organiser_origin)
        if ('content' in resolved) return resolved
        organiserStartingPoint = resolved
      }

      const meetup = await createMeetup({
        organiserStartingPoint,
        intent: input.intent,
        title: input.title,
        organiserName: input.organiser_name,
        invitees: input.invitees.map((invitee) => ({ fullName: invitee.full_name })),
        time: input.time,
      })
      const state = organiserState(meetup)
      const guests = joinNames(input.invitees.map((invitee) => invitee.full_name.split(' ')[0]))
      return result({
        ...state,
        summary: `${state.meetup.title} is set up for ${state.meetup.time_label}. Share this link with ${guests}: ${state.meetup.link_url}`,
      })
    }
  )

  server.registerTool(
    'get_meetup',
    {
      title: 'Get a meetup',
      description:
        "Read a meetup as the organiser sees it: who has said where they're coming from, and once everyone " +
        'has, the proposed place (name, address, kind, rating, price, hours, maps link), the time, why it ' +
        "was picked, the organiser's own trip, who is coming and who can't make it, thumbs up and " +
        'down on the place and who has yet to vote, and whether it is confirmed. ' +
        'The summary can be relayed as is.',
      inputSchema: { meetup_id: z.string().max(64) },
      annotations: { readOnlyHint: true },
    },
    async ({ meetup_id: meetupId }) => {
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      return result(organiserState(meetup))
    }
  )

  server.registerTool(
    'respond_to_proposal',
    {
      title: 'Respond to the proposed place',
      description:
        "Answer the proposed place for the organiser: 'confirm' it for everyone now, or ask for something " +
        "else: 'ask_closer' (a place closer to the organiser), 'ask_cheaper', or 'ask_other' (the next " +
        'fairest place, when the organiser just wants a different one). Something else picks from ' +
        'the places already found, keeps it fair for everyone, and asks the guests to vote again. Only use what ' +
        'the organiser asked for. Returns the meetup as get_meetup does.',
      inputSchema: {
        meetup_id: z.string().max(64),
        response: z.enum(['confirm', 'ask_closer', 'ask_cheaper', 'ask_other']),
      },
    },
    async ({ meetup_id: meetupId, response }) => {
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      const organiser = meetup.attendees.find((attendee) => attendee.role === 'organiser')!
      const before = organiserState(meetup)
      if (!before.proposal || before.meetup.phase !== 'proposed') {
        return failure('no_proposal', `There's no place to answer yet. ${before.summary}`)
      }

      if (response === 'confirm') {
        await confirm(meetup)
        return result(organiserState((await findMeetupById(meetupId))!))
      }
      const want =
        response === 'ask_closer' ? 'closer' : response === 'ask_cheaper' ? 'cheaper' : 'other'
      const next = await askForSomethingElse(meetup, organiser, want)
      const after = organiserState((await findMeetupById(meetupId))!)
      if (!next) {
        return result({
          ...after,
          summary: `There's no ${want} place that stays fair for everyone, so ${before.proposal.venue.name} stays. ${after.summary}`,
        })
      }
      return result(after)
    }
  )

  return server
}

/**
 * The meetup as the organiser sees it: the caller is the organiser's
 * assistant, so their own starting point and trip are theirs to see, and
 * nobody else's are.
 */
function organiserState(meetup: Meetup) {
  const organiser = meetup.attendees.find((attendee) => attendee.role === 'organiser') ?? null
  return meetupState(meetup, organiser)
}
