import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import env from '#start/env'
import type Meetup from '#models/meetup'
import type Attendee from '#models/attendee'
import { currentAttendee, identityCookie, rememberClaim, sameToken } from '#services/identity'
import { joinNames, timeLabel } from '#services/meetup_text'
import {
  claimAttendee,
  firstName,
  isClaimable,
  releaseAttendee,
  organiserOf,
  findMeetupByToken,
  retryProposal,
  cancelMeetup,
  changeTime,
  setRsvp,
  setStartingPoint,
  startingPointWords,
} from '#services/meetup_service'
import { meetupState, type MeetupState, type Phase } from '#services/meetup_state'
import {
  choosePlace,
  COMMENT_MAX_LENGTH,
  confirm,
  selectedVenue,
  suggestPlace,
  vote,
  VOTES,
} from '#services/agreement_service'
import { isOver, proposedTime, searchArea } from '#services/proposal_service'
import { DateTime } from 'luxon'
import { geo } from '#services/geo/index'
import { GeoUnavailableError } from '#services/geo/types'

const claimValidator = vine.compile(vine.object({ attendee_id: vine.string().uuid() }))
const voteValidator = vine.compile(
  vine.object({
    vote: vine.enum(VOTES),
    comment: vine.string().trim().maxLength(COMMENT_MAX_LENGTH).optional(),
    // From the thumbs: tapping the vote you already gave takes it back.
    toggle: vine.boolean().optional(),
    // A place picked from the venue search, suggested instead.
    place_id: vine.string().maxLength(300).optional(),
    place_name: vine.string().trim().maxLength(200).optional(),
    session_token: vine.string().maxLength(64).optional(),
  })
)
const changeTimeValidator = vine.compile(
  vine.object({
    mode: vine.enum(['start', 'window'] as const),
    // datetime-local values ("2026-12-01T17:00"), in the meetup's time zone.
    start: vine.string().maxLength(32).optional(),
    window_earliest: vine.string().maxLength(32).optional(),
    window_latest: vine.string().maxLength(32).optional(),
  })
)
const chooseValidator = vine.compile(vine.object({ candidate_id: vine.string().uuid() }))
const rsvpValidator = vine.compile(vine.object({ rsvp: vine.enum(['yes', 'no'] as const) }))

const startingPointValidator = vine.compile(
  vine.object({
    place_id: vine.string().maxLength(300).optional(),
    session_token: vine.string().maxLength(64).optional(),
    lat: vine.number().min(-90).max(90).optional(),
    lng: vine.number().min(-180).max(180).optional(),
    // The town the page already looked up for lat/lng ("Use my location"),
    // so saving doesn't look it up again. Only ever shown to this attendee.
    label: vine.string().trim().maxLength(120).optional(),
    // Keep the saved place (Change, then Save without choosing another).
    keep_saved_place: vine.boolean().optional(),
  })
)

async function loadMeetup({ params }: HttpContext): Promise<Meetup | null> {
  return findMeetupByToken(String(params.token))
}

/**
 * The page asks for just the people section when it swaps it in place
 * instead of reloading (resources/js/app.js, swapPeople).
 */
function wantsPeopleFragment(ctx: HttpContext): boolean {
  return ctx.request.header('x-fragment') === 'people'
}

interface PageState {
  me: Attendee | null
  change?: boolean
  geoError?: string
  claimError?: string
  /** A one-off message after an action, e.g. why the place didn't change. */
  notice?: string
}

/** The meetup's time as datetime-local values, for the organiser's form. */
function hostTimeFields(meetup: Meetup) {
  const local = (time: DateTime | null) =>
    time ? time.setZone(meetup.timezone).toFormat("yyyy-MM-dd'T'HH:mm") : ''
  const start = proposedTime(meetup)
  return {
    mode: meetup.windowStart ? 'window' : 'start',
    start: local(meetup.startAt ?? start),
    windowEarliest: local(meetup.windowStart ?? start),
    windowLatest: local(meetup.windowEnd ?? start?.plus({ hours: 2 }) ?? null),
    timezone: meetup.timezone,
  }
}

/**
 * The venue on an embedded Google map (Maps Embed API: no charge). Only
 * the venue, never anyone's starting point. Null without an embed key.
 */
function mapEmbedUrl(venue: { place_id: string; location: { lat: number; lng: number } }) {
  const key = env.get('GOOGLE_MAPS_EMBED_KEY')
  if (!key) return null
  // Made-up places (the fake provider) have no Google place id: use the point.
  const q = venue.place_id.startsWith('fake')
    ? `${venue.location.lat},${venue.location.lng}`
    : `place_id:${venue.place_id}`
  return `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}`
}

/** The status at the top of the page. */
const PHASE_LABELS: Record<Phase, string> = {
  gathering: 'Planning',
  proposed: 'Agreeing on a place',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  ended: 'Ended',
}

/**
 * Changes whenever anything another device would want to see changes:
 * who has claimed or responded, RSVPs, votes, comments and suggested
 * places, the place on offer, the time, the phase.
 * The page polls it to know when to fetch the section again.
 */
function fingerprint(state: MeetupState, meetup: Meetup): string {
  // Comments and suggested places go to the organiser only: a hash notices
  // a new one without showing it.
  const forOrganiser = createHash('sha256')
    .update(
      [
        ...meetup.attendees.map((a) => a.voteComment ?? ''),
        ...(meetup.venueCandidates ?? []).filter((c) => c.suggestedBy !== null).map((c) => c.id),
      ].join('\u0000')
    )
    .digest('base64url')
    .slice(0, 8)
  // A hash, so the page carries no meetup text in it (it sits in an attribute).
  return createHash('sha256')
    .update(
      [
        state.meetup.phase,
        state.meetup.time_label,
        state.meetup.venue_preference ?? '',
        state.proposal?.venue.candidate_id ?? state.problem?.code ?? '',
        ...state.attendees.map((a) => `${a.presence}:${a.vote ?? ''}`),
        forOrganiser,
      ].join('\u0000')
    )
    .digest('base64url')
    .slice(0, 22)
}

/**
 * Everything the meetup page and its people section show: the viewer's
 * meetup state (the same JSON as GET /m/<token>/state), plus what only the
 * page needs (form state and messages).
 */
function pageData(meetup: Meetup, { me, change, geoError, claimError, notice }: PageState) {
  const state = meetupState(meetup, me)
  return {
    token: meetup.linkToken,
    // "view", not "state": Edge keeps its own template data in `state`.
    view: state,
    fingerprint: fingerprint(state, meetup),
    phaseLabel: PHASE_LABELS[state.meetup.phase],
    mapUrl: state.proposal ? mapEmbedUrl(state.proposal.venue) : null,
    // "Waiting for you and Dev" on your own page.
    waitingText: joinNames(
      [...state.waiting_on]
        .sort((a, b) => Number(b === me?.fullName) - Number(a === me?.fullName))
        .map((name) => (name === me?.fullName ? 'you' : firstName(name)))
    ),
    me: me && {
      id: me.id,
      firstName: firstName(me.fullName),
      startingPoint: startingPointWords(me),
      // Pre-fills the form when changing a saved starting point.
      savedPlace: me.originLabel,
    },
    // Pre-fills the organiser's "Change the plan" form, in the meetup's time zone.
    hostTime: hostTimeFields(meetup),
    editing:
      state.actions.includes('set_starting_point') ||
      (Boolean(change) && state.actions.includes('change_starting_point')),
    geoError,
    claimError,
    notice,
  }
}

/**
 * How every action on the page answers. A swap gets the people section,
 * rendered from the meetup as it now stands; a plain form post gets a
 * redirect back to the page, with any message flashed.
 *
 * `me` is who this device is after the action. It is passed in because
 * a claim's cookie is only on the response, not yet on the request.
 */
async function answer(ctx: HttpContext, meetup: Meetup, state: PageState) {
  if (!wantsPeopleFragment(ctx)) {
    if (state.geoError) ctx.session.flash('geoError', state.geoError)
    if (state.claimError) ctx.session.flash('claimError', state.claimError)
    if (state.notice) ctx.session.flash('notice', state.notice)
    const query = state.change ? { change: '1' } : {}
    return ctx.response
      .redirect()
      .withQs(query)
      .toRoute('meetups.show', { token: meetup.linkToken })
  }

  const fresh = (await findMeetupByToken(meetup.linkToken))!
  const me = state.me && fresh.attendees.find((attendee) => attendee.id === state.me!.id)
  return ctx.view.render('partials/meetup_people', pageData(fresh, { ...state, me: me ?? null }))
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

    const data = pageData(meetup, {
      me: currentAttendee(ctx, meetup),
      change: ctx.request.input('change') === '1',
      geoError: ctx.session.flashMessages.get('geoError'),
      claimError: ctx.session.flashMessages.get('claimError'),
      notice: ctx.session.flashMessages.get('notice'),
    })
    if (wantsPeopleFragment(ctx)) return ctx.view.render('partials/meetup_people', data)
    // Just made on /create: the share box says so.
    return ctx.view.render('pages/meetup', {
      ...data,
      created: ctx.request.input('created') === '1',
    })
  }

  /** "That's me": claim an attendee for this device, if nobody else has. */
  async claim(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()

    const { attendee_id: attendeeId } = await ctx.request.validateUsing(claimValidator)
    const attendee = meetup.attendees.find((candidate) => candidate.id === attendeeId)
    if (!attendee) return ctx.response.badRequest()

    // One person per device: say "Not me" before becoming someone else.
    const me = currentAttendee(ctx, meetup)
    if (me) {
      return answer(ctx, meetup, {
        me,
        claimError:
          me.id === attendee.id
            ? undefined
            : `You're ${me.fullName} on this device. Tap "Not ${firstName(me.fullName)}?" first.`,
      })
    }

    const token = isClaimable(attendee) ? await claimAttendee(attendee) : null
    if (!token) {
      return answer(ctx, meetup, {
        me: null,
        claimError: `Someone has already responded as ${attendee.fullName}. Tap your own name.`,
      })
    }

    rememberClaim(ctx, meetup, attendee, token)
    return answer(ctx, meetup, { me: attendee })
  }

  /**
   * The organiser's private link (see organiserLink): signs this browser
   * in as the organiser, then shows the meetup. Anything else is not found.
   */
  async organiser(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    const organiser = meetup && organiserOf(meetup)
    const key = String(ctx.params.key)
    if (!meetup || !organiser?.claimToken || !sameToken(key, organiser.claimToken)) {
      ctx.response.status(404)
      return ctx.view.render('pages/errors/not_found')
    }
    rememberClaim(ctx, meetup, organiser, organiser.claimToken)
    return ctx.response.redirect().toRoute('meetups.show', { token: meetup.linkToken })
  }

  /**
   * "Not you?": release the attendee this device claimed. They go back to
   * not having responded, so whoever they really are can claim them.
   */
  async forget(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()

    const me = currentAttendee(ctx, meetup)
    // The organiser only signs this browser out: the name stays theirs, and
    // their organiser link signs them in again.
    if (me && me.role !== 'organiser') await releaseAttendee(meetup, me)
    ctx.response.clearCookie(identityCookie(meetup))
    return answer(ctx, meetup, { me: null })
  }

  /** Save where the current attendee is coming from and how they'll travel. */
  async setStartingPoint(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me) return ctx.response.forbidden()

    const input = await ctx.request.validateUsing(startingPointValidator)
    // A problem keeps the form open, with the message above it.
    const problem = (geoError: string) => answer(ctx, meetup, { me, change: true, geoError })

    try {
      if (input.place_id) {
        const place = await geo().resolvePlace(input.place_id, input.session_token ?? '')
        if (!place)
          throw new GeoUnavailableError("We couldn't find that place. Try another search.")
        await setStartingPoint(meetup, me, { place })
      } else if (input.keep_saved_place && me.originLat !== null && me.originLng !== null) {
        await setStartingPoint(meetup, me, {
          place: { lat: me.originLat, lng: me.originLng, label: me.originLabel ?? '' },
        })
      } else if (input.lat !== undefined && input.lng !== undefined) {
        const label = input.label || (await geo().labelFor(input.lat, input.lng))
        await setStartingPoint(meetup, me, {
          place: { lat: input.lat, lng: input.lng, label },
        })
      } else {
        return problem('Choose a place or use your current location.')
      }
    } catch (error) {
      if (!(error instanceof GeoUnavailableError)) throw error
      return problem(error.message)
    }
    return answer(ctx, meetup, { me })
  }

  /** Try proposing a place again, after the maps provider failed. */
  async propose(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    // Only someone in the meetup, and only after a failed search (see retryProposal).
    const me = currentAttendee(ctx, meetup)
    if (!me) return ctx.response.forbidden()
    await retryProposal(meetup)
    return answer(ctx, meetup, { me })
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

  /**
   * Places to suggest instead of the one on offer, near the group. Only
   * for someone who has picked their name.
   */
  async suggestVenues(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    const me = meetup && currentAttendee(ctx, meetup)
    if (!meetup || !me) return ctx.response.forbidden()

    const query = String(ctx.request.input('q', '')).trim().slice(0, 100)
    const sessionToken = String(ctx.request.input('session', '')).slice(0, 64)
    if (query.length < 2) return { suggestions: [] }
    const origins = meetup.attendees
      .filter((a) => a.state === 'responded' && a.originLat !== null && a.originLng !== null)
      .map((a) => ({ lat: a.originLat!, lng: a.originLng! }))
    const venue = selectedVenue(meetup)
    const near = origins.length
      ? searchArea(origins).center
      : { lat: venue?.lat ?? me.originLat ?? 0, lng: venue?.lng ?? me.originLng ?? 0 }

    try {
      return { suggestions: await geo().suggestVenues(query, sessionToken, near) }
    } catch (error) {
      if (!(error instanceof GeoUnavailableError)) throw error
      return ctx.response.serviceUnavailable({ suggestions: [], error: error.message })
    }
  }

  /**
   * "Use my location": the town for the browser's position, so the field
   * shows it before saving. Only for someone who has picked their name.
   */
  async placeHere(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup || !currentAttendee(ctx, meetup)) return ctx.response.forbidden()

    const lat = Number(ctx.request.input('lat'))
    const lng = Number(ctx.request.input('lng'))
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return ctx.response.badRequest()

    try {
      return { label: await geo().labelFor(lat, lng) }
    } catch (error) {
      if (!(error instanceof GeoUnavailableError)) throw error
      return ctx.response.serviceUnavailable({ error: error.message })
    }
  }

  /**
   * The meetup as this device's attendee may see it: the JSON the page
   * renders from, for clients that draw their own (a map, a native app).
   */
  async state(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    return meetupState(meetup, currentAttendee(ctx, meetup))
  }

  /** Thumbs up or down on the place on offer, with a comment on a thumbs down. */
  async vote(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me) return ctx.response.forbidden()

    const input = await ctx.request.validateUsing(voteValidator)
    await vote(meetup, me, input.vote, input.comment, { toggle: input.toggle })
    if (input.vote === 'down' && input.place_id && input.place_name) {
      try {
        await suggestPlace(meetup, me, {
          placeId: input.place_id,
          name: input.place_name,
          sessionToken: input.session_token ?? '',
        })
      } catch (error) {
        if (!(error instanceof GeoUnavailableError)) throw error
        return answer(ctx, meetup, {
          me,
          notice:
            "Your comment was sent, but we couldn't look up that place. Try again in a minute.",
        })
      }
    }
    return answer(ctx, meetup, { me })
  }

  /** The RSVP: can't make it, or coming after all. */
  async rsvp(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me) return ctx.response.forbidden()

    const { rsvp } = await ctx.request.validateUsing(rsvpValidator)
    await setRsvp(meetup, me, rsvp === 'yes')
    return answer(ctx, meetup, { me })
  }

  /** The organiser moves the meetup from the page, as update_meetup does. */
  async changeTime(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me || me.role !== 'organiser') return ctx.response.forbidden()
    if (isOver(meetup)) return answer(ctx, meetup, { me })

    const input = await ctx.request.validateUsing(changeTimeValidator)
    const zoned = (local?: string) => {
      const time = local ? DateTime.fromISO(local, { zone: meetup.timezone }) : null
      return time?.isValid ? time : null
    }
    const start = zoned(input.start)
    const earliest = zoned(input.window_earliest)
    const latest = zoned(input.window_latest)
    if (input.mode === 'start' ? !start : !earliest || !latest || latest <= earliest) {
      return answer(ctx, meetup, {
        me,
        notice:
          input.mode === 'start'
            ? 'Pick the new time.'
            : 'Pick when the window starts and ends, with the end after the start.',
      })
    }

    await changeTime(meetup, {
      timezone: meetup.timezone,
      ...(input.mode === 'start'
        ? { start: start!.toISO()! }
        : { window: { earliest: earliest!.toISO()!, latest: latest!.toISO()! } }),
    })
    const moved = (await findMeetupByToken(meetup.linkToken))!
    const place = selectedVenue(moved) ? ' Everyone can vote on the place again.' : ''
    return answer(ctx, moved, { me, notice: `Moved to ${timeLabel(moved)}.${place}` })
  }

  /** The organiser calls the meetup off from the page. */
  async cancel(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me || me.role !== 'organiser') return ctx.response.forbidden()
    if (!isOver(meetup)) await cancelMeetup(meetup)
    return answer(ctx, meetup, { me })
  }

  /** The organiser offers another of the places found instead; everyone votes again. */
  async choose(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me || me.role !== 'organiser') return ctx.response.forbidden()

    const { candidate_id: candidateId } = await ctx.request.validateUsing(chooseValidator)
    const next = await choosePlace(meetup, candidateId)
    const notice = next
      ? `Everyone can now vote on ${next.name}.`
      : "That place can't be offered, so the place stays as it is."
    return answer(ctx, meetup, { me, notice })
  }

  /** The organiser confirms the place on offer, whoever has answered. */
  async confirm(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const me = currentAttendee(ctx, meetup)
    if (!me || me.role !== 'organiser') return ctx.response.forbidden()
    await confirm(meetup)
    return answer(ctx, meetup, { me })
  }

  /** Changes since the page loaded, for the page to notice them without a reload loop. */
  async status(ctx: HttpContext) {
    const meetup = await loadMeetup(ctx)
    if (!meetup) return ctx.response.notFound()
    const state = meetupState(meetup, null)
    return {
      waiting_on: state.waiting_on,
      everyone_in: state.everyone_in,
      phase: state.meetup.phase,
      fingerprint: fingerprint(state, meetup),
    }
  }
}
