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
  setVenuePreference,
  findMeetupById,
  ensureOrganiserClaim,
  organiserLink,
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
    { name: 'dedham', version: '0.1.0' },
    {
      instructions:
        'Dedham plans in-person get-togethers between the person you are helping and other people: ' +
        'coffee, breakfast, lunch, dinner, drinks, or any other meetup. ' +
        'Use create_meetup whenever they want to meet up, get together, catch up or hang out with someone in person, ' +
        'and especially when they need a time or a fair place that suits everyone. ' +
        'It returns a link they share with the people invited; the service then gathers where everyone is coming from ' +
        'and proposes a place. Use get_meetup to check on a meetup you created, including what people ' +
        'said about the proposed place; update_meetup when the organiser wants to confirm the place, ' +
        'offer another or change the time; and delete_meetup to cancel it.',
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
        'Also returns organiser_link, private to the organiser: opening it signs them in as the organiser on the ' +
        "page (their name can't be tapped there). Give it to the organiser only, never to guests. " +
        'The service later proposes a fair place once everyone has said where they are coming from. ' +
        'If they say what kind of place they want (Italian, spicy food, somewhere quiet), pass it as ' +
        'venue_preference.',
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
        summary:
          `${state.meetup.title} is set up for ${state.meetup.time_label}. Share this link with ${guests}: ${state.meetup.link_url}. ` +
          `Give the organiser their own link, for them only, to manage it on the page: ${state.organiser_link}`,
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
      let meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      // Meetups made before organisers were claimed at creation get a link now.
      if (!meetup.attendees.find((a) => a.role === 'organiser')?.claimToken) {
        await ensureOrganiserClaim(meetup)
        meetup = (await findMeetupById(meetupId))!
      }
      return result(organiserState(meetup))
    }
  )

  server.registerTool(
    'update_meetup',
    {
      title: 'Update a meetup',
      description:
        'Change a meetup for the organiser; only what they asked for. Give one or more of: ' +
        'venue_preference, what kind of place they want in their words (as for create_meetup; null ' +
        'for anything), which looks for places again once everyone is in, so everyone votes on a new ' +
        'proposal (not with selected_candidate_id, whose places it replaces); ' +
        "selected_candidate_id, to offer another place: one from get_meetup's proposal.alternatives " +
        "(fairest first; all stay fair for everyone) or a guest's proposal.feedback[].suggestion (check " +
        'within_fairness and reachable), and everyone votes again; time, the new agreed start or ' +
        'window as for create_meetup (the place stays, and everyone votes again); confirmed: true, to ' +
        "confirm the place on offer for everyone (read proposal.feedback first: each guest's thumbs " +
        'up or down and what they said). Applied in that order. To cancel, use delete_meetup. ' +
        'Returns the meetup as get_meetup does.',
      inputSchema: {
        meetup_id: z.string().max(64),
        venue_preference: z.string().trim().max(100).nullable().optional(),
        selected_candidate_id: z.string().max(64).optional(),
        time: time.optional(),
        confirmed: z.literal(true).optional(),
      },
    },
    async ({
      meetup_id: meetupId,
      venue_preference: preference,
      selected_candidate_id: candidateId,
      time: newTime,
      confirmed,
    }) => {
      const newPreference = preference !== undefined
      if (!newPreference && !candidateId && !newTime && !confirmed) {
        return failure(
          'invalid_input',
          'Give at least one of venue_preference, selected_candidate_id, time or confirmed.'
        )
      }
      if (newPreference && candidateId) {
        return failure(
          'invalid_input',
          'A new venue_preference replaces the places on offer, so it cannot go with selected_candidate_id.'
        )
      }
      let meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      const before = organiserState(meetup)
      const refused = overRefusal(before)
      if (refused) return refused
      if ((candidateId || (confirmed && !newPreference)) && !before.proposal) {
        return failure('no_proposal', `There's no place on offer yet. ${before.summary}`)
      }

      const done: string[] = []
      if (newPreference) {
        await setVenuePreference(meetup, preference)
        meetup = (await findMeetupById(meetupId))!
        // Said only when there is one: no preference needs no message.
        if (meetup.venuePreference) done.push(`Looking for: ${meetup.venuePreference}.`)
      }
      if (candidateId) {
        const next = await choosePlace(meetup, candidateId)
        if (!next) {
          return failure(
            'not_an_alternative',
            'selected_candidate_id must come from proposal.alternatives or a proposal.feedback suggestion.'
          )
        }
        done.push(`Everyone can now vote on ${next.name}.`)
        meetup = (await findMeetupById(meetupId))!
      }
      if (newTime) {
        await changeTime(meetup, newTime)
        meetup = (await findMeetupById(meetupId))!
        const state = organiserState(meetup)
        done.push(
          `Moved to ${state.meetup.time_label}.` +
            (state.proposal && !candidateId
              ? ` Everyone has been asked to vote on ${state.proposal.venue.name} again.`
              : '')
        )
      }
      if (confirmed) {
        if (organiserState(meetup).proposal) {
          await confirm(meetup)
          meetup = (await findMeetupById(meetupId))!
        } else {
          done.push('There was no place to confirm.')
        }
      }
      const after = organiserState(meetup)
      return result({ ...after, summary: [...done, after.summary].join(' ') })
    }
  )

  server.registerTool(
    'delete_meetup',
    {
      title: 'Cancel a meetup',
      description:
        "Cancel a meetup for the organiser; only when they ask. Everyone's shared page then says it " +
        'was cancelled, and it cannot be undone. get_meetup still returns it, as cancelled. ' +
        'Returns the meetup as get_meetup does.',
      inputSchema: { meetup_id: z.string().max(64) },
      annotations: { destructiveHint: true },
    },
    async ({ meetup_id: meetupId }) => {
      const meetup = await findMeetupById(meetupId)
      if (!meetup) return failure('not_found', 'No meetup with that id.')
      const refused = overRefusal(organiserState(meetup))
      if (refused) return refused
      await cancelMeetup(meetup)
      return result(organiserState((await findMeetupById(meetupId))!))
    }
  )

  return server
}

/**
 * The meetup as the organiser sees it: the caller is the organiser's
 * assistant, so their own starting point and trip are theirs to see, and
 * nobody else's are.
 */
/** A cancelled or ended meetup can't be changed any more. */
function overRefusal(state: ReturnType<typeof organiserState>): CallToolResult | null {
  if (state.meetup.phase === 'cancelled') {
    return failure('cancelled', `${state.meetup.title} was already cancelled.`)
  }
  if (state.meetup.phase === 'ended') {
    return failure('ended', `${state.meetup.title} has already happened.`)
  }
  return null
}

/**
 * The meetup as the organiser sees it, with their private organiser link:
 * opening it signs a browser in as the organiser (nobody can claim the
 * organiser's name on the shared page). For the organiser only, never
 * for guests.
 */
function organiserState(meetup: Meetup) {
  const organiser = meetup.attendees.find((attendee) => attendee.role === 'organiser') ?? null
  return { ...meetupState(meetup, organiser), organiser_link: organiserLink(meetup) }
}
