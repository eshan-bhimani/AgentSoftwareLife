const scanButton = document.querySelector('#scan');
const statusClass = status => ({EXPIRED:'unsupported', CRITICAL:'unsupported', HIGH:'soon', MEDIUM:'soon', OK:'healthy', UNKNOWN:'unknown'}[status] || 'unknown');
const windowText = row => row.days === null ? 'unknown' : row.days < 0 ? `${Math.abs(row.days)}d ago` : `${row.days} days`;
const parseLifecycleDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? new Date(`${value}T00:00:00Z`) : null;
function renderTimeline(records) {
  const now = new Date();
  const knownDates = records.map(row => parseLifecycleDate(row.final_eol)).filter(Boolean);
  const start = new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1));
  const lastDate = knownDates.length ? new Date(Math.max(...knownDates.map(date => date.getTime()))) : now;
  const end = new Date(Date.UTC(Math.max(now.getUTCFullYear() + 2, lastDate.getUTCFullYear() + 1), 0, 1));
  const span = end.getTime() - start.getTime();
  const percent = date => Math.min(100, Math.max(0, ((date.getTime() - start.getTime()) / span) * 100));
  const marker = percent(now);
  const axis = document.querySelector('.axis');
  axis.style.setProperty('--today-position', `${marker}%`);
  axis.style.setProperty('--timeline-height', `${Math.max(205, records.length * 37 + 30)}px`);
  document.querySelector('#timeline-years').innerHTML = Array.from({length: end.getUTCFullYear() - start.getUTCFullYear() + 1}, (_, index) => `<span>${start.getUTCFullYear() + index}</span>`).join('');
  document.querySelector('#timeline').innerHTML = records.map(row => {
    const date = parseLifecycleDate(row.final_eol);
    const position = date ? percent(date) : null;
    const phase = statusClass(row.status);
    return `<div class="tl-row"><span>${escapeHtml(row.name)} ${escapeHtml(row.version)}</span><div class="rail">${position !== null ? `<i class="segment ${phase}" style="width:${position}%"></i><b class="dot ${phase}" style="left:calc(${position}% - 6px)"></b>` : '<em class="no-date">No final EOL in Atlas</em>'}</div></div>`;
  }).join('');
}
function renderStack(records) {
  const stackNode = document.querySelector('#stack'), timelineNode = document.querySelector('#timeline');
  const count = status => records.filter(row => row.status === status).length;
  document.querySelector('#metric-scanned').textContent = records.length;
  document.querySelector('#metric-unsupported').textContent = count('EXPIRED') + count('CRITICAL');
  document.querySelector('#metric-expiring').textContent = count('HIGH') + count('MEDIUM');
  document.querySelector('#metric-unknown').textContent = count('UNKNOWN');
  document.querySelector('#metric-healthy').textContent = count('OK');
  if (!records.length) { stackNode.innerHTML = '<p class="scan-empty">No trackable local runtimes or packages found.</p>'; timelineNode.innerHTML = ''; return; }
  stackNode.innerHTML = records.map(row => `<details><summary><span class="prod">${escapeHtml(row.name)} ${escapeHtml(row.version)}<small>Installed · ${escapeHtml(row.cycle)} · ${escapeHtml(row.source)}</small></span><span><i class="status ${statusClass(row.status)}">${row.status}</i></span><span>Final: ${escapeHtml(row.final_eol)}</span><span class="risk ${row.status}">${row.status}</span><span>${escapeHtml(row.provider)}</span><span class="window">${windowText(row)}</span></summary><div class="details"><div><label>Standard support ends</label><b>${escapeHtml(row.support_end)}</b></div><div><label>Published EOL</label><b>${escapeHtml(row.standard_eol)}</b></div><div><label>Extended support ends</label><b>${escapeHtml(row.extended_support || 'None recorded')}</b></div><div><label>Final EOL used for risk</label><b>${escapeHtml(row.final_eol)}</b></div><p>Detected locally via <code>${escapeHtml(row.source)}</code>. If extended support exists, its end is treated as the final EOL and drives risk and migration urgency.</p></div></details>`).join('');
  renderTimeline(records);
}
async function loadScan() {
  scanButton.disabled = true; document.querySelector('#scan-status').innerHTML = '<i></i> SCANNING LOCAL MACHINE…';
  try {
    const response = await fetch('/api/scan', { method: 'POST' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Scan failed');
    renderStack(data.records); document.querySelector('#last-scan').textContent = 'JUST NOW';
    document.querySelector('#scan-status').innerHTML = `<i></i> ${data.atlas_connected ? 'ATLAS CROSS-REFERENCE COMPLETE' : 'LOCAL SCAN COMPLETE'}`;
  } catch (error) {
    document.querySelector('#stack').innerHTML = `<p class="scan-empty">Local scan unavailable: ${escapeHtml(error.message)}</p>`;
    document.querySelector('#scan-status').innerHTML = '<i></i> SCAN UNAVAILABLE';
  } finally { scanButton.disabled = false; }
}
let threadId = localStorage.techDebtThread || crypto.randomUUID(); localStorage.techDebtThread = threadId;
const messages = document.querySelector('#messages'), form = document.querySelector('#chat-form'), prompt = document.querySelector('#prompt'), tools = document.querySelector('#tools');
function escapeHtml(text) { return text.replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char])); }
function fallbackMarkdown(text) {
  return escapeHtml(text)
    .replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/^### (.+)$/gm, '<h4>$1</h4>')
    .replace(/^## (.+)$/gm, '<h3>$1</h3>')
    .replace(/^# (.+)$/gm, '<h2>$1</h2>')
    .replace(/^[-*] (.+)$/gm, '<div class="list-item">$1</div>')
    .replace(/\n/g, '<br>');
}
function renderMarkdown(text) {
  if (window.marked && window.DOMPurify) {
    return DOMPurify.sanitize(marked.parse(text, { breaks: true, gfm: true }));
  }
  return fallbackMarkdown(text);
}
function add(role, text) { const empty = messages.querySelector('.empty'); if (empty) empty.remove(); const p = document.createElement('article'); p.className = role; p.innerHTML = role === 'assistant' ? renderMarkdown(text) : escapeHtml(text); messages.append(p); messages.scrollTop = messages.scrollHeight; }
scanButton.onclick = loadScan;
loadScan();
const operationOutput = document.querySelector('#operation-output');
document.querySelectorAll('[data-operation]').forEach(button => {
  button.addEventListener('click', async () => {
    const mutates = button.dataset.mutates === 'true';
    if (mutates && !window.confirm(`${button.textContent.trim()} can write or replace data in MongoDB Atlas. Continue?`)) return;
    const buttons = [...document.querySelectorAll('[data-operation]')];
    buttons.forEach(item => item.disabled = true);
    operationOutput.textContent = `Running ${button.textContent.trim()}…\nThis can take several minutes.`;
    try {
      const response = await fetch('/api/operations', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:button.dataset.operation, confirm:mutates})});
      const result = await response.json();
      operationOutput.textContent = `${result.ok ? '✓ Completed' : '× Failed'}${result.exit_code !== undefined && result.exit_code !== null ? ` (exit ${result.exit_code})` : ''}\n\n${result.output || result.error || 'No output returned.'}`;
      operationOutput.classList.toggle('failed', !result.ok);
    } catch (error) {
      operationOutput.textContent = `× Could not start operation: ${error.message}`;
      operationOutput.classList.add('failed');
    } finally { buttons.forEach(item => item.disabled = false); }
  });
});
form.onsubmit = async event => { event.preventDefault(); const text = prompt.value.trim(); if (!text) return; add('user', text); prompt.value = ''; prompt.disabled = true; tools.textContent = '⟳ searching lifecycle records and restoring thread memory…'; try { const response = await fetch('/api/chat', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({message:text,thread_id:threadId})}); const data = await response.json(); add('assistant', data.reply || data.error); tools.textContent = '✓ ' + (data.tools || ['MongoDB thread checkpoint']).join('  ✓ '); } catch { add('assistant', 'Unable to reach the lifecycle service. Check the local server and credentials.'); } finally { prompt.disabled=false; prompt.focus(); document.querySelector('#scan-status').innerHTML = '<i></i> SCAN COMPLETE'; } };
