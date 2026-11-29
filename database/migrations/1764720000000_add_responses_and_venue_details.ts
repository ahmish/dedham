import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Slice 4: agreeing on the proposed place.
 * - venue_candidates.details: the maps provider's snapshot of the place
 *   (kind, rating, price, hours, links) in our own shape, so the page can
 *   show more about a place without another migration.
 * - attendees.response: 'accepted' or 'declined' for the selected place;
 *   null until they answer, and again whenever the pick changes.
 * - meetups.selected_candidate_id: the place on offer now. It starts as the
 *   fairest (rank 1) and moves when someone asks for something else.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('venue_candidates', (table) => {
      table.jsonb('details').notNullable().defaultTo('{}')
    })
    this.schema.alterTable('attendees', (table) => {
      table.string('response', 16).nullable()
    })
    this.schema.alterTable('meetups', (table) => {
      table
        .uuid('selected_candidate_id')
        .nullable()
        .references('id')
        .inTable('venue_candidates')
        .onDelete('SET NULL')
    })
  }

  async down() {
    this.schema.alterTable('meetups', (table) => {
      table.dropColumn('selected_candidate_id')
    })
    this.schema.alterTable('attendees', (table) => {
      table.dropColumn('response')
    })
    this.schema.alterTable('venue_candidates', (table) => {
      table.dropColumn('details')
    })
  }
}
