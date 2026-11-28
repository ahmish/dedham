import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import type Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import { joinNames } from '#services/meetup_text'
import {
  TRAVEL_MODES,
  firstName,
  findMeetupByToken,
  meetupView,
  setStartingPoint,
  startingPointWords,
} from '#services/meetup_service'
import { geo } from '#services/geo/index'
import { GeoUnavailableError } from '#services/geo/types'

const claimValidator = vine.compile(vine.object({ attendee_id: vine.string().uuid() }))

const startingPointValidator = vine.compile(
  vine.object({
    travel_mode: vine.enum(TRAVEL_MODES),
    place_id: vine.string().maxLength(300).optional(),
    session_token: vine.string().maxLength(64).optional(),
    lat: vine.number().min(-90).max(90).optional(),
    lng: vine.number().min(-180).max(180).optional(),
    // Keep the saved place (e.g. only the travel mode changed).
    keep_saved_place: vine.boolean().optional(),
  })
)

/**
 * The prototype has no verification: an attendee taps their name and a
 * cookie remembers the choice on that device, one cookie per meetup.
 */
function identityCookie(meetup: Meetup) {
  return `me_${meetup.id}`
}

function currentAttendee({ request }: HttpContext, meetup: Meetup): Attendee | null {
  const attendeeId = request.encryptedCookie(identityCookie(meetup))
  return meetup.attendees.find((attendee) => attendee.id === attendeeId) ?? null
}

async function loadMeetup({ params }: HttpContext): Promise<Meetup | null> {
  return findMeetupByToken(String(params.token))
}

export default class MeetupsController {
  /**
   * The shared meetup page. Anyone with the link can view it.
   */
  async show(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) {
      ctx.response.status(404)
      return ctx.view.render('pages/errors/not_found')
    }

    const me = currentAttendee(ctx, meetup)
    const view = meetupView(meetup)
    return ctx.view.render('pages/meetup', {
      token: meetup.linkToken,
      meetup: view,
      // "Waiting for you and Dev" on your own page.
      waitingText: joinNames(
        [...view.waiting_on]
          .sort((a, b) => Number(b === me?.fullName) - Number(a === me?.fullName))
          .map((name) => (name === me?.fullName ? 'you' : firstName(name)))
      ),
      me: me && {
        id: me.id,
        firstName: firstName(me.fullName),
        startingPoint: startingPointWords(me),
        travelMode: me.travelMode,
        // Pre-fills the form when changing a saved starting point.
        savedPlace: me.originLabel,
      },
      editing: Boolean(me) && (!startingPointWords(me!) || ctx.request.input('change') === '1'),
      travelModes: [
        { value: 'driving', label: 'Car' },
        { value: 'transit', label: 'Transit' },
        { value: 'walking', label: 'Walk' },
        { value: 'cycling', label: 'Bike' },
      ],
      geoError: ctx.session.flashMessages.get('geoError'),
    })
  }

  /** "That's me": remember which attendee this device belongs to. */
  async claim(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()

    const { attendee_id: attendeeId } = await ctx.request.validateUsing(claimValidator)
    if (!meetup.attendees.some((attendee) => attendee.id === attendeeId)) {
      return ctx.response.badRequest()
    }

    ctx.response.encryptedCookie(identityCookie(meetup), attendeeId, {
      maxAge: '90d',
      httpOnly: true,
      sameSite: 'lax',
    })
    return ctx.response.redirect().toRoute('meetups.show', { token: meetup.linkToken })
  }

  /** "Not you?": forget the choice on this device. */
  async forget(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()

    ctx.response.clearCookie(identityCookie(meetup))
    return ctx.response.redirect().toRoute('meetups.show', { token: meetup.linkToken })
  }

  /** Save where the current attendee is coming from and how they'll travel. */
  async setStartingPoint(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me) return ctx.response.forbidden()

    const input = await ctx.request.validateUsing(startingPointValidator)
    const back = () => ctx.response.redirect().toRoute('meetups.show', { token: meetup.linkToken })

    try {
      if (input.place_id) {
        const place = await geo().resolvePlace(input.place_id, input.session_token ?? '')
        if (!place)
          throw new GeoUnavailableError("We couldn't find that place. Try another search.")
        await setStartingPoint(me, { place, travelMode: input.travel_mode })
      } else if (input.keep_saved_place && me.originLat !== null && me.originLng !== null) {
        await setStartingPoint(me, {
          place: { lat: me.originLat, lng: me.originLng, label: me.originLabel ?? '' },
          travelMode: input.travel_mode,
        })
      } else if (input.lat !== undefined && input.lng !== undefined) {
        const label = await geo().labelFor(input.lat, input.lng)
        await setStartingPoint(me, {
          place: { lat: input.lat, lng: input.lng, label },
          travelMode: input.travel_mode,
        })
      } else {
        ctx.session.flash('geoError', 'Choose a place or use your current location.')
        return ctx.response.redirect().toRoute('meetups.show', { token: meetup.linkToken })
      }
    } catch (error) {
      if (!(error instanceof GeoUnavailableError)) throw error
      ctx.session.flash('geoError', error.message)
    }
    return back()
  }

  /** Address suggestions for the search box. Only for someone who has picked their name. */
  async suggestPlaces(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup || !currentAttendee(ctx, meetup)) return ctx.response.forbidden()

    const query = String(ctx.request.input('q', '')).trim().slice(0, 100)
    const sessionToken = String(ctx.request.input('session', '')).slice(0, 64)
    if (query.length < 2) return { suggestions: [] }

    try {
      return { suggestions: await geo().suggest(query, sessionToken) }
    } catch (error) {
      if (!(error instanceof GeoUnavailableError)) throw error
      return ctx.response.serviceUnavailable({ suggestions: [], error: error.message })
    }
  }

  /** Who has responded, for the page to notice changes without a reload loop. */
  async status(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const view = meetupView(meetup)
    return { waiting_on: view.waiting_on, everyone_in: view.everyone_in }
  }
}
