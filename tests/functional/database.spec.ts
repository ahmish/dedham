import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'

test.group('Database', () => {
  test('connects to Postgres', async ({ assert }) => {
    const { rows } = await db.rawQuery('SELECT version() AS version')

    assert.match(rows[0].version, /^PostgreSQL /)
  })

  test('has PostGIS enabled by the migrations', async ({ assert }) => {
    const { rows } = await db.rawQuery('SELECT postgis_version() AS version')

    assert.isString(rows[0].version)
  })

  test('computes a geographic distance', async ({ assert }) => {
    // North Attleboro to Cambridge, MA: roughly 50 km apart.
    const { rows } = await db.rawQuery(`
      SELECT ST_Distance(
        ST_MakePoint(-71.3495, 41.9837)::geography,
        ST_MakePoint(-71.0942, 42.3736)::geography
      ) / 1000 AS km
    `)

    assert.closeTo(Number(rows[0].km), 48, 5)
  })
})
