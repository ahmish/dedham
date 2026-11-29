import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * When an attendee was claimed. A claim that hasn't led to a starting
 * point within CLAIM_HOLD_MINUTES lapses, so a name can't stay stuck on
 * "Responding…" when the device that took it never answers (a phone put
 * away, or a fast double tap that claimed a second name the device then
 * lost the cookie for). Claims from before this column have no time and
 * count as lapsed.
 */
export default class extends BaseSchema {
  protected tableName = 'attendees'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.timestamp('claimed_at', { useTz: true }).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('claimed_at')
    })
  }
}
