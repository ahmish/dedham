import type { GeoProvider, PlaceSuggestion, ResolvedPlace } from '#services/geo/types'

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

export class FakeGeoProvider implements GeoProvider {
  async suggest(query: string): Promise<PlaceSuggestion[]> {
    // At most five, like Google's autocomplete.
    return FAKE_PLACES.filter((place) => matches(place, query))
      .slice(0, 5)
      .map(({ placeId, mainText, secondaryText }) => ({ placeId, mainText, secondaryText }))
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
}
