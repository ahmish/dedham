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
    get ready() {
      return Boolean(this.travelMode && (this.placeId || (this.lat && this.lng)))
    },
    async search() {
      this.problem = ''
      if (this.query.trim().length < 2) {
        this.suggestions = []
        return
      }
      const url = `${suggestUrl}?q=${encodeURIComponent(this.query)}&session=${this.sessionToken}`
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const body = await response.json().catch(() => ({}))
      this.suggestions = body.suggestions ?? []
      if (!response.ok) this.problem = body.error ?? 'Search is unavailable right now.'
    },
    choose(suggestion) {
      this.placeId = suggestion.placeId
      this.lat = ''
      this.lng = ''
      this.chosenText = [suggestion.mainText, suggestion.secondaryText].filter(Boolean).join(', ')
      this.query = suggestion.mainText
      this.suggestions = []
    },
    useMyLocation() {
      this.problem = ''
      if (!navigator.geolocation) {
        this.problem = "Your browser can't share its location. Search instead."
        return
      }
      this.chosenText = 'Finding you…'
      navigator.geolocation.getCurrentPosition(
        (position) => {
          this.placeId = ''
          this.lat = String(position.coords.latitude)
          this.lng = String(position.coords.longitude)
          this.chosenText = 'Your current location'
          this.query = ''
          this.suggestions = []
        },
        () => {
          this.chosenText = ''
          this.problem = "Couldn't get your location. Search instead."
        },
        { enableHighAccuracy: false, timeout: 10000 }
      )
    },
  }
})

/**
 * Notices when someone else responds and refreshes the page, so the
 * waiting list empties in front of people. Off while you're editing.
 */
Alpine.data('meetupWatch', function (statusUrl, waitingCount, active) {
  return {
    init() {
      if (!active || waitingCount === 0) return
      const timer = setInterval(async () => {
        const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const { waiting_on: waitingOn } = await response.json()
        if (waitingOn.length !== waitingCount) {
          clearInterval(timer)
          window.location.reload()
        }
      }, 4000)
    },
  }
})

Alpine.start()
