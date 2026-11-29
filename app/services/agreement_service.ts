import db from '@adonisjs/lucid/services/db'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import type VenueCandidate from '#models/venue_candidate'
import { clearVotes, isComing } from '#services/meetup_service'

/**
 * Slice 4: agreeing on the place. Everyone coming sees the place on offer
 * (the fairest at first) and gives it a thumbs up or down, with a comment
 * to say why on a thumbs down. Nothing changes on its own: the organiser
 * reads the votes and comments, then keeps the place (confirms it) or
 * picks another of the places already found, so planning never starts
 * over. Whether someone is coming at all is their RSVP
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

/**
 * The places the organiser can offer instead of the current one, fairest
 * first: every place found whose longest trip is within
 * FAIRNESS_SLACK_MINUTES of the fairest place's.
 */
export function alternatives(meetup: Meetup): VenueCandidate[] {
  const candidates = [...(meetup.venueCandidates ?? [])].sort((a, b) => a.rank - b.rank)
  const current = selectedVenue(meetup)
  if (!current || candidates.length === 0) return []
  const limit = candidates[0].longestMinutes() + FAIRNESS_SLACK_MINUTES
  return candidates.filter(
    (candidate) => candidate.id !== current.id && candidate.longestMinutes() <= limit
  )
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
  return meetup.status === 'planning' && selectedVenue(meetup) !== null
}

/**
 * Thumbs up or down on the place on offer. A thumbs down can carry a
 * comment for the organiser (given again without one, the earlier comment
 * stays); a thumbs up clears it. Confirms the meetup when that completes
 * it. Votes still count after confirmation, so the organiser keeps
 * hearing how people feel, but they change nothing then.
 */
export async function vote(meetup: Meetup, attendee: Attendee, choice: Vote, comment?: string) {
  if (!selectedVenue(meetup) || !isComing(attendee)) return
  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    attendee.vote = choice
    attendee.voteComment =
      choice === 'down' ? ((comment?.trim() || attendee.voteComment) ?? null) : null
    await attendee.save()
    if (isOpenForAnswers(meetup) && everyoneAgrees(meetup)) {
      meetup.useTransaction(trx)
      meetup.status = 'confirmed'
      await meetup.save()
    }
  })
}

/**
 * The organiser offers another of the places found instead. Everyone
 * votes again (votes and comments are cleared). Returns the place, or
 * null if it isn't one of the alternatives.
 */
export async function choosePlace(
  meetup: Meetup,
  candidateId: string
): Promise<VenueCandidate | null> {
  if (!isOpenForAnswers(meetup)) return null
  const next = alternatives(meetup).find((candidate) => candidate.id === candidateId)
  if (!next) return null

  await db.transaction(async (trx) => {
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
