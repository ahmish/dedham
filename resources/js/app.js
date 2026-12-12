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
 * Shared meetup page: where you're coming from, in one field. Typing
 * searches (suggestions come from our server, which holds the maps key);
 * arrows or Tab move through them and Enter chooses. The location button
 * fills the field with the town for the browser's current position.
 * Whatever is chosen shows in the field itself.
 */
Alpine.data('startingPoint', function (suggestUrl, hereUrl) {
  return {
    query: '',
    suggestions: [],
    /** The highlighted suggestion, -1 for none. */
    active: -1,
    sessionToken: crypto.randomUUID(),
    placeId: '',
    lat: '',
    lng: '',
    problem: '',
    locating: false,
    // Changing a saved starting point starts from it: the place is filled
    // in and kept unless another one is chosen.
    keepSavedPlace: false,
    init() {
      const saved = this.$el.dataset.savedPlace ?? ''
      if (saved) {
        this.keepSavedPlace = true
        this.query = saved
      }
    },
    get ready() {
      return Boolean(this.keepSavedPlace || this.placeId || (this.lat && this.lng))
    },
    searchTimer: null,
    /** Every keystroke in the field. */
    typed() {
      // Typing after choosing a place means looking for a different one.
      if (this.placeId || this.lat || this.keepSavedPlace) this.clearChoice()
      this.problem = ''
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.search(), 250)
    },
    keydown(event) {
      const count = this.suggestions.length
      if (event.key === 'ArrowDown' && count) {
        event.preventDefault()
        this.active = (this.active + 1) % count
      } else if (event.key === 'ArrowUp' && count) {
        event.preventDefault()
        this.active = this.active <= 0 ? count - 1 : this.active - 1
      } else if (event.key === 'Tab' && count && !event.shiftKey) {
        // Tab steps through the suggestions; past the last one it moves on.
        if (this.active < count - 1) {
          event.preventDefault()
          this.active++
        } else {
          this.suggestions = []
          this.active = -1
        }
      } else if (event.key === 'Enter') {
        if (count) {
          event.preventDefault()
          this.choose(this.suggestions[Math.max(this.active, 0)])
        } else if (!this.ready) {
          event.preventDefault()
        }
      } else if (event.key === 'Escape' && count) {
        event.preventDefault()
        this.suggestions = []
        this.active = -1
      }
    },
    async search() {
      const query = this.query.trim()
      if (query.length < 2) {
        this.suggestions = []
        this.active = -1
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
      if (query !== this.query.trim() || this.ready) return
      this.suggestions = body.suggestions ?? []
      this.active = -1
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
    },
    choose(suggestion) {
      this.clearChoice()
      this.placeId = suggestion.placeId
      this.query = [suggestion.mainText, suggestion.secondaryText].filter(Boolean).join(', ')
      this.suggestions = []
      this.active = -1
      this.problem = ''
    },
    useMyLocation() {
      this.problem = ''
      if (!navigator.geolocation) {
        this.problem = "Your browser can't share its location. Type a town instead."
        return
      }
      const before = this.query
      this.locating = true
      this.query = 'Finding you…'
      this.suggestions = []
      const fail = (message) => {
        // Whatever was chosen before still stands.
        this.locating = false
        this.query = before
        this.problem = message
      }
      navigator.geolocation.getCurrentPosition(
        async ({ coords }) => {
          const url = `${hereUrl}?lat=${coords.latitude}&lng=${coords.longitude}`
          const response = await fetch(url, { headers: { accept: 'application/json' } }).catch(
            () => null
          )
          const body = response?.ok ? await response.json().catch(() => ({})) : {}
          if (!body.label) return fail("Couldn't look up where you are. Type a town instead.")
          this.clearChoice()
          this.lat = String(coords.latitude)
          this.lng = String(coords.longitude)
          this.query = body.label
          this.locating = false
          this.$nextTick(() => this.$root.querySelector('[type=submit]')?.focus())
        },
        () => fail("Couldn't get your location. Type a town instead."),
        { enableHighAccuracy: false, timeout: 10000 }
      )
    },
  }
})

/**
 * The comment that goes with a thumbs down, and optionally a specific
 * place to suggest instead, picked from a venue search near the group
 * (arrows or Tab and Enter, like the starting point). Send is on only when
 * the comment changed or a place was picked.
 */
Alpine.data('commentForm', function (venuesUrl) {
  return {
    text: '',
    saved: '',
    query: '',
    suggestions: [],
    active: -1,
    sessionToken: crypto.randomUUID(),
    placeId: '',
    placeName: '',
    problem: '',
    searchTimer: null,
    init() {
      this.saved = this.text = this.$el.dataset.saved ?? ''
    },
    get changed() {
      return this.text.trim() !== this.saved.trim() || Boolean(this.placeId)
    },
    typed() {
      this.placeId = ''
      this.placeName = ''
      this.problem = ''
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.search(), 250)
    },
    keydown(event) {
      const count = this.suggestions.length
      if (event.key === 'ArrowDown' && count) {
        event.preventDefault()
        this.active = (this.active + 1) % count
      } else if (event.key === 'ArrowUp' && count) {
        event.preventDefault()
        this.active = this.active <= 0 ? count - 1 : this.active - 1
      } else if (event.key === 'Tab' && count && !event.shiftKey) {
        if (this.active < count - 1) {
          event.preventDefault()
          this.active++
        } else {
          this.suggestions = []
          this.active = -1
        }
      } else if (event.key === 'Enter') {
        // Enter chooses a suggestion; it never sends a half-picked place.
        if (count) {
          event.preventDefault()
          this.choose(this.suggestions[Math.max(this.active, 0)])
        } else if (!this.changed || (this.query && !this.placeId)) {
          event.preventDefault()
        }
      } else if (event.key === 'Escape' && count) {
        event.preventDefault()
        this.suggestions = []
        this.active = -1
      }
    },
    async search() {
      const query = this.query.trim()
      if (query.length < 2) {
        this.suggestions = []
        this.active = -1
        return
      }
      const url = `${venuesUrl}?q=${encodeURIComponent(query)}&session=${this.sessionToken}`
      const response = await fetch(url, { headers: { accept: 'application/json' } }).catch(
        () => null
      )
      const body = response ? await response.json().catch(() => ({})) : {}
      if (query !== this.query.trim() || this.placeId) return
      this.suggestions = body.suggestions ?? []
      this.active = -1
      if (!response?.ok) this.problem = body.error ?? 'Search is unavailable right now.'
      else if (this.suggestions.length === 0) this.problem = `No places match "${query}".`
    },
    choose(suggestion) {
      this.placeId = suggestion.placeId
      this.placeName = suggestion.mainText
      this.query = [suggestion.mainText, suggestion.secondaryText].filter(Boolean).join(', ')
      this.suggestions = []
      this.active = -1
      this.problem = ''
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
  // Panels the viewer opened (details with an id) stay open after the swap.
  const detailsOpen = new Set([...container.querySelectorAll('details[id][open]')].map((d) => d.id))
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
  for (const id of detailsOpen) container.querySelector(`details#${id}`)?.setAttribute('open', '')

  // The status and time at the top of the page sit outside this section.
  const marker = container.querySelector('[data-phase]')?.dataset
  const label = document.querySelector('[data-phase-label]')
  if (marker?.phase && label) label.textContent = marker.phase
  const time = document.querySelector('[data-time-label]')
  if (marker?.time && time) time.textContent = marker.time
  const preference = document.querySelector('[data-preference-label]')
  if (marker && preference) {
    preference.textContent = marker.preference ? `Looking for: ${marker.preference}` : ''
    preference.hidden = !marker.preference
  }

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
  // One request at a time: a fast second tap (another name, say) would
  // race the first, and the device would end up holding only one of them.
  if (document.getElementById('meetup-people')?.getAttribute('aria-busy') === 'true') return
  // Read first: the submitter carries its own value (the thumbs share one
  // form), and a disabled button's value isn't sent.
  const body = new FormData(form, event.submitter)
  form.querySelectorAll('[type=submit]').forEach((button) => (button.disabled = true))
  swapPeople(form.action, { method: 'POST', body }, { closing: form.dataset.swap === 'close' })
})

document.addEventListener('click', (event) => {
  const link = event.target.closest('#meetup-people a[data-swap]')
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  if (document.getElementById('meetup-people')?.getAttribute('aria-busy') === 'true') return
  swapPeople(link.href)
})

/**
 * Notices when anything changes on another device (a name claimed, a
 * starting point, an answer, a new place on offer) and swaps in the
 * section as the server now has it. Off while you're editing; on after
 * confirmation too, since votes still come in.
 */
Alpine.data('meetupWatch', function (statusUrl, fingerprint, active) {
  return {
    timer: null,
    init() {
      if (!active) return
      this.timer = setInterval(async () => {
        const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const body = await response.json()
        if (body.fingerprint === fingerprint) return
        // Don't swap the section out from under someone typing (a comment,
        // say): wait until they leave the field.
        const typing = document.activeElement?.closest(
          '#meetup-people textarea, #meetup-people input'
        )
        if (typing) return
        clearInterval(this.timer)
        swapPeople(window.location.pathname)
      }, 4000)
    },
    destroy() {
      clearInterval(this.timer)
    },
  }
})

/**
 * The "Plan a meetup" form (/create): sends the browser's time zone, adds
 * invitee rows, and shows the fields for a set time or a rough window.
 * Without JavaScript the form still works (two invitee rows, both time
 * fields, the server's default time zone).
 */
Alpine.data('newMeetup', function () {
  return {
    timeMode: 'start',
    count: 0,
    max: 24,
    get canAdd() {
      return this.count < this.max
    },
    init() {
      this.timeMode = this.$el.querySelector('input[name=time_mode]:checked')?.value ?? 'start'
      this.count = this.$refs.invitees.querySelectorAll('input').length
      if (!this.$refs.timezone.value) {
        this.$refs.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''
      }
    },
    addInvitee() {
      const rows = this.$refs.invitees.querySelectorAll('input')
      const row = rows[rows.length - 1].cloneNode()
      row.value = ''
      row.placeholder = 'Another name'
      row.setAttribute('aria-label', `Invitee ${rows.length + 1}`)
      this.$refs.invitees.appendChild(row)
      this.count = rows.length + 1
      row.focus()
    },
  }
})

/** The organiser's "Share this link" box: copy it, or open the phone's share sheet. */
Alpine.data('shareLink', function () {
  return {
    url: '',
    title: '',
    copied: false,
    canShare: typeof navigator.share === 'function',
    init() {
      // Read once here: in the methods below, $el is the button that was tapped.
      this.url = this.$el.dataset.url
      this.title = this.$el.dataset.title
    },
    async copy() {
      try {
        await navigator.clipboard.writeText(this.url)
      } catch {
        this.$root.querySelector('input').select()
        document.execCommand('copy')
      }
      this.copied = true
      setTimeout(() => (this.copied = false), 2000)
    },
    async share() {
      try {
        await navigator.share({ title: this.title, url: this.url })
      } catch {
        // Closing the share sheet is not an error.
      }
    },
  }
})

Alpine.start()
