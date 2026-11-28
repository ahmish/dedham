import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import { joinNames, timeLabel } from '#services/meetup_text'

export interface CreateMeetupInput {
  title?: string
  intent: 'coffee'
  organiserName: string
  invitees: { fullName: string }[]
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
  attendees: { full_name: string; role: string; state: string }[]
  waiting_on: string[]
  summary: string
}

function newLinkToken(): string {
  return randomBytes(24).toString('base64url')
}

export function linkUrl(meetup: Meetup): string {
  return `${env.get('APP_URL')}/m/${meetup.linkToken}`
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0]
}

export async function createMeetup(input: CreateMeetupInput): Promise<Meetup> {
  const everyone = [input.organiserName, ...input.invitees.map((invitee) => invitee.fullName)]
  const title = input.title ?? `Coffee with ${joinNames(everyone.map(firstName))}`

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

    await meetup.related('attendees').createMany(
      everyone.map((fullName, position) => ({
        fullName,
        role: position === 0 ? 'organiser' : 'guest',
        state: 'invited',
        position,
      }))
    )

    await meetup.load('attendees')
    return meetup
  })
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
      full_name: attendee.fullName,
      role: attendee.role,
      state: attendee.state,
    })),
    waiting_on: waiting,
    summary: summaryFor(meetup, waiting),
  }
}
