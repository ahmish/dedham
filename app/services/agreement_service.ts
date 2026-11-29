import db from '@adonisjs/lucid/services/db'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import type VenueCandidate from '#models/venue_candidate'
import { clearVotes, isComing } from '#services/meetup_service'

/**
 * Slice 4: agreeing on the place. Everyone coming sees the place on offer
 * (the fairest at first) and gives it a thumbs up or down; a thumbs down
 * can ask for something else, which picks another of the places already
 * found, so planning never starts over. Whether someone is coming at all
 * is their RSVP (meetup_service.setRsvp), not a vote.
 */

export const VOTES = ['up', 'down'] as const
export type Vote = (typeof VOTES)[number]

/** A vote as it counts: the organiser counts as up until they say otherwise (Decision 1). */
export function voteOf(attendee: Attendee): Vote | null {
  const given = (attendee.vote as Vote | null) ?? null
  return given ?? (attendee.role === 'organiser' ? 'up' : null)
}

/** What someone can ask for instead of the place on offer. */
export const WANTS = ['closer', 'cheaper', 'other'] as const
export type Want = (typeof WANTS)[number]

/**
 * How much longer the longest trip may get when someone asks for
 * something else: one person's preference can't cost anyone more than
 * this compared with the current pick.
 */
export const FAIRNESS_SLACK_MINUTES = 15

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
 * The place that best meets this attendee's wish, or null when no place
 * does without making anyone's trip more than FAIRNESS_SLACK_MINUTES
 * longer than the longest trip to the current place.
 * - closer: the place that most shortens their trip.
 * - cheaper: the place with the lowest price level, below the current one.
 * - other: the next fairest place after the current one (back to the
 *   fairest after the last), for someone who doesn't like the place itself.
 */
export function alternativeFor(
  meetup: Meetup,
  attendee: Attendee,
  want: Want
): VenueCandidate | null {
  const current = selectedVenue(meetup)
  if (!current) return null
  const limit = current.longestMinutes() + FAIRNESS_SLACK_MINUTES
  const fair = (meetup.venueCandidates ?? []).filter(
    (candidate) => candidate.id !== current.id && candidate.longestMinutes() <= limit
  )

  if (want === 'closer') {
    const mine = (candidate: VenueCandidate) => candidate.minutesFor(attendee.id) ?? Infinity
    const currentMine = mine(current)
    return (
      fair
        .filter((candidate) => mine(candidate) < currentMine)
        .sort((a, b) => mine(a) - mine(b) || a.longestMinutes() - b.longestMinutes())[0] ?? null
    )
  }

  if (want === 'other') {
    const byRank = fair.sort((a, b) => a.rank - b.rank)
    return byRank.find((candidate) => candidate.rank > current.rank) ?? byRank[0] ?? null
  }

  const price = (candidate: VenueCandidate) => candidate.venueDetails().priceLevel
  const currentPrice = price(current)
  if (currentPrice === undefined) return null
  return (
    fair
      .filter((candidate) => price(candidate) !== undefined && price(candidate)! < currentPrice)
      .sort((a, b) => price(a)! - price(b)! || a.longestMinutes() - b.longestMinutes())[0] ?? null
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

/** Thumbs up or down on the place on offer. Confirms the meetup when that completes it. */
export async function vote(meetup: Meetup, attendee: Attendee, choice: Vote) {
  if (!isOpenForAnswers(meetup) || !isComing(attendee)) return
  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    attendee.vote = choice
    await attendee.save()
    if (everyoneAgrees(meetup)) {
      meetup.useTransaction(trx)
      meetup.status = 'confirmed'
      await meetup.save()
    }
  })
}

/**
 * "Something else": switch to the place that best meets the wish. A new
 * place resets everyone's votes, and whoever asked counts as a thumbs up. Returns the new place, or null when nothing qualifies (the place on
 * offer stays).
 */
export async function askForSomethingElse(
  meetup: Meetup,
  attendee: Attendee,
  want: Want
): Promise<VenueCandidate | null> {
  if (!isOpenForAnswers(meetup) || !isComing(attendee)) return null
  const next = alternativeFor(meetup, attendee, want)
  if (!next) return null

  await db.transaction(async (trx) => {
    await clearVotes(meetup.id, trx)
    for (const other of meetup.attendees) other.vote = null
    attendee.useTransaction(trx)
    attendee.vote = 'up'
    await attendee.save()
    meetup.useTransaction(trx)
    meetup.selectedCandidateId = next.id
    if (everyoneAgrees(meetup)) meetup.status = 'confirmed'
    await meetup.save()
  })
  return next
}

/** The organiser confirms the place on offer, whoever has answered. */
export async function confirm(meetup: Meetup) {
  if (!isOpenForAnswers(meetup)) return
  meetup.status = 'confirmed'
  await meetup.save()
}
