import { DateTime } from 'luxon'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import type VenueCandidate from '#models/venue_candidate'
import {
  alternatives,
  everyoneCanReach,
  isWithinFairness,
  suggestionBy,
  isOpenForAnswers,
  selectedVenue,
  voteOf,
  type Vote,
} from '#services/agreement_service'
import {
  firstName,
  isClaimable,
  isComing,
  linkUrl,
  presenceOf,
  startingPointWords,
  type Presence,
} from '#services/meetup_service'
import {
  joinNames,
  priceLabel,
  proposalReason,
  roughMinutes,
  timeLabel,
  venueWord,
} from '#services/meetup_text'
import { meetupEnd, proposedTime } from '#services/proposal_service'

/**
 * The meetup as one person may see it: the only shape the page, the
 * GET /m/<token>/state endpoint and the organiser's assistant read. It is
 * built here and nowhere else, so what each viewer may see (their own
 * starting point and trip, nobody else's) is decided in one place, and
 * the page can show more, or lay it out differently, without touching
 * the models.
 *
 * Bump STATE_VERSION when a field changes meaning or goes away; adding a
 * field doesn't need a bump.
 */
export const STATE_VERSION = 1

/** What the viewer can do next; the page shows exactly these. */
export type Action =
  | 'claim'
  | 'set_starting_point'
  | 'change_starting_point'
  | 'forget'
  | 'retry_proposal'
  | 'rsvp_no'
  | 'rsvp_yes'
  | 'vote_up'
  | 'vote_down'
  | 'choose_place'
  | 'change_time'
  | 'cancel'
  | 'confirm'

/**
 * Where the meetup is: gathering starting points, agreeing on a place
 * ("proposed"), confirmed, cancelled by the organiser, or ended (its time
 * has passed; worked out when the page loads, not stored).
 */
export type Phase = 'gathering' | 'proposed' | 'confirmed' | 'cancelled' | 'ended'

export interface LatLngJson {
  lat: number
  lng: number
}

export interface VenueJson {
  candidate_id: string
  place_id: string
  name: string
  /** Street and town. */
  address: string
  location: LatLngJson
  /** "Coffee shop" */
  kind: string | null
  rating: number | null
  rating_count: number | null
  /** 0 (free) to 4 */
  price_level: number | null
  /** "$$" */
  price_label: string | null
  maps_url: string | null
  website: string | null
  /** One line a day, Monday first. */
  hours: string[]
}

export type Rsvp = 'yes' | 'no'

export interface MeetupState {
  version: typeof STATE_VERSION
  meetup: {
    meetup_id: string
    title: string
    intent: string
    phase: Phase
    /** "Tue 1 Dec, between 2pm and 5pm Eastern" */
    time_label: string
    timezone: string
    link_url: string
    /** "café", "restaurant", "bar": what is looked for. */
    venue_word: string
    /** What kind of place the organiser asked for, in their words ("Italian"); null for any. */
    venue_preference: string | null
  }
  /** Who is looking, once they have picked their name (the organiser, for the assistant). */
  viewer: {
    attendee_id: string
    first_name: string
    role: string
    /** Their own starting point: never anyone else's. */
    starting_point: { label: string; location: LatLngJson } | null
    /** Coming (yes), can't make it (no), or not said yet. */
    rsvp: Rsvp | null
    /** Their vote on the place on offer. */
    vote: Vote | null
    /** What they said with a thumbs down. */
    vote_comment: string | null
    /** The place they suggested with it, if any. */
    suggestion: { name: string; address: string } | null
  } | null
  attendees: {
    attendee_id: string
    full_name: string
    first_name: string
    role: string
    presence: Presence
    /** The RSVP: coming (yes), can't make it (no), or not said yet. Changes only when they say. */
    rsvp: Rsvp | null
    /** Their vote on the place on offer; the organiser counts as up (Decision 1). */
    vote: Vote | null
    is_viewer: boolean
  }[]
  /** Full names of those yet to say where they're coming from. */
  waiting_on: string[]
  everyone_in: boolean
  /** The place on offer, once everyone is in and one was found. */
  proposal: {
    venue: VenueJson
    /** "Tue 1 Dec, 2pm Eastern" */
    time_label: string
    starts_at: string | null
    /** The viewer's own trip, rounded to 5 minutes; null for someone who hasn't picked a name. */
    your_trip_minutes: number | null
    /** "About 25 min for you by car, a similar trip for everyone." */
    reason: string
    /** Whether this is the fairest place found, or another the organiser offered instead. */
    is_fairest: boolean
    /**
     * Whether it came from a search for the venue preference: false when
     * nothing matching was fair for everyone, so it's any place of the
     * kind; null when there's no preference.
     */
    matches_preference: boolean | null
    /** The venue's hours on the day of the meetup: "Tuesday: 7:00 AM – 6:00 PM". */
    hours_that_day: string | null
    /** Thumbs up and down so far, from everyone coming. */
    /**
     * Guests' thumbs up and down so far (the organiser decides rather than
     * votes). Back to zero whenever a new place is offered.
     */
    votes: { up: number; down: number }
    /** First names of those coming who haven't voted yet. */
    awaiting: string[]
    /**
     * For the organiser only (null for anyone else): each vote from those
     * coming, with what they said on a thumbs down, to decide whether to
     * keep the place or offer another.
     */
    feedback:
      | {
          attendee_id: string
          first_name: string
          vote: Vote | null
          comment: string | null
          /**
           * The place they suggested instead, to offer with update_meetup
           * (selected_candidate_id):
           * whether it stays within the fairness limit, and whether
           * everyone coming can get there at all (it can't be offered if not).
           */
          suggestion: (VenueJson & { within_fairness: boolean; reachable: boolean }) | null
        }[]
      | null
    /**
     * For the organiser only (empty for anyone else): the other places
     * they can offer instead, fairest first (update_meetup selected_candidate_id).
     */
    alternatives: VenueJson[]
  } | null
  /** Why there is no proposal although everyone is in. */
  problem: { code: 'unavailable' | 'none_found'; message: string; next_step: string } | null
  actions: Action[]
  /** One paragraph the organiser's assistant can relay as is. */
  summary: string
}

function venueJson(candidate: VenueCandidate): VenueJson {
  const details = candidate.venueDetails()
  return {
    candidate_id: candidate.id,
    place_id: candidate.placeId,
    name: candidate.name,
    address: candidate.address,
    location: { lat: candidate.lat, lng: candidate.lng },
    kind: details.kind ?? null,
    rating: details.rating ?? null,
    rating_count: details.ratingCount ?? null,
    price_level: details.priceLevel ?? null,
    price_label: priceLabel(details.priceLevel),
    maps_url: details.mapsUrl ?? null,
    website: details.website ?? null,
    hours: details.hours ?? [],
  }
}

function suggestionJson(meetup: Meetup, attendee: Attendee) {
  const suggested = suggestionBy(meetup, attendee)
  if (!suggested) return null
  return {
    ...venueJson(suggested),
    within_fairness: isWithinFairness(meetup, suggested),
    reachable: everyoneCanReach(meetup, suggested),
  }
}

function viewerSuggestion(meetup: Meetup, viewer: Attendee, phase: Phase) {
  const mine = phase === 'gathering' ? null : suggestionBy(meetup, viewer)
  return mine && { name: mine.name, address: mine.address }
}

function rsvpOf(attendee: Attendee): Rsvp | null {
  if (attendee.state === 'declined') return 'no'
  return attendee.state === 'responded' ? 'yes' : null
}

/** Votes count only while there is a place to vote on, and only from those coming. */
function voteIn(attendee: Attendee, phase: Phase): Vote | null {
  const voting = phase === 'proposed' || phase === 'confirmed' || phase === 'ended'
  return !voting || !isComing(attendee) ? null : voteOf(attendee)
}

/** The line of the venue's hours for a weekday (1 is Monday), if the provider gave them. */
function hoursOn(venue: VenueCandidate, weekday: number | undefined): string | null {
  const hours = venue.venueDetails().hours ?? []
  if (!weekday || hours.length !== 7) return null
  return hours[weekday - 1]
}

function problemOf(meetup: Meetup): MeetupState['problem'] {
  if (meetup.proposalProblem === 'none_found') {
    const word = venueWord(meetup.intent)
    return {
      code: 'none_found',
      message: `There's no ${word} near the middle of the group that everyone can reach by car.`,
      next_step:
        "If someone can start from somewhere closer, they can change it in their row. We'll look again as soon as they save.",
    }
  }
  return {
    code: 'unavailable',
    message: "The maps service didn't answer, so we couldn't look for a place.",
    next_step: "It's usually brief. Try again in a minute.",
  }
}

function actionsFor(
  meetup: Meetup,
  viewer: Attendee | null,
  everyoneIn: boolean,
  phase: Phase
): Action[] {
  // A cancelled or ended meetup is only there to look at.
  if (phase === 'cancelled' || phase === 'ended') return []
  if (!viewer) return meetup.attendees.some(isClaimable) ? ['claim'] : []

  const actions: Action[] = []
  if (viewer.state === 'invited') actions.push('set_starting_point')
  else if (viewer.state === 'responded' && meetup.status === 'planning') {
    actions.push('change_starting_point')
  }
  if (viewer.role === 'guest') actions.push(viewer.state === 'declined' ? 'rsvp_yes' : 'rsvp_no')
  // Someone holding a claim on this device can let it go.
  if (viewer.claimToken) actions.push('forget')

  if (everyoneIn && !selectedVenue(meetup) && meetup.proposalProblem !== 'none_found') {
    actions.push('retry_proposal')
  }
  if (everyoneIn && selectedVenue(meetup) && isComing(viewer)) {
    // The organiser decides rather than votes: they count as up (Decision 1).
    // Guests can still vote after confirmation; it changes nothing then.
    if (viewer.role === 'guest') actions.push('vote_up', 'vote_down')
    else if (isOpenForAnswers(meetup)) {
      actions.push('confirm')
      if (alternatives(meetup).length > 0) actions.push('choose_place')
    }
  }
  // The organiser can move or call off the meetup from the page, as with update_meetup.
  if (viewer.role === 'organiser') actions.push('change_time', 'cancel')
  return actions
}

function summaryFor(state: Omit<MeetupState, 'summary'>): string {
  const { meetup, proposal, problem } = state
  if (meetup.phase === 'cancelled') return `${meetup.title} was cancelled.`
  if (meetup.phase === 'ended') {
    return proposal
      ? `${meetup.title} has ended. It was at ${proposal.venue.name}, ${proposal.venue.address}, on ${proposal.time_label}.`
      : `${meetup.title} has ended.`
  }
  const out = state.attendees.filter((a) => a.rsvp === 'no').map((a) => a.first_name)
  const notComing = out.length ? ` ${joinNames(out)} can't make it.` : ''
  if (!state.everyone_in) {
    const names = joinNames(state.waiting_on.map(firstName))
    return `Waiting for ${names} to add where they're coming from.${notComing}`
  }
  if (problem) {
    return `Everyone's in, but no place yet. ${problem.message} ${problem.next_step}${notComing}`
  }
  if (!proposal) return `${meetup.title}.`
  const where = `${proposal.venue.name}, ${proposal.venue.address}, on ${proposal.time_label}`
  const unmet =
    proposal.matches_preference === false
      ? ` Nothing matching "${meetup.venue_preference}" was fair for everyone, so this is the fairest ${meetup.venue_word} found.`
      : ''
  if (meetup.phase === 'confirmed') return `Confirmed: ${where}. ${proposal.reason}${notComing}`
  const { up, down } = proposal.votes
  const votes = ` ${up} thumbs up, ${down} down so far${proposal.awaiting.length ? `; ${joinNames(proposal.awaiting)} still to vote` : ''}.`
  const said = (proposal.feedback ?? [])
    .filter((f) => f.vote === 'down')
    .map(
      (f) =>
        ` ${f.first_name} gave it a thumbs down${f.comment ? `: "${f.comment}"` : '.'}` +
        (f.suggestion ? ` They suggest ${f.suggestion.name}, ${f.suggestion.address}.` : '')
    )
    .join('')
  return `Everyone's in. Proposed: ${where}. ${proposal.reason}${unmet}${votes}${said}${notComing}`
}

/**
 * The meetup as `viewer` may see it (null: someone who hasn't picked a
 * name). Needs the meetup with its attendees and venue candidates loaded.
 */
export function meetupState(meetup: Meetup, viewer: Attendee | null): MeetupState {
  const waiting = meetup.attendees.filter((a) => a.state === 'invited').map((a) => a.fullName)
  const everyoneIn = waiting.length === 0
  const venue = everyoneIn ? selectedVenue(meetup) : null
  const end = meetupEnd(meetup)
  const phase: Phase =
    meetup.status === 'cancelled'
      ? 'cancelled'
      : end && end < DateTime.now()
        ? 'ended'
        : !venue
          ? 'gathering'
          : meetup.status === 'confirmed'
            ? 'confirmed'
            : 'proposed'

  let proposal: MeetupState['proposal'] = null
  // A cancelled meetup has no place; an ended one still shows where it was.
  if (venue && phase !== 'cancelled') {
    const isFairest = venue.rank === 1
    const isOrganiser = viewer?.role === 'organiser'
    const guests = meetup.attendees.filter((a) => a.role === 'guest')
    const mine = viewer ? venue.minutesFor(viewer.id) : null
    const startsAt = proposedTime(meetup)
    proposal = {
      venue: venueJson(venue),
      time_label: timeLabel({ startAt: startsAt, timezone: meetup.timezone }),
      starts_at: startsAt?.toISO() ?? null,
      your_trip_minutes: mine === null ? null : roughMinutes(mine),
      reason: proposalReason(
        venue.allMinutes(),
        mine === null ? undefined : { minutes: mine, modeWords: 'by car' },
        isFairest
      ),
      is_fairest: isFairest,
      matches_preference: venue.matchesPreference,
      hours_that_day: hoursOn(venue, startsAt?.setZone(meetup.timezone).weekday),
      votes: {
        up: guests.filter((a) => voteIn(a, 'proposed') === 'up').length,
        down: guests.filter((a) => voteIn(a, 'proposed') === 'down').length,
      },
      awaiting: meetup.attendees
        .filter((a) => isComing(a) && voteIn(a, 'proposed') === null)
        .map((a) => firstName(a.fullName)),
      feedback: isOrganiser
        ? meetup.attendees.filter(isComing).map((a) => ({
            attendee_id: a.id,
            first_name: firstName(a.fullName),
            vote: voteIn(a, 'proposed'),
            comment: a.voteComment,
            suggestion: suggestionJson(meetup, a),
          }))
        : null,
      alternatives: isOrganiser && phase === 'proposed' ? alternatives(meetup).map(venueJson) : [],
    }
  }

  const base: Omit<MeetupState, 'summary'> = {
    version: STATE_VERSION,
    meetup: {
      meetup_id: meetup.id,
      title: meetup.title,
      intent: meetup.intent,
      phase,
      time_label: timeLabel(meetup),
      timezone: meetup.timezone,
      link_url: linkUrl(meetup),
      venue_word: venueWord(meetup.intent),
      venue_preference: meetup.venuePreference,
    },
    viewer: viewer && {
      attendee_id: viewer.id,
      first_name: firstName(viewer.fullName),
      role: viewer.role,
      starting_point:
        viewer.originLat !== null && viewer.originLng !== null
          ? {
              label: startingPointWords(viewer) ?? '',
              location: { lat: viewer.originLat, lng: viewer.originLng },
            }
          : null,
      rsvp: rsvpOf(viewer),
      vote: voteIn(viewer, phase),
      vote_comment: phase === 'gathering' ? null : viewer.voteComment,
      suggestion: viewerSuggestion(meetup, viewer, phase),
    },
    attendees: meetup.attendees.map((attendee) => ({
      attendee_id: attendee.id,
      full_name: attendee.fullName,
      first_name: firstName(attendee.fullName),
      role: attendee.role,
      presence: presenceOf(attendee),
      rsvp: rsvpOf(attendee),
      vote: voteIn(attendee, phase),
      is_viewer: attendee.id === viewer?.id,
    })),
    waiting_on: waiting,
    everyone_in: everyoneIn,
    proposal,
    problem: everyoneIn && !venue && phase === 'gathering' ? problemOf(meetup) : null,
    actions: actionsFor(meetup, viewer, everyoneIn, phase),
  }
  return { ...base, summary: summaryFor(base) }
}
