import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Slice 2: where each attendee is coming from and how they travel.
 * Plain latitude/longitude is enough for the prototype; the label is
 * town level and is the only part ever shown, and only to its owner.
 */
export default class extends BaseSchema {
  protected tableName = 'attendees'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.double('origin_lat').nullable()
      table.double('origin_lng').nullable()
      table.string('origin_label', 120).nullable()
      table.string('travel_mode', 16).nullable()
      table.timestamp('responded_at', { useTz: true }).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns('origin_lat', 'origin_lng', 'origin_label', 'travel_mode', 'responded_at')
    })
  }
}
