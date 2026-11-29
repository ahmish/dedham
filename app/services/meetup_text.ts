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
 * Zone names people use, fixed here rather than taken from the runtime:
 * the runtime's wording varies between Node and ICU versions.
 */
const ZONE_NAMES: Record<string, string> = {
  'America/New_York': 'Eastern',
  'America/Detroit': 'Eastern',
  'America/Indiana/Indianapolis': 'Eastern',
  'America/Chicago': 'Central',
  'America/Denver': 'Mountain',
  'America/Phoenix': 'Mountain',
  'America/Los_Angeles': 'Pacific',
  'America/Anchorage': 'Alaska',
  'Pacific/Honolulu': 'Hawaii',
}

/** "Eastern" for US zones, otherwise the zone's city: "London time". */
function zoneWords(timezone: string): string {
  const known = ZONE_NAMES[timezone]
  if (known) return known
  const city = timezone.split('/').at(-1)!.replaceAll('_', ' ')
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
    return `${day(at)}, ${clock(at)} ${zoneWords(time.timezone)}`
  }

  if (time.windowStart && time.windowEnd) {
    const from = time.windowStart.setZone(time.timezone)
    const to = time.windowEnd.setZone(time.timezone)
    if (from.hasSame(to, 'day')) {
      return `${day(from)}, between ${clock(from)} and ${clock(to)} ${zoneWords(time.timezone)}`
    }
    return `between ${day(from)} and ${day(to)}, ${zoneWords(time.timezone)}`
  }

  return 'Time to be agreed'
}

/** Trip minutes as people say them: to the nearest 5, and never under 5. */
export function roughMinutes(minutes: number): number {
  return Math.max(5, Math.round(minutes / 5) * 5)
}

/**
 * Why this place, for one viewer: "About 25 min for you by car, a similar
 * trip for everyone." Says nothing about anyone else's trip beyond
 * whether the trips are alike (within 10 minutes of each other). A place
 * chosen after someone asked for something else isn't called the fairest.
 */
export function proposalReason(
  everyonesMinutes: number[],
  yours?: { minutes: number; modeWords: string },
  fairest = true
): string {
  const similar = Math.max(...everyonesMinutes) - Math.min(...everyonesMinutes) <= 10
  const group = similar
    ? 'a similar trip for everyone'
    : fairest
      ? 'the fairest pick for the group'
      : 'still fair for the group'
  if (!yours) return `${group.charAt(0).toUpperCase()}${group.slice(1)}.`
  return `About ${roughMinutes(yours.minutes)} min for you ${yours.modeWords}, ${group}.`
}

/** "$", "$$", "$$$", "$$$$"; "Free" for 0. */
export function priceLabel(level: number | undefined): string | null {
  if (level === undefined) return null
  return level === 0 ? 'Free' : '$'.repeat(level)
}

/** What a meetup looks for, by intent: "café", "restaurant", "bar". */
const VENUE_WORDS: Record<string, string> = {
  coffee: 'café',
  breakfast: 'breakfast spot',
  lunch: 'restaurant',
  dinner: 'restaurant',
  drinks: 'bar',
  other: 'place',
}

export function venueWord(intent: string): string {
  return VENUE_WORDS[intent] ?? 'place'
}
