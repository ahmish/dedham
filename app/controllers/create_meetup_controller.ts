import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { DateTime, IANAZone } from 'luxon'
import { INTENTS, claimAttendee, createMeetup, type Intent } from '#services/meetup_service'
import { rememberClaim } from '#services/identity'

/**
 * Creating a meetup on the web, for hosts without an assistant: the same
 * meetup create_meetup makes. The browser that creates it becomes the
 * organiser, then lands on the meetup page to add where they're coming
 * from and share the link. No maps calls happen here.
 */

/** What the form says for each kind of meetup. */
const KINDS: { value: Intent; label: string }[] = [
  { value: 'coffee', label: 'Coffee' },
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'drinks', label: 'Drinks' },
  { value: 'other', label: 'Something else' },
]

/** Most invitees one meetup takes, as with create_meetup. */
const MAX_INVITEES = 24

/** Used when the browser doesn't say its time zone (no JavaScript). */
const FALLBACK_TIMEZONE = 'America/New_York'

const newMeetupValidator = vine.compile(
  vine.object({
    intent: vine.enum(INTENTS),
    title: vine.string().trim().maxLength(80).optional(),
    organiser_name: vine.string().trim().minLength(1).maxLength(80),
    invitees: vine.array(vine.string().trim().maxLength(80)).maxLength(MAX_INVITEES).optional(),
    time_mode: vine.enum(['start', 'window'] as const),
    // datetime-local values ("2026-12-01T17:00"), in the host's time zone.
    start: vine.string().maxLength(32).optional(),
    window_earliest: vine.string().maxLength(32).optional(),
    window_latest: vine.string().maxLength(32).optional(),
    timezone: vine.string().maxLength(64).optional(),
    venue_preference: vine.string().trim().maxLength(100).optional(),
  })
)

type FormValues = Record<string, unknown>

function render(ctx: HttpContext, values: FormValues = {}, errors: Record<string, string> = {}) {
  const invitees = (Array.isArray(values.invitees) ? values.invitees : []).map(String)
  return ctx.view.render('pages/create_meetup', {
    kinds: KINDS,
    values: { intent: 'coffee', time_mode: 'start', ...values },
    // The names given so far, then one empty field (at least two fields).
    invitees: [...invitees.filter((name) => name.trim()), '', ''].slice(
      0,
      Math.max(2, invitees.filter((name) => name.trim()).length + 1)
    ),
    errors,
    maxInvitees: MAX_INVITEES,
  })
}

export default class CreateMeetupController {
  /** The form. */
  async show(ctx: HttpContext) {
    return render(ctx)
  }

  /** Create the meetup, make this browser its organiser, and go to it. */
  async store(ctx: HttpContext) {
    const raw = ctx.request.only([
      'intent',
      'title',
      'organiser_name',
      'invitees',
      'time_mode',
      'start',
      'window_earliest',
      'window_latest',
      'timezone',
      'venue_preference',
    ])
    // Empty invitee fields are just spare rows.
    const invitees = (Array.isArray(raw.invitees) ? raw.invitees : [raw.invitees])
      .map((name) => (typeof name === 'string' ? name.trim() : ''))
      .filter(Boolean)
    const values = { ...raw, invitees }

    const [failure, input] = await newMeetupValidator.tryValidate(values)
    if (failure) {
      const errors: Record<string, string> = {}
      for (const message of failure.messages as { field: string }[]) {
        const field = message.field.split('.')[0]
        errors[field] ??= FIELD_PROBLEMS[field] ?? 'Check this.'
      }
      ctx.response.status(422)
      return render(ctx, values, errors)
    }

    const errors: Record<string, string> = {}
    if ((input.invitees ?? []).length === 0) errors.invitees = 'Add at least one person to invite.'

    const timezone =
      input.timezone && IANAZone.isValidZone(input.timezone) ? input.timezone : FALLBACK_TIMEZONE
    const local = (value?: string) => {
      const time = value ? DateTime.fromISO(value, { zone: timezone }) : null
      return time?.isValid ? time : null
    }
    const now = DateTime.now()
    const start = local(input.start)
    const earliest = local(input.window_earliest)
    const latest = local(input.window_latest)
    if (input.time_mode === 'start') {
      if (!start) errors.start = 'Pick a day and time.'
      else if (start < now) errors.start = 'Pick a time that hasn’t passed.'
    } else {
      if (!earliest || !latest) errors.window = 'Pick when the window starts and ends.'
      else if (latest <= earliest) errors.window = 'The window has to end after it starts.'
      else if (latest < now) errors.window = 'Pick a window that hasn’t passed.'
    }
    if (Object.keys(errors).length > 0) {
      ctx.response.status(422)
      return render(ctx, values, errors)
    }

    const meetup = await createMeetup({
      intent: input.intent,
      title: input.title || undefined,
      venuePreference: input.venue_preference || undefined,
      organiserName: input.organiser_name,
      invitees: input.invitees!.map((fullName) => ({ fullName })),
      time: {
        timezone,
        ...(input.time_mode === 'start'
          ? { start: start!.toISO()! }
          : { window: { earliest: earliest!.toISO()!, latest: latest!.toISO()! } }),
      },
    })

    // The host is the organiser on this browser from the start.
    const organiser = meetup.attendees.find((attendee) => attendee.role === 'organiser')!
    const token = await claimAttendee(organiser)
    if (token) rememberClaim(ctx, meetup, organiser, token)

    return ctx.response
      .redirect()
      .withQs({ created: '1' })
      .toRoute('meetups.show', { token: meetup.linkToken })
  }
}

/** What to say under a field that didn't validate. */
const FIELD_PROBLEMS: Record<string, string> = {
  intent: 'Pick what kind of meetup it is.',
  title: 'Keep the title under 80 characters.',
  organiser_name: 'Add your name.',
  invitees: `Add up to ${MAX_INVITEES} people, each name under 80 characters.`,
  time_mode: 'Pick a set time or a rough window.',
  start: 'Pick a day and time.',
  window_earliest: 'Pick when the window starts and ends.',
  window_latest: 'Pick when the window starts and ends.',
  venue_preference: 'Keep this under 100 characters.',
}
