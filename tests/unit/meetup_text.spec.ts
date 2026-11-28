import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { joinNames, timeLabel } from '#services/meetup_text'

test.group('joinNames', () => {
  test('lists one, two and three names the way people say them', ({ assert }) => {
    assert.equal(joinNames(['Sara']), 'Sara')
    assert.equal(joinNames(['Sara', 'Dev']), 'Sara and Dev')
    assert.equal(joinNames(['Ahmed', 'Sara', 'Dev']), 'Ahmed, Sara and Dev')
  })
})

test.group('timeLabel', () => {
  const zone = 'America/New_York'

  test('labels an agreed start time in the meetup zone', ({ assert }) => {
    const start = DateTime.fromISO('2026-12-01T21:00:00Z')
    assert.equal(timeLabel({ startAt: start, timezone: zone }), 'Tue 1 Dec, 4pm Eastern')
  })

  test('keeps minutes when they are not on the hour', ({ assert }) => {
    const start = DateTime.fromISO('2026-12-01T21:30:00Z')
    assert.equal(timeLabel({ startAt: start, timezone: zone }), 'Tue 1 Dec, 4:30pm Eastern')
  })

  test('labels a window within one day', ({ assert }) => {
    const label = timeLabel({
      windowStart: DateTime.fromISO('2026-12-01T19:00:00Z'),
      windowEnd: DateTime.fromISO('2026-12-01T22:00:00Z'),
      timezone: zone,
    })
    assert.equal(label, 'Tue 1 Dec, between 2pm and 5pm Eastern')
  })

  test('labels a window across days', ({ assert }) => {
    const label = timeLabel({
      windowStart: DateTime.fromISO('2026-11-30T14:00:00Z'),
      windowEnd: DateTime.fromISO('2026-12-04T23:00:00Z'),
      timezone: zone,
    })
    assert.equal(label, 'between Mon 30 Nov and Fri 4 Dec, Eastern')
  })

  test('names a non-US zone in words', ({ assert }) => {
    const start = DateTime.fromISO('2026-12-01T09:00:00Z')
    assert.equal(
      timeLabel({ startAt: start, timezone: 'Europe/London' }),
      'Tue 1 Dec, 9am London time'
    )
  })
})
