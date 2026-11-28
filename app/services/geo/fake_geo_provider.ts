import type { GeoProvider, PlaceSuggestion, ResolvedPlace } from '#services/geo/types'

/**
 * A handful of real places around the demo meetup, for tests and local
 * development without a maps key.
 */
export const FAKE_PLACES = [
  {
    placeId: 'fake-north-attleboro',
    mainText: 'North Attleboro',
    secondaryText: 'MA, USA',
    lat: 41.9837,
    lng: -71.3495,
    label: 'North Attleboro, MA',
  },
  {
    placeId: 'fake-kendall-square',
    mainText: 'Kendall Square',
    secondaryText: 'Cambridge, MA, USA',
    lat: 42.3629,
    lng: -71.0901,
    label: 'Cambridge, MA',
  },
  {
    placeId: 'fake-providence',
    mainText: 'Providence',
    secondaryText: 'RI, USA',
    lat: 41.824,
    lng: -71.4128,
    label: 'Providence, RI',
  },
] as const

function toResolved(place: (typeof FAKE_PLACES)[number]): ResolvedPlace {
  return { lat: place.lat, lng: place.lng, label: place.label }
}

function matches(place: (typeof FAKE_PLACES)[number], text: string): boolean {
  const haystack = `${place.mainText} ${place.secondaryText} ${place.label}`.toLowerCase()
  return text
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

export class FakeGeoProvider implements GeoProvider {
  async suggest(query: string): Promise<PlaceSuggestion[]> {
    return FAKE_PLACES.filter((place) => matches(place, query)).map(
      ({ placeId, mainText, secondaryText }) => ({ placeId, mainText, secondaryText })
    )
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
