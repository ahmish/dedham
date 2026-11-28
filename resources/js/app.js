import Alpine from 'alpinejs'

Alpine.data('alert', function () {
  return {
    isVisible: false,
    dismiss() {
      this.isVisible = false
    },
    init() {
      setTimeout(() => {
        this.isVisible = true
      }, 80)
      setTimeout(() => {
        this.dismiss()
      }, 5000)
    },
  }
})

Alpine.data('themeToggle', function () {
  return {
    theme: 'light',
    init() {
      this.theme = this.$el.dataset.initialTheme || 'light'
    },
    toggle() {
      const next = this.theme === 'dark' ? 'light' : 'dark'
      this.theme = next
      document.documentElement.setAttribute('data-theme', next)
      document.cookie = `app_theme=${next}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`
    },
  }
})

/**
 * Shared meetup page: choose where you're coming from, by address search
 * (suggestions come from our server, which holds the maps key) or by the
 * browser's current location.
 */
Alpine.data('startingPoint', function (suggestUrl) {
  return {
    travelMode: this.$el.querySelector('input[name=travel_mode]:checked')?.value ?? '',
    query: '',
    suggestions: [],
    sessionToken: crypto.randomUUID(),
    placeId: '',
    lat: '',
    lng: '',
    chosenText: '',
    problem: '',
    // Changing a saved starting point starts from it: the place is filled
    // in and kept unless another one is chosen.
    keepSavedPlace: false,
    savedPlace: '',
    init() {
      this.savedPlace = this.$el.dataset.savedPlace ?? ''
      if (this.savedPlace) {
        this.keepSavedPlace = true
        this.query = this.savedPlace
        this.chosenText = this.savedPlace
      }
    },
    get ready() {
      return Boolean(
        this.travelMode && (this.keepSavedPlace || this.placeId || (this.lat && this.lng))
      )
    },
    searchTimer: null,
    /** Every keystroke in the search box. */
    typed() {
      // Typing after choosing a place means looking for a different one.
      if (this.placeId || this.lat || this.keepSavedPlace) this.clearChoice()
      this.problem = ''
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.search(), 250)
    },
    async search() {
      const query = this.query.trim()
      if (query.length < 2) {
        this.suggestions = []
        return
      }
      const url = `${suggestUrl}?q=${encodeURIComponent(query)}&session=${this.sessionToken}`
      let response
      try {
        response = await fetch(url, { headers: { accept: 'application/json' } })
      } catch {
        response = { ok: false, json: async () => ({}) }
      }
      const body = await response.json().catch(() => ({}))
      // An earlier search can answer after a later one; keep only the latest.
      if (query !== this.query.trim()) return
      this.suggestions = body.suggestions ?? []
      if (!response.ok) {
        this.problem = body.error ?? 'Search is unavailable right now.'
      } else if (this.suggestions.length === 0) {
        this.problem = `No places match "${query}". Try a nearby town, or use your current location.`
      }
    },
    clearChoice() {
      this.keepSavedPlace = false
      this.placeId = ''
      this.lat = ''
      this.lng = ''
      this.chosenText = ''
    },
    choose(suggestion) {
      this.keepSavedPlace = false
      this.placeId = suggestion.placeId
      this.lat = ''
      this.lng = ''
      this.chosenText = [suggestion.mainText, suggestion.secondaryText].filter(Boolean).join(', ')
      this.query = suggestion.mainText
      this.suggestions = []
      this.problem = ''
    },
    useMyLocation() {
      this.problem = ''
      if (!navigator.geolocation) {
        this.problem = "Your browser can't share its location. Search instead."
        return
      }
      const before = this.chosenText
      this.chosenText = 'Finding you…'
      navigator.geolocation.getCurrentPosition(
        (position) => {
          this.keepSavedPlace = false
          this.placeId = ''
          this.lat = String(position.coords.latitude)
          this.lng = String(position.coords.longitude)
          this.chosenText = 'Your current location'
          this.query = ''
          this.suggestions = []
        },
        () => {
          // Whatever was chosen before still stands.
          this.chosenText = before
          this.problem = "Couldn't get your location. Search instead."
        },
        { enableHighAccuracy: false, timeout: 10000 }
      )
    },
  }
})

/**
 * Notices when anyone claims a name, responds or says "Not me" on
 * another device, and reloads so the page shows the server's current
 * state. Off while you're editing, and once everyone has responded.
 */
Alpine.data('meetupWatch', function (statusUrl, presence, active) {
  return {
    init() {
      const everyoneIn = presence.split(',').every((p) => p === 'responded')
      if (!active || everyoneIn) return
      const timer = setInterval(async () => {
        const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const body = await response.json()
        if (body.presence.join(',') !== presence) {
          clearInterval(timer)
          window.location.reload()
        }
      }, 4000)
    },
  }
})

Alpine.start()
