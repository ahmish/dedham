import env from '#start/env'
import { FakeGeoProvider } from '#services/geo/fake_geo_provider'
import { GoogleGeoProvider } from '#services/geo/google_geo_provider'
import type { GeoProvider } from '#services/geo/types'

let provider: GeoProvider | undefined

/**
 * Google when a key is configured (or GEO_PROVIDER=google), otherwise the
 * fake with the demo towns.
 */
export function geo(): GeoProvider {
  if (!provider) {
    const key = env.get('GOOGLE_MAPS_API_KEY')?.release()
    const choice = env.get('GEO_PROVIDER') ?? (key ? 'google' : 'fake')
    if (choice === 'google') {
      if (!key) throw new Error('GEO_PROVIDER=google needs GOOGLE_MAPS_API_KEY')
      provider = new GoogleGeoProvider(key)
    } else {
      provider = new FakeGeoProvider()
    }
  }
  return provider
}
