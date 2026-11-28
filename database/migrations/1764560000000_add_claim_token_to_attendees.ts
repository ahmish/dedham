import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Who has claimed each attendee on the shared page. The token is also in
 * the claiming device's cookie; an attendee with a token belongs to that
 * device until it says "Not me". No verification in the prototype.
 */
export default class extends BaseSchema {
  protected tableName = 'attendees'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('claim_token', 64).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('claim_token')
    })
  }
}
