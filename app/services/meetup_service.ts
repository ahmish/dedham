import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import { joinNames, timeLabel } from '#services/meetup_text'
import type { ResolvedPlace } from '#services/geo/types'

export const TRAVEL_MODES = ['driving', 'transit', 'walking', 'cycling'] as const
export type TravelMode = (typeof TRAVEL_MODES)[number]

/** "by car", "by transit", "on foot", "by bike" */
export const TRAVEL_MODE_WORDS: Record<TravelMode, string> = {
  driving: 'by car',
  transit: 'by transit',
  walking: 'on foot',
  cycling: 'by bike',
}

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
  travelMode: TravelMode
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

function startingPointColumns({ place, travelMode }: StartingPoint) {
  return {
    originLat: place.lat,
    originLng: place.lng,
    originLabel: place.label,
    travelMode,
    state: 'responded',
    respondedAt: DateTime.now(),
  }
}

/** An attendee says where they're coming from (or changes it). */
export async function setStartingPoint(attendee: Attendee, start: StartingPoint): Promise<void> {
  attendee.merge(startingPointColumns(start))
  await attendee.save()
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
 * responded, with their starting point and travel mode cleared.
 */
export async function releaseAttendee(attendee: Attendee): Promise<void> {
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

/** "Cambridge, MA, by transit": only ever shown to the attendee it belongs to. */
export function startingPointWords(attendee: Attendee): string | null {
  if (!attendee.originLabel || !attendee.travelMode) return null
  return `${attendee.originLabel}, ${TRAVEL_MODE_WORDS[attendee.travelMode as TravelMode]}`
}

export async function findMeetupById(id: string): Promise<Meetup | null> {
  // Ids are UUIDs; anything else can't match and would make Postgres throw.
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  return Meetup.query().where('id', id).preload('attendees').first()
}

export async function findMeetupByToken(token: string): Promise<Meetup | null> {
  return Meetup.query().where('link_token', token).preload('attendees').first()
}

function waitingOn(attendees: Attendee[]): string[] {
  return attendees.filter((attendee) => attendee.state === 'invited').map((a) => a.fullName)
}

function summaryFor(meetup: Meetup, waiting: string[]): string {
  if (meetup.status === 'planning' && waiting.length > 0) {
    return `Waiting for ${joinNames(waiting.map(firstName))} to add where they're coming from.`
  }
  if (meetup.status === 'planning') {
    return "Everyone has said where they're coming from."
  }
  return `${meetup.title} is ${meetup.status}.`
}

export function meetupView(meetup: Meetup): MeetupView {
  const waiting = waitingOn(meetup.attendees)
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
    summary: summaryFor(meetup, waiting),
  }
}
