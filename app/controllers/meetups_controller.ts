import type { HttpContext } from '@adonisjs/core/http'
import { findMeetupByToken, meetupView } from '#services/meetup_service'

export default class MeetupsController {
  /**
   * The shared meetup page. Anyone with the link can view it.
   */
  async show({ params, view, response }: HttpContext) {
    const meetup = await findMeetupByToken(String(params.token))
    if (!meetup) {
      response.status(404)
      return view.render('pages/errors/not_found')
    }
    return view.render('pages/meetup', { meetup: meetupView(meetup) })
  }
}
