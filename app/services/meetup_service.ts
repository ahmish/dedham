import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import env from '#start/env'
import Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import VenueCandidate from '#models/venue_candidate'
import { joinNames } from '#services/meetup_text'
import type { ResolvedPlace } from '#services/geo/types'
import { isOver, tryRankVenues, type RankedVenue } from '#services/proposal_service'

/**
 * Every trip is timed by car for now. Letting people choose how they
 * travel let them pull the meetup towards themselves (say "walking" and
 * the place moves to you), so the choice is out until that is solved: see
 * "Open problem: travel modes" in the execution plan. The column stays and
 * always holds 'driving'.
 */
export const TRAVEL_MODE = 'driving' as const

/**
 * What kind of get-together it is. The prototype plans every kind the
 * same way; the kind sets the default title and, from Slice 3, which
 * places to look for. "other" covers anything that doesn't fit (a walk,
 * a study session, a playdate).
 */
export const INTENTS = ['coffee', 'breakfast', 'lunch', 'dinner', 'drinks', 'other'] as const
export type Intent = (typeof INTENTS)[number]

/** First word of the default title: "Lunch with Ahmed, Sara and Dev" */
const INTENT_TITLE_WORDS: Record<Intent, string> = {
  coffee: 'Coffee',
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  drinks: 'Drinks',
  other: 'Meetup',
}

export interface StartingPoint {
  place: ResolvedPlace
}

export interface CreateMeetupInput {
  title?: string
  intent: Intent
  /** What kind of place, in the organiser's words: "Italian", "spicy food". */
  venuePreference?: string
  organiserName: string
  invitees: { fullName: string }[]
  organiserStartingPoint?: StartingPoint
  time: {
    timezone: string
    start?: string
    window?: { earliest: string; latest: string }
  }
}

function newLinkToken(): string {
  return randomBytes(24).toString('base64url')
}

export function linkUrl(meetup: Meetup): string {
  return `${env.get('APP_URL')}/m/${meetup.linkToken}`
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0]
}

export async function createMeetup(input: CreateMeetupInput): Promise<Meetup> {
  const everyone = [input.organiserName, ...input.invitees.map((invitee) => invitee.fullName)]
  const title =
    input.title ?? `${INTENT_TITLE_WORDS[input.intent]} with ${joinNames(everyone.map(firstName))}`

  return db.transaction(async (trx) => {
    const meetup = new Meetup().useTransaction(trx)
    meetup.merge({
      linkToken: newLinkToken(),
      title,
      intent: input.intent,
      venuePreference: input.venuePreference?.trim() || null,
      startAt: input.time.start ? DateTime.fromISO(input.time.start) : null,
      windowStart: input.time.window ? DateTime.fromISO(input.time.window.earliest) : null,
      windowEnd: input.time.window ? DateTime.fromISO(input.time.window.latest) : null,
      timezone: input.time.timezone,
      status: 'planning',
    })
    await meetup.save()

    const organiserStart = input.organiserStartingPoint
    await meetup.related('attendees').createMany(
      everyone.map((fullName, position) => ({
        fullName,
        role: position === 0 ? 'organiser' : 'guest',
        state: 'invited',
        position,
        // The organiser is claimed from the start: nobody can take the name on
        // the page; they come in through /create's browser or their organiser link.
        ...(position === 0 ? { claimToken: newClaimToken(), claimedAt: DateTime.now() } : {}),
        ...(position === 0 && organiserStart ? startingPointColumns(organiserStart) : {}),
      }))
    )

    await meetup.load('attendees')
    return meetup
  })
}

function startingPointColumns({ place }: StartingPoint) {
  return {
    originLat: place.lat,
    originLng: place.lng,
    originLabel: place.label,
    travelMode: TRAVEL_MODE,
    state: 'responded',
    respondedAt: DateTime.now(),
  }
}

/**
 * Who's in: everyone who has said where they're coming from, or that they
 * can't make it. The places are looked for once everyone is in.
 */
export function isIn(attendee: Attendee): boolean {
  return attendee.state !== 'invited'
}

/** Coming, with a starting point: the people the place is fair for. */
export function isComing(attendee: Attendee): boolean {
  return attendee.state === 'responded'
}

/**
 * An attendee says where they're coming from (or changes it). `attendee`
 * is one of `meetup.attendees`.
 */
export async function setStartingPoint(
  meetup: Meetup,
  attendee: Attendee,
  start: StartingPoint
): Promise<void> {
  // Cancelled or ended: nothing about it changes any more.
  if (isOver(meetup)) return
  attendee.merge(startingPointColumns(start))
  // Once confirmed, the place stands: only the starting point changes.
  if (meetup.status === 'confirmed') {
    await attendee.save()
    return
  }
  await saveAndPropose(meetup, attendee)
}

/**
 * The RSVP: whether a guest is coming at all. Can't make it keeps their
 * starting point, so coming after all needs nothing re-entered. Until the
 * place is confirmed, the group has changed, so the place is looked for
 * again; once confirmed it stands, and only the RSVP changes.
 */
export async function setRsvp(meetup: Meetup, attendee: Attendee, coming: boolean) {
  if (attendee.role === 'organiser' || isOver(meetup)) return
  if (coming === (attendee.state !== 'declined')) return
  attendee.merge({
    state: !coming ? 'declined' : attendee.originLat === null ? 'invited' : 'responded',
    vote: null,
    voteComment: null,
  })
  if (meetup.status === 'confirmed') {
    await attendee.save()
    return
  }
  await saveAndPropose(meetup, attendee)
}

/**
 * Save a change to who's in. When that makes everyone in, the places are
 * ranked first and saved in the same transaction, so no page ever sees
 * everyone in without the proposal that goes with it (unless the maps
 * provider failed: then the page offers to try again).
 */
async function saveAndPropose(meetup: Meetup, attendee: Attendee) {
  const everyoneIn = meetup.attendees.every(isIn)
  const ranked = everyoneIn ? await tryRankVenues(meetup, meetup.attendees.filter(isComing)) : []

  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    await attendee.save()
    await saveProposal(meetup, ranked, everyoneIn, trx)
  })
}

/**
 * The organiser says what kind of place they want after creating the
 * meetup (null: anything of the kind). Once everyone is in, the places are
 * looked for again with it: a new proposal, so everyone votes again and a
 * confirmed meetup goes back to agreeing.
 */
export async function setVenuePreference(meetup: Meetup, preference: string | null) {
  meetup.venuePreference = preference?.trim() || null
  await meetup.save()
  await proposeAgain(meetup)
}

/**
 * Look for a place again once everyone is in (a new venue preference).
 * Starts the agreeing over, even on a confirmed meetup. Never on a
 * cancelled or ended one.
 */
export async function proposeAgain(meetup: Meetup): Promise<void> {
  if (isOver(meetup) || !meetup.attendees.every(isIn)) return
  const ranked = await tryRankVenues(meetup, meetup.attendees.filter(isComing))
  await db.transaction((trx) => saveProposal(meetup, ranked, true, trx))
}

/**
 * "Try again" on the page: only while everyone is in but no place was
 * found to offer for a reason other than there being none (the maps
 * provider failed, or no search ran), exactly when the page offers it.
 * So it can't reset a proposal, a confirmation or a cancellation, nor be
 * used to run up maps searches. Returns whether it searched.
 */
export async function retryProposal(meetup: Meetup): Promise<boolean> {
  const stuck =
    meetup.status === 'planning' &&
    meetup.selectedCandidateId === null &&
    meetup.proposalProblem !== 'none_found' &&
    meetup.attendees.every(isIn)
  if (!stuck) return false
  await proposeAgain(meetup)
  return true
}

/**
 * Replace the meetup's candidates with these, best first. `ranked` is null
 * when the maps provider failed. When everyone is in but there is nothing
 * to propose, the meetup notes why, so the page can say what to do next.
 */
async function saveProposal(
  meetup: Meetup,
  ranked: RankedVenue[] | null,
  everyoneIn: boolean,
  trx: TransactionClientContract
) {
  await VenueCandidate.query({ client: trx }).where('meetup_id', meetup.id).delete()
  const saved: VenueCandidate[] = []
  for (const [index, { venue, minutes, matchesPreference }] of (ranked ?? []).entries()) {
    saved.push(
      await VenueCandidate.create(
        {
          meetupId: meetup.id,
          placeId: venue.placeId,
          name: venue.name,
          address: venue.address,
          lat: venue.lat,
          lng: venue.lng,
          travelMinutes: minutes,
          details: venue.details,
          matchesPreference,
          rank: index + 1,
        },
        { client: trx }
      )
    )
  }

  // A new proposal (or none) starts the agreeing over.
  await clearVotes(meetup.id, trx)
  meetup.useTransaction(trx)
  meetup.merge({
    status: 'planning',
    selectedCandidateId: saved[0]?.id ?? null,
    proposalProblem: !everyoneIn
      ? null
      : ranked === null
        ? 'unavailable'
        : ranked.length === 0
          ? 'none_found'
          : null,
  })
  await meetup.save()
}

/** The time, as create_meetup takes it: an agreed start, or a rough window. */
export type MeetupTime = CreateMeetupInput['time']

/**
 * Slice 5: the organiser moves the meetup. A place on offer (or confirmed)
 * stays, since trips are timed without traffic, but everyone votes on it
 * again at the new time: votes, comments and suggestions are cleared and a
 * confirmed meetup goes back to agreeing. Does nothing to a cancelled one.
 * Load the meetup again afterwards.
 */
export async function changeTime(meetup: Meetup, time: MeetupTime): Promise<void> {
  if (meetup.status === 'cancelled') return
  await db.transaction(async (trx) => {
    meetup.useTransaction(trx)
    meetup.merge({
      startAt: time.start ? DateTime.fromISO(time.start) : null,
      windowStart: time.window ? DateTime.fromISO(time.window.earliest) : null,
      windowEnd: time.window ? DateTime.fromISO(time.window.latest) : null,
      timezone: time.timezone,
      status: 'planning',
    })
    await meetup.save()
    await clearVotes(meetup.id, trx)
    // Suggestions go with the votes; the place on offer stays, even if it was one.
    const suggestions = VenueCandidate.query({ client: trx })
      .where('meetup_id', meetup.id)
      .whereNotNull('suggested_by')
    if (meetup.selectedCandidateId) suggestions.whereNot('id', meetup.selectedCandidateId)
    await suggestions.delete()
  })
}

/** Slice 5: the organiser calls it off. The page then says so and offers nothing more. */
export async function cancelMeetup(meetup: Meetup): Promise<void> {
  meetup.status = 'cancelled'
  await meetup.save()
}

/** Nobody has voted on the place on offer (it is new, or there is none). */
export async function clearVotes(meetupId: string, trx?: TransactionClientContract) {
  await (trx ?? db)
    .from('attendees')
    .where('meetup_id', meetupId)
    .update({ vote: null, vote_comment: null, updated_at: new Date() })
}

/**
 * Where an attendee stands, as every surface shows it (their RSVP):
 * "open" (nobody has claimed them), "claimed" (someone has, but hasn't
 * answered yet), "responded" (coming, with a starting point) or
 * "declined" (can't make it).
 */
export type Presence = 'open' | 'claimed' | 'responded' | 'declined'

export function presenceOf(attendee: Attendee): Presence {
  if (attendee.state === 'declined') return 'declined'
  if (attendee.state !== 'invited') return 'responded'
  return isClaimHeld(attendee) ? 'claimed' : 'open'
}

/**
 * How long a claim holds a name before a starting point is given. After
 * that the name is free to tap again, so it can't stay stuck on
 * "Responding…" when the device that took it never answers. The device
 * keeps the claim until someone else takes the name.
 */
export const CLAIM_HOLD_MINUTES = 10

function claimCutoff(): DateTime {
  return DateTime.now().minus({ minutes: CLAIM_HOLD_MINUTES })
}

/**
 * Someone has claimed this attendee and still holds it: a guest's claim
 * lapses after CLAIM_HOLD_MINUTES without an answer, the organiser's
 * never does (the organiser's powers must not pass to whoever taps the
 * name later).
 */
function isClaimHeld(attendee: Attendee): boolean {
  if (attendee.claimToken === null) return false
  if (attendee.role === 'organiser') return true
  return attendee.claimedAt !== null && attendee.claimedAt > claimCutoff()
}

/**
 * Someone can claim an attendee on the shared page only while nobody holds
 * a claim on it and it hasn't responded or declined (an organiser whose
 * assistant gave their starting point has responded; claiming them would
 * show it).
 */
export function isClaimable(attendee: Attendee): boolean {
  // Never the organiser: their powers must not go to whoever taps the name.
  return attendee.role === 'guest' && attendee.state === 'invited' && !isClaimHeld(attendee)
}

function newClaimToken(): string {
  return randomBytes(24).toString('base64url')
}

/** The organiser's own attendee. */
export function organiserOf(meetup: Meetup): Attendee {
  return meetup.attendees.find((attendee) => attendee.role === 'organiser')!
}

/**
 * The organiser's private link: opening it in any browser signs that
 * browser in as the organiser. For the organiser's assistant to hand them;
 * never shown to guests. Null until the organiser has a claim (see
 * ensureOrganiserClaim).
 */
export function organiserLink(meetup: Meetup): string | null {
  const token = organiserOf(meetup).claimToken
  return token ? `${linkUrl(meetup)}/organiser/${token}` : null
}

/** Give the organiser a claim if they have none (meetups made before claims were made at creation). */
export async function ensureOrganiserClaim(meetup: Meetup): Promise<void> {
  const organiser = organiserOf(meetup)
  if (organiser.claimToken) return
  organiser.merge({ claimToken: newClaimToken(), claimedAt: DateTime.now() })
  await organiser.save()
}

/**
 * Claim an attendee for one device. Returns the token for that device's
 * cookie, or null if someone else got there first. The check and the
 * claim are one update, so two people tapping the same name at once
 * can't both win.
 */
export async function claimAttendee(attendee: Attendee): Promise<string | null> {
  const token = newClaimToken()
  const claimed = await db
    .from('attendees')
    .where('id', attendee.id)
    .where('role', 'guest')
    .where('state', 'invited')
    .where((query) =>
      query.whereNull('claim_token').orWhere((lapsed) =>
        // Only a guest's claim lapses (see isClaimHeld).
        lapsed
          .where('role', 'guest')
          .where((old) =>
            old.whereNull('claimed_at').orWhere('claimed_at', '<', claimCutoff().toJSDate())
          )
      )
    )
    .update({ claim_token: token, claimed_at: new Date(), updated_at: new Date() }, ['id'])
  return claimed.length === 1 ? token : null
}

/**
 * "Not me": the attendee is free to claim again and back to not having
 * responded (or declined), with their starting point cleared.
 *
 * While the meetup is being planned, someone is no longer in, so the
 * proposal (or why there is none) no longer stands. A confirmed meetup
 * keeps its place, and a cancelled or ended one changes in no way (the
 * page only forgets who this browser was).
 */
export async function releaseAttendee(meetup: Meetup, attendee: Attendee): Promise<void> {
  if (isOver(meetup)) return
  await db.transaction(async (trx) => {
    if (meetup.status === 'planning') {
      await VenueCandidate.query({ client: trx }).where('meetup_id', meetup.id).delete()
      await trx.from('meetups').where('id', meetup.id).update({
        proposal_problem: null,
        selected_candidate_id: null,
        updated_at: new Date(),
      })
      await clearVotes(meetup.id, trx)
    }
    attendee.useTransaction(trx)
    attendee.merge({
      vote: null,
      voteComment: null,
      claimToken: null,
      claimedAt: null,
      originLat: null,
      originLng: null,
      originLabel: null,
      travelMode: null,
      respondedAt: null,
      state: 'invited',
    })
    await attendee.save()
  })
}

/** "Cambridge, MA": only ever shown to the attendee it belongs to. */
export function startingPointWords(attendee: Attendee): string | null {
  return attendee.originLabel
}

export async function findMeetupById(id: string): Promise<Meetup | null> {
  // Ids are UUIDs; anything else can't match and would make Postgres throw.
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  return Meetup.query().where('id', id).preload('attendees').preload('venueCandidates').first()
}

export async function findMeetupByToken(token: string): Promise<Meetup | null> {
  return Meetup.query()
    .where('link_token', token)
    .preload('attendees')
    .preload('venueCandidates')
    .first()
}
