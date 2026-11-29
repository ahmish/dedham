import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Slice 4: agreeing on the proposed place.
 * - venue_candidates.details: the maps provider's snapshot of the place
 *   (kind, rating, price, hours, links) in our own shape, so the page can
 *   show more about a place without another migration.
 * - attendees.vote: 'up' or 'down' on the place on offer; null until they
 *   vote, and again whenever the place changes. attendees.vote_comment:
 *   what they said with a thumbs down, for the organiser. Whether someone is coming
 *   at all (their RSVP) is attendees.state: 'declined' for can't make it.
 * - meetups.selected_candidate_id: the place on offer now. It starts as the
 *   fairest (rank 1) and moves when someone asks for something else.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('venue_candidates', (table) => {
      table.jsonb('details').notNullable().defaultTo('{}')
    })
    this.schema.alterTable('attendees', (table) => {
      table.string('vote', 8).nullable()
      table.text('vote_comment').nullable()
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
      table.dropColumn('vote')
      table.dropColumn('vote_comment')
    })
    this.schema.alterTable('venue_candidates', (table) => {
      table.dropColumn('details')
    })
  }
}
