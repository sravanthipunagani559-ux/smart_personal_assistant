import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, AlarmClock, ArrowUp, Bell, CalendarDays, Check, CheckCheck,
  ChevronLeft, ChevronRight, CircleHelp, Clock3, Command, LayoutDashboard,
  ListTodo, LoaderCircle, Plus, Search, Send, Settings, Sparkles, Target,
  Trash2, X,
} from 'lucide-react'
import { api } from './api'
import ProposalModal from './ProposalModal.jsx'
import { getDueAlerts, playReminderChime, REMINDER_CHECK_INTERVAL_MS } from './reminderScheduler.js'

const navigation = [
  ['Dashboard', LayoutDashboard], ['My Tasks', ListTodo], ['Calendar', CalendarDays],
  ['Smart Assistant', Sparkles], ['Reminders', Bell], ['Productivity', Activity], ['Settings', Settings],
]
const emptyTask = { title: '', description: '', priority: 'medium', due_at: '', status: 'pending', category: '' }
const emptyEvent = { title: '', description: '', starts_at: '', ends_at: '', category: 'General' }
const emptyReminder = { title: '', remind_at: '', task_id: null }
const formatTime = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No date set'
const dateKey = value => {
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function IconButton({ children, onClick, label }) {
  return <button className="icon-button" onClick={onClick} aria-label={label} title={label}>{children}</button>
}
function Badge({ children, tone = 'purple' }) { return <span className={`badge ${tone}`}>{children}</span> }
function Empty({ text }) { return <div className="empty-state"><div><Check size={18}/></div><span>{text}</span></div> }
function StatCard({ label, value, sub, icon: Icon, tone }) {
  return <div className="stat-card"><div className={`stat-icon ${tone}`}><Icon size={19}/></div><div><p className="muted stat-label">{label}</p><strong className="stat-value">{value ?? 0}</strong><p className="muted stat-sub">{sub}</p></div></div>
}

export default function App() {
  const [page, setPage] = useState('Dashboard')
  const [dashboard, setDashboard] = useState(null)
  const [tasks, setTasks] = useState([])
  const [events, setEvents] = useState([])
  const [reminders, setReminders] = useState([])
  const [productivity, setProductivity] = useState(null)
  const [connection, setConnection] = useState('checking')
  const [assistantMode, setAssistantMode] = useState('fallback')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState({ status: '', priority: '', date: '' })
  const [proposal, setProposal] = useState(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [taskForm, setTaskForm] = useState(emptyTask)
  const [eventForm, setEventForm] = useState(emptyEvent)
  const [reminderForm, setReminderForm] = useState(emptyReminder)
  const [chat, setChat] = useState('')
  const [messages, setMessages] = useState([{ role: 'assistant', text: 'Hi! I can help organize your tasks and schedule. What would you like to do?' }])
  const [calendarDate, setCalendarDate] = useState(new Date())
  const [calendarMode, setCalendarMode] = useState('Month')
  const [calendarNow, setCalendarNow] = useState(() => new Date())
  const [notificationPermission, setNotificationPermission] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try { return localStorage.getItem('daylight.reminderSound') === 'on' } catch { return false }
  })
  const notified = useRef((() => {
    try { return new Set(JSON.parse(localStorage.getItem('daylight.deliveredAlerts') || '[]')) } catch { return new Set() }
  })())
  const audioContext = useRef(null)

  const refresh = useCallback(async () => {
    setError('')
    try {
      const [health, dash, taskRows, eventRows, reminderRows, progress] = await Promise.all([
        api.health(), api.dashboard(), api.tasks(), api.events(), api.reminders(), api.productivity(),
      ])
      setConnection(health.database)
      setDashboard(dash)
      setTasks(taskRows)
      setEvents(eventRows)
      setReminders(reminderRows)
      setProductivity(progress)
    } catch (err) {
      setConnection('unavailable')
      setError(err.message)
    } finally { setLoading(false) }
  }, [])
  useEffect(() => { refresh() }, [refresh])
  useEffect(() => {
    const timer = setInterval(() => setCalendarNow(new Date()), 30000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (notificationPermission !== 'granted' || typeof Notification === 'undefined') return undefined
    const checkReminders = () => {
      const now = Date.now()
      const dueAlerts = getDueAlerts({ tasks, reminders, now, notified: notified.current })
      for (const alert of dueAlerts) {
        notified.current.add(alert.key)
        try { localStorage.setItem('daylight.deliveredAlerts', JSON.stringify([...notified.current].slice(-500))) } catch { /* Notifications still work if browser storage is unavailable. */ }
        try {
          const notification = new Notification(alert.title, { body: alert.body, tag: alert.key, renotify: false })
          notification.onclick = () => { window.focus(); setPage(alert.page); notification.close() }
        } catch (err) { setError(`Could not show reminder notification: ${err.message}`) }
        if (soundEnabled && audioContext.current) {
          try { playReminderChime(audioContext.current) } catch { /* Browser audio can be unavailable or muted independently of alerts. */ }
        }
      }
    }
    checkReminders()
    const timer = setInterval(checkReminders, REMINDER_CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', checkReminders)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', checkReminders) }
  }, [notificationPermission, reminders, tasks, soundEnabled])
  useEffect(() => {
    if (notificationPermission !== 'granted') return undefined
    let syncing = false
    const syncSchedules = async () => {
      if (syncing) return
      syncing = true
      try {
        const [taskRows, reminderRows] = await Promise.all([api.tasks(), api.reminders()])
        setTasks(taskRows)
        setReminders(reminderRows)
      } catch (err) { setError(err.message) }
      finally { syncing = false }
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') syncSchedules() }
    const timer = setInterval(syncSchedules, 60000)
    document.addEventListener('visibilitychange', onVisibility)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisibility) }
  }, [notificationPermission])

  const startProposal = async body => {
    setBusy(true); setError('')
    try { setProposal(await api.propose(body)); setEditing(false) }
    catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const proposeExisting = (action, entity, item) => startProposal({ action, entity, entity_id: item.id, data: action === 'update' ? item : {} })
  const approve = async () => {
    if (!proposal?.id) return
    setBusy(true)
    try {
      await api.approve(proposal.id)
      setProposal(null); setEditing(false)
      await refresh()
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const reject = async () => {
    if (!proposal) return
    setBusy(true)
    try {
      if (proposal.id) await api.reject(proposal.id)
      setProposal(null); setEditing(false)
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const openCreate = entity => {
    if (entity === 'task') { setTaskForm(emptyTask); setProposal({ action: 'create', entity, data: emptyTask }) }
    else if (entity === 'event') { setEventForm(emptyEvent); setProposal({ action: 'create', entity, data: emptyEvent }) }
    else { setReminderForm(emptyReminder); setProposal({ action: 'create', entity, data: emptyReminder }) }
    setEditing(true)
  }
  const openTaskEdit = task => {
    setProposal({ action: 'update', entity: 'task', entity_id: task.id, id: null, data: { ...task, category: task.category || '' } })
    setEditing(true)
  }
  const sendChat = async event => {
    event?.preventDefault()
    if (!chat.trim() || busy) return
    const text = chat.trim()
    const history = messages.slice(-10).map(({ role, text: content }) => ({ role, text: content }))
    setChat(''); setMessages(rows => [...rows, { role: 'user', text }]); setBusy(true)
    try {
      const result = await api.assistant(text, history)
      setAssistantMode(result.mode || 'fallback')
      setMessages(rows => [...rows, { role: 'assistant', text: result.reply, ...(result.items ? { items: result.items } : {}) }])
      if (result.proposal) { setProposal(result.proposal); setEditing(false) }
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const enableNotifications = async () => {
    if (typeof Notification === 'undefined') { setNotificationPermission('unsupported'); return }
    try { setNotificationPermission(await Notification.requestPermission()) }
    catch { setNotificationPermission('denied') }
  }
  const toggleReminderSound = async () => {
    if (soundEnabled) {
      setSoundEnabled(false)
      try { localStorage.setItem('daylight.reminderSound', 'off') } catch { /* Setting is kept for this session. */ }
      return
    }
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext
      if (!AudioContextClass) throw new Error('Audio playback is not supported by this browser.')
      audioContext.current ||= new AudioContextClass()
      await audioContext.current.resume()
      setSoundEnabled(true)
      localStorage.setItem('daylight.reminderSound', 'on')
    } catch (err) { setError(err.message || 'Could not enable reminder sound.') }
  }

  const filteredTasks = useMemo(() => tasks.filter(task =>
    (!filters.status || task.status === filters.status) &&
    (!filters.priority || task.priority === filters.priority) &&
    (!filters.date || (task.due_at && dateKey(task.due_at) === filters.date)) &&
    (!query || task.title.toLowerCase().includes(query.toLowerCase())),
  ), [tasks, filters, query])
  const upcoming = events.filter(event => new Date(event.ends_at) >= new Date()).slice(0, 4)

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Sparkles size={20}/></div><div><strong>daylight</strong><span>PERSONAL SPACE</span></div></div>
      <div className="workspace"><div className="avatar">P</div><div><b>My workspace</b><small>Personal plan</small></div><ChevronRight size={15}/></div>
      <nav className="nav">{navigation.map(([name, Icon]) => <button key={name} onClick={() => setPage(name)} className={`nav-link ${page === name ? 'active' : ''}`}><Icon size={18}/><span>{name}</span>{name === 'Reminders' && reminders.length > 0 && <i>{reminders.length}</i>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="help-card"><div className="help-icon"><CircleHelp size={16}/></div><b>Need a hand?</b><span>Ask your assistant to help you stay on track.</span><button onClick={() => setPage('Smart Assistant')}>Open assistant <ArrowUp size={13}/></button></div><div className="user-row"><div className="avatar small">P</div><div><b>Personal account</b><small>Personal workspace</small></div><Settings size={16} onClick={() => setPage('Settings')}/></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb"><span>Workspace</span><ChevronRight size={14}/><b>{page}</b></div><div className="top-actions"><div className="search"><Search size={16}/><input aria-label="Search tasks" placeholder="Search tasks..." value={query} onChange={event => setQuery(event.target.value)}/></div><IconButton label="Open reminders" onClick={() => setPage('Reminders')}><Bell size={18}/></IconButton><div className="avatar top-avatar">P</div></div></header>
      <div className="content">
        <div className="page-heading"><div><div className="eyebrow">{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase()}</div><h1>{page === 'Dashboard' ? 'Good morning' : page}</h1><p className="muted">{page === 'Dashboard' ? 'Here is your overview for today. Let us make it count.' : page === 'Smart Assistant' ? 'Tell me what you would like to organize. Changes wait for your approval.' : `Your ${page.toLowerCase()} at a glance.`}</p></div>{page === 'My Tasks' && <button className="primary-button" onClick={() => openCreate('task')}><Plus size={17}/> Add task</button>}{page === 'Calendar' && <button className="primary-button" onClick={() => openCreate('event')}><Plus size={17}/> Add event</button>}</div>
        {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError('')}><X size={16}/></button></div>}
        {loading ? <div className="loading"><LoaderCircle className="spin"/> Connecting to your workspace...</div> : <>
          {page === 'Dashboard' && <DashboardPage dashboard={dashboard} productivity={productivity} upcoming={upcoming} onTasks={() => setPage('My Tasks')} onCalendar={() => setPage('Calendar')} onCreateTask={() => openCreate('task')} onCreateEvent={() => openCreate('event')} onToggle={task => proposeExisting('update', 'task', { ...task, status: task.status === 'completed' ? 'pending' : 'completed' })} onPriority={() => { setFilters({ status: 'pending', priority: 'high', date: '' }); setPage('My Tasks') }}/ >}
          {page === 'My Tasks' && <TasksPage tasks={filteredTasks} filters={filters} setFilters={setFilters} onCreate={() => openCreate('task')} onToggle={task => proposeExisting('update', 'task', { ...task, status: task.status === 'completed' ? 'pending' : 'completed' })} onEdit={openTaskEdit} onDelete={task => proposeExisting('delete', 'task', task)}/>}
          {page === 'Calendar' && <CalendarPage events={events} tasks={tasks} now={calendarNow} date={calendarDate} setDate={setCalendarDate} mode={calendarMode} setMode={setCalendarMode} onCreate={() => openCreate('event')} onEdit={event => proposeExisting('update', 'event', event)} onDelete={event => proposeExisting('delete', 'event', event)} onTaskToggle={task => proposeExisting('update', 'task', { ...task, status: task.status === 'completed' ? 'pending' : 'completed' })} onTaskEdit={openTaskEdit} onTaskDelete={task => proposeExisting('delete', 'task', task)}/>}
          {page === 'Smart Assistant' && <AssistantPage messages={messages} chat={chat} setChat={setChat} busy={busy} mode={assistantMode} onSend={sendChat}/>}
          {page === 'Reminders' && <RemindersPage reminders={reminders} tasks={tasks} onCreate={() => openCreate('reminder')} onEdit={reminder => proposeExisting('update', 'reminder', reminder)} onDelete={reminder => proposeExisting('delete', 'reminder', reminder)}/>}
          {page === 'Productivity' && <ProductivityPage productivity={productivity}/>}
          {page === 'Settings' && <SettingsPage connection={connection} assistantMode={assistantMode} notificationPermission={notificationPermission} soundEnabled={soundEnabled} onEnableNotifications={enableNotifications} onToggleReminderSound={toggleReminderSound}/>}
        </>}
      </div>
    </main>
    {proposal && <ProposalModal proposal={proposal} editing={editing} setEditing={setEditing} setProposal={setProposal} taskForm={taskForm} setTaskForm={setTaskForm} eventForm={eventForm} setEventForm={setEventForm} reminderForm={reminderForm} setReminderForm={setReminderForm} tasks={tasks} busy={busy} setBusy={setBusy} approve={approve} reject={reject} onError={setError}/>}
  </div>
}

function DashboardPage({ dashboard, productivity, upcoming, onTasks, onCalendar, onCreateTask, onCreateEvent, onToggle, onPriority }) {
  return <>
    <section className="stats-grid"><StatCard label="Total tasks" value={dashboard?.total_tasks} sub="Across all lists" icon={ListTodo} tone="violet"/><StatCard label="Completed" value={dashboard?.completed_tasks} sub={`${dashboard?.weekly_progress ?? 0}% overall progress`} icon={CheckCheck} tone="green"/><StatCard label="Pending" value={dashboard?.pending_tasks} sub="Ready when you are" icon={Clock3} tone="blue"/><StatCard label="Overdue" value={dashboard?.overdue_tasks} sub="Needs your attention" icon={AlarmClock} tone="orange"/></section>
    <section className="dashboard-grid"><div className="panel focus-panel"><PanelHeading icon={Target} tone="lavender" title="Today's focus" subtitle="A little progress goes a long way" action="View all" onAction={onTasks}/>{dashboard?.focus?.length ? dashboard.focus.map(task => <TaskRow key={task.id} task={task} onToggle={() => onToggle(task)}/>) : <Empty text="No tasks due today."/>}<button className="add-inline" onClick={onCreateTask}><Plus size={15}/> Add a task</button></div><div className="panel"><PanelHeading icon={CalendarDays} tone="peach" title="Upcoming events" subtitle="Your schedule ahead" action="Calendar" onAction={onCalendar}/>{upcoming.length ? upcoming.map(event => <div className="event-row" key={event.id}><div className="event-date"><b>{new Date(event.starts_at).getDate()}</b><span>{new Date(event.starts_at).toLocaleDateString([], { month: 'short' }).toUpperCase()}</span></div><div className="event-info"><b>{event.title}</b><span>{new Date(event.starts_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} - {new Date(event.ends_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></div><span className="event-dot"/></div>) : <Empty text="No upcoming events scheduled."/>}<button className="add-inline" onClick={onCreateEvent}><Plus size={15}/> Create an event</button></div></section>
    <section className="lower-grid"><div className="panel"><PanelHeading icon={ArrowUp} tone="rose" title="Priority tasks" subtitle="High priority items to keep in sight" action="See all" onAction={onPriority}/>{dashboard?.priority_tasks?.length ? dashboard.priority_tasks.map(task => <TaskRow key={task.id} task={task} onToggle={() => onToggle({ ...task, status: 'completed' })}/>) : <Empty text="No high priority tasks right now."/>}</div><div className="panel progress-panel"><PanelHeading icon={Activity} tone="mint" title="Weekly progress" subtitle="Tasks completed each day"/><div className="week-bars">{(productivity?.days || []).map(day => <div key={day.date} className="bar-col"><span className="bar-count">{day.completed || ''}</span><div className="bar-track"><i style={{ height: `${Math.min(100, (day.completed || 0) * 35)}%` }}/></div><span>{new Date(day.date).toLocaleDateString([], { weekday: 'short' }).slice(0, 1)}</span></div>)}</div></div></section>
  </>
}

function PanelHeading({ icon: Icon, tone, title, subtitle, action, onAction }) {
  return <div className="panel-heading"><div><div className={`heading-icon ${tone || 'lavender'}`}><Icon size={17}/></div><div><h2>{title}</h2>{subtitle && <p className="muted">{subtitle}</p>}</div></div>{action && <button className="text-button" onClick={onAction}>{action}<ChevronRight size={14}/></button>}</div>
}

function TaskRow({ task, onToggle, onEdit, onDelete, expanded = false }) {
  const overdue = task.status === 'pending' && task.due_at && new Date(task.due_at) < new Date()
  return <div className={`task-row ${task.status === 'completed' ? 'done' : ''}`}><button className={`task-check ${task.status === 'completed' ? 'checked' : ''}`} onClick={onToggle} aria-label="Propose status change">{task.status === 'completed' && <Check size={13}/>}</button><div className="task-main"><b>{task.title}</b>{expanded && task.description && <span className="task-description">{task.description}</span>}<span className="task-meta">{task.due_at && <><Clock3 size={12}/><span className={overdue ? 'overdue' : ''}>{new Date(task.due_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}{overdue ? ' - Overdue' : ''}</span></>}{task.category && <><i className="meta-dot"/>{task.category}</>}</span></div><Badge tone={task.priority === 'high' ? 'rose' : task.priority === 'low' ? 'blue' : 'purple'}>{task.priority}</Badge>{expanded && <div className="row-actions"><IconButton label="Edit task" onClick={onEdit}><Settings size={15}/></IconButton><IconButton label="Propose task deletion" onClick={onDelete}><Trash2 size={15}/></IconButton></div>}</div>
}

function TasksPage({ tasks, filters, setFilters, onCreate, onToggle, onEdit, onDelete }) {
  return <section className="panel list-panel"><div className="filter-row"><div className="filter-label"><ListTodo size={18}/><span>{tasks.length} tasks</span></div><div className="filters"><select aria-label="Filter status" value={filters.status || ''} onChange={event => setFilters(value => ({ ...value, status: event.target.value }))}><option value="">All statuses</option><option value="pending">Pending</option><option value="completed">Completed</option></select><select aria-label="Filter priority" value={filters.priority || ''} onChange={event => setFilters(value => ({ ...value, priority: event.target.value }))}><option value="">All priorities</option><option value="high">High priority</option><option value="medium">Medium priority</option><option value="low">Low priority</option></select><input aria-label="Filter tasks by due date" type="date" value={filters.date || ''} onChange={event => setFilters(value => ({ ...value, date: event.target.value }))}/></div></div>{tasks.map(task => <TaskRow key={task.id} task={task} expanded onToggle={() => onToggle(task)} onEdit={() => onEdit(task)} onDelete={() => onDelete(task)}/>)}{!tasks.length && <Empty text="No tasks match these filters. Add one to get started."/>}<button className="add-inline" onClick={onCreate}><Plus size={15}/> Add a task</button></section>
}

function CalendarPage({ events, tasks, now, date, setDate, mode, setMode, onCreate, onEdit, onDelete, onTaskToggle, onTaskEdit, onTaskDelete }) {
  const year = date.getFullYear(), month = date.getMonth()
  const first = new Date(year, month, 1), gridStart = new Date(year, month, 1 - first.getDay())
  const days = Array.from({ length: 42 }, (_, index) => { const day = new Date(gridStart); day.setDate(gridStart.getDate() + index); return day })
  const startWeek = new Date(year, month, date.getDate() - date.getDay()), endWeek = new Date(startWeek); endWeek.setDate(startWeek.getDate() + 7)
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()), dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1)
  const monthStart = new Date(year, month, 1), monthEnd = new Date(year, month + 1, 1)
  const overlaps = (event, start, end) => new Date(event.starts_at) < end && new Date(event.ends_at) > start
  const dueWithin = (task, start, end) => task.due_at && new Date(task.due_at) >= start && new Date(task.due_at) < end
  const shown = mode === 'Day' ? events.filter(event => overlaps(event, dayStart, dayEnd)) : mode === 'Week' ? events.filter(event => overlaps(event, startWeek, endWeek)) : events.filter(event => overlaps(event, monthStart, monthEnd))
  const shownTasks = mode === 'Day' ? tasks.filter(task => task.due_at && dateKey(task.due_at) === dateKey(date)) : mode === 'Week' ? tasks.filter(task => dueWithin(task, startWeek, endWeek)) : tasks.filter(task => dueWithin(task, monthStart, monthEnd))
  const taskStatus = task => task.status === 'completed' ? 'Completed' : new Date(task.due_at) < now ? 'Overdue' : 'Pending'
  const taskColor = task => ({ Pending: '#7955d6', Completed: '#39a87c', Overdue: '#d46c86' }[taskStatus(task)])
  const eventColor = event => ({ Work: '#7955d6', Personal: '#e99665', Health: '#55a68b', General: '#8f79ce' }[event.category] || '#6c8fc9')
  const shift = amount => { const next = new Date(date); next.setDate(next.getDate() + (mode === 'Month' ? 0 : amount)); setDate(mode === 'Month' ? new Date(year, month + amount, 1) : next) }
  const dayEvents = day => {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()), end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
    return events.filter(event => overlaps(event, start, end))
  }
  const dayTasks = day => tasks.filter(task => task.due_at && dateKey(task.due_at) === dateKey(day))
  const eventRow = event => <EventRow key={`event-${event.id}`} event={event} onEdit={onEdit} onDelete={onDelete}/>
  const taskRow = task => <TaskCalendarRow key={`task-${task.id}`} task={task} status={taskStatus(task)} color={taskColor(task)} onToggle={onTaskToggle} onEdit={onTaskEdit} onDelete={onTaskDelete}/>
  const countText = `${shown.length} events, ${shownTasks.length} tasks`

  return <section className="calendar-layout">
    <div className="panel calendar-panel">
      <div className="calendar-toolbar">
        <div className="month-control"><IconButton label="Previous" onClick={() => shift(-1)}><ChevronLeft size={18}/></IconButton><h2>{date.toLocaleDateString([], { month: 'long', year: 'numeric' })}</h2><IconButton label="Next" onClick={() => shift(1)}><ChevronRight size={18}/></IconButton><button className="today-button" onClick={() => setDate(new Date())}>Today - {new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</button></div>
        <div className="view-switch">{['Month', 'Week', 'Day'].map(view => <button className={mode === view ? 'selected' : ''} key={view} onClick={() => setMode(view)}>{view}</button>)}</div>
      </div>
      {mode === 'Month' ? <>
        <div className="month-grid"><div className="week-head">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <span key={day}>{day}</span>)}</div><div className="days-grid">{days.map((day, index) => {
          const markedEvents = dayEvents(day), markedTasks = dayTasks(day)
          const markers = [...markedEvents.map(event => ({ id: `event-${event.id}`, label: event.title, color: eventColor(event), status: 'Event' })), ...markedTasks.map(task => ({ id: `task-${task.id}`, label: task.title, color: taskColor(task), status: taskStatus(task) }))]
          const accessibleItems = [...markedEvents.map(event => `${event.title} (Event)`), ...markedTasks.map(task => `${task.title} (${taskStatus(task)})`)]
          return <button aria-label={`${day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${accessibleItems.length ? `, ${markedEvents.length} events and ${markedTasks.length} tasks: ${accessibleItems.join(', ')}` : ', no events or tasks'}`} className={`day-cell ${day.getMonth() !== month ? 'outside' : ''} ${dateKey(day) === dateKey(new Date()) ? 'today' : ''}`} key={index} onClick={() => { setDate(day); setMode('Day') }}><span className="day-number">{day.getDate()}</span>{markers.length > 0 && <span className="day-event-markers" aria-hidden="true">{markers.slice(0, 4).map(marker => <i className={marker.status === 'Event' ? 'event-marker' : `task-marker task-${marker.status.toLowerCase()}`} key={marker.id} style={{ backgroundColor: marker.color }} title={`${marker.status}: ${marker.label}`}/>)}{markers.length > 4 && <b>+{markers.length - 4}</b>}</span>}</button>
        })}</div></div>
        <div className="calendar-legend"><span><i className="task-pending"/>Pending task</span><span><i className="task-completed"/>Completed task</span><span><i className="task-overdue"/>Overdue task</span><span><i className="event-marker"/>Event</span></div>
      </> : <div className="agenda-list">{shown.map(eventRow)}{shownTasks.map(taskRow)}{!shown.length && !shownTasks.length && <Empty text={`No events or tasks this ${mode.toLowerCase()}.`}/>}</div>}
    </div>
    <div className="panel agenda-panel"><PanelHeading icon={CalendarDays} tone="lavender" title={mode === 'Day' ? date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }) : 'Calendar items'} subtitle={countText}/><button className="icon-button" aria-label="Create event" onClick={onCreate}><Plus size={18}/></button>{shown.map(eventRow)}{shownTasks.map(taskRow)}{!shown.length && !shownTasks.length && <Empty text="Your calendar is open."/>}</div>
  </section>
}

function EventRow({ event, onEdit, onDelete }) {
  return <div className="agenda-event"><div className="event-stripe"/><div className="agenda-event-body"><b>{event.title}</b><span>{new Date(event.starts_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} – {new Date(event.ends_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>{event.description && <small>{event.description}</small>}</div><div className="row-actions"><IconButton label="Edit event" onClick={() => onEdit(event)}><Settings size={15}/></IconButton><IconButton label="Propose event deletion" onClick={() => onDelete(event)}><Trash2 size={15}/></IconButton></div></div>
}

function TaskCalendarRow({ task, status, color, onToggle, onEdit, onDelete }) {
  return <div className="agenda-event task-agenda-row"><div className="task-status-stripe" style={{ backgroundColor: color }}/><div className="agenda-event-body"><b>{task.title}</b><span>Due {new Date(task.due_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>{task.description && <small>{task.description}</small>}</div><Badge tone={status === 'Completed' ? 'green' : status === 'Overdue' ? 'rose' : 'purple'}>{status}</Badge><div className="row-actions"><IconButton label={`Propose task status change from ${status}`} onClick={() => onToggle(task)}><Check size={15}/></IconButton><IconButton label="Edit task" onClick={() => onEdit(task)}><Settings size={15}/></IconButton><IconButton label="Propose task deletion" onClick={() => onDelete(task)}><Trash2 size={15}/></IconButton></div></div>
}

function AssistantPage({ messages, chat, setChat, busy, mode, onSend }) {
  return <section className="assistant-layout"><div className="panel chat-panel"><div className="chat-header"><div className="assistant-avatar"><Sparkles size={19}/></div><div><b>Daylight assistant</b><span><i/> Ready to help</span></div><Badge tone={mode === 'ai' ? 'green' : 'blue'}>{mode === 'ai' ? 'AI connected' : 'Local fallback'}</Badge></div><div className="messages">{messages.map((message, index) => <div key={index} className={`message ${message.role}`}><div className="message-avatar">{message.role === 'assistant' ? <Sparkles size={14}/> : <span>P</span>}</div><div className="message-body">{message.text}{message.items && <div className="message-items">{message.items.slice(0, 8).map(item => <div key={item.id}>{item.title}<small>{item.due_at ? formatTime(item.due_at) : item.starts_at ? formatTime(item.starts_at) : item.status}</small></div>)}</div>}</div></div>)}{busy && <div className="typing"><span/><span/><span/></div>}</div><form className="chat-compose" onSubmit={onSend}><input value={chat} onChange={event => setChat(event.target.value)} placeholder="Try 'Add a Python assignment due Friday'..."/><button className="send-button" disabled={!chat.trim() || busy}><Send size={17}/></button></form><div className="chat-hint">I will show changes for your approval before saving.</div></div><div className="panel suggestions"><h2><Sparkles size={17}/> Try asking</h2>{['Add a task to prepare the project brief', 'Show my pending tasks', 'Schedule a meeting tomorrow at 10 AM', 'What should I focus on today?'].map(text => <button key={text} onClick={() => setChat(text)}>{text}<ChevronRight size={15}/></button>)}<div className="privacy-note"><Command size={15}/> You stay in control. Nothing saves without your approval.</div></div></section>
}

function RemindersPage({ reminders, tasks, onCreate, onEdit, onDelete }) {
  return <section className="panel list-panel"><div className="panel-heading"><div><div className="heading-icon peach"><Bell size={17}/></div><div><h2>Reminders</h2><p className="muted">Stay ahead of important deadlines</p></div></div><button className="primary-button small-button" onClick={onCreate}><Plus size={16}/> Add reminder</button></div>{reminders.map(reminder => <div className="reminder-row" key={reminder.id}><div className="heading-icon lavender"><Bell size={16}/></div><div><b>{reminder.title}</b><span>{formatTime(reminder.remind_at)}{reminder.task_id && ` · ${tasks.find(task => task.id === reminder.task_id)?.title || 'Linked task'}`}</span></div><div className="row-actions"><IconButton label="Edit reminder" onClick={() => onEdit(reminder)}><Settings size={15}/></IconButton><IconButton label="Propose reminder deletion" onClick={() => onDelete(reminder)}><Trash2 size={15}/></IconButton></div></div>)}{!reminders.length && <Empty text="No reminders yet. Add one for an important deadline."/>}</section>
}

function ProductivityPage({ productivity }) {
  return <section className="panel progress-page"><PanelHeading icon={Activity} tone="mint" title="Last 7 days" subtitle="Tasks completed each day"/><div className="productivity-bars">{(productivity?.days || []).map(day => <div key={day.date}><div className="big-bar" style={{ height: `${Math.max(8, (day.completed || 0) * 38)}px` }}><span>{day.completed}</span></div><small>{new Date(day.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</small></div>)}</div><div className="progress-summary"><div><span>Tracked tasks</span><b>{productivity?.total ?? 0}</b></div><div><span>Completed</span><b>{productivity?.completed ?? 0}</b></div><div><span>Completion</span><b>{productivity?.total ? Math.round(productivity.completed / productivity.total * 100) : 0}%</b></div></div></section>
}

function SettingsPage({ connection, assistantMode, notificationPermission, soundEnabled, onEnableNotifications, onToggleReminderSound }) {
  const connectionTone = connection === 'connected' ? 'green' : connection === 'unavailable' ? 'rose' : 'blue'
  return <section className="panel settings-panel"><div className="heading-icon lavender"><Settings size={18}/></div><div><h2>Workspace settings</h2><p className="muted">Manage notification access and check your service connections.</p><div className="setting-line"><span>Database</span><Badge tone={connectionTone}>{connection === 'connected' ? 'Connected' : connection === 'unavailable' ? 'Unavailable' : 'Checking'}</Badge></div><div className="setting-line"><span>Assistant</span><Badge tone={assistantMode === 'ai' ? 'green' : 'blue'}>{assistantMode === 'ai' ? 'AI connected' : 'Local fallback'}</Badge></div><div className="setting-line"><span>Browser notifications</span><button className="secondary-button" onClick={onEnableNotifications} disabled={notificationPermission === 'granted' || notificationPermission === 'unsupported'}>{notificationPermission === 'granted' ? 'Enabled' : notificationPermission === 'denied' ? 'Blocked in browser' : notificationPermission === 'unsupported' ? 'Unsupported' : 'Enable notifications'}</button></div><div className="setting-line"><span>Reminder sound</span><button className="secondary-button" onClick={onToggleReminderSound}>{soundEnabled ? 'Sound enabled' : 'Enable sound'}</button></div><div className="setting-line"><span>Approval workflow</span><Badge tone="green">Always required</Badge></div><p className="muted setting-help">Alerts check every 15 seconds while Daylight is open, including in a background tab. Enable browser notifications and sound to receive automatic alerts. Add a linked task reminder for a custom alert time.</p></div></section>
}
