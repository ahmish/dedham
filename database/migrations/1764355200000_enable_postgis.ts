import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * PostGIS backs location work: reachable areas, their overlap and venue
 * filtering. H3 cells are computed in the app, so no h3 extension is needed.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw('CREATE EXTENSION IF NOT EXISTS postgis')
  }

  async down() {
    this.schema.raw('DROP EXTENSION IF EXISTS postgis')
  }
}
