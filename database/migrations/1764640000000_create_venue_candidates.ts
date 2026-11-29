import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Slice 3: the places proposed for a meetup once everyone has said where
 * they're coming from. Rank 1 is the pick; the rest are backups that
 * Slice 4 re-ranks. Travel minutes are per attendee and only ever shown to
 * that attendee. The meetup notes why, when no place could be proposed.
 */
export default class extends BaseSchema {
  protected tableName = 'venue_candidates'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      table
        .uuid('meetup_id')
        .notNullable()
        .references('id')
        .inTable('meetups')
        .onDelete('CASCADE')
        .index()
      table.string('place_id', 300).notNullable()
      table.string('name', 200).notNullable()
      table.string('address', 300).notNullable()
      table.double('lat').notNullable()
      table.double('lng').notNullable()
      // { "<attendee id>": minutes }
      table.jsonb('travel_minutes').notNullable()
      table.smallint('rank').notNullable()

      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).nullable()
    })

    // Why there are no candidates once everyone is in: 'unavailable' (the
    // maps provider failed; trying again can help) or 'none_found' (no
    // place everyone can reach the way they're travelling).
    this.schema.alterTable('meetups', (table) => {
      table.string('proposal_problem', 16).nullable()
    })
  }

  async down() {
    this.schema.alterTable('meetups', (table) => {
      table.dropColumn('proposal_problem')
    })
    this.schema.dropTable(this.tableName)
  }
}
