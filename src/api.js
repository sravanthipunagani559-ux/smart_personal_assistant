async function request(path, options) {
  const response = await fetch(`/api${path}`, { headers: { 'Content-Type': 'application/json' }, ...options })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`)
  return data
}
export const api = {
  health: () => request('/health'), dashboard: () => request('/dashboard'), tasks: (query = '') => request(`/tasks${query}`), events: () => request('/events'), reminders: () => request('/reminders'), productivity: () => request('/productivity'),
  propose: body => request('/proposals', { method: 'POST', body: JSON.stringify(body) }), editProposal: (id, data) => request(`/proposals/${id}`, { method: 'PATCH', body: JSON.stringify({ data }) }), approve: id => request(`/proposals/${id}/approve`, { method: 'POST' }), reject: id => request(`/proposals/${id}`, { method: 'DELETE' }), assistant: (message, history = []) => request('/assistant', { method: 'POST', body: JSON.stringify({ message, history }) })
}
