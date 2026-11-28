import { type DateTime } from 'luxon'

/**
 * Plain-language text for meetups. Everything people read (page copy,
 * assistant summaries) is built from templates here, never generated.
 */

/** "Sara", "Sara and Dev", "Ahmed, Sara and Dev" */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * "Eastern" for "Eastern Standard Time". Zones the runtime only names by
 * offset ("GMT+00:00") fall back to their city: "London time".
 */
function zoneWords(at: DateTime): string {
  const long = at.offsetNameLong
  if (long && !/^GMT|^UTC/.test(long)) {
    return long.replace(/ (Standard|Daylight) Time$/, '')
  }
  const city = (at.zoneName ?? 'UTC').split('/').at(-1)!.replaceAll('_', ' ')
  return `${city} time`
}

/** "4pm", "4:30pm" */
function clock(at: DateTime): string {
  const hour = at.toFormat(at.minute === 0 ? 'h' : 'h:mm')
  return `${hour}${at.toFormat('a').toLowerCase()}`
}

/** "Tue 1 Dec" */
function day(at: DateTime): string {
  return at.toFormat('ccc d LLL')
}

export interface MeetupTime {
  startAt?: DateTime | null
  windowStart?: DateTime | null
  windowEnd?: DateTime | null
  timezone: string
}

/**
 * The meetup time in words, in the meetup's zone:
 * "Tue 1 Dec, 4pm Eastern", "Tue 1 Dec, between 2pm and 5pm Eastern",
 * "between Mon 30 Nov and Fri 4 Dec, Eastern".
 */
export function timeLabel(time: MeetupTime): string {
  if (time.startAt) {
    const at = time.startAt.setZone(time.timezone)
    return `${day(at)}, ${clock(at)} ${zoneWords(at)}`
  }

  if (time.windowStart && time.windowEnd) {
    const from = time.windowStart.setZone(time.timezone)
    const to = time.windowEnd.setZone(time.timezone)
    if (from.hasSame(to, 'day')) {
      return `${day(from)}, between ${clock(from)} and ${clock(to)} ${zoneWords(from)}`
    }
    return `between ${day(from)} and ${day(to)}, ${zoneWords(from)}`
  }

  return 'Time to be agreed'
}
