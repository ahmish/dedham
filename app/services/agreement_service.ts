import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import VenueCandidate from '#models/venue_candidate'
import { clearVotes, isComing } from '#services/meetup_service'
import { geo } from '#services/geo/index'
import { isOver, proposedTime } from '#services/proposal_service'

/**
 * Slice 4: agreeing on the place. Everyone coming sees the place on offer
 * (the fairest at first) and gives it a thumbs up or down, with a comment
 * to say why on a thumbs down. Nothing changes on its own: the organiser
 * reads the votes and comments, then keeps the place (confirms it) or
 * offers another: one of the places already found, or a place a guest
 * suggested with their thumbs down. Planning never starts over. Whether someone is coming at all is their RSVP
 * (meetup_service.setRsvp), not a vote.
 */

export const VOTES = ['up', 'down'] as const
export type Vote = (typeof VOTES)[number]

/** Longest comment kept with a thumbs down. */
export const COMMENT_MAX_LENGTH = 500

/**
 * How much longer than the fairest place's longest trip another place's
 * may be for the organiser to offer it instead: one person's preference
 * can't cost anyone much more than the fairest place would.
 */
export const FAIRNESS_SLACK_MINUTES = 15

/**
 * The same limit for places that match the organiser's venue preference.
 * A preference narrows the search, so few matching places fall within
 * the usual limit and the organiser would have nothing else to offer;
 * matching places may run longer. Guests' suggestions and places that
 * don't match keep FAIRNESS_SLACK_MINUTES.
 */
export const PREFERENCE_SLACK_MINUTES = 30

/** A vote as it counts: the organiser counts as up until they say otherwise (Decision 1). */
export function voteOf(attendee: Attendee): Vote | null {
  const given = (attendee.vote as Vote | null) ?? null
  return given ?? (attendee.role === 'organiser' ? 'up' : null)
}

/** The place on offer: the selected one, or the fairest if none is selected. */
export function selectedVenue(meetup: Meetup): VenueCandidate | null {
  const candidates = meetup.venueCandidates ?? []
  return (
    candidates.find((candidate) => candidate.id === meetup.selectedCandidateId) ??
    candidates[0] ??
    null
  )
}

/** The fairest place found (rank 1), which the fairness limit is measured from. */
function fairestFound(meetup: Meetup): VenueCandidate | null {
  return (
    [...(meetup.venueCandidates ?? [])]
      .filter((candidate) => candidate.suggestedBy === null)
      .sort((a, b) => a.rank - b.rank)[0] ?? null
  )
}

/** How much longer than the fairest place's longest trip this place's may be. */
export function fairnessSlackFor(candidate: VenueCandidate): number {
  const matchesPreference = candidate.suggestedBy === null && candidate.matchesPreference === true
  return matchesPreference ? PREFERENCE_SLACK_MINUTES : FAIRNESS_SLACK_MINUTES
}

/**
 * Whether nobody's trip to this place is more than its slack (see
 * fairnessSlackFor) longer than the longest trip to the fairest place found.
 */
export function isWithinFairness(meetup: Meetup, candidate: VenueCandidate): boolean {
  const fairest = fairestFound(meetup)
  return (
    !fairest || candidate.longestMinutes() <= fairest.longestMinutes() + fairnessSlackFor(candidate)
  )
}

/**
 * The places found that the organiser can offer instead of the current
 * one, fairest first: those within the fairness limit. Guests'
 * suggestions are offered separately (suggestionBy).
 */
export function alternatives(meetup: Meetup): VenueCandidate[] {
  const current = selectedVenue(meetup)
  if (!current) return []
  return [...(meetup.venueCandidates ?? [])]
    .filter((candidate) => candidate.suggestedBy === null && candidate.id !== current.id)
    .filter((candidate) => isWithinFairness(meetup, candidate))
    .sort((a, b) => a.rank - b.rank)
}

/** The place this attendee suggested with their thumbs down, if any (and it isn't on offer). */
export function suggestionBy(meetup: Meetup, attendee: Attendee): VenueCandidate | null {
  const current = selectedVenue(meetup)
  return (
    (meetup.venueCandidates ?? []).find(
      (candidate) => candidate.suggestedBy === attendee.id && candidate.id !== current?.id
    ) ?? null
  )
}

/** A place a guest picked from the venue search. */
export interface PlaceSuggestionInput {
  placeId: string
  /** The name as the search showed it. */
  name: string
  sessionToken: string
}

/**
 * With their thumbs down, a guest suggests a specific place. It is kept
 * with everyone's trips (timed like the places found) for the organiser
 * to offer in one tap, replacing any earlier suggestion of theirs. A place
 * already among those found isn't added again. Throws GeoUnavailableError
 * when the maps provider fails.
 */
export async function suggestPlace(
  meetup: Meetup,
  attendee: Attendee,
  input: PlaceSuggestionInput
): Promise<void> {
  if (!isOpenForAnswers(meetup) || !isComing(attendee) || attendee.vote !== 'down') return
  const found = (meetup.venueCandidates ?? []).find(
    (candidate) => candidate.placeId === input.placeId && candidate.suggestedBy === null
  )
  const earlier = suggestionBy(meetup, attendee)
  if (found) {
    if (earlier) await earlier.delete()
    return
  }

  const venue = await geo().resolveVenue(input.placeId, input.sessionToken)
  if (!venue) return
  const coming = meetup.attendees.filter(isComing)
  const origins = coming.map((a) => ({
    point: { lat: a.originLat!, lng: a.originLng! },
    // Everyone by car for now (see TRAVEL_MODE in meetup_service).
    mode: 'driving' as const,
  }))
  const matrix = await geo().travelMinutes(origins, [venue], proposedTime(meetup)?.toJSDate())
  const row = matrix.map((perOrigin) => perOrigin[0])
  const minutes = Object.fromEntries(
    coming.flatMap((a, i) => (row[i] === null ? [] : [[a.id, row[i]]]))
  )
  const lastRank = Math.max(0, ...(meetup.venueCandidates ?? []).map((c) => c.rank))

  await db.transaction(async (trx) => {
    if (earlier) {
      earlier.useTransaction(trx)
      await earlier.delete()
    }
    await VenueCandidate.create(
      {
        meetupId: meetup.id,
        placeId: input.placeId,
        name: input.name,
        address: venue.address,
        lat: venue.lat,
        lng: venue.lng,
        travelMinutes: minutes,
        details: {
          mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(input.name)}&query_place_id=${encodeURIComponent(input.placeId)}`,
        },
        matchesPreference: null,
        suggestedBy: attendee.id,
        rank: lastRank + 1,
      },
      { client: trx }
    )
  })
}

/** A guest's suggestion goes when their thumbs down does. */
async function dropSuggestion(meetup: Meetup, attendee: Attendee, trx: TransactionClientContract) {
  const current = selectedVenue(meetup)
  const query = VenueCandidate.query({ client: trx })
    .where('meetup_id', meetup.id)
    .where('suggested_by', attendee.id)
  if (current) query.whereNot('id', current.id)
  await query.delete()
}

/** Whether everyone coming can get to this place (a suggestion may be out of reach for someone). */
export function everyoneCanReach(meetup: Meetup, candidate: VenueCandidate): boolean {
  return meetup.attendees.filter(isComing).every((a) => candidate.minutesFor(a.id) !== null)
}

/**
 * Confirmed (Decision 1) when everyone coming gives the place a thumbs up,
 * with at least one guest among them; the organiser counts as up unless
 * they voted down. The organiser can also confirm outright.
 */
export function everyoneAgrees(meetup: Meetup): boolean {
  const coming = meetup.attendees.filter(isComing)
  return (
    coming.some((attendee) => attendee.role === 'guest') &&
    coming.every((attendee) => voteOf(attendee) === 'up')
  )
}

/** Whether the place on offer can still be voted on (not confirmed, and there is one). */
export function isOpenForAnswers(meetup: Meetup): boolean {
  return meetup.status === 'planning' && selectedVenue(meetup) !== null && !isOver(meetup)
}

/**
 * Thumbs up or down on the place on offer. A thumbs down can carry a
 * comment for the organiser (given again without one, the earlier comment
 * stays); a thumbs up clears it. Confirms the meetup when that completes
 * it. Votes still count after confirmation, so the organiser keeps
 * hearing how people feel, but they change nothing then.
 *
 * With `toggle` (the thumbs themselves), giving the vote you already gave
 * takes it back: no vote, and its comment and suggestion go with it.
 */
export async function vote(
  meetup: Meetup,
  attendee: Attendee,
  choice: Vote,
  comment?: string,
  { toggle = false }: { toggle?: boolean } = {}
) {
  if (!selectedVenue(meetup) || !isComing(attendee) || isOver(meetup)) return
  if (toggle && attendee.vote === choice) {
    await db.transaction(async (trx) => {
      attendee.useTransaction(trx)
      attendee.vote = null
      attendee.voteComment = null
      await attendee.save()
      await dropSuggestion(meetup, attendee, trx)
    })
    return
  }
  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    attendee.vote = choice
    attendee.voteComment =
      choice === 'down' ? ((comment?.trim() || attendee.voteComment) ?? null) : null
    await attendee.save()
    if (choice === 'up') await dropSuggestion(meetup, attendee, trx)
    if (isOpenForAnswers(meetup) && everyoneAgrees(meetup)) {
      meetup.useTransaction(trx)
      meetup.status = 'confirmed'
      await meetup.save()
    }
  })
}

/**
 * The organiser offers another place instead: one of the alternatives, or
 * a guest's suggestion that everyone can reach (the organiser's call, even
 * past the fairness limit). Everyone votes again: votes, comments and the
 * other suggestions are cleared. Returns the place, or null if it can't be
 * offered.
 */
export async function choosePlace(
  meetup: Meetup,
  candidateId: string
): Promise<VenueCandidate | null> {
  if (!isOpenForAnswers(meetup)) return null
  const suggestions = meetup.attendees
    .map((attendee) => suggestionBy(meetup, attendee))
    .filter((candidate) => candidate !== null)
  const next =
    alternatives(meetup).find((candidate) => candidate.id === candidateId) ??
    suggestions.find(
      (candidate) => candidate.id === candidateId && everyoneCanReach(meetup, candidate)
    )
  if (!next) return null

  await db.transaction(async (trx) => {
    await VenueCandidate.query({ client: trx })
      .where('meetup_id', meetup.id)
      .whereNotNull('suggested_by')
      .whereNot('id', next.id)
      .delete()
    await clearVotes(meetup.id, trx)
    for (const attendee of meetup.attendees) {
      attendee.vote = null
      attendee.voteComment = null
    }
    meetup.useTransaction(trx)
    meetup.selectedCandidateId = next.id
    await meetup.save()
  })
  return next
}

/** The organiser confirms the place on offer, whoever has voted. */
export async function confirm(meetup: Meetup) {
  if (!isOpenForAnswers(meetup)) return
  meetup.status = 'confirmed'
  await meetup.save()
}
