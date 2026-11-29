import { VenueCandidateSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Meetup from '#models/meetup'

export default class VenueCandidate extends VenueCandidateSchema {
  @belongsTo(() => Meetup)
  declare meetup: BelongsTo<typeof Meetup>

  /** This attendee's trip in minutes, or null if they have none here. */
  minutesFor(attendeeId: string): number | null {
    const minutes = (this.travelMinutes as Record<string, number> | null)?.[attendeeId]
    return typeof minutes === 'number' ? minutes : null
  }
}
