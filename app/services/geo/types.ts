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

/**
 * What the maps provider says about a place, in our own shape so the page
 * and the assistant never depend on one provider's field names. Stored as
 * a snapshot with each proposed place: showing a new detail means adding
 * it here and to the provider's field list, not a migration. Every field
 * is optional because providers and places vary.
 */
export interface VenueDetails {
  /** "Coffee shop" */
  kind?: string
  /** 1 to 5 */
  rating?: number
  ratingCount?: number
  /** 0 (free) to 4 (very expensive) */
  priceLevel?: number
  /** A link that opens the place in the maps app. */
  mapsUrl?: string
  website?: string
  /** "Monday: 7:00 AM – 6:00 PM", one line a day, Monday first. */
  hours?: string[]
}

export interface Venue {
  placeId: string
  /** "Common Grounds" */
  name: string
  /** Street and town: "130 Providence Hwy, East Walpole" */
  address: string
  lat: number
  lng: number
  details: VenueDetails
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

/** A specific place someone picked from venue suggestions. */
export interface ResolvedVenue {
  lat: number
  lng: number
  /** Street and town: "130 Providence Hwy, East Walpole" */
  address: string
}

export interface GeoProvider {
  suggest(query: string, sessionToken: string): Promise<PlaceSuggestion[]>
  /** Places (cafés, restaurants, anything) matching what someone typed, nearest `near` first. */
  suggestVenues(query: string, sessionToken: string, near: LatLng): Promise<PlaceSuggestion[]>
  /** Where a suggested place is; its name comes from the suggestion. */
  resolveVenue(placeId: string, sessionToken: string): Promise<ResolvedVenue | null>
  resolvePlace(placeId: string, sessionToken: string): Promise<ResolvedPlace | null>
  resolveAddress(address: string): Promise<ResolvedPlace | null>
  /** Town-level label for a point, e.g. the browser's current location. */
  labelFor(lat: number, lng: number): Promise<string>
  /**
   * Open places of a kind within radiusMeters of center, most popular (or,
   * with a preference, most relevant) first; at most 20. `preference` is
   * the organiser's own words ("Italian", "spicy food"), passed to the
   * provider's search as is.
   */
  searchVenues(
    center: LatLng,
    radiusMeters: number,
    kind: VenueKind,
    preference?: string
  ): Promise<Venue[]>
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
