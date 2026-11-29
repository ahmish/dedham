import { VenueCandidateSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Meetup from '#models/meetup'
import type { VenueDetails } from '#services/geo/types'

export default class VenueCandidate extends VenueCandidateSchema {
  @belongsTo(() => Meetup)
  declare meetup: BelongsTo<typeof Meetup>

  /** This attendee's trip in minutes, or null if they have none here. */
  minutesFor(attendeeId: string): number | null {
    const minutes = (this.travelMinutes as Record<string, number> | null)?.[attendeeId]
    return typeof minutes === 'number' ? minutes : null
  }

  /** Everyone's trips, in minutes. */
  allMinutes(): number[] {
    return Object.values((this.travelMinutes as Record<string, number> | null) ?? {})
  }

  /** The longest anyone travels to get here: what the pick keeps as short as it can. */
  longestMinutes(): number {
    return Math.max(0, ...this.allMinutes())
  }

  /** The provider's snapshot of the place (kind, rating, price, hours, links). */
  venueDetails(): VenueDetails {
    return (this.details as VenueDetails | null) ?? {}
  }
}
