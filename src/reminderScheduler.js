export const REMINDER_CHECK_INTERVAL_MS = 15000
export const REMINDER_GRACE_PERIOD_MS = 15 * 60 * 1000

const timeOf = value => value ? new Date(value).getTime() : Number.NaN

export function getDueAlerts({ tasks = [], reminders = [], now = Date.now(), notified = new Set(), graceMs = REMINDER_GRACE_PERIOD_MS }) {
  const due = []
  const taskById = new Map(tasks.map(task => [String(task.id), task]))
  const customTaskIds = new Set(reminders.filter(reminder => reminder.task_id != null).map(reminder => String(reminder.task_id)))
  const isDue = value => {
    const at = timeOf(value)
    return Number.isFinite(at) && at <= now && at >= now - graceMs
  }
  const add = (key, title, body, page) => {
    if (!notified.has(key)) due.push({ key, title, body, page })
  }

  for (const reminder of reminders) {
    const linkedTask = reminder.task_id == null ? null : taskById.get(String(reminder.task_id))
    if (linkedTask?.status === 'completed' || !isDue(reminder.remind_at)) continue
    const key = `reminder:${reminder.id}:${timeOf(reminder.remind_at)}`
    const body = linkedTask ? `Task: ${linkedTask.title}` : 'Your reminder is due.'
    add(key, reminder.title, body, linkedTask ? 'My Tasks' : 'Reminders')
  }

  for (const task of tasks) {
    if (task.status !== 'pending' || !task.due_at || customTaskIds.has(String(task.id)) || !isDue(task.due_at)) continue
    const key = `task:${task.id}:${timeOf(task.due_at)}`
    add(key, task.title, 'Your task is due.', 'My Tasks')
  }
  return due
}

export function playReminderChime(context) {
  if (!context || context.state === 'closed') return false
  if (context.state === 'suspended') context.resume().catch(() => {})
  const start = context.currentTime
  ;[880, 660].forEach((frequency, index) => {
    const time = start + index * 0.22
    const oscillator = context.createOscillator(), gain = context.createGain()
    oscillator.frequency.setValueAtTime(frequency, time)
    gain.gain.setValueAtTime(0.0001, time)
    gain.gain.exponentialRampToValueAtTime(0.12, time + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.18)
    oscillator.connect(gain); gain.connect(context.destination)
    oscillator.start(time); oscillator.stop(time + 0.19)
  })
  return true
}
