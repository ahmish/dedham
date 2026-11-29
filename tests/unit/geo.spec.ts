import { test } from '@japa/runner'
import { GoogleGeoProvider, townLabel, VENUE_FIELDS } from '#services/geo/google_geo_provider'
import { GeoUnavailableError } from '#services/geo/types'
import { FakeGeoProvider } from '#services/geo/fake_geo_provider'
import { kmBetween } from '#services/geo/distance'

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

  const foxborough = { lat: 42.0654, lng: -71.2478 }

  test('finds the same made-up venues inside the circle every time', async ({ assert }) => {
    const venues = await geo.searchVenues(foxborough, 5000, 'cafe')
    assert.lengthOf(venues, 12)
    assert.equal(venues[0].name, 'Common Grounds')
    for (const venue of venues) assert.isBelow(kmBetween(foxborough, venue), 5)
    assert.deepEqual(await geo.searchVenues(foxborough, 5000, 'cafe'), venues)
    const [firstBar] = await geo.searchVenues(foxborough, 5000, 'bar')
    assert.notEqual(firstBar.name, venues[0].name)
  })

  test('a preference keeps only the made-up venues it matches', async ({ assert }) => {
    const italian = await geo.searchVenues(foxborough, 5000, 'restaurant', 'Italian dinner')
    assert.isAbove(italian.length, 0)
    for (const venue of italian) assert.equal(venue.details.kind, 'Italian restaurant')
    assert.deepEqual(await geo.searchVenues(foxborough, 5000, 'restaurant', 'Ethiopian'), [])
  })

  test('travel times grow with distance and differ by mode', async ({ assert }) => {
    const providence = { lat: 41.824, lng: -71.4128 }
    const cambridge = { lat: 42.3629, lng: -71.0901 }
    const [[fromProvidence], [fromCambridge], [cycling]] = (await geo.travelMinutes(
      [
        { point: providence, mode: 'driving' },
        { point: cambridge, mode: 'transit' },
        { point: providence, mode: 'cycling' },
      ],
      [foxborough]
    )) as number[][]
    // About 30 km by car (mostly highway) and 35 km by transit.
    assert.closeTo(fromProvidence, 35, 8)
    assert.closeTo(fromCambridge, 120, 30)
    assert.isAbove(cycling, fromProvidence)
  })

  test('no route for a trip longer than four hours', async ({ assert }) => {
    const worcester = { lat: 42.2626, lng: -71.8023 }
    const [[minutes]] = await geo.travelMinutes(
      [{ point: worcester, mode: 'walking' }],
      [foxborough]
    )
    assert.isNull(minutes)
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

  test('finds open venues of a kind around a point with Places nearby search', async ({
    assert,
  }) => {
    reply = () =>
      json({
        places: [
          {
            id: 'ChIJ-cafe-1',
            displayName: { text: 'Common Grounds' },
            shortFormattedAddress: '12 Main St, Mansfield',
            formattedAddress: '12 Main St, Mansfield, MA 02048, USA',
            location: { latitude: 42.03, longitude: -71.22 },
            businessStatus: 'OPERATIONAL',
          },
          {
            id: 'ChIJ-closed',
            displayName: { text: 'Gone Café' },
            location: { latitude: 42.04, longitude: -71.23 },
            businessStatus: 'CLOSED_PERMANENTLY',
          },
        ],
      })

    const venues = await geo.searchVenues({ lat: 42.03, lng: -71.22 }, 8000, 'cafe')

    assert.deepEqual(venues, [
      {
        placeId: 'ChIJ-cafe-1',
        name: 'Common Grounds',
        address: '12 Main St, Mansfield',
        lat: 42.03,
        lng: -71.22,
        details: {},
      },
    ])
    assert.equal(calls[0].url, 'https://places.googleapis.com/v1/places:searchNearby')
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      includedPrimaryTypes: ['cafe', 'coffee_shop'],
      maxResultCount: 20,
      rankPreference: 'POPULARITY',
      locationRestriction: {
        circle: { center: { latitude: 42.03, longitude: -71.22 }, radius: 8000 },
      },
    })
    assert.include(
      (calls[0].init.headers as Record<string, string>)['X-Goog-FieldMask'],
      'places.businessStatus'
    )
  })

  test('a preference searches with Text Search, same Pro fields, inside the square around the circle', async ({
    assert,
  }) => {
    reply = () => json({ places: [] })
    await geo.searchVenues({ lat: 42, lng: -71 }, 10_000, 'restaurant', 'spicy food')

    assert.equal(calls[0].url, 'https://places.googleapis.com/v1/places:searchText')
    const body = JSON.parse(String(calls[0].init.body))
    assert.equal(body.textQuery, 'spicy food')
    assert.equal(body.includedType, 'restaurant')
    assert.isTrue(body.strictTypeFiltering)
    assert.equal(body.pageSize, 20)
    const { low, high } = body.locationRestriction.rectangle
    assert.closeTo(high.latitude - low.latitude, (2 * 10_000) / 111_320, 0.0001)
    assert.closeTo(low.longitude + high.longitude, -142, 0.0001)
    assert.equal(
      (calls[0].init.headers as Record<string, string>)['X-Goog-FieldMask'],
      VENUE_FIELDS.join(',')
    )
  })

  test('without a short address, the full one is used without the country', async ({ assert }) => {
    reply = () =>
      json({
        places: [
          {
            id: 'ChIJ-cafe-2',
            displayName: { text: 'Corner Cup' },
            formattedAddress: '130 Providence Hwy, East Walpole, MA 02032, USA',
            location: { latitude: 42.15, longitude: -71.2 },
          },
        ],
      })
    const [venue] = await geo.searchVenues({ lat: 42.15, lng: -71.2 }, 5000, 'cafe')
    assert.equal(venue.address, '130 Providence Hwy, East Walpole, MA 02032')
  })

  test('the venue search asks only for Nearby Search Pro fields, the lowest tier', ({ assert }) => {
    // From Google's Nearby Search (New) field list for the Pro SKU. A field
    // that isn't here bills every search at a higher tier: confirm the cost
    // before adding it to this list.
    const proFields = new Set(
      [
        'accessibilityOptions',
        'addressComponents',
        'adrFormatAddress',
        'attributions',
        'businessStatus',
        'containingPlaces',
        'displayName',
        'formattedAddress',
        'googleMapsLinks',
        'googleMapsUri',
        'iconBackgroundColor',
        'iconMaskBaseUri',
        'id',
        'location',
        'name',
        'photos',
        'plusCode',
        'postalAddress',
        'primaryType',
        'primaryTypeDisplayName',
        'pureServiceAreaBusiness',
        'shortFormattedAddress',
        'subDestinations',
        'timeZone',
        'types',
        'utcOffsetMinutes',
        'viewport',
      ].map((field) => `places.${field}`)
    )
    for (const field of VENUE_FIELDS) assert.isTrue(proFields.has(field), field)
  })

  test('nothing nearby is an empty list', async ({ assert }) => {
    reply = () => json({})
    assert.deepEqual(await geo.searchVenues({ lat: 42, lng: -71 }, 1000, 'bar'), [])
  })

  test("travel times: one route matrix per mode, back in the origins' order", async ({
    assert,
  }) => {
    const cafes = [
      { lat: 42.03, lng: -71.22 },
      { lat: 42.05, lng: -71.24 },
    ]
    reply = () => json([]) // replaced below per request
    const bodies: any[] = []
    reply = () => {
      const body = JSON.parse(String(calls.at(-1)!.init.body))
      bodies.push(body)
      if (body.travelMode === 'DRIVE') {
        // Ahmed and Dev drive: origin 0 here is Ahmed, origin 1 is Dev.
        return json([
          { originIndex: 0, destinationIndex: 0, duration: '1500s', condition: 'ROUTE_EXISTS' },
          { originIndex: 0, destinationIndex: 1, duration: '1260s', condition: 'ROUTE_EXISTS' },
          { originIndex: 1, destinationIndex: 0, duration: '1830s', condition: 'ROUTE_EXISTS' },
          { originIndex: 1, destinationIndex: 1, condition: 'ROUTE_NOT_FOUND' },
        ])
      }
      return json([
        { originIndex: 0, destinationIndex: 1, duration: '3600s', condition: 'ROUTE_EXISTS' },
        { originIndex: 0, destinationIndex: 0, duration: '4210s', condition: 'ROUTE_EXISTS' },
      ])
    }

    const arriveBy = new Date(Date.now() + 7 * 24 * 3600 * 1000)
    const minutes = await geo.travelMinutes(
      [
        { point: { lat: 41.98, lng: -71.35 }, mode: 'driving' },
        { point: { lat: 42.36, lng: -71.09 }, mode: 'transit' },
        { point: { lat: 41.82, lng: -71.41 }, mode: 'driving' },
      ],
      cafes,
      arriveBy
    )

    assert.deepEqual(minutes, [
      [25, 21],
      [70, 60],
      [31, null],
    ])
    assert.equal(calls[0].url, 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix')
    const drive = bodies.find((b) => b.travelMode === 'DRIVE')
    const transit = bodies.find((b) => b.travelMode === 'TRANSIT')
    assert.lengthOf(drive.origins, 2)
    // Traffic would bill the matrix at the Pro tier instead of Essentials.
    assert.notProperty(drive, 'routingPreference')
    assert.notProperty(drive, 'departureTime')
    assert.deepEqual(transit.origins, [
      { waypoint: { location: { latLng: { latitude: 42.36, longitude: -71.09 } } } },
    ])
    assert.equal(transit.arrivalTime, arriveBy.toISOString())
  })

  test('a meetup in the past asks for travel times without a time', async ({ assert }) => {
    reply = () => json([])
    await geo.travelMinutes(
      [{ point: { lat: 41.98, lng: -71.35 }, mode: 'driving' }],
      [{ lat: 42.03, lng: -71.22 }],
      new Date('2020-01-01T12:00:00Z')
    )
    const body = JSON.parse(String(calls[0].init.body))
    assert.notProperty(body, 'departureTime')
    assert.notProperty(body, 'routingPreference')
  })
})
