import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * PostGIS backs location work: reachable areas, their overlap and venue
 * filtering. H3 cells are computed in the app, so no h3 extension is needed.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw('CREATE EXTENSION IF NOT EXISTS postgis')
  }

  /**
   * Intentionally leaves PostGIS installed. Other extensions (e.g.
   * postgis_topology) and any geometry columns depend on it, so dropping
   * it would fail or, with CASCADE, destroy data. The test runner rolls
   * back every migration after each run, so this must not throw.
   */
  async down() {}
}
