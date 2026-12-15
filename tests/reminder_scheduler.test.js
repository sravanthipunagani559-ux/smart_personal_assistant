import assert from 'node:assert/strict'
import test from 'node:test'
import { getDueAlerts, playReminderChime, REMINDER_GRACE_PERIOD_MS } from '../src/reminderScheduler.js'

const now = new Date('2026-12-14T10:00:00+05:30').getTime()

test('schedules pending task due times and custom reminder times once', () => {
  const alerts = getDueAlerts({
    now,
    tasks: [
      { id: 1, title: 'Task due now', status: 'pending', due_at: '2026-12-14T10:00:00+05:30' },
      { id: 2, title: 'Custom time task', status: 'pending', due_at: '2026-12-14T11:00:00+05:30' },
    ],
    reminders: [
      { id: 8, title: 'Custom alert', task_id: 2, remind_at: '2026-12-14T10:00:00+05:30' },
      { id: 9, title: 'Standalone alert', task_id: null, remind_at: '2026-12-14T10:00:00+05:30' },
    ],
  })
  assert.deepEqual(alerts.map(alert => alert.title), ['Custom alert', 'Standalone alert', 'Task due now'])
  assert.equal(alerts.find(alert => alert.title === 'Custom alert').body, 'Task: Custom time task')
  assert.equal(alerts.some(alert => alert.key.startsWith('task:2:')), false)
  assert.deepEqual(getDueAlerts({
    now,
    notified: new Set(alerts.map(alert => alert.key)),
    tasks: [{ id: 1, title: 'Task due now', status: 'pending', due_at: '2026-12-14T10:00:00+05:30' }],
  }), [])
})

test('does not alert for completed tasks or stale and future schedules', () => {
  const alerts = getDueAlerts({
    now,
    tasks: [
      { id: 1, title: 'Completed', status: 'completed', due_at: '2026-12-14T10:00:00+05:30' },
      { id: 2, title: 'Old', status: 'pending', due_at: new Date(now - REMINDER_GRACE_PERIOD_MS - 1).toISOString() },
      { id: 3, title: 'Future', status: 'pending', due_at: new Date(now + 60000).toISOString() },
    ],
    reminders: [{ id: 1, title: 'Completed task custom', task_id: 1, remind_at: '2026-12-14T10:00:00+05:30' }],
  })
  assert.deepEqual(alerts, [])
})

test('plays the two-tone reminder sound through Web Audio oscillators', () => {
  const frequencies = [], starts = [], stops = []
  const context = {
    state: 'running', currentTime: 3, destination: {},
    createOscillator: () => ({
      frequency: { setValueAtTime: value => frequencies.push(value) },
      connect() {}, start: value => starts.push(value), stop: value => stops.push(value),
    }),
    createGain: () => ({
      gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
    }),
  }
  assert.equal(playReminderChime(context), true)
  assert.deepEqual(frequencies, [880, 660])
  assert.equal(starts.length, 2)
  assert.equal(stops.length, 2)
  assert.equal(playReminderChime({ state: 'closed' }), false)
})
