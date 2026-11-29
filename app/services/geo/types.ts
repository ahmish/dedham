/**
 * Maps: address search and lookup, places to meet, and travel times,
 * behind one interface so tests and local development can run without a
 * maps account.
 */

export interface LatLng {
  lat: number
  lng: number
}

/** How an attendee gets there; the same words as attendees.travel_mode. */
export type TravelMode = 'driving' | 'transit' | 'walking' | 'cycling'

/** What sort of place to look for. */
export type VenueKind = 'cafe' | 'breakfast' | 'restaurant' | 'bar'

export interface Venue {
  placeId: string
  /** "Common Grounds" */
  name: string
  /** Street and town: "130 Providence Hwy, East Walpole" */
  address: string
  lat: number
  lng: number
}

export interface TripOrigin {
  point: LatLng
  mode: TravelMode
}

export interface PlaceSuggestion {
  placeId: string
  /** "Kendall Square" */
  mainText: string
  /** "Cambridge, MA, USA" */
  secondaryText: string
}

export interface ResolvedPlace {
  lat: number
  lng: number
  /** Town level, e.g. "Cambridge, MA". Never finer: it is shown to its owner. */
  label: string
}

export interface GeoProvider {
  suggest(query: string, sessionToken: string): Promise<PlaceSuggestion[]>
  resolvePlace(placeId: string, sessionToken: string): Promise<ResolvedPlace | null>
  resolveAddress(address: string): Promise<ResolvedPlace | null>
  /** Town-level label for a point, e.g. the browser's current location. */
  labelFor(lat: number, lng: number): Promise<string>
  /** Open places of a kind within radiusMeters of center, most popular first; at most 20. */
  searchVenues(center: LatLng, radiusMeters: number, kind: VenueKind): Promise<Venue[]>
  /**
   * Minutes from each origin, by its own mode, to each destination:
   * result[origin][destination], null where there is no route. arriveBy
   * (when in the future) sets traffic and transit timetables.
   */
  travelMinutes(
    origins: TripOrigin[],
    destinations: LatLng[],
    arriveBy?: Date
  ): Promise<(number | null)[][]>
}

/** The maps provider could not be reached or refused the request. */
export class GeoUnavailableError extends Error {
  constructor(message = 'Address lookup is unavailable right now') {
    super(message)
  }
}
