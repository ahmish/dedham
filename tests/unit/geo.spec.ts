import { test } from '@japa/runner'
import { GoogleGeoProvider, townLabel } from '#services/geo/google_geo_provider'
import { GeoUnavailableError } from '#services/geo/types'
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
    // Davis Square
    assert.equal(await geo.labelFor(42.3967, -71.1226), 'Somerville, MA')
  })

  test('finds "{query}"')
    .with([
      { query: 'Somerville MA', label: 'Somerville, MA' },
      { query: 'somerville, ma', label: 'Somerville, MA' },
      { query: 'Somerville, MA, USA', label: 'Somerville, MA' },
      { query: 'Boston', label: 'Boston, MA' },
      { query: 'Pawtucket RI', label: 'Pawtucket, RI' },
    ])
    .run(async ({ assert }, { query, label }) => {
      const [first] = await geo.suggest(query)
      assert.exists(first, 'a suggestion')
      const chosen = await geo.resolvePlace(first.placeId)
      const typed = await geo.resolveAddress(query)
      assert.equal(chosen?.label, label)
      assert.equal(typed?.label, label)
    })

  test('finds nothing for a place outside the demo area', async ({ assert }) => {
    assert.deepEqual(await geo.suggest('Atlantis'), [])
    assert.isNull(await geo.resolveAddress('Atlantis'))
    assert.isNull(await geo.resolvePlace('fake-atlantis'))
  })

  test('suggests at most five places, like Google', async ({ assert }) => {
    assert.lengthOf(await geo.suggest('MA'), 5)
  })
})

/**
 * Google's responses for Somerville, MA, trimmed to the fields we read.
 * fetch is replaced for each test, so nothing goes over the network.
 */
test.group('GoogleGeoProvider', (group) => {
  const realFetch = globalThis.fetch
  let calls: { url: string; init: RequestInit }[] = []
  let reply: (url: string) => Response

  group.each.setup(() => {
    calls = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      return reply(String(url))
    }) as typeof fetch
    return () => {
      globalThis.fetch = realFetch
    }
  })

  const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const geo = new GoogleGeoProvider('test-key')
  const somervilleComponents = [
    { longText: 'Somerville', shortText: 'Somerville', types: ['locality', 'political'] },
    { longText: 'Middlesex County', types: ['administrative_area_level_2', 'political'] },
    { longText: 'Massachusetts', shortText: 'MA', types: ['administrative_area_level_1'] },
    { longText: 'United States', shortText: 'US', types: ['country', 'political'] },
  ]

  test('suggests places from Places autocomplete', async ({ assert }) => {
    reply = () =>
      json({
        suggestions: [
          {
            placePrediction: {
              placeId: 'ChIJ-somerville',
              text: { text: 'Somerville, MA, USA' },
              structuredFormat: {
                mainText: { text: 'Somerville' },
                secondaryText: { text: 'MA, USA' },
              },
            },
          },
          { queryPrediction: { text: { text: 'somerville ma restaurants' } } },
        ],
      })

    const suggestions = await geo.suggest('Somerville MA', 'session-1')

    assert.deepEqual(suggestions, [
      { placeId: 'ChIJ-somerville', mainText: 'Somerville', secondaryText: 'MA, USA' },
    ])
    assert.equal(calls[0].url, 'https://places.googleapis.com/v1/places:autocomplete')
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      input: 'Somerville MA',
      sessionToken: 'session-1',
      includedRegionCodes: ['us'],
    })
  })

  test('resolves a chosen place to a point and "Somerville, MA"', async ({ assert }) => {
    reply = () =>
      json({
        location: { latitude: 42.3876, longitude: -71.0995 },
        addressComponents: somervilleComponents,
      })

    const place = await geo.resolvePlace('ChIJ-somerville', 'session-1')

    assert.deepEqual(place, { lat: 42.3876, lng: -71.0995, label: 'Somerville, MA' })
    assert.equal(
      calls[0].url,
      'https://places.googleapis.com/v1/places/ChIJ-somerville?sessionToken=session-1'
    )
    assert.equal(
      (calls[0].init.headers as Record<string, string>)['X-Goog-FieldMask'],
      'location,addressComponents'
    )
  })

  test('resolves a typed address with Geocoding', async ({ assert }) => {
    reply = () =>
      json({
        status: 'OK',
        results: [
          {
            geometry: { location: { lat: 42.3876, lng: -71.0995 } },
            address_components: somervilleComponents.map((c) => ({
              long_name: c.longText,
              short_name: c.shortText ?? c.longText,
              types: c.types,
            })),
          },
        ],
      })

    const place = await geo.resolveAddress('Somerville MA')

    assert.equal(place?.label, 'Somerville, MA')
    assert.include(calls[0].url, 'address=Somerville+MA')
  })

  test('an address Geocoding cannot find is null, not an error', async ({ assert }) => {
    reply = () => json({ status: 'ZERO_RESULTS', results: [] })
    assert.isNull(await geo.resolveAddress('Atlantis'))
  })

  test('a refused or failed request is reported as unavailable', async ({ assert }) => {
    reply = () => json({ error: { message: 'API key not valid' } }, 403)
    await assert.rejects(() => geo.suggest('Somerville', 's'), GeoUnavailableError)

    reply = () => json({ status: 'REQUEST_DENIED', results: [] })
    await assert.rejects(() => geo.resolveAddress('Somerville MA'), GeoUnavailableError)
  })
})
