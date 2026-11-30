import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import type Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import { geo } from '#services/geo/index'
import { kmBetween } from '#services/geo/distance'
import type { LatLng, Venue, VenueKind } from '#services/geo/types'
import { GeoUnavailableError } from '#services/geo/types'

/**
 * Slice 3: once everyone has said where they're coming from, find places
 * around the group, get each person's trip to each (by car, for now), and
 * pick the place whose longest trip is shortest. Runs inside the request
 * that brings the last starting point; no background work.
 */

/** What to look for, by the meetup's intent. */
const VENUE_KINDS: Record<string, VenueKind> = {
  coffee: 'cafe',
  breakfast: 'breakfast',
  lunch: 'restaurant',
  dinner: 'restaurant',
  drinks: 'bar',
  other: 'cafe',
}

/** Places whose travel times are checked: about 10, as the plan says. */
const PLACES_CHECKED = 10
/**
 * Every place everyone can reach is kept, fairest first: the pick, and the
 * places "Something else" chooses from without searching again.
 */
const PLACES_KEPT = PLACES_CHECKED

export interface RankedVenue {
  venue: Venue
  /** Minutes per attendee id. */
  minutes: Record<string, number>
  /** Found by searching for the organiser's preference; null when there was none. */
  matchesPreference: boolean | null
}

/** The proposed time: the agreed time, or the start of the window. */
export function proposedTime(meetup: Meetup): DateTime | null {
  return meetup.startAt ?? meetup.windowStart
}

/** How long a meetup is taken to last, after which the page says it has ended. */
export const MEETUP_HOURS = 2

/** When the meetup is over: its start (or window start) plus MEETUP_HOURS, never before the window ends. */
export function meetupEnd(meetup: Meetup): DateTime | null {
  const start = proposedTime(meetup)
  if (!start) return null
  const end = start.plus({ hours: MEETUP_HOURS })
  return meetup.windowEnd && meetup.windowEnd > end ? meetup.windowEnd : end
}

/** Cancelled, or its time has passed: nothing about it changes any more. */
export function isOver(meetup: Meetup): boolean {
  const end = meetupEnd(meetup)
  return meetup.status === 'cancelled' || (end !== null && end < DateTime.now())
}

/**
 * Where to search: the middle of the group, over a circle that grows with
 * how far people are from it (1.5 km for neighbours, at most 20 km).
 */
export function searchArea(points: LatLng[]): { center: LatLng; radiusMeters: number } {
  const center = {
    lat: points.reduce((sum, p) => sum + p.lat, 0) / points.length,
    lng: points.reduce((sum, p) => sum + p.lng, 0) / points.length,
  }
  const typicalKm = points.reduce((sum, p) => sum + kmBetween(center, p), 0) / points.length
  const radiusKm = Math.min(Math.max(typicalKm * 0.5, 1.5), 20)
  return { center, radiusMeters: Math.round(radiusKm * 1000) }
}

const longest = (r: { minutes: number[] }) => Math.max(...r.minutes)
const total = (r: { minutes: number[] }) => r.minutes.reduce((sum, m) => sum + m, 0)

/**
 * The best places for these attendees, best first. Empty when nothing
 * was found that everyone can reach. Throws GeoUnavailableError when the
 * maps provider fails.
 */
export async function rankVenues(meetup: Meetup, attendees: Attendee[]): Promise<RankedVenue[]> {
  const origins = attendees.map((attendee) => ({
    point: { lat: attendee.originLat!, lng: attendee.originLng! },
    // Everyone by car for now (see TRAVEL_MODE in meetup_service).
    mode: 'driving' as const,
  }))
  const { center, radiusMeters } = searchArea(origins.map((origin) => origin.point))
  const kind = VENUE_KINDS[meetup.intent] ?? 'cafe'
  const arriveBy = proposedTime(meetup)?.toJSDate()

  const attempt = async (radius: number, preference?: string) => {
    const found = await geo().searchVenues(center, radius, kind, preference)
    const venues = found.slice(0, PLACES_CHECKED)
    if (venues.length === 0) return []
    const matrix = await geo().travelMinutes(origins, venues, arriveBy)
    return venues
      .map((venue, v) => ({ venue, minutes: attendees.map((_, a) => matrix[a][v]) }))
      .filter((row): row is { venue: Venue; minutes: number[] } =>
        row.minutes.every((m) => m !== null)
      )
  }

  const wider = Math.min(radiusMeters * 2.5, 50000)
  const search = async (preference?: string) => {
    const rows = await attempt(radiusMeters, preference)
    // Nothing in the circle that everyone can reach: look further out once.
    return rows.length > 0 ? rows : attempt(wider, preference)
  }

  const preference = meetup.venuePreference ?? undefined
  let rows = await search(preference)
  let matchesPreference: boolean | null = preference ? true : null
  if (preference && rows.length === 0) {
    // Nothing matching the preference that everyone can reach: any place of the kind.
    rows = await search()
    matchesPreference = false
  }

  return rows
    .sort((a, b) => longest(a) - longest(b) || total(a) - total(b))
    .slice(0, PLACES_KEPT)
    .map((row) => ({
      venue: row.venue,
      minutes: Object.fromEntries(attendees.map((attendee, a) => [attendee.id, row.minutes[a]])),
      matchesPreference,
    }))
}

/**
 * rankVenues for a meetup whose attendees have all responded, or null
 * when the provider failed: the starting point is still saved, and the
 * page offers to try again.
 */
export async function tryRankVenues(
  meetup: Meetup,
  attendees: Attendee[]
): Promise<RankedVenue[] | null> {
  try {
    return await rankVenues(meetup, attendees)
  } catch (error) {
    if (!(error instanceof GeoUnavailableError)) throw error
    logger.warn({ meetupId: meetup.id }, 'could not propose a place: maps provider unavailable')
    return null
  }
}
