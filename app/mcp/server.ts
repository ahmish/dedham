import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { IANAZone } from 'luxon'
import { z } from 'zod'
import type Meetup from '#models/meetup'
import {
  INTENTS,
  cancelMeetup,
  changeTime,
  createMeetup,
  findMeetupById,
  type StartingPoint,
} from '#services/meetup_service'
import { meetupState } from '#services/meetup_state'
import { choosePlace, confirm } from '#services/agreement_service'
import { joinNames } from '#services/meetup_text'
import { geo } from '#services/geo/index'
import { GeoUnavailableError } from '#services/geo/types'

/**
 * The organiser's assistant talks to the service through these tools.
 * Inputs are structured and strictly validated; the service never
 * interprets free text (a venue preference goes to the maps search as
 * is, unread). Every result carries a plain-language summary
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
        'and proposes a place. Use get_meetup to check on a meetup you created, including what people ' +
        'said about the proposed place, respond_to_proposal when the organiser decides to confirm ' +
        'it or offer another place, and update_meetup when they want to change the time or cancel.',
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
        venue_preference: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe(
            'What kind of place the organiser wants, in their words, e.g. "Italian", "spicy food", ' +
              '"quiet with outdoor seating". Passed to the maps search as is to pick the places to ' +
              'compare; fairness still decides among them. If nothing matching is fair for everyone, ' +
              'any place of the kind is proposed and the result says so. Leave out for no preference.'
          ),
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
        venuePreference: input.venue_preference,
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
        "Act on the proposed place for the organiser, after reading get_meetup's proposal.feedback " +
        "(each person's thumbs up or down, and what they said on a thumbs down): 'confirm' keeps it " +
        "and confirms it for everyone; 'choose_place' offers another place instead, given as " +
        'candidate_id from proposal.alternatives (fairest first; all stay fair for everyone) or from ' +
        "a guest's proposal.feedback[].suggestion (the place they suggested; check within_fairness " +
        'and reachable), and everyone votes again. Nothing changes unless the organiser decides; only do what they asked. ' +
        'Returns the meetup as get_meetup does.',
      inputSchema: {
        meetup_id: z.string().max(64),
        response: z.enum(['confirm', 'choose_place']),
        candidate_id: z.string().max(64).optional(),
      },
    },
    async ({ meetup_id: meetupId, response, candidate_id: candidateId }) => {
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      const before = organiserState(meetup)
      if (!before.proposal || before.meetup.phase !== 'proposed') {
        return failure('no_proposal', `There's no place to answer yet. ${before.summary}`)
      }

      if (response === 'confirm') {
        await confirm(meetup)
        return result(organiserState((await findMeetupById(meetupId))!))
      }
      const next = candidateId ? await choosePlace(meetup, candidateId) : null
      if (!next) {
        return failure(
          'not_an_alternative',
          'candidate_id must be one of proposal.alternatives from get_meetup.'
        )
      }
      return result(organiserState((await findMeetupById(meetupId))!))
    }
  )

  server.registerTool(
    'update_meetup',
    {
      title: 'Change or cancel a meetup',
      description:
        "Change a meetup's time, or cancel it, for the organiser; only when they ask. Give either time " +
        '(the new agreed start or window, as for create_meetup) or cancel: true. A new time keeps the ' +
        'place on offer (or the confirmed one) and asks everyone to vote on it again. Cancelling tells ' +
        'everyone on the shared page and cannot be undone. Returns the meetup as get_meetup does.',
      inputSchema: {
        meetup_id: z.string().max(64),
        time: time.optional(),
        cancel: z.literal(true).optional(),
      },
    },
    async ({ meetup_id: meetupId, time: newTime, cancel }) => {
      if (Boolean(newTime) === Boolean(cancel)) {
        return failure('invalid_input', 'Give either time or cancel: true.')
      }
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      const before = organiserState(meetup)
      if (before.meetup.phase === 'cancelled') {
        return failure('cancelled', `${before.meetup.title} was already cancelled.`)
      }
      if (before.meetup.phase === 'ended') {
        return failure('ended', `${before.meetup.title} has already happened.`)
      }

      if (cancel) {
        await cancelMeetup(meetup)
        return result(organiserState((await findMeetupById(meetupId))!))
      }
      await changeTime(meetup, newTime!)
      const after = organiserState((await findMeetupById(meetupId))!)
      const place = after.proposal
        ? ` Everyone has been asked to vote on ${after.proposal.venue.name} again.`
        : ''
      return result({
        ...after,
        summary: `Moved to ${after.meetup.time_label}.${place} ${after.summary}`,
      })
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
