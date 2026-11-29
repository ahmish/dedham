import db from '@adonisjs/lucid/services/db'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import type VenueCandidate from '#models/venue_candidate'
import { clearResponses } from '#services/meetup_service'

/**
 * Slice 4: agreeing on the place. Everyone sees the place on offer (the
 * fairest at first) and answers it: works for me, something else, or
 * can't make it. Asking for something else picks another of the places
 * already found, so planning never starts over.
 */

export const RESPONSES = ['accepted', 'declined'] as const
export type Response = (typeof RESPONSES)[number]

/** What someone can ask for instead of the place on offer. */
export const WANTS = ['closer', 'cheaper'] as const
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
 * Confirmed (Decision 1) when every guest who hasn't declined has
 * accepted, and at least one has; creating the meetup counts as the
 * organiser's acceptance. The organiser can also confirm outright.
 */
export function everyoneAgrees(meetup: Meetup): boolean {
  const guests = meetup.attendees.filter((attendee) => attendee.role === 'guest')
  const coming = guests.filter((guest) => guest.response !== 'declined')
  return coming.length > 0 && coming.every((guest) => guest.response === 'accepted')
}

/** Whether the place on offer can still be answered (not confirmed, and there is one). */
export function isOpenForAnswers(meetup: Meetup): boolean {
  return meetup.status === 'planning' && selectedVenue(meetup) !== null
}

/** An attendee answers the place on offer. Confirms the meetup when that completes it. */
export async function respond(meetup: Meetup, attendee: Attendee, response: Response) {
  if (!isOpenForAnswers(meetup)) return
  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    attendee.response = response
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
 * place resets everyone's answers, and whoever asked counts as accepting
 * it. Returns the new place, or null when nothing qualifies (the place on
 * offer stays).
 */
export async function askForSomethingElse(
  meetup: Meetup,
  attendee: Attendee,
  want: Want
): Promise<VenueCandidate | null> {
  if (!isOpenForAnswers(meetup)) return null
  const next = alternativeFor(meetup, attendee, want)
  if (!next) return null

  await db.transaction(async (trx) => {
    await clearResponses(meetup.id, trx)
    for (const other of meetup.attendees) other.response = null
    attendee.useTransaction(trx)
    attendee.response = 'accepted'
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
