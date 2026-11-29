import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What kind of place the organiser wants, in their own words ("Italian",
 * "spicy food"), passed to the maps search as is.
 * - meetups.venue_preference: null for no preference.
 * - venue_candidates.matches_preference: whether the place came from a
 *   search for the preference (false: nothing matching was fair for
 *   everyone, so the search fell back to any place of the kind); null
 *   when there was no preference.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('meetups', (table) => {
      table.string('venue_preference', 100).nullable()
    })
    this.schema.alterTable('venue_candidates', (table) => {
      table.boolean('matches_preference').nullable()
    })
  }

  async down() {
    this.schema.alterTable('venue_candidates', (table) => {
      table.dropColumn('matches_preference')
    })
    this.schema.alterTable('meetups', (table) => {
      table.dropColumn('venue_preference')
    })
  }
}
