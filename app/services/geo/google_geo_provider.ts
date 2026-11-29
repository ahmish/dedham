import type {
  GeoProvider,
  LatLng,
  PlaceSuggestion,
  ResolvedPlace,
  TravelMode,
  TripOrigin,
  Venue,
  VenueKind,
} from '#services/geo/types'
import { GeoUnavailableError } from '#services/geo/types'

/**
 * Places API (New) place types for each kind of venue, matched against a
 * place's primary type only: a bookshop or burger chain that also lists
 * "cafe" among its types isn't a café.
 */
const VENUE_TYPES: Record<VenueKind, string[]> = {
  cafe: ['cafe', 'coffee_shop'],
  breakfast: ['breakfast_restaurant', 'brunch_restaurant', 'cafe'],
  restaurant: ['restaurant'],
  bar: ['bar', 'pub', 'wine_bar'],
}

/** Routes API travel modes. */
const ROUTE_MODES: Record<TravelMode, string> = {
  driving: 'DRIVE',
  transit: 'TRANSIT',
  walking: 'WALK',
  cycling: 'BICYCLE',
}

/** Leave this long before the meetup when asking about traffic. */
const DRIVE_LEAD_MS = 30 * 60 * 1000

const waypoint = (point: LatLng) => ({
  waypoint: { location: { latLng: { latitude: point.lat, longitude: point.lng } } },
})

interface AddressComponent {
  longText?: string
  shortText?: string
  long_name?: string
  short_name?: string
  types: string[]
}

/**
 * Town-level label from address components: "Cambridge, MA". Uses the
 * town (or borough), never a street, building or business.
 */
export function townLabel(components: AddressComponent[]): string {
  const find = (type: string) => components.find((component) => component.types.includes(type))
  const long = (c?: AddressComponent) => c?.longText ?? c?.long_name
  const short = (c?: AddressComponent) => c?.shortText ?? c?.short_name

  const town =
    long(find('locality')) ??
    long(find('postal_town')) ??
    long(find('sublocality')) ??
    long(find('administrative_area_level_2'))
  const region = short(find('administrative_area_level_1'))

  if (town && region) return `${town}, ${region}`
  return town ?? region ?? 'Somewhere nearby'
}

/**
 * Google Maps Platform: Places API (New) for search and venues, Geocoding
 * API for addresses and points, Routes API for travel times.
 * Region-limited to the US for the prototype.
 */
export class GoogleGeoProvider implements GeoProvider {
  constructor(private apiKey: string) {}

  private async json(url: string, init: RequestInit = {}) {
    let response: Response
    try {
      response = await fetch(url, {
        ...init,
        headers: { 'X-Goog-Api-Key': this.apiKey, ...init.headers },
        signal: AbortSignal.timeout(5000),
      })
    } catch {
      throw new GeoUnavailableError()
    }
    if (!response.ok) throw new GeoUnavailableError()
    return response.json() as Promise<any>
  }

  async suggest(query: string, sessionToken: string): Promise<PlaceSuggestion[]> {
    const body = await this.json('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: query, sessionToken, includedRegionCodes: ['us'] }),
    })
    return (body.suggestions ?? [])
      .map((suggestion: any) => suggestion.placePrediction)
      .filter(Boolean)
      .slice(0, 5)
      .map((prediction: any) => ({
        placeId: prediction.placeId,
        mainText: prediction.structuredFormat?.mainText?.text ?? prediction.text?.text ?? '',
        secondaryText: prediction.structuredFormat?.secondaryText?.text ?? '',
      }))
  }

  async resolvePlace(placeId: string, sessionToken: string): Promise<ResolvedPlace | null> {
    const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`
    const place = await this.json(url, {
      headers: { 'X-Goog-FieldMask': 'location,addressComponents' },
    })
    if (!place.location) return null
    return {
      lat: place.location.latitude,
      lng: place.location.longitude,
      label: townLabel(place.addressComponents ?? []),
    }
  }

  private async geocode(params: Record<string, string>) {
    const query = new URLSearchParams({ ...params, key: this.apiKey })
    const body = await this.json(`https://maps.googleapis.com/maps/api/geocode/json?${query}`)
    if (body.status === 'ZERO_RESULTS') return null
    if (body.status !== 'OK') throw new GeoUnavailableError()
    return body.results[0]
  }

  async resolveAddress(address: string): Promise<ResolvedPlace | null> {
    const result = await this.geocode({ address, region: 'us' })
    if (!result) return null
    return {
      lat: result.geometry.location.lat,
      lng: result.geometry.location.lng,
      label: townLabel(result.address_components),
    }
  }

  async labelFor(lat: number, lng: number): Promise<string> {
    const result = await this.geocode({
      latlng: `${lat},${lng}`,
      result_type: 'locality|postal_town|sublocality',
    })
    return result ? townLabel(result.address_components) : 'Your current location'
  }

  async searchVenues(center: LatLng, radiusMeters: number, kind: VenueKind): Promise<Venue[]> {
    const body = await this.json('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.shortFormattedAddress,places.formattedAddress,places.location,places.businessStatus',
      },
      body: JSON.stringify({
        includedPrimaryTypes: VENUE_TYPES[kind],
        maxResultCount: 20,
        rankPreference: 'POPULARITY',
        locationRestriction: {
          circle: {
            center: { latitude: center.lat, longitude: center.lng },
            radius: Math.min(Math.max(radiusMeters, 1), 50000),
          },
        },
      }),
    })
    return (body.places ?? [])
      .filter((place: any) => place.location && place.businessStatus !== 'CLOSED_PERMANENTLY')
      .filter((place: any) => place.businessStatus !== 'CLOSED_TEMPORARILY')
      .map((place: any) => ({
        placeId: place.id,
        name: place.displayName?.text ?? 'Unnamed place',
        address: shortAddress(place),
        lat: place.location.latitude,
        lng: place.location.longitude,
      }))
  }

  /** One route matrix per travel mode (the Routes API takes one mode a request). */
  async travelMinutes(
    origins: TripOrigin[],
    destinations: LatLng[],
    arriveBy?: Date
  ): Promise<(number | null)[][]> {
    const result: (number | null)[][] = origins.map(() => destinations.map(() => null))
    if (origins.length === 0 || destinations.length === 0) return result

    const modes = [...new Set(origins.map((origin) => origin.mode))]
    await Promise.all(
      modes.map(async (mode) => {
        const indexes = origins.flatMap((origin, i) => (origin.mode === mode ? [i] : []))
        const elements = await this.json(
          'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,condition,status',
            },
            body: JSON.stringify({
              origins: indexes.map((i) => waypoint(origins[i].point)),
              destinations: destinations.map(waypoint),
              travelMode: ROUTE_MODES[mode],
              ...timing(mode, arriveBy),
            }),
          }
        )
        for (const element of Array.isArray(elements) ? elements : []) {
          if (element.condition !== 'ROUTE_EXISTS' || element.status?.code) continue
          const seconds = Number.parseInt(String(element.duration ?? ''), 10)
          if (!Number.isFinite(seconds)) continue
          result[indexes[element.originIndex ?? 0]][element.destinationIndex ?? 0] = Math.round(
            seconds / 60
          )
        }
      })
    )
    return result
  }
}

/**
 * "130 Providence Hwy, East Walpole": street and town, which is all anyone
 * needs to find it. Falls back to the full address without the country.
 */
function shortAddress(place: { shortFormattedAddress?: string; formattedAddress?: string }) {
  if (place.shortFormattedAddress) return place.shortFormattedAddress
  return (place.formattedAddress ?? '').replace(/,\s*(USA|United States)$/, '')
}

/**
 * Traffic for driving and timetables for transit, only for a meetup in the
 * future (the Routes API refuses departure times in the past).
 */
function timing(mode: TravelMode, arriveBy?: Date) {
  if (!arriveBy) return {}
  if (mode === 'transit' && arriveBy.getTime() > Date.now()) {
    return { arrivalTime: arriveBy.toISOString() }
  }
  const leave = new Date(arriveBy.getTime() - DRIVE_LEAD_MS)
  if (mode === 'driving' && leave.getTime() > Date.now()) {
    return { routingPreference: 'TRAFFIC_AWARE', departureTime: leave.toISOString() }
  }
  return {}
}
