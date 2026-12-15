import { Check, LoaderCircle, Sparkles, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from './api'

const localDateTime = value => {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const isoDateTime = value => value ? new Date(value).toISOString() : null

export default function ProposalModal({ proposal, editing, setEditing, setProposal, taskForm, setTaskForm, eventForm, setEventForm, reminderForm, setReminderForm, tasks = [], busy, setBusy, approve, reject, onError }) {
  const [editData, setEditData] = useState(proposal.data || {})
  useEffect(() => { if (editing) setEditData(proposal.data || {}) }, [editing, proposal.id])
  const update = proposal.action === 'update'
  const proposalBacked = update || (proposal.action === 'create' && Boolean(proposal.id))
  const createDraft = proposal.action === 'create' && !proposal.id
  const fields = proposalBacked ? editData : proposal.entity === 'task' ? taskForm : proposal.entity === 'event' ? eventForm : reminderForm
  const setFields = value => {
    if (proposalBacked) setEditData(current => ({ ...current, ...value }))
    else if (proposal.entity === 'task') setTaskForm(current => ({ ...current, ...value }))
    else if (proposal.entity === 'event') setEventForm(current => ({ ...current, ...value }))
    else setReminderForm(current => ({ ...current, ...value }))
  }
  const setDate = key => value => setFields({ [key]: value })
  const prepare = async () => {
    const data = { ...fields }
    if (proposal.entity === 'task') {
      data.due_at = isoDateTime(data.due_at)
      data.category = data.category || null
    } else if (proposal.entity === 'event') {
      data.starts_at = isoDateTime(data.starts_at)
      data.ends_at = isoDateTime(data.ends_at)
    } else {
      data.remind_at = isoDateTime(data.remind_at)
      data.task_id = data.task_id ? Number(data.task_id) : null
    }
    try {
      let prepared
      if (createDraft) prepared = await api.propose({ action: 'create', entity: proposal.entity, data })
      else if (proposal.action === 'create' && proposal.id) prepared = await api.editProposal(proposal.id, data)
      else if (update && proposal.id) prepared = await api.editProposal(proposal.id, data)
      else if (update) prepared = await api.propose({ action: 'update', entity: proposal.entity, entity_id: proposal.entity_id, data })
      else prepared = proposal
      setProposal(prepared)
      setEditing(false)
    } catch (error) { onError(error.message) }
  }
  const edit = async () => {
    if (proposal.action === 'delete') {
      setBusy(true)
      try {
        await api.reject(proposal.id)
        const next = await api.propose({ action: 'update', entity: proposal.entity, entity_id: proposal.entity_id, data: proposal.data })
        setProposal(next)
      } catch (error) { onError(error.message); return }
      finally { setBusy(false) }
    }
    setEditing(true)
  }
  const pretty = value => value == null || value === '' ? 'Not set' : String(value)
  const label = key => key.replaceAll('_', ' ').replace(/\b\w/g, x => x.toUpperCase())

  return <div className="modal-backdrop" role="presentation"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="proposal-title">
    <div className="modal-top"><div className="modal-symbol"><Sparkles size={18}/></div><button className="icon-button" onClick={reject} aria-label="Close"><X size={18}/></button></div>
    <div className="modal-eyebrow">REVIEW BEFORE SAVING</div>
    <h2 id="proposal-title">{editing ? (createDraft ? 'Prepare details' : 'Edit proposal') : proposal.action === 'delete' ? 'Confirm deletion' : proposal.action === 'update' ? 'Review changes' : 'Review your request'}</h2>
    <p className="muted">{proposal.action === 'delete' ? 'This item will be removed only after you approve.' : 'Check the details below. Nothing is saved until you approve.'}</p>
    {editing && proposal.action !== 'delete' ? <div className="edit-form">
      <label>{proposal.entity === 'event' ? 'Event title' : proposal.entity === 'reminder' ? 'Reminder title' : 'Task title'}<input value={fields.title || ''} onChange={e => setFields({ title: e.target.value })}/></label>
      {proposal.entity !== 'reminder' && <label>Description<textarea value={fields.description || ''} onChange={e => setFields({ description: e.target.value })}/></label>}
      {proposal.entity === 'task' && <><div className="form-two"><label>Priority<select value={fields.priority || 'medium'} onChange={e => setFields({ priority: e.target.value })}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label><label>Due date<input type="datetime-local" value={localDateTime(fields.due_at)} onChange={e => setDate('due_at')(e.target.value)}/></label></div><label>Category<input value={fields.category || ''} onChange={e => setFields({ category: e.target.value })}/></label></>}
      {proposal.entity === 'event' && <><div className="form-two"><label>Starts<input type="datetime-local" value={localDateTime(fields.starts_at)} onChange={e => setDate('starts_at')(e.target.value)}/></label><label>Ends<input type="datetime-local" value={localDateTime(fields.ends_at)} onChange={e => setDate('ends_at')(e.target.value)}/></label></div><label>Category<input value={fields.category || 'General'} onChange={e => setFields({ category: e.target.value })}/></label></>}
      {proposal.entity === 'reminder' && <><label>Reminder time<input type="datetime-local" value={localDateTime(fields.remind_at)} onChange={e => setDate('remind_at')(e.target.value)}/></label><label>Task (optional)<select value={fields.task_id || ''} onChange={e => setFields({ task_id: e.target.value || null })}><option value="">General reminder</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></label></>}
    </div> : <div className="proposal-details">
      {proposal.action === 'delete' ? <><div><span>Action</span><b>Delete {proposal.entity}</b></div><div><span>Record</span><b>{proposal.data?.title || `${proposal.entity} #${proposal.entity_id}`}</b></div></> : Object.entries(proposal.data || {}).filter(([key]) => !['id', 'created_at'].includes(key)).map(([key, value]) => <div key={key}><span>{label(key)}</span><b>{key.endsWith('_at') ? (value ? new Date(value).toLocaleString() : 'Not set') : pretty(value)}</b></div>)}
    </div>}
    {!editing && proposal.conflicts?.length > 0 && <div className="conflict-warning"><b>This time overlaps another event</b>{proposal.conflicts.map(event => <span key={event.id}>{event.title} · {new Date(event.starts_at).toLocaleString()}–{new Date(event.ends_at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</span>)}<small>Edit the time to avoid the conflict, or approve it anyway.</small></div>}
    <div className="modal-actions">{editing ? <><button className="secondary-button" onClick={() => proposal.id ? setEditing(false) : setProposal(null)}>Back</button><button className="primary-button" onClick={prepare} disabled={busy}><Check size={16}/> Prepare preview</button></> : <><button className="secondary-button" onClick={reject} disabled={busy}><X size={16}/> Reject</button><button className="secondary-button" onClick={edit} disabled={busy}>Edit</button><button className="primary-button" onClick={approve} disabled={busy}>{busy ? <LoaderCircle className="spin" size={16}/> : <Check size={16}/>} Approve</button></>}</div>
    <div className="modal-footnote"><Check size={13}/> No changes are stored before approval.</div>
  </div></div>
}
