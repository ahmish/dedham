import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import env from '#start/env'
import Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import VenueCandidate from '#models/venue_candidate'
import { joinNames, proposalReason, timeLabel, venueWord } from '#services/meetup_text'
import type { ResolvedPlace } from '#services/geo/types'
import { proposedTime, tryRankVenues, type RankedVenue } from '#services/proposal_service'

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
  organiserName: string
  invitees: { fullName: string }[]
  organiserStartingPoint?: StartingPoint
  time: {
    timezone: string
    start?: string
    window?: { earliest: string; latest: string }
  }
}

/** What the organiser's assistant and the shared page both show about a meetup. */
export interface MeetupView {
  meetup_id: string
  title: string
  status: string
  time_label: string
  link_url: string
  attendees: {
    attendee_id: string
    full_name: string
    role: string
    state: string
    presence: Presence
  }[]
  waiting_on: string[]
  everyone_in: boolean
  /** The proposed place once everyone is in; nobody's travel time is in here. */
  proposal: {
    venue_name: string
    address: string
    time_label: string
  } | null
  /**
   * Why there is no proposal although everyone is in: 'unavailable' (the
   * maps service failed; try again) or 'none_found' (no place everyone can
   * reach the way they're travelling; someone needs to change theirs).
   */
  proposal_problem: 'unavailable' | 'none_found' | null
  /** "café", "restaurant", "bar": what was looked for. */
  venue_word: string
  summary: string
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
 * An attendee says where they're coming from (or changes it). `attendee`
 * is one of `meetup.attendees`. When that makes everyone in, the places are
 * ranked first and saved in the same transaction as the starting point,
 * so no page ever sees everyone in without the proposal that goes with it
 * (unless the maps provider failed: then the page offers to try again).
 */
export async function setStartingPoint(
  meetup: Meetup,
  attendee: Attendee,
  start: StartingPoint
): Promise<void> {
  attendee.merge(startingPointColumns(start))
  const everyoneIn = meetup.attendees.every((a) => a.state !== 'invited')
  const ranked = everyoneIn ? await tryRankVenues(meetup, meetup.attendees) : []

  await db.transaction(async (trx) => {
    attendee.useTransaction(trx)
    await attendee.save()
    await saveProposal(meetup, ranked, everyoneIn, trx)
  })
}

/** Look for a place again, after the maps provider failed. */
export async function proposeAgain(meetup: Meetup): Promise<void> {
  if (!meetup.attendees.every((a) => a.state !== 'invited')) return
  const ranked = await tryRankVenues(meetup, meetup.attendees)
  await db.transaction((trx) => saveProposal(meetup, ranked, true, trx))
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
  meetup.useTransaction(trx)
  meetup.proposalProblem = !everyoneIn
    ? null
    : ranked === null
      ? 'unavailable'
      : ranked.length === 0
        ? 'none_found'
        : null
  await meetup.save()

  await VenueCandidate.query({ client: trx }).where('meetup_id', meetup.id).delete()
  for (const [index, { venue, minutes }] of (ranked ?? []).entries()) {
    await VenueCandidate.create(
      {
        meetupId: meetup.id,
        placeId: venue.placeId,
        name: venue.name,
        address: venue.address,
        lat: venue.lat,
        lng: venue.lng,
        travelMinutes: minutes,
        rank: index + 1,
      },
      { client: trx }
    )
  }
}

/**
 * Where an attendee stands, as every surface shows it: "open" (nobody
 * has claimed them), "claimed" (someone has, but hasn't said where
 * they're coming from yet) or "responded".
 */
export type Presence = 'open' | 'claimed' | 'responded'

export function presenceOf(attendee: Attendee): Presence {
  if (attendee.state !== 'invited') return 'responded'
  return attendee.claimToken === null ? 'open' : 'claimed'
}

/**
 * Someone can claim an attendee on the shared page only while nobody has
 * claimed it and it hasn't responded (an organiser whose assistant gave
 * their starting point has responded; claiming them would show it).
 */
export function isClaimable(attendee: Attendee): boolean {
  return attendee.claimToken === null && attendee.state === 'invited'
}

/**
 * Claim an attendee for one device. Returns the token for that device's
 * cookie, or null if someone else got there first. The check and the
 * claim are one update, so two people tapping the same name at once
 * can't both win.
 */
export async function claimAttendee(attendee: Attendee): Promise<string | null> {
  const token = randomBytes(24).toString('base64url')
  const claimed = await db
    .from('attendees')
    .where('id', attendee.id)
    .whereNull('claim_token')
    .where('state', 'invited')
    .update({ claim_token: token, updated_at: new Date() }, ['id'])
  return claimed.length === 1 ? token : null
}

/**
 * "Not me": the attendee is free to claim again and back to not having
 * responded, with their starting point cleared.
 */
export async function releaseAttendee(attendee: Attendee): Promise<void> {
  // Someone is no longer in, so the proposal (or why there is none) no longer stands.
  await VenueCandidate.query().where('meetup_id', attendee.meetupId).delete()
  await db
    .from('meetups')
    .where('id', attendee.meetupId)
    .update({ proposal_problem: null, updated_at: new Date() })
  attendee.merge({
    claimToken: null,
    originLat: null,
    originLng: null,
    originLabel: null,
    travelMode: null,
    respondedAt: null,
    state: 'invited',
  })
  await attendee.save()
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

function waitingOn(attendees: Attendee[]): string[] {
  return attendees.filter((attendee) => attendee.state === 'invited').map((a) => a.fullName)
}

/** The proposed place, if there is one: the pick, rank 1. */
export function pick(meetup: Meetup): VenueCandidate | null {
  return meetup.venueCandidates?.[0] ?? null
}

function proposalOf(meetup: Meetup, waiting: string[]): MeetupView['proposal'] {
  const venue = pick(meetup)
  if (!venue || waiting.length > 0) return null
  return {
    venue_name: venue.name,
    address: venue.address,
    time_label: timeLabel({ startAt: proposedTime(meetup), timezone: meetup.timezone }),
  }
}

function summaryFor(meetup: Meetup, waiting: string[], proposal: MeetupView['proposal']): string {
  if (meetup.status === 'planning' && waiting.length > 0) {
    return `Waiting for ${joinNames(waiting.map(firstName))} to add where they're coming from.`
  }
  if (meetup.status === 'planning' && proposal) {
    return `Everyone's in. Proposed: ${proposal.venue_name}, ${proposal.address}, on ${proposal.time_label}.`
  }
  if (meetup.status === 'planning' && meetup.proposalProblem === 'none_found') {
    const word = venueWord(meetup.intent)
    return (
      `Everyone's in, but there's no ${word} near the middle of the group that everyone can reach by car. ` +
      'Someone could start from somewhere closer: they change it in their row on the shared page, ' +
      'and a place is proposed straight away.'
    )
  }
  if (meetup.status === 'planning') {
    return (
      "Everyone's in, but the maps service didn't answer, so no place has been proposed yet. " +
      'Open the shared page and tap Try again in a minute.'
    )
  }
  return `${meetup.title} is ${meetup.status}.`
}

export function meetupView(meetup: Meetup): MeetupView {
  const waiting = waitingOn(meetup.attendees)
  const proposal = proposalOf(meetup, waiting)
  return {
    meetup_id: meetup.id,
    title: meetup.title,
    status: meetup.status,
    time_label: timeLabel(meetup),
    link_url: linkUrl(meetup),
    attendees: meetup.attendees.map((attendee) => ({
      attendee_id: attendee.id,
      full_name: attendee.fullName,
      role: attendee.role,
      state: attendee.state,
      presence: presenceOf(attendee),
    })),
    waiting_on: waiting,
    everyone_in: waiting.length === 0,
    proposal,
    proposal_problem:
      waiting.length === 0 && !proposal
        ? meetup.proposalProblem === 'none_found'
          ? 'none_found'
          : 'unavailable'
        : null,
    venue_word: venueWord(meetup.intent),
    summary: summaryFor(meetup, waiting, proposal),
  }
}

/** Why the pick, as this attendee sees it (their own trip only), or for anyone if null. */
export function reasonFor(meetup: Meetup, viewer: Attendee | null): string | null {
  const venue = pick(meetup)
  if (!venue) return null
  const everyones = Object.values(venue.travelMinutes as Record<string, number>)
  const minutes = viewer ? venue.minutesFor(viewer.id) : null
  if (!viewer || minutes === null) return proposalReason(everyones)
  return proposalReason(everyones, {
    minutes,
    modeWords: 'by car',
  })
}
