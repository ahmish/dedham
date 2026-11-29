import { MeetupSchema } from '#database/schema'
import { hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import Attendee from '#models/attendee'
import VenueCandidate from '#models/venue_candidate'

export const MEETUP_STATUSES = ['planning', 'confirmed', 'completed', 'cancelled'] as const
export type MeetupStatus = (typeof MEETUP_STATUSES)[number]

export default class Meetup extends MeetupSchema {
  @hasMany(() => Attendee, { onQuery: (query) => query.orderBy('position') })
  declare attendees: HasMany<typeof Attendee>

  /** The proposed places, the pick first (rank 1). Empty until everyone is in. */
  @hasMany(() => VenueCandidate, { onQuery: (query) => query.orderBy('rank') })
  declare venueCandidates: HasMany<typeof VenueCandidate>
}
