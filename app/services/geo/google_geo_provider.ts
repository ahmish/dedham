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

/**
 * Every Google call stays on its Essentials tier except this search: no
 * Essentials search returns place names, so Nearby Search Pro is the one
 * agreed exception. Google bills it at the tier of the costliest field
 * asked for, so it asks only for Pro fields. Fields in a higher tier (Enterprise: rating,
 * userRatingCount, priceLevel, websiteUri, regularOpeningHours, phone
 * numbers; Enterprise + Atmosphere: reviews, serves*, editorialSummary...)
 * are left out on purpose: adding one is a cost decision to confirm first,
 * and tests/unit/geo.spec.ts fails if one slips in.
 *
 * venueDetails below still reads rating, price and hours, so turning one
 * on is a matter of adding it here once it has been agreed.
 */
export const VENUE_FIELDS = [
  'places.id',
  'places.displayName',
  'places.shortFormattedAddress',
  'places.formattedAddress',
  'places.location',
  'places.businessStatus',
  'places.primaryTypeDisplayName',
  'places.googleMapsUri',
]

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
}

/** Google's place, in our shape; anything Google leaves out stays out. */
export function venueDetails(place: any): VenueDetails {
  const details: VenueDetails = {}
  if (place.primaryTypeDisplayName?.text) details.kind = place.primaryTypeDisplayName.text
  if (typeof place.rating === 'number') details.rating = place.rating
  if (typeof place.userRatingCount === 'number') details.ratingCount = place.userRatingCount
  if (place.priceLevel in PRICE_LEVELS) details.priceLevel = PRICE_LEVELS[place.priceLevel]
  if (place.googleMapsUri) details.mapsUrl = place.googleMapsUri
  if (place.websiteUri) details.website = place.websiteUri
  const hours = place.regularOpeningHours?.weekdayDescriptions
  if (Array.isArray(hours) && hours.length > 0) details.hours = hours
  return details
}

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

  /**
   * Autocomplete for a specific place, biased to the group's area. Every
   * call here and in resolveVenue stays on the Essentials tier: the name
   * comes from the suggestion, not from Place Details (where it is Pro).
   */
  async suggestVenues(
    query: string,
    sessionToken: string,
    near: LatLng
  ): Promise<PlaceSuggestion[]> {
    const body = await this.json('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: query,
        sessionToken,
        includedRegionCodes: ['us'],
        locationBias: {
          circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30000 },
        },
      }),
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

  async resolveVenue(placeId: string, sessionToken: string): Promise<ResolvedVenue | null> {
    const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`
    // Essentials fields only (see suggestVenues).
    const place = await this.json(url, {
      headers: { 'X-Goog-FieldMask': 'location,shortFormattedAddress,formattedAddress' },
    })
    if (!place.location) return null
    return {
      lat: place.location.latitude,
      lng: place.location.longitude,
      address: shortAddress(place),
    }
  }

  async resolvePlace(placeId: string, sessionToken: string): Promise<ResolvedPlace | null> {
    const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`
    // Essentials fields only: a Pro field here (displayName, say) would
    // bill the whole autocomplete session at a much higher rate.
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

  /**
   * Nearby Search by place type; with a preference, Text Search for the
   * preference instead (it is the only search that takes words). Both are
   * billed at the same Pro tier with the same Pro-only field mask.
   */
  async searchVenues(
    center: LatLng,
    radiusMeters: number,
    kind: VenueKind,
    preference?: string
  ): Promise<Venue[]> {
    const radius = Math.min(Math.max(radiusMeters, 1), 50000)
    const request = (url: string, body: object) =>
      this.json(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-FieldMask': VENUE_FIELDS.join(','),
        },
        body: JSON.stringify(body),
      })
    const body = preference
      ? await request('https://places.googleapis.com/v1/places:searchText', {
          textQuery: preference,
          includedType: VENUE_TYPES[kind][0],
          strictTypeFiltering: true,
          pageSize: 20,
          // Text Search only restricts to a rectangle: the square around the circle.
          locationRestriction: { rectangle: boundingBox(center, radius) },
        })
      : await request('https://places.googleapis.com/v1/places:searchNearby', {
          includedPrimaryTypes: VENUE_TYPES[kind],
          maxResultCount: 20,
          rankPreference: 'POPULARITY',
          locationRestriction: {
            circle: { center: { latitude: center.lat, longitude: center.lng }, radius },
          },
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
        details: venueDetails(place),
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

/** The square around a circle, as Text Search's locationRestriction takes it. */
function boundingBox(center: LatLng, radiusMeters: number) {
  const dLat = radiusMeters / 111_320
  const dLng = radiusMeters / (111_320 * Math.cos((center.lat * Math.PI) / 180))
  return {
    low: { latitude: center.lat - dLat, longitude: center.lng - dLng },
    high: { latitude: center.lat + dLat, longitude: center.lng + dLng },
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
 * Timetables for transit, only for a meetup in the future (the Routes API
 * refuses times in the past). Driving times ignore traffic on purpose:
 * asking for traffic (routingPreference TRAFFIC_AWARE) bills the matrix as
 * Compute Route Matrix Pro instead of Essentials, a cost decision to
 * confirm first.
 */
function timing(mode: TravelMode, arriveBy?: Date) {
  if (mode === 'transit' && arriveBy && arriveBy.getTime() > Date.now()) {
    return { arrivalTime: arriveBy.toISOString() }
  }
  return {}
}
