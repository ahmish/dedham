import type { GeoProvider, PlaceSuggestion, ResolvedPlace } from '#services/geo/types'
import { GeoUnavailableError } from '#services/geo/types'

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
 * Google Maps Platform: Places API (New) for search, Geocoding API for
 * addresses and points. Region-limited to the US for the prototype.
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
}
