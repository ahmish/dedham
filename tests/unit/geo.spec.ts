import { test } from '@japa/runner'
import { townLabel } from '#services/geo/google_geo_provider'
import { FakeGeoProvider } from '#services/geo/fake_geo_provider'

test.group('townLabel', () => {
  test('uses the town and state, never anything finer', ({ assert }) => {
    const label = townLabel([
      { longText: '1', types: ['street_number'] },
      { longText: 'Main Street', types: ['route'] },
      { longText: 'Kendall Square', types: ['neighborhood', 'political'] },
      { longText: 'Cambridge', types: ['locality', 'political'] },
      { longText: 'Massachusetts', shortText: 'MA', types: ['administrative_area_level_1'] },
    ])
    assert.equal(label, 'Cambridge, MA')
  })

  test('reads Geocoding API field names too', ({ assert }) => {
    const label = townLabel([
      { long_name: 'Providence', short_name: 'Providence', types: ['locality'] },
      { long_name: 'Rhode Island', short_name: 'RI', types: ['administrative_area_level_1'] },
    ])
    assert.equal(label, 'Providence, RI')
  })

  test('falls back to a borough when there is no town', ({ assert }) => {
    const label = townLabel([
      { longText: 'Brooklyn', types: ['sublocality', 'political'] },
      { longText: 'New York', shortText: 'NY', types: ['administrative_area_level_1'] },
    ])
    assert.equal(label, 'Brooklyn, NY')
  })
})

test.group('FakeGeoProvider', () => {
  const geo = new FakeGeoProvider()

  test('suggests the demo towns by partial text', async ({ assert }) => {
    const suggestions = await geo.suggest('kendall')
    assert.deepEqual(
      suggestions.map((s) => s.mainText),
      ['Kendall Square']
    )
  })

  test('resolves a suggestion to a point and a town label', async ({ assert }) => {
    const place = await geo.resolvePlace('fake-providence')
    assert.equal(place?.label, 'Providence, RI')
  })

  test('labels a point by the nearest demo town', async ({ assert }) => {
    assert.equal(await geo.labelFor(42.37, -71.1), 'Cambridge, MA')
  })
})
