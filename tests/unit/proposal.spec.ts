import { test } from '@japa/runner'
import Attendee from '#models/attendee'
import Meetup from '#models/meetup'
import { rankVenues, searchArea } from '#services/proposal_service'

const northAttleboro = { lat: 41.9837, lng: -71.3495 }
const kendall = { lat: 42.3629, lng: -71.0901 }
const providence = { lat: 41.824, lng: -71.4128 }

function attendee(id: string, point: { lat: number; lng: number }, travelMode: string) {
  const a = new Attendee()
  a.merge({ id, originLat: point.lat, originLng: point.lng, travelMode, state: 'responded' })
  return a
}

test.group('searchArea', () => {
  test('centres on the group', ({ assert }) => {
    const { center } = searchArea([northAttleboro, kendall, providence])
    assert.closeTo(center.lat, 42.057, 0.01)
    assert.closeTo(center.lng, -71.284, 0.01)
  })

  test('at least 1.5 km for neighbours, at most 20 km', ({ assert }) => {
    assert.equal(searchArea([kendall, { lat: 42.363, lng: -71.0902 }]).radiusMeters, 1500)
    assert.equal(
      searchArea([
        { lat: 42.36, lng: -71.06 },
        { lat: 40.71, lng: -74 },
      ]).radiusMeters,
      20000
    )
  })
})

test.group('rankVenues', () => {
  test("keeps every reachable place, the shortest longest trip first, each with everyone's minutes", async ({
    assert,
  }) => {
    const meetup = new Meetup()
    meetup.merge({ intent: 'coffee', timezone: 'America/New_York' })
    const people = [
      attendee('ahmed', northAttleboro, 'driving'),
      attendee('sara', kendall, 'transit'),
      attendee('dev', providence, 'driving'),
    ]

    const ranked = await rankVenues(meetup, people)

    assert.lengthOf(ranked, 10)
    const longest = ranked.map((r) => Math.max(...Object.values(r.minutes)))
    assert.deepEqual(
      longest,
      [...longest].sort((a, b) => a - b)
    )
    assert.sameMembers(Object.keys(ranked[0].minutes), ['ahmed', 'sara', 'dev'])
  })

  test('times every trip by car, whatever an old row says', async ({ assert }) => {
    const meetup = new Meetup()
    meetup.merge({ intent: 'coffee', timezone: 'America/New_York' })
    const byCar = await rankVenues(meetup, [
      attendee('a', kendall, 'driving'),
      attendee('b', providence, 'driving'),
    ])
    const saidWalking = await rankVenues(meetup, [
      attendee('a', kendall, 'walking'),
      attendee('b', providence, 'driving'),
    ])
    assert.deepEqual(saidWalking, byCar)
  })

  test('looks for bars for drinks', async ({ assert }) => {
    const meetup = new Meetup()
    meetup.merge({ intent: 'drinks', timezone: 'America/New_York' })
    const ranked = await rankVenues(meetup, [
      attendee('a', kendall, 'walking'),
      attendee('b', { lat: 42.3876, lng: -71.0995 }, 'cycling'),
    ])
    const barNames = [
      'The Tap Room',
      'Night Owl',
      'Hops & Barley',
      'The Crooked Pint',
      'Vine Wine Bar',
      'Last Call',
      'The Anchor',
      'Stillwater Lounge',
      'Copper Still',
      'Barrel House',
    ]
    for (const r of ranked) assert.include(barNames, r.venue.name)
  })
})
