/**
 * Address search and lookup, behind one interface so tests and local
 * development can run without a maps account.
 */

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
}

/** The maps provider could not be reached or refused the request. */
export class GeoUnavailableError extends Error {
  constructor(message = 'Address lookup is unavailable right now') {
    super(message)
  }
}
