import type {
  GeoProvider,
  LatLng,
  PlaceSuggestion,
  ResolvedPlace,
  ResolvedVenue,
  TravelMode,
  TripOrigin,
  Venue,
  VenueDetails,
  VenueKind,
} from '#services/geo/types'
import { kmBetween } from '#services/geo/distance'

interface FakePlace {
  placeId: string
  mainText: string
  secondaryText: string
  lat: number
  lng: number
  label: string
}

/** A town suggested as itself: "Somerville" / "MA, USA" / "Somerville, MA". */
function town(name: string, state: 'MA' | 'RI', lat: number, lng: number): FakePlace {
  return {
    placeId: `fake-${name.toLowerCase().replace(/\s+/g, '-')}`,
    mainText: name,
    secondaryText: `${state}, USA`,
    lat,
    lng,
    label: `${name}, ${state}`,
  }
}

/**
 * Real places around the demo meetup (Greater Boston to Providence), for
 * tests and for running without a maps key. Anywhere else isn't found.
 */
export const FAKE_PLACES: readonly FakePlace[] = [
  town('North Attleboro', 'MA', 41.9837, -71.3495),
  {
    placeId: 'fake-kendall-square',
    mainText: 'Kendall Square',
    secondaryText: 'Cambridge, MA, USA',
    lat: 42.3629,
    lng: -71.0901,
    label: 'Cambridge, MA',
  },
  town('Providence', 'RI', 41.824, -71.4128),
  town('Arlington', 'MA', 42.4154, -71.1565),
  town('Attleboro', 'MA', 41.9445, -71.2856),
  town('Boston', 'MA', 42.3601, -71.0589),
  town('Brookline', 'MA', 42.3318, -71.1212),
  town('Cambridge', 'MA', 42.3736, -71.1097),
  town('Dedham', 'MA', 42.2418, -71.1662),
  town('Foxborough', 'MA', 42.0654, -71.2478),
  town('Medford', 'MA', 42.4184, -71.1062),
  town('Newton', 'MA', 42.337, -71.2092),
  town('Pawtucket', 'RI', 41.8787, -71.3826),
  town('Quincy', 'MA', 42.2529, -71.0023),
  town('Somerville', 'MA', 42.3876, -71.0995),
  town('Waltham', 'MA', 42.3765, -71.2356),
  town('Worcester', 'MA', 42.2626, -71.8023),
]

function toResolved(place: FakePlace): ResolvedPlace {
  return { lat: place.lat, lng: place.lng, label: place.label }
}

function matches(place: FakePlace, text: string): boolean {
  const haystack = `${place.mainText} ${place.secondaryText} ${place.label}`.toLowerCase()
  return text
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

/** Made-up names for the made-up venues, by kind. */
const VENUE_NAMES: Record<VenueKind, string[]> = {
  cafe: [
    'Common Grounds',
    'The Daily Grind',
    'Half Moon Coffee',
    'Bean & Leaf',
    'Corner Cup',
    'Steam Room Café',
    'Little Owl Coffee',
    'Northside Roasters',
    'Brew Lab',
    'Copper Kettle',
    'Morning Glory Café',
    'Third Street Coffee',
  ],
  breakfast: [
    'Sunny Side Diner',
    'The Early Bird',
    'Pancake Parlor',
    'Golden Yolk',
    'Buttermilk Kitchen',
    'Rise & Shine',
    'The Griddle',
    'Toast House',
    'Maple Table',
    'Eggs & Co.',
    'First Light Café',
    'Biscuit Barn',
  ],
  restaurant: [
    'The Local Table',
    'Harvest Kitchen',
    'Olive & Vine',
    'Blue Door Bistro',
    'Saffron House',
    'Pier 9 Grill',
    'Fig Tree Café',
    'Union Eatery',
    'Juniper',
    'Red Brick Tavern',
    'Two Rivers Kitchen',
    'Lantern House',
  ],
  bar: [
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
    'The Rookery',
    'Lamplighter',
  ],
}

/** Made-up cuisines for the made-up restaurants, so a preference can match some. */
const CUISINES = ['Italian', 'Thai', 'Mexican', 'Indian', 'Sichuan', 'Greek']

const KIND_WORDS: Record<VenueKind, string> = {
  cafe: 'Café',
  breakfast: 'Breakfast restaurant',
  restaurant: 'Restaurant',
  bar: 'Bar',
}

/**
 * Made-up but believable details: ratings 3.8 to 4.8, prices from $ to
 * $$$, a maps link to the point, and everyday hours. The ith venue always
 * gets the same ones.
 */
function fakeDetails(kind: VenueKind, i: number, lat: number, lng: number): VenueDetails {
  const opens = kind === 'bar' ? '4:00 PM' : '7:00 AM'
  const closes = kind === 'bar' ? '12:00 AM' : '6:00 PM'
  return {
    kind: kind === 'restaurant' ? `${CUISINES[i % CUISINES.length]} restaurant` : KIND_WORDS[kind],
    rating: Math.round((3.8 + ((i * 7) % 11) / 10) * 10) / 10,
    ratingCount: 40 + ((i * 53) % 900),
    priceLevel: 1 + (i % 3),
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)},${lng.toFixed(5)}`,
    hours: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
      (day) => `${day}: ${opens} – ${closes}`
    ),
  }
}

/** Speed and fixed overhead (parking, waiting, walking to the stop) per mode. */
const TRIP: Record<TravelMode, { kmh: number; overheadMin: number }> = {
  driving: { kmh: 80, overheadMin: 5 },
  transit: { kmh: 22, overheadMin: 10 },
  walking: { kmh: 5, overheadMin: 0 },
  cycling: { kmh: 15, overheadMin: 2 },
}

/** Roads and rails aren't straight. */
const DETOUR = 1.3

export class FakeGeoProvider implements GeoProvider {
  async suggest(query: string): Promise<PlaceSuggestion[]> {
    // At most five, like Google's autocomplete.
    return FAKE_PLACES.filter((place) => matches(place, query))
      .slice(0, 5)
      .map(({ placeId, mainText, secondaryText }) => ({ placeId, mainText, secondaryText }))
  }

  /**
   * Made-up venues of every kind whose name matches, placed near `near`;
   * the place id carries the point, so resolveVenue needs nothing stored.
   */
  async suggestVenues(query: string, _sessionToken: string, near: LatLng) {
    const q = query.trim().toLowerCase()
    return Object.values(VENUE_NAMES)
      .flat()
      .filter((name) => name.toLowerCase().includes(q))
      .slice(0, 5)
      .map((name, i) => {
        const lat = near.lat + 0.01 * (i + 1)
        const lng = near.lng - 0.01 * (i + 1)
        return {
          placeId: `fake-venue:${lat.toFixed(5)}:${lng.toFixed(5)}`,
          mainText: name,
          secondaryText: 'Main St',
        }
      })
  }

  async resolveVenue(placeId: string): Promise<ResolvedVenue | null> {
    const [prefix, lat, lng] = placeId.split(':')
    if (prefix !== 'fake-venue' || !lat || !lng) return null
    const point = { lat: Number(lat), lng: Number(lng) }
    return { ...point, address: `1 Main St, ${await this.labelFor(point.lat, point.lng)}` }
  }

  async resolvePlace(placeId: string): Promise<ResolvedPlace | null> {
    const place = FAKE_PLACES.find((candidate) => candidate.placeId === placeId)
    return place ? toResolved(place) : null
  }

  async resolveAddress(address: string): Promise<ResolvedPlace | null> {
    const place = FAKE_PLACES.find((candidate) => matches(candidate, address))
    return place ? toResolved(place) : null
  }

  async labelFor(lat: number, lng: number): Promise<string> {
    const nearest = [...FAKE_PLACES].sort(
      (a, b) => Math.hypot(a.lat - lat, a.lng - lng) - Math.hypot(b.lat - lat, b.lng - lng)
    )[0]
    return nearest.label
  }

  /**
   * Twelve made-up venues spread evenly over the circle (a sunflower
   * spiral), named by kind and addressed in the nearest demo town. The same
   * search always finds the same places.
   */
  async searchVenues(
    center: LatLng,
    radiusMeters: number,
    kind: VenueKind,
    preference?: string
  ): Promise<Venue[]> {
    const names = VENUE_NAMES[kind]
    const radiusKm = radiusMeters / 1000
    const venues = await Promise.all(
      names.map(async (name, i) => {
        const distanceKm = radiusKm * Math.sqrt((i + 0.5) / names.length)
        const angle = i * 2.39996 // the golden angle, in radians
        const lat = center.lat + (distanceKm / 111.32) * Math.cos(angle)
        const lng =
          center.lng +
          (distanceKm / (111.32 * Math.cos((center.lat * Math.PI) / 180))) * Math.sin(angle)
        const placeId = `fake-${kind}-${lat.toFixed(4)},${lng.toFixed(4)}`
        return {
          placeId,
          name,
          address: `${10 + i * 7} Main St, ${await this.labelFor(lat, lng)}`,
          lat,
          lng,
          details: fakeDetails(kind, i, lat, lng),
        }
      })
    )
    if (!preference) return venues
    // A preference matches places whose name or kind has one of its words.
    const words = preference
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((word) => word.length >= 3)
    return venues.filter((venue) =>
      words.some((word) => `${venue.name} ${venue.details.kind}`.toLowerCase().includes(word))
    )
  }

  /** Straight-line distance, a detour factor and a speed per mode; no route past four hours. */
  async travelMinutes(origins: TripOrigin[], destinations: LatLng[]): Promise<(number | null)[][]> {
    return origins.map(({ point, mode }) =>
      destinations.map((destination) => {
        const { kmh, overheadMin } = TRIP[mode]
        const minutes = Math.round(
          overheadMin + ((kmBetween(point, destination) * DETOUR) / kmh) * 60
        )
        return minutes > 240 ? null : minutes
      })
    )
  }
}
