import { AttendeeSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Meetup from '#models/meetup'

export type AttendeeRole = 'organiser' | 'guest'
export type AttendeeState = 'invited' | 'responded' | 'accepted' | 'declined'

export default class Attendee extends AttendeeSchema {
  @belongsTo(() => Meetup)
  declare meetup: BelongsTo<typeof Meetup>
}
