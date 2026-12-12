import { timingSafeEqual } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import type Meetup from '#models/meetup'
import type Attendee from '#models/attendee'

/**
 * Which attendee this browser is, for one meetup. There is no
 * verification in the prototype: tapping a name (or creating the meetup
 * on the web, for the organiser) claims that attendee. The claim token is
 * stored on the attendee and in this browser's cookie, and the cookie
 * counts only while the two match.
 */
export function identityCookie(meetup: Meetup) {
  return `me_${meetup.id}`
}

/** Compare secrets in constant time. */
export function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The attendee this browser has claimed, if its claim still stands. */
export function currentAttendee({ request }: HttpContext, meetup: Meetup): Attendee | null {
  const value = request.encryptedCookie(identityCookie(meetup))
  if (typeof value !== 'string') return null
  const [attendeeId, token] = value.split('.')
  const attendee = meetup.attendees.find((candidate) => candidate.id === attendeeId)
  if (!attendee?.claimToken || !token || !sameToken(token, attendee.claimToken)) return null
  return attendee
}

/** Remember on this browser that it is this attendee (token from claimAttendee). */
export function rememberClaim(
  { response }: HttpContext,
  meetup: Meetup,
  attendee: Attendee,
  token: string
) {
  response.encryptedCookie(identityCookie(meetup), `${attendee.id}.${token}`, {
    maxAge: '90d',
    httpOnly: true,
    sameSite: 'lax',
  })
}
