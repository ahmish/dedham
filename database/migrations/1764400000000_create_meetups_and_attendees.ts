import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Slice 1: a meetup and the people invited to it. Later slices add the
 * columns they need (starting points, responses, the chosen venue).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('meetups', (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      // Unguessable token in the shared link: /m/<link_token>
      table.string('link_token', 64).notNullable().unique()
      table.string('title', 80).notNullable()
      table.string('intent', 32).notNullable()
      // Either an agreed start time or a rough window.
      table.timestamp('start_at', { useTz: true }).nullable()
      table.timestamp('window_start', { useTz: true }).nullable()
      table.timestamp('window_end', { useTz: true }).nullable()
      table.string('timezone', 64).notNullable()
      table.string('status', 32).notNullable()

      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).nullable()
    })

    this.schema.createTable('attendees', (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      table
        .uuid('meetup_id')
        .notNullable()
        .references('id')
        .inTable('meetups')
        .onDelete('CASCADE')
        .index()
      table.string('full_name', 80).notNullable()
      table.string('role', 16).notNullable()
      table.string('state', 16).notNullable()
      // Keeps attendees in the order the organiser listed them.
      table.smallint('position').notNullable()

      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).nullable()
    })
  }

  async down() {
    this.schema.dropTable('attendees')
    this.schema.dropTable('meetups')
  }
}
