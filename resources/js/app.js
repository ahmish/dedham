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
 * The meetup page's people section is swapped in place instead of the
 * whole page reloading. The server stays the source of truth: every
 * action posts to it and gets back the section as it now stands
 * (X-Fragment: people). Your own row opens and closes like an accordion.
 *
 * Forms and links opt in with data-swap:
 *   open  - the answer opens a row (tap your name, Change)
 *   close - close your row while the request runs ("Not me")
 *   stay  - keep your row open (Save)
 */
const DRAWER_MS = 280
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function swapPeople(url, init = {}, { closing = false } = {}) {
  const container = document.getElementById('meetup-people')
  if (!container) return
  const openBefore = new Set(
    [...container.querySelectorAll('.meetup__drawer.is-open')].map((d) => d.dataset.row)
  )
  if (closing) {
    container.querySelectorAll('.meetup__drawer').forEach((d) => d.classList.remove('is-open'))
  }
  container.setAttribute('aria-busy', 'true')

  let response
  try {
    ;[response] = await Promise.all([
      fetch(url, {
        ...init,
        headers: { ...init.headers, 'x-fragment': 'people', 'accept': 'text/html' },
      }),
      closing && !reducedMotion() ? wait(DRAWER_MS) : null,
    ])
  } catch {
    response = null
  }
  // Anything unexpected: fall back to an ordinary page load.
  if (!response || !response.ok) {
    window.location.assign(typeof url === 'string' ? url : window.location.href)
    return
  }

  container.innerHTML = await response.text()
  container.removeAttribute('aria-busy')

  // Rows that were open stay open; a row that just appeared slides open.
  for (const drawer of container.querySelectorAll('.meetup__drawer')) {
    if (openBefore.has(drawer.dataset.row) || reducedMotion()) continue
    drawer.classList.remove('is-open')
    drawer.getBoundingClientRect() // start from closed
    requestAnimationFrame(() => drawer.classList.add('is-open'))
  }
}

document.addEventListener('submit', (event) => {
  const form = event.target.closest('#meetup-people form[data-swap]')
  if (!form) return
  event.preventDefault()
  const submit = form.querySelector('[type=submit]')
  if (submit) submit.disabled = true
  swapPeople(
    form.action,
    { method: 'POST', body: new FormData(form) },
    { closing: form.dataset.swap === 'close' }
  )
})

document.addEventListener('click', (event) => {
  const link = event.target.closest('#meetup-people a[data-swap]')
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  swapPeople(link.href)
})

/**
 * Notices when anyone claims a name, responds or says "Not me" on
 * another device, and swaps in the people section as the server now has
 * it. Off while you're editing, and once everyone has responded.
 */
Alpine.data('meetupWatch', function (statusUrl, presence, active) {
  return {
    timer: null,
    init() {
      const everyoneIn = presence.split(',').every((p) => p === 'responded')
      if (!active || everyoneIn) return
      this.timer = setInterval(async () => {
        const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const body = await response.json()
        if (body.presence.join(',') !== presence) {
          clearInterval(this.timer)
          swapPeople(window.location.pathname)
        }
      }, 4000)
    },
    destroy() {
      clearInterval(this.timer)
    },
  }
})

Alpine.start()
