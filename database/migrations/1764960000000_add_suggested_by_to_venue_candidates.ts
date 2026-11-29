import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A place a guest suggested with their thumbs down, for the organiser to
 * offer in one tap. It is kept as a candidate (with everyone's trips, like
 * the places found) marked with who suggested it; it never counts as one
 * of the places found (its rank comes after them).
 */
export default class extends BaseSchema {
  protected tableName = 'venue_candidates'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .uuid('suggested_by')
        .nullable()
        .references('id')
        .inTable('attendees')
        .onDelete('CASCADE')
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('suggested_by')
    })
  }
}
